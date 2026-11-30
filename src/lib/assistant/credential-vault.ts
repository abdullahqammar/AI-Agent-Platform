import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";

const keyVersion = z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/);
const platformScope = "platform-credential:openai";

function encryptionKey(version: string): Buffer {
  const keys = z.record(keyVersion, z.string()).parse(JSON.parse(process.env.AGENTFLOW_AI_KEYRING ?? "{}"));
  const encoded = Object.hasOwn(keys, version) ? keys[version] : "";
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) throw new Error("Credential encryption key unavailable");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("Credential encryption key unavailable");
  return key;
}

const context = (scope: string, version: string) => Buffer.from(`agentflow:${scope}:${version}`);

export function sealCredential(scope: string, value: string) {
  const version = keyVersion.parse(process.env.AGENTFLOW_AI_ACTIVE_KEY);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(version), iv);
  cipher.setAAD(context(scope, version));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return {
    version,
    encrypted: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64"),
  };
}

export function openCredential(scope: string, row: { encrypted_key: string | null; key_version: string | null } | undefined, fallback?: string) {
  if (!row) return fallback;
  if (!row.encrypted_key || !row.key_version) return;
  try {
    const envelope = Buffer.from(row.encrypted_key, "base64");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(row.key_version), envelope.subarray(0, 12));
    decipher.setAAD(context(scope, row.key_version));
    decipher.setAuthTag(envelope.subarray(12, 28));
    return Buffer.concat([decipher.update(envelope.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return;
  }
}


export const sealPlatformOpenAIKey = (value: string) => sealCredential(platformScope, value);
export const platformOpenAIKey = (row: Parameters<typeof openCredential>[1], fallback?: string) =>
  openCredential(platformScope, row, fallback);

export function platformOpenAIKeyStatus(row: Parameters<typeof platformOpenAIKey>[0], fallback?: string) {
  if (!row) return fallback ? "Deployment key configured" : "No key configured";
  if (!row.encrypted_key) return "Revoked";
  return platformOpenAIKey(row) ? "Encrypted key stored and readable" : "Stored key cannot be decrypted";
}
