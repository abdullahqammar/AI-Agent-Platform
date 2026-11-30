import assert from "node:assert/strict";
import { test } from "node:test";
import { preferenceRetentionDays, preferredLanguages } from "../src/lib/whatsapp/preferences.ts";

test("preference policy fails closed without retention and supports configured languages", () => {
  const days = process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS;
  const languages = process.env.AGENTFLOW_CUSTOMER_PREFERENCE_LANGUAGES;
  try {
    delete process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS;
    assert.equal(preferenceRetentionDays(), undefined);
    process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS = "999";
    assert.equal(preferenceRetentionDays(), undefined);
    process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS = "14";
    assert.equal(preferenceRetentionDays(), 14);
    process.env.AGENTFLOW_CUSTOMER_PREFERENCE_LANGUAGES = "pt-BR, ur, invalid input";
    assert.equal(preferredLanguages().get("pt-br"), "Brazilian Portuguese");
    assert.deepEqual([...preferredLanguages().keys()], ["pt-br", "ur"]);
  } finally {
    if (days === undefined) delete process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS;
    else process.env.AGENTFLOW_CUSTOMER_PREFERENCE_DAYS = days;
    if (languages === undefined) delete process.env.AGENTFLOW_CUSTOMER_PREFERENCE_LANGUAGES;
    else process.env.AGENTFLOW_CUSTOMER_PREFERENCE_LANGUAGES = languages;
  }
});
