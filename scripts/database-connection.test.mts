import assert from "node:assert/strict";
import { test } from "node:test";
import { createConnection } from "../src/db/connection.ts";

test("database connection only accepts AgentFlow's loopback development database", async () => {
  const previous = process.env.DATABASE_URL;
  try {
    for (const url of [
      "postgres://agentflow_app:fixture@db.example.test/agentflow_dev",
      "postgres://agentflow_app:fixture@localhost/agentflow_production",
      "postgres://postgres:fixture@localhost/agentflow_dev",
      "postgres://agentflow_app:fixture@localhost/agentflow_dev?host=db.example.test",
      "postgres://agentflow_app:fixture@localhost/agentflow_dev#unexpected",
      "https://agentflow_app:fixture@localhost/agentflow_dev",
    ]) {
      process.env.DATABASE_URL = url;
      assert.throws(createConnection, { message: "DATABASE_URL must target the local AgentFlow development database" });
    }
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      process.env.DATABASE_URL = `postgres://agentflow_app:fixture@${host}/agentflow_dev`;
      // postgres.js opens a connection only when the first query runs.
      await createConnection().end();
    }
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});
