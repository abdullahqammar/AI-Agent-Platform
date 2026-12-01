import { drizzle } from "drizzle-orm/postgres-js";
import type { createConnection } from "./connection.ts";
import { writeWhatsAppDelivery } from "./whatsapp-inbound.ts";
import { writeWhatsAppReceipts } from "./whatsapp-receipts.ts";
import type { decodeWhatsAppWebhook, WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

export async function storeWhatsAppWebhook(
  client: ReturnType<typeof createConnection>,
  delivery: NonNullable<ReturnType<typeof decodeWhatsAppWebhook>>,
  routes: WhatsAppRoute[],
) {
  const byPhone = new Map(routes.map(route => [route.phoneNumberId, route]));
  await drizzle(client).transaction(async tx => {
    await writeWhatsAppDelivery(tx, delivery.events, byPhone);
    await writeWhatsAppReceipts(tx, delivery.receipts, byPhone);
  });
}
