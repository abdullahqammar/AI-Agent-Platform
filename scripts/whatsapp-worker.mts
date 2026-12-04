import { z } from "zod";
import { setTimeout as sleep } from "node:timers/promises";
import { readPlatformOpenAIKey } from "../src/db/platform-ai-credentials.ts";
import { countExpiredCustomerPreferences, purgeExpiredCustomerPreferences } from "../src/db/customer-preference-retention.ts";
import { preferenceRetentionDays } from "../src/lib/whatsapp/preferences.ts";
import { createConnection } from "../src/db/connection.ts";
import { checkWhatsAppWorkerRoutes, runWhatsAppCycle } from "../src/db/whatsapp-worker.ts";
import { whatsappAutomationEnabled, whatsappAutomationLimit } from "../src/lib/whatsapp/automation.ts";
import { whatsappDailyBudget } from "../src/lib/whatsapp/pricing.ts";
import { readWhatsAppRouteConfiguration } from "../src/lib/whatsapp/delivery.ts";
import { resolveWhatsAppCredential } from "../src/lib/whatsapp/credentials.ts";

const configuration = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
const routes = (configuration ?? []).filter(route => route.agentId);
const graphVersion = process.env.AGENTFLOW_WHATSAPP_GRAPH_VERSION;
const sendFlag = process.env.AGENTFLOW_WHATSAPP_WORKER_SEND;
const generationFlag = process.env.AGENTFLOW_WHATSAPP_WORKER_GENERATE;
const allowSend = sendFlag === "true";
const allowModel = generationFlag === "true";

const mode = process.argv[2];
if (mode === "--purge-expired") {
  const workspace = z.uuid().safeParse(process.argv[3]);
  const dryRun = process.argv.length === 5 && process.argv[4] === "--dry-run";
  if ((!dryRun && process.argv.length !== 4) || !workspace.success) {
    console.error("Specify --purge-expired with one workspace ID and optional --dry-run.");
    process.exitCode = 1;
  } else if (!dryRun &&
      (process.env.AGENTFLOW_PURGE_EXPIRED_CUSTOMER_PREFERENCES !== "true" || !preferenceRetentionDays())) {
    console.error("Expired preference cleanup requires one workspace ID and an enabled retention policy.");
    process.exitCode = 1;
  } else {
    try {
      const client = createConnection();
      try {
        const cleanup = dryRun ? undefined : await purgeExpiredCustomerPreferences(client, [workspace.data]);
        if (cleanup?.failedWorkspaces) throw new Error("Cleanup failed");
        const remaining = await countExpiredCustomerPreferences(client, workspace.data);
        if (remaining === undefined) {
          console.error("Workspace unavailable for expired preference cleanup.");
          process.exitCode = 1;
        } else if (cleanup) {
          console.log("Expired customer preferences removed.", { purged: cleanup.purged });
          console.log("Expired customer preferences still awaiting cleanup.", { remaining });
        } else {
          console.log("Expired customer preferences awaiting cleanup.", { expired: remaining });
        }
      } finally {
        await client.end();
      }
    } catch {
      console.error("Could not clean up expired customer preferences.");
      process.exitCode = 1;
    }
  }
} else if (process.argv.length !== 3 || (mode !== "--run" && mode !== "--check")) {
  console.error("Specify --run, --check, or --purge-expired with a workspace ID.");
  process.exitCode = 1;
} else if ([sendFlag,generationFlag].some(flag => flag && flag !== "true" && flag !== "false")) {
  console.error("WhatsApp worker sending and generation flags must be true or false.");
  process.exitCode = 1;
} else if (configuration === null) {
  console.error("WhatsApp route configuration is invalid. Check the deployed route list.");
  process.exitCode = 1;
} else if (!routes.length) {
  console.error("Configure at least one authorized WhatsApp route with an assistant.");
  process.exitCode = 1;
} else if (allowSend && (!graphVersion || !/^v\d{1,3}\.\d{1,2}$/.test(graphVersion))) {
  console.error("WhatsApp sending requires a valid Graph API version.");
  process.exitCode = 1;
} else if (allowModel && routes.some(route => route.automaticReplies) && !whatsappAutomationLimit()) {
  console.error("WhatsApp automatic replies require a valid hourly AI attempt limit.");
  process.exitCode = 1;
} else if (mode === "--check") {
  try {
    const client = createConnection();
    try {
      const result = await checkWhatsAppWorkerRoutes(client, routes, { checkCredentials: allowSend, checkGeneration: allowModel });
      const generationWorkspaces = new Set(allowModel
        ? routes.filter(whatsappAutomationEnabled).map(route => route.businessId)
        : []);
      const aiCredential = generationWorkspaces.size === 0
        ? "not required"
        : await readPlatformOpenAIKey(client) ? "available" : "unavailable";
      const missingDailyBudgets = [...generationWorkspaces].filter(id => whatsappDailyBudget(id) === undefined).length;
      console.log("WhatsApp worker route check.", { ...result, sendingEnabled: allowSend, generationEnabled: allowModel, aiCredential, missingDailyBudgets });
      if (!result.ready || result.unmatched || result.automationBlocked || result.credentialsUnavailable || result.invalidAssistantConfigurations || result.missingModelRates || result.budgetsBelowReservation || aiCredential === "unavailable" || missingDailyBudgets) {
        process.exitCode = 1;
      }
    } finally {
      await client.end();
    }
  } catch {
    console.error("WhatsApp worker could not check routes against the database.");
    process.exitCode = 1;
  }
} else {
  await runWorker();
}

