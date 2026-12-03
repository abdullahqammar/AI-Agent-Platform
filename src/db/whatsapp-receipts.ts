import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { WhatsAppWebhookTransaction } from "./whatsapp-inbound.ts";
import type { createConnection } from "./connection.ts";
import type { decodeWhatsAppWebhook, WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

type Receipt = NonNullable<ReturnType<typeof decodeWhatsAppWebhook>>["receipts"][number];

export async function storeWhatsAppReceipts(client: ReturnType<typeof createConnection>, receipts: Receipt[], routes: WhatsAppRoute[]) {
  await drizzle(client).transaction(tx => writeWhatsAppReceipts(tx, receipts, new Map(routes.map(route => [route.phoneNumberId, route]))));
}

export async function writeWhatsAppReceipts(
  tx: WhatsAppWebhookTransaction,
  receipts: Receipt[],
  byPhone: ReadonlyMap<string, WhatsAppRoute>,
) {
  const recorded = new Set<string>();
  let scopedBusinessId: string | undefined;
  for (const receipt of receipts) {
    const route = byPhone.get(receipt.phoneNumberId);
    if (!route || route.accountId !== receipt.accountId) continue;
    const duplicateKey = JSON.stringify([receipt.phoneNumberId, receipt.providerMessageId, receipt.recipient,
      receipt.messageId, receipt.state, receipt.occurredAt.getTime()]);
    if (recorded.has(duplicateKey)) continue;
    if (scopedBusinessId !== route.businessId) {
      await tx.execute(sql`select set_config('agentflow.business_id', ${route.businessId}, true)`);
      scopedBusinessId = route.businessId;
    }
    const [message] = await tx.execute<{ id: string; external_message_id: string | null }>(sql`
      select m.id, m.external_message_id from whatsapp_outbox o
      join messages m on m.business_id=o.business_id and m.id=o.message_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join channel_connections ch on ch.business_id=m.business_id and ch.id=m.channel_id
      join customer_identities ci on ci.business_id=c.business_id and ci.channel_id=c.channel_id and ci.customer_id=c.customer_id
      where o.business_id=${route.businessId} and ch.provider='whatsapp'
        and ch.external_account_id=${receipt.phoneNumberId}
        and ci.external_customer_id=${receipt.recipient} and m.direction='outbound'
        and (m.external_message_id=${receipt.providerMessageId} or
          (o.state='uncertain' and m.external_message_id is null and m.id=${receipt.messageId ?? null}))
      order by (m.external_message_id is not null) desc
      limit 1 for update of o`);
    if (!message) continue;
    if (!message.external_message_id) {
      await tx.execute(sql`update messages set external_message_id=${receipt.providerMessageId} where id=${message.id}`);
      await tx.execute(sql`update whatsapp_outbox set state='accepted',preference_id=null,preference_expires_at=null where message_id=${message.id}`);
    }
    const key = `meta:${receipt.state}:${receipt.occurredAt.toISOString()}`;
    await tx.execute(sql`insert into message_delivery_events(business_id,message_id,status,occurred_at,provider_event_id)
      values(${route.businessId},${message.id},${receipt.state},${receipt.occurredAt.toISOString()}::timestamptz,${key})
      on conflict(business_id,message_id,provider_event_id) do nothing`);
    recorded.add(duplicateKey);
  }
}
