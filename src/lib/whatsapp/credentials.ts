import { createHash } from "node:crypto";
import { z } from "zod";
import type { createConnection } from "../../db/connection.ts";
import { openCredential } from "../assistant/credential-vault.ts";

export const whatsappToken = z.string().regex(/^[!-~]{12,2048}$/);

export const whatsappCredentialRef = (businessId: string, channelId: string) =>
  `agentflow/channels/${businessId}/${channelId}`;

export function whatsappCredentialRevision(
  ref: string | null,
  stored: { encrypted_key: string | null; key_version: string | null } | undefined,
) {
  return createHash("sha256").update(JSON.stringify([ref, stored?.encrypted_key, stored?.key_version, Boolean(stored)])).digest("hex");
}

export async function resolveWhatsAppCredential(client: ReturnType<typeof createConnection>, ref: string): Promise<string | undefined> {
  const [prefix, type, businessId, channelId, extra] = ref.split("/");
  if (prefix !== "agentflow" || type !== "channels" || extra !== undefined ||
      !z.uuid().safeParse(businessId).success || !z.uuid().safeParse(channelId).success) return;
  return client.begin("read only", async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [row] = await tx<{ stored: boolean; encrypted_key: string | null; key_version: string | null }[]>`
      select secret.channel_id is not null as stored,secret.encrypted_key,secret.key_version
      from channel_connections ch left join whatsapp_channel_credentials secret
        on secret.business_id=ch.business_id and secret.channel_id=ch.id
      where ch.business_id=${businessId} and ch.id=${channelId} and ch.provider='whatsapp' and ch.credential_ref=${ref}`;
    if (!row) return;
    if (row.stored) return whatsappToken.safeParse(openCredential(ref, row)).data;
    const bindings = z.record(z.string(), z.string().regex(/^AGENTFLOW_WHATSAPP_TOKEN_[A-Z0-9_]+$/))
      .parse(JSON.parse(process.env.AGENTFLOW_WHATSAPP_TOKEN_BINDINGS ?? "{}"));
    return Object.hasOwn(bindings, ref) ? whatsappToken.safeParse(process.env[bindings[ref]]).data : undefined;
  });
}
