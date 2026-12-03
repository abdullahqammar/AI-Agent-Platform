import assert from "node:assert/strict";
import { test } from "node:test";
import type { createConnection } from "../src/db/connection.ts";
import { runWhatsAppCycle } from "../src/db/whatsapp-worker.ts";

test("worker overlaps different workspaces and keeps routes within a workspace sequential", async () => {
  const started: unknown[] = [];
  const releaseFirst = Promise.withResolvers<void>();
  const otherStarted = Promise.withResolvers<void>();
  const client = {
    begin: async (callback: (tx: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>) => Promise<unknown>) =>
      callback(async (query, ...values) => {
        if (query[0].includes("set_config")) {
          started.push(values[0]);
          if (started.length === 1) await releaseFirst.promise;
          if (values[0] === "second") otherStarted.resolve();
        }
        if (query[0].includes("select b.whatsapp_suspended") && values[0] !== "12348") {
          return [{ whatsapp_suspended: values[0] === "12346", channel_registered: false }];
        }
        return [];
      }),
  } as unknown as ReturnType<typeof createConnection>;
  const route = { businessId: "first", agentId: "fixture", accountId: "12345", phoneNumberId: "12346" };
  const cycle = runWhatsAppCycle(client, [route, { ...route, phoneNumberId: "12347" },
    { ...route, businessId: "second", phoneNumberId: "12348" }], {});
  const timer = setTimeout(() => otherStarted.reject(new Error("The second workspace did not start")), 1000);
  try {
    await otherStarted.promise;
    assert.deepEqual(started, ["first", "second"]);
  } finally {
    clearTimeout(timer);
    releaseFirst.resolve();
    await cycle;
  }
  assert.deepEqual(started, ["first", "second", "first"]);
  const stats = await cycle;
  assert.equal(stats.failedRoutes, 2);
  assert.equal(stats.pausedRoutes, 1);
});
