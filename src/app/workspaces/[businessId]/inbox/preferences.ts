"use server";

import { sql } from "drizzle-orm";
import { redirect, notFound } from "next/navigation";
import { z } from "zod";
import { preferredLanguage } from "@/lib/whatsapp/preferences";
import { asAssistantManager } from "../assistant/store";

export async function reviewWhatsAppPreference(businessId: string, agentId: string, threadId: string, form: FormData) {
  z.uuid().parse(agentId);
  z.uuid().parse(threadId);
  const action = z.enum(["save", "remove"]).parse(form.get("action"));
  const language = action === "save" ? preferredLanguage.parse(form.get("language")) : null;
  const updated = await asAssistantManager(businessId, async ({ tx, membershipId }) => {
    const [scope] = await tx.execute<{ customer_id: string; channel_id: string }>(sql`
      select c.customer_id,c.channel_id from conversations c
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where c.business_id=${businessId} and c.id=${threadId} and c.agent_id=${agentId}
        and ch.provider='whatsapp' and not c.test_mode`);
    if (!scope) return false;
    const rows = language ? await tx.execute(sql`
      insert into whatsapp_customer_preferences(business_id,customer_id,channel_id,agent_id,language,reviewed_by,expires_at)
      values(${businessId},${scope.customer_id},${scope.channel_id},${agentId},${language},${membershipId},now()+interval '30 days')
      on conflict(business_id,customer_id,channel_id,agent_id) do update
        set language=excluded.language,reviewed_by=excluded.reviewed_by,expires_at=excluded.expires_at
      returning id`) : await tx.execute(sql`
      delete from whatsapp_customer_preferences where business_id=${businessId}
        and customer_id=${scope.customer_id} and channel_id=${scope.channel_id} and agent_id=${agentId}
      returning id`);
    if (rows.length) await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${businessId},${membershipId},${"whatsapp.preference." + action},${threadId})`);
    return true;
  });
  if (!updated) notFound();
  redirect(`/workspaces/${businessId}/assistant?agent=${agentId}&thread=${threadId}&preference=${action}`);
}
