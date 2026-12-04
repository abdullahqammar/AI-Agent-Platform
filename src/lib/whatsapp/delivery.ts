import { z } from "zod";

const metaId = z.string().regex(/^\d{5,32}$/);
const textMessage = z.object({
  id: z.string().min(1).max(255),
  from: z.string().regex(/^\d{5,20}$/),
  timestamp: z.string().regex(/^\d{1,10}$/),
  text: z.object({ body: z.string().min(1).max(4096) }),
});
const envelope = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.object({
    id: metaId,
    changes: z.array(z.object({
      field: z.string(),
      value: z.object({ metadata: z.unknown().optional(), messages: z.array(z.object({ type: z.string() }).passthrough()).optional(), statuses: z.array(z.unknown()).optional() }),
    })),
  })),
});
const routing = z.array(z.object({ accountId: metaId, phoneNumberId: metaId, businessId: z.uuid(), agentId: z.uuid().optional(), automaticReplies: z.boolean().optional() }));
export type WhatsAppRoute = z.infer<typeof routing>[number];

const receiptSchema = z.object({
  id: z.string().min(1).max(255),
  status: z.enum(["sent", "delivered", "read", "failed"]),
  recipient_id: z.string().regex(/^\d{5,20}$/),
  timestamp: z.string().regex(/^\d{1,10}$/),
  biz_opaque_callback_data: z.string().optional(),
});

const metadataSchema = z.object({ phone_number_id: metaId });
const opaqueReference = z.uuid();

export function decodeWhatsAppWebhook(body: Uint8Array) {
  try {
    const events = [];
    const receipts = [];
    const delivery = envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
    for (const entry of delivery.entry) {
      for (const { field, value } of entry.changes) {
        if (field !== "messages") continue;
        let phoneNumberId: string | undefined;
        for (const message of value.messages ?? []) {
          if (message.type !== "text") continue;
          phoneNumberId ??= metadataSchema.parse(value.metadata).phone_number_id;
          const text = textMessage.parse(message);
          events.push({ accountId: entry.id, phoneNumberId, id: text.id,
            sender: text.from, body: text.text.body, occurredAt: new Date(Number(text.timestamp) * 1000) });
        }
        for (const status of value.statuses ?? []) {
          const receipt = receiptSchema.safeParse(status);
          if (!receipt.success) continue;
          phoneNumberId ??= metadataSchema.parse(value.metadata).phone_number_id;
          const data = receipt.data;
          receipts.push({
            accountId: entry.id, phoneNumberId, providerMessageId: data.id,
            messageId: opaqueReference.safeParse(data.biz_opaque_callback_data).data,
            recipient: data.recipient_id, state: data.status, occurredAt: new Date(Number(data.timestamp) * 1000),
          });
        }
      }
    }
    return { events, receipts };
  } catch {
    return null;
  }
}

export function readWhatsAppRouteConfiguration(value: string | undefined): WhatsAppRoute[] | null {
  try {
    const routes = routing.parse(JSON.parse(value ?? "[]"));
    return new Set(routes.map(route => route.phoneNumberId)).size === routes.length ? routes : null;
  } catch {
    return null;
  }
}

let deploymentRoutes: { value: string | undefined; routes: readonly Readonly<WhatsAppRoute>[] | null } | undefined;

export function readDeploymentWhatsAppRoutes() {
  const value = process.env.AGENTFLOW_WHATSAPP_ROUTES;
  if (!deploymentRoutes || deploymentRoutes.value !== value) {
    const routes = readWhatsAppRouteConfiguration(value);
    deploymentRoutes = { value, routes: routes && Object.freeze(routes.map(route => Object.freeze(route))) };
  }
  return deploymentRoutes.routes;
}

export function configuredRoutes(value: string | undefined): WhatsAppRoute[] {
  return readWhatsAppRouteConfiguration(value) ?? [];
}

export function configuredWhatsAppConversationRoute(businessId: string, agentId: string, phoneNumberId: string) {
  return configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).find(route =>
    route.businessId === businessId && route.agentId === agentId && route.phoneNumberId === phoneNumberId);
}
