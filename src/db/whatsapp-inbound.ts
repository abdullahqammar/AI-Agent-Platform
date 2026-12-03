import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { createConnection } from "./connection.ts";
import { agentChannels, agentConfigurations, agents, auditEvents, channelConnections, conversations, customerIdentities, customers, messages, whatsappInboundEvents } from "./schema.ts";
import { whatsappAutomationEnabled } from "../lib/whatsapp/automation.ts";
import type { decodeWhatsAppWebhook, WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

export type WhatsAppWebhookTransaction = Parameters<Parameters<PostgresJsDatabase["transaction"]>[0]>[0];

type Event = NonNullable<ReturnType<typeof decodeWhatsAppWebhook>>["events"][number];

export async function storeWhatsAppDelivery(
  connection: ReturnType<typeof createConnection>,
  events: Event[],
  routes: WhatsAppRoute[],
) {
  await drizzle(connection).transaction(tx => writeWhatsAppDelivery(tx, events, new Map(routes.map(route => [route.phoneNumberId, route]))));
}

export async function writeWhatsAppDelivery(
  tx: WhatsAppWebhookTransaction,
  events: Event[],
  byPhone: ReadonlyMap<string, WhatsAppRoute>,
) {
  const recorded = new Set<string>();
  const lockedChannels = new Map<string, string>();
  const automationByPhone = new Map<string, boolean>();
  let scopedBusinessId: string | undefined;
  for (const event of events) {
    const route = byPhone.get(event.phoneNumberId);
    if (!route || route.accountId !== event.accountId) throw new Error("WhatsApp channel unavailable");
    const duplicateKey = JSON.stringify([event.phoneNumberId, event.id, event.sender, event.body, event.occurredAt.getTime()]);
    if (recorded.has(duplicateKey)) continue;
    if (scopedBusinessId !== route.businessId) {
      await tx.execute(sql`select set_config('agentflow.business_id', ${route.businessId}, true)`);
      scopedBusinessId = route.businessId;
    }
    let channelId = lockedChannels.get(event.phoneNumberId);
    if (!channelId) {
      const [channel] = await tx.select({ id: channelConnections.id }).from(channelConnections)
        .where(and(eq(channelConnections.businessId, route.businessId),
          eq(channelConnections.provider, "whatsapp"), eq(channelConnections.externalAccountId, event.phoneNumberId))).for("update");
      if (!channel) throw new Error("WhatsApp channel unavailable");
      channelId = channel.id;
      lockedChannels.set(event.phoneNumberId, channelId);
    }
    const [stored] = await tx.insert(whatsappInboundEvents).values({
      businessId: route.businessId, channelId, providerMessageId: event.id,
      sender: event.sender, body: event.body, occurredAt: event.occurredAt,
    }).onConflictDoNothing({ target: [whatsappInboundEvents.businessId, whatsappInboundEvents.channelId, whatsappInboundEvents.providerMessageId] })
      .returning({ id: whatsappInboundEvents.id });
    recorded.add(duplicateKey);
    if (!stored || !route.agentId) continue;

    const [agent] = await tx.select({
      id: agents.id, version: agents.publishedVersion, generation: agents.accessGeneration,
    }).from(agents).innerJoin(agentChannels, and(
      eq(agentChannels.businessId, agents.businessId), eq(agentChannels.agentId, agents.id),
      eq(agentChannels.channelId, channelId),
    )).innerJoin(agentConfigurations, and(eq(agentConfigurations.businessId, agents.businessId),
      eq(agentConfigurations.agentId, agents.id), eq(agentConfigurations.version, agents.publishedVersion),
    )).where(and(eq(agents.businessId, route.businessId), eq(agents.id, route.agentId), eq(agents.active, true)));
    // Keep ingress durable while an assigned assistant is paused or unconfigured.
    if (!agent?.version) continue;

    const scope = { businessId: route.businessId, channelId };
    const [identity] = await tx.select({ customerId: customerIdentities.customerId }).from(customerIdentities)
      .where(and(eq(customerIdentities.businessId, scope.businessId),
        eq(customerIdentities.channelId, scope.channelId), eq(customerIdentities.externalCustomerId, event.sender)));
    let customerId = identity?.customerId;
    if (!customerId) {
      const [customer] = await tx.insert(customers).values({
        businessId: scope.businessId, name: "+" + event.sender,
      }).returning({ id: customers.id });
      customerId = customer.id;
      await tx.insert(customerIdentities).values({ ...scope, customerId, externalCustomerId: event.sender });
    }
    const automatic = automationByPhone.get(event.phoneNumberId) ?? whatsappAutomationEnabled(route);
    automationByPhone.set(event.phoneNumberId, automatic);
    const [open] = await tx.select({ id: conversations.id, needsHuman: conversations.needsHuman }).from(conversations)
      .where(and(eq(conversations.businessId, scope.businessId), eq(conversations.channelId, scope.channelId),
        eq(conversations.customerId, customerId), eq(conversations.agentId, agent.id),
        isNull(conversations.closedAt)))
      .orderBy(desc(conversations.createdAt), desc(conversations.id)).limit(1).for("update");
    const [thread] = open ? [open] : await tx.insert(conversations).values({
      ...scope, customerId, agentId: agent.id, agentVersion: agent.version, needsHuman: !automatic,
    }).returning({ id: conversations.id });
    if (open && !open.needsHuman && !automatic) {
      await tx.update(conversations).set({
        needsHuman: true,
        automationEpoch: sql`${conversations.automationEpoch}+1`,
      }).where(and(eq(conversations.businessId, scope.businessId), eq(conversations.id, open.id)));
      await tx.insert(auditEvents).values({
        businessId: scope.businessId, action: "whatsapp.automation.handoff", targetId: open.id,
      });
    }
    await tx.insert(messages).values({
      ...scope, conversationId: thread.id, externalMessageId: event.id, direction: "inbound",
      body: event.body, occurredAt: event.occurredAt, accessGeneration: agent.generation,
    });
  }
}
