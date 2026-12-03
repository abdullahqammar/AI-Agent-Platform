import type { createConnection } from "./connection.ts";
import { platformOpenAIKey, sealPlatformOpenAIKey } from "../lib/assistant/credential-vault.ts";

export async function readPlatformOpenAIKey(client: ReturnType<typeof createConnection>) {
  const [credential] = await client.begin("read only", async tx => {
    await tx`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    return tx<{ encrypted_key: string | null; key_version: string | null }[]>`
      select encrypted_key,key_version from platform_ai_credentials where provider='openai'`;
  });
  return platformOpenAIKey(credential, process.env.AGENTFLOW_OPENAI_KEY);
}

export async function setPlatformOpenAIKey(
  client: ReturnType<typeof createConnection>,
  actor: string,
  value: string | null,
  expectedRevision?: string | null,
) {
  return client.begin(async tx => {
    await tx`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${actor} for share`;
    if (!admin) return "denied";
    await tx`select pg_advisory_xact_lock(hashtextextended('platform-ai-credential:openai', 0))`;
    if (expectedRevision !== undefined) {
      const [current] = await tx<{ revision: string }[]>`
        select extract(epoch from updated_at)::text as revision
        from platform_ai_credentials where provider='openai' for update`;
      if ((current?.revision ?? null) !== expectedRevision) return "stale";
    }
    let envelope: ReturnType<typeof sealPlatformOpenAIKey> | undefined;
    if (value !== null) {
      try { envelope = sealPlatformOpenAIKey(value); }
      catch { return "unavailable"; }
    }
    const [changed] = await tx`insert into platform_ai_credentials(provider,encrypted_key,key_version)
      values('openai',${envelope?.encrypted ?? null},${envelope?.version ?? null})
      on conflict(provider) do update set encrypted_key=excluded.encrypted_key,key_version=excluded.key_version,
        updated_at=clock_timestamp()
      where platform_ai_credentials.encrypted_key is distinct from excluded.encrypted_key
      returning provider`;
    if (changed) {
      await tx`insert into platform_ai_credential_events(actor_subject,provider,operation)
        values(${actor},'openai',${envelope ? "rotate" : "revoke"})`;
    }
    return envelope ? "saved" : "revoked";
  }).catch((error: unknown) => {
    if (error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return "busy" as const;
    throw error;
  });
}
