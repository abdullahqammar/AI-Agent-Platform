import { z } from "zod";
import { createConnection } from "../src/db/connection.ts";
import { dispatchWhatsAppReply } from "../src/db/whatsapp-outbound.ts";
import { configuredRoutes } from "../src/lib/whatsapp/delivery.ts";

const [confirm, phoneNumberId, messageId, ...extra] = process.argv.slice(2);
const route = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES)
  .find(entry => entry.phoneNumberId === phoneNumberId && entry.agentId);
const graphVersion = process.env.AGENTFLOW_WHATSAPP_GRAPH_VERSION;

if (confirm !== "--send" || extra.length || !route || !z.uuid().safeParse(messageId).success ||
    !graphVersion || !/^v\d{1,3}\.\d{1,2}$/.test(graphVersion)) {
  console.error("Provide --send, a configured phone number ID, and a queued message UUID. Set an approved Graph API version.");
  process.exitCode = 1;
} else {
  const client = createConnection();
  try {
    const outcome = await dispatchWhatsAppReply(client, route, messageId, {
      graphVersion,
      resolveCredential: async (ref) => {
        const tokenBindings = z.record(z.string(), z.string().regex(/^AGENTFLOW_WHATSAPP_TOKEN_[A-Z0-9_]+$/))
          .parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_TOKEN_BINDINGS ?? "{}"));
        return Object.hasOwn(tokenBindings, ref) ? process.env[tokenBindings[ref]] : undefined;
      },
    });
    console.log(outcome ?? "No eligible queued reply was dispatched.");
  } catch {
    console.error("Dispatch failed. Check the outbox state before taking any recovery action.");
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
