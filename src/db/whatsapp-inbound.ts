import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { createConnection } from "./connection.ts";
import { channelConnections, whatsappInboundEvents } from "./schema.ts";
import type { decodeDelivery, WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

type Event = NonNullable<ReturnType<typeof decodeDelivery>>[number];

export async function storeWhatsAppDelivery(
  connection: ReturnType<typeof createConnection>,
  events: Event[],
  routes: WhatsAppRoute[],
) {
  const byPhone = new Map(routes.map(route => [route.phoneNumberId, route]));
  await drizzle(connection).transaction(async (tx) => {
    for (const event of events) {
      const route = byPhone.get(event.phoneNumberId);
      if (!route || route.accountId !== event.accountId) throw new Error("WhatsApp channel unavailable");
      await tx.execute(sql`select set_config('agentflow.business_id', ${route.businessId}, true)`);
      const [channel] = await tx.select({ id: channelConnections.id }).from(channelConnections)
        .where(and(eq(channelConnections.businessId, route.businessId),
          eq(channelConnections.provider, "whatsapp"), eq(channelConnections.externalAccountId, event.phoneNumberId)));
      if (!channel) throw new Error("WhatsApp channel unavailable");
      await tx.insert(whatsappInboundEvents).values({
        businessId: route.businessId, channelId: channel.id, providerMessageId: event.id,
        sender: event.sender, body: event.body, occurredAt: event.occurredAt,
      }).onConflictDoNothing({ target: [whatsappInboundEvents.businessId, whatsappInboundEvents.channelId, whatsappInboundEvents.providerMessageId] });
    }
  });
}
