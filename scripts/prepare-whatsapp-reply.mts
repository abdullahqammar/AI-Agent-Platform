import { z } from "zod";
import { readPlatformOpenAIKey } from "../src/db/platform-ai-credentials.ts";
import { createConnection } from "../src/db/connection.ts";
import { prepareWhatsAppReply } from "../src/db/whatsapp-automation.ts";
import { whatsappAutomationEnabled } from "../src/lib/whatsapp/automation.ts";
import { configuredRoutes } from "../src/lib/whatsapp/delivery.ts";

const [confirm, phoneNumberId, inboundId, ...extra] = process.argv.slice(2);
const route = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES)
  .find(entry => entry.phoneNumberId === phoneNumberId && entry.agentId);

if (confirm !== "--generate" || extra.length || !route || !whatsappAutomationEnabled(route) ||
    !z.uuid().safeParse(inboundId).success) {
  console.error("Provide --generate, an enabled phone number ID, and an inbound message UUID through an authorized worker environment.");
  process.exitCode = 1;
} else {
  const client = createConnection();
  try {
    const result = await prepareWhatsAppReply(client, route, inboundId, { send: fetch, resolveKey: () => readPlatformOpenAIKey(client) });
    console.log(result ? result.state : "No eligible reply was generated.");
  } catch {
    console.error("Generation failed. Inspect the conversation and outbox before attempting recovery.");
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
