import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type { createConnection } from "./connection.ts";
import { writeWhatsAppDelivery } from "./whatsapp-inbound.ts";
import { writeWhatsAppReceipts } from "./whatsapp-receipts.ts";
import type { decodeWhatsAppWebhook, WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

export async function storeWhatsAppWebhook(
  client: ReturnType<typeof createConnection>,
  delivery: NonNullable<ReturnType<typeof decodeWhatsAppWebhook>>,
  routes: readonly Readonly<WhatsAppRoute>[],
) {
  const byPhone = new Map(routes.map(route => [route.phoneNumberId, route]));
  if (delivery.events.some(event => byPhone.get(event.phoneNumberId)?.accountId !== event.accountId)) {
    throw new Error("WhatsApp channel unavailable");
  }
  await drizzle(client).transaction(async tx => {
    await tx.execute(sql`select set_config('lock_timeout', '2000', true), set_config('statement_timeout', '10000', true)`);
    await writeWhatsAppDelivery(tx, delivery.events, byPhone);
    await writeWhatsAppReceipts(tx, delivery.receipts, byPhone);
  });
}
