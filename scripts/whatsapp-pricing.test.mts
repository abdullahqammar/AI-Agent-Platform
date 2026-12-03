import assert from "node:assert/strict";
import { test } from "node:test";
import { whatsappPriceConfiguration } from "../src/lib/whatsapp/pricing.ts";

test("WhatsApp budget and price changes invalidate the validated configuration", () => {
  const workspace = "73179cd5-eaf8-4cea-8f22-5cfa1742d201";
  const model = "gpt-4.1-mini";
  const price = { version: "synthetic", inputRate: 100, outputRate: 300, inputCeiling: 1024 };
  process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [workspace]: 100 });
  process.env.AGENTFLOW_WHATSAPP_AI_PRICES = JSON.stringify({ [model]: price });
  assert.deepEqual(whatsappPriceConfiguration(workspace, model), { budget: 100, price });
  process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = "{}";
  assert.equal(whatsappPriceConfiguration(workspace, model), undefined);
  process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [workspace]: 50 });
  process.env.AGENTFLOW_WHATSAPP_AI_PRICES = "{";
  assert.equal(whatsappPriceConfiguration(workspace, model), undefined);
  process.env.AGENTFLOW_WHATSAPP_AI_PRICES = JSON.stringify({ [model]: price });
  assert.deepEqual(whatsappPriceConfiguration(workspace, model), { budget: 50, price });
});
