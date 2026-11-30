import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const claim = z.object({ subject: z.string().min(1).max(128), nonce: z.uuid(), expires: z.number().int() });
const lifetime = 15 * 60 * 1000;

function sign(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update("agentflow:managed-workspace:v1:" + payload).digest();
}

export function issueManagedSetupCode(subject: string, secret: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ subject, nonce: randomUUID(), expires: now + lifetime })).toString("base64url");
  return payload + "." + sign(payload, secret).toString("base64url");
}

export function verifyManagedSetupCode(code: string, secret: string, now = Date.now()) {
  if (secret.length < 32 || code.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(code)) return;
  const [payload, signature] = code.split(".");
  const supplied = Buffer.from(signature, "base64url");
  if (supplied.length !== 32 || !timingSafeEqual(sign(payload, secret), supplied)) return;
  try {
    const data = claim.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    if (data.success && data.data.expires > now && data.data.expires <= now + lifetime) return data.data;
  } catch {
    return;
  }
}
