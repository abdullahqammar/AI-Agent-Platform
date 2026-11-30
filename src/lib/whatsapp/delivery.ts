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
      value: z.object({ metadata: z.unknown().optional(), messages: z.array(z.object({ type: z.string() }).passthrough()).optional() }),
    })),
  })),
});
const routing = z.array(z.object({ accountId: metaId, phoneNumberId: metaId, businessId: z.uuid(), agentId: z.uuid().optional() }));
export type WhatsAppRoute = z.infer<typeof routing>[number];

export function decodeDelivery(body: Uint8Array) {
  try {
    const events = [];
    for (const entry of envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))).entry) {
      for (const { field, value } of entry.changes) {
        if (field !== "messages") continue;
        for (const message of value.messages ?? []) {
          if (message.type !== "text") continue;
          const { phone_number_id } = z.object({ phone_number_id: metaId }).parse(value.metadata);
          const text = textMessage.parse(message);
          events.push({ accountId: entry.id, phoneNumberId: phone_number_id, id: text.id,
            sender: text.from, body: text.text.body, occurredAt: new Date(Number(text.timestamp) * 1000) });
        }
      }
    }
    return events;
  } catch {
    return null;
  }
}

export function configuredRoutes(value: string | undefined): WhatsAppRoute[] {
  try {
    const routes = routing.parse(JSON.parse(value ?? "[]"));
    return new Set(routes.map(route => route.phoneNumberId)).size === routes.length ? routes : [];
  } catch {
    return [];
  }
}
