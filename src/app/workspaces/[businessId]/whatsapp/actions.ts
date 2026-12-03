"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { sealCredential } from "@/lib/assistant/credential-vault";
import { configuredRoutes } from "@/lib/whatsapp/delivery";
import { whatsappCredentialRef, whatsappCredentialRevision, whatsappToken } from "@/lib/whatsapp/credentials";
import { withWorkspaceRoles } from "../assistant/store";

const metaId = z.string().trim().regex(/^[0-9]{5,32}$/);

function handleWriteTimeout(error: unknown) {
  // Drizzle wraps errors from the underlying PostgreSQL statement.
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error && "code" in cause &&
      (cause.code === "55P03" || cause.code === "57014")) return "busy" as const;
  throw error;
}

export async function saveWhatsAppSetup(businessId: string, expected: { accountId: string; phoneNumberId: string } | null, form: FormData) {
  const path = `/workspaces/${businessId}/whatsapp`;
  const result = await withWorkspaceRoles(businessId, ["Owner"], async ({ tx, membershipId }) => {
    const details = z.object({ accountId: metaId, phoneNumberId: metaId }).safeParse({
      accountId: form.get("accountId"),
      phoneNumberId: form.get("phoneNumberId"),
    });
    if (!details.success) return "invalid";
    await tx.execute(sql`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`);
    const draft = JSON.stringify(details.data);
    const updated = await tx.execute(sql`update businesses set whatsapp_setup=${draft}::jsonb
      where id=${businessId} and whatsapp_setup is not distinct from ${expected && JSON.stringify(expected)}::jsonb
        and whatsapp_setup is distinct from ${draft}::jsonb returning id`);
    if (!updated.length) {
      const [current] = await tx.execute<{ saved: boolean }>(sql`
        select whatsapp_setup=${draft}::jsonb as saved from businesses where id=${businessId}`);
      return current?.saved ? "saved" : "stale";
    }
    await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
        values(${businessId},${membershipId},'whatsapp.setup.saved',${businessId})`);
    return "saved";
  }).catch(handleWriteTimeout);
  revalidatePath(path);
  redirect(`${path}?setup=${result}`);
}

export async function saveWhatsAppCredential(businessId: string, channelId: string, expectedRevision: string, form: FormData) {
  const path = `/workspaces/${businessId}/whatsapp`;
  if (!z.uuid().safeParse(channelId).success) notFound();
  const result = await withWorkspaceRoles(businessId, ["Owner"], async ({ tx, membershipId }) => {
    const parsedAction = z.enum(["rotate", "revoke"]).safeParse(form.get("action"));
    if (!parsedAction.success) return "invalid";
    const action = parsedAction.data;
    await tx.execute(sql`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`);
    const [channel] = await tx.execute<{ external_account_id: string; credential_ref: string | null }>(sql`
      select external_account_id,credential_ref from channel_connections where business_id=${businessId}
        and id=${channelId} and provider='whatsapp' for update`);
    if (!channel) return "channel";
    const [stored] = await tx.execute<{ encrypted_key: string | null; key_version: string | null }>(sql`
      select encrypted_key,key_version from whatsapp_channel_credentials
      where business_id=${businessId} and channel_id=${channelId}`);
    if (whatsappCredentialRevision(channel.credential_ref, stored) !== expectedRevision) return "stale";
    const ref = whatsappCredentialRef(businessId, channelId);
    let envelope: ReturnType<typeof sealCredential> | undefined;
    if (action === "rotate") {
      if (!configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).some(route =>
        route.businessId === businessId && route.phoneNumberId === channel.external_account_id)) return "channel";
      const token = z.string().trim().pipe(whatsappToken).safeParse(form.get("token"));
      if (!token.success) return "invalid";
      try { envelope = sealCredential(ref, token.data); }
      catch { return "unavailable"; }
    } else if (form.get("confirm") !== "on") return "invalid";
    await tx.execute(sql`update channel_connections set credential_ref=${ref} where id=${channelId} and business_id=${businessId}`);
    const changed = await tx.execute(sql`insert into whatsapp_channel_credentials(business_id,channel_id,encrypted_key,key_version)
      values(${businessId},${channelId},${envelope?.encrypted ?? null},${envelope?.version ?? null})
      on conflict(channel_id) do update set encrypted_key=excluded.encrypted_key,key_version=excluded.key_version
      where whatsapp_channel_credentials.encrypted_key is distinct from excluded.encrypted_key returning channel_id`);
    if (action === "revoke") {
      await tx.execute(sql`update whatsapp_outbox o set state='blocked',preference_id=null,preference_expires_at=null from messages m
        where m.business_id=o.business_id and m.id=o.message_id and m.channel_id=${channelId}
          and o.business_id=${businessId} and o.state='queued'`);
    }
    if (changed.length) {
      await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
        values(${businessId},${membershipId},${"whatsapp.credential." + action},${channelId})`);
    }
    return action === "rotate" ? "saved" : "revoked";
  }).catch(handleWriteTimeout);
  revalidatePath(path);
  redirect(`${path}?credential=${result}`);
}
