import { createHmac, timingSafeEqual } from "node:crypto";

function equal(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export function whatsappChallenge(query: URLSearchParams, verifyToken: string | undefined): string | null {
  const token = query.get("hub.verify_token");
  const challenge = query.get("hub.challenge");
  if (!verifyToken || !token || query.get("hub.mode") !== "subscribe" ||
      !challenge || !/^\d{1,64}$/.test(challenge)) return null;
  return equal(Buffer.from(token), Buffer.from(verifyToken)) ? challenge : null;
}

export function hasWhatsAppSignature(signature: string | null): signature is string {
  return signature !== null && /^sha256=[0-9a-f]{64}$/.test(signature);
}

export function whatsappSignatureValid(
  body: Uint8Array,
  signature: string | null,
  appSecret: string | undefined,
): boolean {
  if (!appSecret || !hasWhatsAppSignature(signature)) return false;
  const expected = createHmac("sha256", appSecret).update(body).digest();
  return equal(Buffer.from(signature.slice(7), "hex"), expected);
}

export async function readWhatsappWebhookBody(
  request: Request,
  limit = 1024 * 1024,
  signal = request.signal,
): Promise<Uint8Array | null> {
  signal.throwIfAborted();
  if (Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        cancel();
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
