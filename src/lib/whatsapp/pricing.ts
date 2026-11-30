import { z } from "zod";

const schedule = z.object({
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
  inputRate: z.number().int().positive().max(1_000_000_000),
  outputRate: z.number().int().positive().max(1_000_000_000),
  inputCeiling: z.number().int().min(1024).max(2_000_000),
});

export function whatsappPriceConfiguration(businessId: string, model: string) {
  try {
    const budgets = z.record(z.uuid(), z.number().int().positive().max(1_000_000_000_000))
      .parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS ?? "{}"));
    const prices = z.record(z.string(), schedule).parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_AI_PRICES ?? "{}"));
    const budget = Object.hasOwn(budgets, businessId) ? budgets[businessId] : undefined;
    const price = Object.hasOwn(prices, model) ? prices[model] : undefined;
    return budget && price ? { budget, price } : undefined;
  } catch {
    return undefined;
  }
}

export function costMicros(tokens: { input: number; output: number }, price: { inputRate: number; outputRate: number }): number {
  const cost = BigInt(tokens.input) * BigInt(price.inputRate) + BigInt(tokens.output) * BigInt(price.outputRate);
  return Number((cost + BigInt(999999)) / BigInt(1000000));
}
