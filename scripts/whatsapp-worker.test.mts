import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  assert.deepEqual(stats.failures, { polling: 2, dispatch: 0, generation: 0 });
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

test("worker rejects malformed operation flags without printing configuration values", () => {
  for (const key of ["AGENTFLOW_WHATSAPP_WORKER_SEND", "AGENTFLOW_WHATSAPP_WORKER_GENERATE"]) {
    const result = spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", "--check"], {
      env: { ...process.env, AGENTFLOW_WHATSAPP_WORKER_SEND: "false", AGENTFLOW_WHATSAPP_WORKER_GENERATE: "false",
        [key]: "invalid-synthetic-value" },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /sending and generation flags must be true or false/);
    assert.doesNotMatch(result.stderr + result.stdout, /invalid-synthetic-value/);
  }
});

test("worker startup reports invalid database configuration without exposing its value", () => {
  const result = spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", "--run"], {
    env: { ...process.env, DATABASE_URL: "synthetic-database-setting",
      AGENTFLOW_WHATSAPP_WORKER_SEND: "false", AGENTFLOW_WHATSAPP_WORKER_GENERATE: "false",
      AGENTFLOW_WHATSAPP_ROUTES: JSON.stringify([{
        businessId: "73179cd5-eaf8-4cea-8f22-5cfa1742d201", agentId: "6d35c7ed-abc5-4c09-ad0d-905a0baf6707",
        accountId: "12345", phoneNumberId: "12346",
      }]) },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /worker database configuration is invalid/);
  assert.doesNotMatch(result.stderr + result.stdout, /synthetic-database-setting|worker started/);
});

for (const mode of ["--check", "--run"]) {
  test(`worker ${mode} rejects invalid hourly limits before opening the database`, () => {
    for (const limit of ["", "invalid-synthetic-limit", "1001"]) {
      const result = spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", mode], {
        env: {
          ...process.env,
          DATABASE_URL: "synthetic-unavailable-database",
          AGENTFLOW_WHATSAPP_WORKER_SEND: "false",
          AGENTFLOW_WHATSAPP_WORKER_GENERATE: "true",
          AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR: limit,
          AGENTFLOW_WHATSAPP_ROUTES: JSON.stringify([{
            businessId: "73179cd5-eaf8-4cea-8f22-5cfa1742d201",
            agentId: "6d35c7ed-abc5-4c09-ad0d-905a0baf6707",
            accountId: "12345",
            phoneNumberId: "12346",
            automaticReplies: true,
          }]),
        },
        encoding: "utf8",
        timeout: 10000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /automatic replies require a valid hourly AI attempt limit/);
      assert.doesNotMatch(result.stdout + result.stderr, /synthetic-|check routes against the database|worker started/);
    }
  });
}
