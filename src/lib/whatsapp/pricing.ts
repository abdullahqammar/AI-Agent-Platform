import { z } from "zod";
import { maxAssistantOutputTokens } from "../assistant/provider.ts";

const schedule = z.object({
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  inputRate: z.number().int().positive().max(1_000_000_000),
  outputRate: z.number().int().positive().max(1_000_000_000),
  inputCeiling: z.number().int().min(1024).max(2_000_000),
});

const budgetSettings = z.record(z.uuid(), z.number().int().positive().max(1_000_000_000_000));
const priceSettings = z.record(z.string(), schedule);

function configurationReader<T>(schema: z.ZodType<T>) {
  let previous = "";
  let parsed: T | undefined;
  return (raw: string | undefined) => {
    const json = raw ?? "{}";
    if (json !== previous) {
      previous = json;
      try { parsed = schema.parse(JSON.parse(json)); }
      catch { parsed = undefined; }
    }
    return parsed;
  };
}

const readBudgets = configurationReader(budgetSettings);
const readPrices = configurationReader(priceSettings);

export function whatsappDailyBudget(businessId: string) {
  const budgets = readBudgets(process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS);
  return budgets && Object.hasOwn(budgets, businessId) ? budgets[businessId] : undefined;
}

export function whatsappModelRate(model: string) {
  const prices = readPrices(process.env.AGENTFLOW_WHATSAPP_AI_PRICES);
  return prices && Object.hasOwn(prices, model) ? { ...prices[model] } : undefined;
}

export function whatsappPriceConfiguration(businessId: string, model: string) {
  const budget = whatsappDailyBudget(businessId);
  if (budget === undefined) return undefined;
  const price = whatsappModelRate(model);
  return price ? { budget, price } : undefined;
}

export function costMicros(tokens: { input: number; output: number }, price: { inputRate: number; outputRate: number }): number {
  const cost = BigInt(tokens.input) * BigInt(price.inputRate) + BigInt(tokens.output) * BigInt(price.outputRate);
  return Number((cost + BigInt(999999)) / BigInt(1000000));
}

export function whatsappReservationMicros(price: z.infer<typeof schedule>): number {
  return costMicros({ input: price.inputCeiling, output: maxAssistantOutputTokens }, price);
}
