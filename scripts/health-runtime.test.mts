import assert from "node:assert/strict";
import { test } from "node:test";
import { createConnection } from "../src/db/connection.ts";

test("readiness fails closed during a migration journal lock and recovers after release", async () => {
  delete process.env.DATABASE_URL;
  process.loadEnvFile(".env.local");
  assert.equal(process.env.BETTER_AUTH_URL, "http://localhost:3000");
  const db = createConnection();

  async function expectProbe(path: string, code: number, status: string) {
    const response = await fetch(`http://localhost:3000/api/health/${path}`, {
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, code);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { status });
  }

  try {
    await expectProbe("ready", 200, "ready");
    await db.begin(async tx => {
      await tx`select set_config('lock_timeout','3000',true)`;
      await tx`lock table public.__drizzle_migrations in access exclusive mode`;
      await expectProbe("ready", 503, "unavailable");
      await expectProbe("live", 200, "alive");
    });
    await expectProbe("ready", 200, "ready");
  } finally {
    await db.end();
  }
});
