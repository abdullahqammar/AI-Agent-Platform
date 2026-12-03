"use server";

import { sql } from "drizzle-orm";
import { redirect, notFound } from "next/navigation";
import { z } from "zod";
import { preferenceRetentionDays, preferredLanguages } from "@/lib/whatsapp/preferences";
import { asAssistantManager } from "../assistant/store";

export async function reviewWhatsAppPreference(
  businessId: string,
  agentId: string,
  threadId: string,
  expected: { id: string; expires_at: string; language: string } | null,
  form: FormData,
) {
  z.uuid().parse(agentId);
  z.uuid().parse(threadId);
  const duration = preferenceRetentionDays();
  const path = `/workspaces/${businessId}/assistant?agent=${agentId}&thread=${threadId}`;
  const updated = await asAssistantManager(businessId, async ({ tx, membershipId }) => {
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const [scope] = await tx.execute<{ customer_id: string; channel_id: string }>(sql`
      select c.customer_id,c.channel_id from conversations c
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where c.business_id=${businessId} and c.id=${threadId} and c.agent_id=${agentId}
        and ch.provider='whatsapp' and not c.test_mode`);
    if (!scope) return "missing";
    const action = z.enum(["save", "remove"]).safeParse(form.get("action")).data;
    const submittedLanguage = form.get("language");
    if (!action || (action === "save" && (typeof submittedLanguage !== "string" || !submittedLanguage))) return "invalid";
    const language = action === "save" && typeof submittedLanguage === "string" ? submittedLanguage : null;
    if (language !== null && (!duration || !preferredLanguages().has(language))) return "disabled";
    const match = sql`business_id=${businessId} and customer_id=${scope.customer_id}
      and channel_id=${scope.channel_id} and agent_id=${agentId}
      and id=${expected?.id ?? null} and expires_at=${expected?.expires_at ?? null}::timestamptz
      and language=${expected?.language ?? null}`;
    let rows;
    if (language === null) {
      rows = await tx.execute(sql`delete from whatsapp_customer_preferences where ${match} returning id`);
    } else if (expected) {
      rows = await tx.execute(sql`update whatsapp_customer_preferences
        set language=${language},reviewed_by=${membershipId},expires_at=clock_timestamp()+${duration} * interval '1 day'
        where ${match} returning id`);
    } else {
      rows = await tx.execute(sql`insert into whatsapp_customer_preferences
        (business_id,customer_id,channel_id,agent_id,language,reviewed_by,expires_at)
        values(${businessId},${scope.customer_id},${scope.channel_id},${agentId},${language},${membershipId},clock_timestamp()+${duration} * interval '1 day')
        on conflict(business_id,customer_id,channel_id,agent_id) do nothing returning id`);
    }
    if (rows.length === 0) return "stale";
    await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${businessId},${membershipId},${"whatsapp.preference." + action},${threadId})`);
    return action;
  }).catch((error: unknown) => {
    const retryable = z.object({ code: z.enum(["40001", "40P01", "55P03", "57014"]) });
    const cause = error instanceof Error ? error.cause : undefined;
    if (retryable.safeParse(cause).success || retryable.safeParse(error).success) return "busy";
    throw error;
  });
  if (updated === "missing") notFound();
  redirect(path + "&preference=" + updated);
}
