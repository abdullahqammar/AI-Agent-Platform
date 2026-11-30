import assert from "node:assert/strict";
import { test } from "node:test";
import { configuredManagedModel, enforceManagedModel } from "../src/lib/assistant/managed-model.ts";

test("managed model policy replaces client selection and preserves development settings", () => {
  const previous = process.env.AGENTFLOW_MANAGED_AI_MODEL;
  try {
    delete process.env.AGENTFLOW_MANAGED_AI_MODEL;
    assert.equal(configuredManagedModel(), "gpt-4.1-mini");
    const settings = { model: "qwen2.5:7b", name: "Assistant" };
    assert.deepEqual(enforceManagedModel(settings, true), { ...settings, model: "gpt-4.1-mini" });
    assert.equal(enforceManagedModel(settings, false), settings);
    process.env.AGENTFLOW_MANAGED_AI_MODEL = "qwen2.5:7b";
    assert.equal(configuredManagedModel(), null);
    assert.throws(() => enforceManagedModel(settings, true), /model policy is unavailable/);
  } finally {
    if (previous === undefined) delete process.env.AGENTFLOW_MANAGED_AI_MODEL;
    else process.env.AGENTFLOW_MANAGED_AI_MODEL = previous;
  }
});
