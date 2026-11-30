import { z } from "zod";

export async function resolveWhatsAppCredential(ref: string): Promise<string | undefined> {
  const bindings = z.record(z.string(), z.string().regex(/^AGENTFLOW_WHATSAPP_TOKEN_[A-Z0-9_]+$/))
    .parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_TOKEN_BINDINGS ?? "{}"));
  return Object.hasOwn(bindings, ref) ? process.env[bindings[ref]] : undefined;
}
