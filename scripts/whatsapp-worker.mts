import { setTimeout as sleep } from "node:timers/promises";
import { readPlatformOpenAIKey } from "../src/db/platform-ai-credentials.ts";
import { createConnection } from "../src/db/connection.ts";
import { runWhatsAppCycle } from "../src/db/whatsapp-worker.ts";
import { configuredRoutes } from "../src/lib/whatsapp/delivery.ts";
import { resolveWhatsAppCredential } from "../src/lib/whatsapp/credentials.ts";

const routes = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).filter(route => route.agentId);
const graphVersion = process.env.AGENTFLOW_WHATSAPP_GRAPH_VERSION;
const allowSend = process.env.AGENTFLOW_WHATSAPP_WORKER_SEND === "true";
const allowModel = process.env.AGENTFLOW_WHATSAPP_WORKER_GENERATE === "true";

if (process.argv.length !== 3 || process.argv[2] !== "--run" || !routes.length ||
    (allowSend && (!graphVersion || !/^v\d{1,3}\.\d{1,2}$/.test(graphVersion)))) {
  console.error("Provide --run and authorized route configuration. Enabled provider operations require their server bindings.");
  process.exitCode = 1;
} else {
  const client = createConnection();
  const shutdown = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => shutdown.abort());
  }
  let delay = 1000;
  console.log("AgentFlow WhatsApp worker started.", { routes: routes.length, allowSend, allowModel });
  try {
    while (!shutdown.signal.aborted) {
      try {
        const stats = await runWhatsAppCycle(client, routes, {
          signal: shutdown.signal,
          dispatch: allowSend && graphVersion ? { graphVersion, resolveCredential: ref => resolveWhatsAppCredential(client, ref) } : undefined,
          model: allowModel ? { resolveKey: () => readPlatformOpenAIKey(client), send: fetch } : undefined,
        });
        if (stats.recovered || stats.generation || stats.dispatch) console.log("WhatsApp worker progress.", stats);
        delay = 1000;
      } catch {
        delay = Math.min(delay * 2, 30000);
        console.warn("WhatsApp worker cycle failed. Retrying polling.", { delay });
      }
      await sleep(delay, undefined, { signal: shutdown.signal }).catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}
