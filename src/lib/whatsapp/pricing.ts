import { z } from "zod";
import { maxAssistantOutputTokens } from "../assistant/provider.ts";

const schedule = z.object({
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  inputRate: z.number().int().positive().max(1_000_000_000),
  outputRate: z.number().int().positive().max(1_000_000_000),
  inputCeiling: z.number().int().min(1024).max(2_000_000),
});

export function whatsappDailyBudget(businessId: string) {
  try {
    const budgets = z.record(z.uuid(), z.number().int().positive().max(1_000_000_000_000))
      .parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS ?? "{}"));
    return Object.hasOwn(budgets, businessId) ? budgets[businessId] : undefined;
  } catch {
    return undefined;
  }
}

export function whatsappModelRate(model: string) {
  try {
    const prices = z.record(z.string(), schedule).parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_AI_PRICES ?? "{}"));
    return Object.hasOwn(prices, model) ? prices[model] : undefined;
  } catch {
    return undefined;
  }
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