async function runWorker() {
  let client: ReturnType<typeof createConnection>;
  try {
    client = createConnection();
  } catch {
    console.error("WhatsApp worker database configuration is invalid.");
    process.exitCode = 1;
    return;
  }
  const shutdown = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => shutdown.abort());
  }
  let delay = 1000;
  let nextRetentionSweep = 0;
  let nextHeartbeat = 0;
  let nextDegradedNotice = 0;
  console.log("AgentFlow WhatsApp worker started.", { routes: routes.length, allowSend, allowModel });
  try {
    while (!shutdown.signal.aborted) {
      let failures: Awaited<ReturnType<typeof runWhatsAppCycle>>["failures"] | undefined;
      try {
        const stats = await runWhatsAppCycle(client, routes, {
          signal: shutdown.signal,
          dispatch: allowSend && graphVersion ? { graphVersion, resolveCredential: ref => resolveWhatsAppCredential(client, ref) } : undefined,
          model: allowModel ? { resolveKey: () => readPlatformOpenAIKey(client), send: fetch } : undefined,
        });
        failures = stats.failures;
        const madeProgress = stats.recovered > 0 || stats.generation > 0 || stats.dispatch > 0;
        if (madeProgress) console.log("WhatsApp worker progress.", stats);
        if (shutdown.signal.aborted) break;
        if (process.env.AGENTFLOW_PURGE_EXPIRED_CUSTOMER_PREFERENCES === "true" && preferenceRetentionDays() &&
            performance.now() >= nextRetentionSweep) {
          const { purged, failedWorkspaces } = await purgeExpiredCustomerPreferences(
            client, routes.map(route => route.businessId), shutdown.signal,
          );
          if (purged) console.log("Expired customer preferences removed.", { purged });
          if (failedWorkspaces) {
            console.warn("Expired customer preference cleanup failed. Retrying on the next sweep.", { failedWorkspaces });
          }
          nextRetentionSweep = performance.now() + 60_000;
        }
        if (shutdown.signal.aborted) break;
        if (stats.failedRoutes === routes.length && !madeProgress) throw new Error("Worker routes failed without progress");
        const now = performance.now();
        if (stats.failedRoutes) {
          nextHeartbeat = 0;
          if (now >= nextDegradedNotice) {
            console.warn("WhatsApp worker route failures.", { failedRoutes: stats.failedRoutes, pausedRoutes: stats.pausedRoutes, routes: routes.length, failures });
            nextDegradedNotice = now + 60_000;
          }
        } else {
          nextDegradedNotice = 0;
          if (now >= nextHeartbeat) {
            console.log("WhatsApp worker polling healthy.", { pausedRoutes: stats.pausedRoutes, routes: routes.length });
            nextHeartbeat = now + 60_000;
          }
        }
        delay = 1000;
      } catch {
        if (shutdown.signal.aborted) break;
        nextHeartbeat = 0;
        delay = Math.min(delay * 2, 30000);
        console.warn("WhatsApp worker cycle failed. Retrying polling.", { delay, ...(failures && { failures }) });
      }
      await sleep(delay, undefined, { signal: shutdown.signal }).catch(() => undefined);
    }
  } finally {
    await client.end();
    console.log("AgentFlow WhatsApp worker stopped.");
  }
}
