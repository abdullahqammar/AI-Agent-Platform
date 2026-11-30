import type { createConnection } from "./connection.ts";
import type { WhatsAppRoute } from "../lib/whatsapp/delivery.ts";
import { sendWhatsAppText, type WhatsAppSendResult } from "../lib/whatsapp/send.ts";

export async function dispatchWhatsAppReply(
  client: ReturnType<typeof createConnection>,
  route: WhatsAppRoute,
  messageId: string,
  options: {
    graphVersion: string;
    resolveCredential: (credentialRef: string) => Promise<string | undefined>;
    send?: typeof fetch;
  },
) {
  const job = await client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true)`;
    const [row] = await tx`
      select m.id, m.body, ch.credential_ref, ci.external_customer_id as recipient,
        (c.needs_human and c.closed_at is null and staff.active and staff_role.name in ('Owner','Assistant manager') and assistant.active and assignment.id is not null
          and exists (select 1 from messages recent where recent.business_id=m.business_id
            and recent.conversation_id=c.id and recent.direction='inbound'
            and recent.occurred_at between now()-interval '24 hours' and now())) as eligible
      from whatsapp_outbox o
      join messages m on m.business_id=o.business_id and m.id=o.message_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join channel_connections ch on ch.business_id=m.business_id and ch.id=m.channel_id
      join customer_identities ci on ci.business_id=c.business_id and ci.channel_id=c.channel_id and ci.customer_id=c.customer_id
      join business_memberships staff on staff.business_id=m.business_id and staff.id=m.staff_membership_id
      join roles staff_role on staff_role.business_id=staff.business_id and staff_role.id=staff.role_id
      join agents assistant on assistant.business_id=c.business_id and assistant.id=c.agent_id
      left join conversation_assignments assignment on assignment.business_id=c.business_id
        and assignment.conversation_id=c.id and assignment.membership_id=staff.id and assignment.ended_at is null
      where o.business_id=${route.businessId} and o.message_id=${messageId} and o.state='queued'
        and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
        and c.agent_id=${route.agentId ?? null} and m.direction='outbound'
      for update of o,c`;
    if (!row) return;
    const ready = row.eligible && row.credential_ref && row.body;
    // Claim before I/O. A crash after the claim leaves an uncertain job, which is never auto-replayed.
    await tx`update whatsapp_outbox set state=${ready ? "uncertain" : "blocked"} where message_id=${messageId}`;
    if (ready) return { body: String(row.body), credentialRef: String(row.credential_ref), recipient: String(row.recipient) };
  });
  if (!job) return;

  let outcome: WhatsAppSendResult = { state: "blocked" };
  const token = await options.resolveCredential(job.credentialRef).catch(() => undefined);
  if (token) outcome = await sendWhatsAppText({
    phoneNumberId: route.phoneNumberId, recipient: job.recipient, body: job.body, messageId, token,
    graphVersion: options.graphVersion,
  }, options.send);
  await client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true)`;
    const [pending] = await tx`select state from whatsapp_outbox where message_id=${messageId} for update`;
    if (pending?.state !== "uncertain") return;
    if (outcome.state === "accepted") {
      await tx`update messages set external_message_id=${outcome.providerMessageId} where id=${messageId}`;
      await tx`insert into message_delivery_events (business_id,message_id,status,occurred_at)
        values(${route.businessId},${messageId},'sent',now())`;
    }
    await tx`update whatsapp_outbox set state=${outcome.state} where message_id=${messageId} and state='uncertain'`;
  });
  return outcome.state;
}
