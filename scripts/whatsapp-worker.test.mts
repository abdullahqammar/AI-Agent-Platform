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

test("shutdown drains active workspace polls without opening the next workspace", async () => {
  const shutdown = new AbortController();
  const release = Promise.withResolvers<void>();
  let started = 0;
  const client = {
    begin: async () => {
      started++;
      await release.promise;
      return { expired: 0, queued: [], inbound: [], paused: false };
    },
  } as unknown as ReturnType<typeof createConnection>;
  const routes = ["first", "second", "third"].map(businessId => ({
    businessId, agentId: "fixture", accountId: "12345", phoneNumberId: "12346",
  }));

  const result = runWhatsAppCycle(client, routes, { signal: shutdown.signal });
  shutdown.abort();
  release.resolve();

  assert.equal((await result).failedRoutes, 0);
  assert.equal(started, 2);
});
