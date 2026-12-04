"use server";

import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { configuredWhatsAppConversationRoute } from "@/lib/whatsapp/delivery";
import { asAssistantManager } from "../assistant/store";

export async function respond(business: string, agent: string, thread: string, assignment: string, requestId: string, form: FormData) {
  [agent, thread, assignment, requestId].forEach(id => z.uuid().parse(id));
  const action = z.enum(["reply", "resolve", "cancel"]).parse(form.get("action"));
  const body = action === "reply" ? z.string().trim().min(1).max(3000).safeParse(form.get("body")) : undefined;
  const message = action === "cancel" ? z.uuid().safeParse(form.get("message")) : undefined;
  const path = `/workspaces/${business}/assistant?agent=${agent}&thread=${thread}`;
  if (body && !body.success) redirect(path + "&staffNotice=empty");
  if (message && !message.success) redirect(path + "&staffNotice=not-queued");

  const accepted = await asAssistantManager(business, async ({ tx, membershipId, staffName }) => {
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const [service] = await tx.execute(sql`select whatsapp_suspended from businesses where id=${business} for share`);
    const [held] = await tx.execute<{ channel_id: string; provider: string; external_account_id: string }>(sql`select c.channel_id,ch.provider,ch.external_account_id from conversations c
      join conversation_assignments a on a.business_id=c.business_id and a.conversation_id=c.id
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where c.business_id=${business} and c.agent_id=${agent} and c.id=${thread}
      and ch.provider in ('in-app','whatsapp') and c.needs_human and c.closed_at is null
      and a.id=${assignment} and a.membership_id=${membershipId} and a.ended_at is null
      for update of c,a`);
    if (!held) return false;
    if (action === "cancel") {
      if (held.provider !== "whatsapp") return false;
      const [cancelled] = await tx.execute(sql`update whatsapp_outbox o
        set state='blocked',preference_id=null,preference_expires_at=null
        from messages m where o.business_id=${business} and o.message_id=${message?.data ?? null}
          and o.state='queued' and m.business_id=o.business_id and m.id=o.message_id
          and m.conversation_id=${thread} and m.channel_id=${held.channel_id}
          and m.direction='outbound' and m.staff_membership_id is not null returning o.message_id`);
      if (!cancelled) return "not-queued";
      await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
        values(${business},${membershipId},'assistant.handoff.cancel',${message?.data ?? null})`);
      return "cancelled";
    }
    if (held.provider === "whatsapp" && action === "resolve") {
      const [pending] = await tx.execute(sql`select 1 from whatsapp_outbox o join messages m
        on m.business_id=o.business_id and m.id=o.message_id
        where o.business_id=${business} and m.conversation_id=${thread}
          and o.state in ('queued','uncertain') limit 1`);
      if (pending) return "pending" as const;
    }
    if (held.provider === "whatsapp" && action === "reply") {
      if (service?.whatsapp_suspended !== false) return "suspended" as const;
      if (!configuredWhatsAppConversationRoute(business, agent, held.external_account_id)) return "route" as const;
      const [eligible] = await tx.execute(sql`select 1 from messages
        where business_id=${business} and conversation_id=${thread} and direction='inbound'
          and occurred_at between now()-interval '24 hours' and now() limit 1`);
      if (!eligible) return "window" as const;
      const [uncertain] = await tx.execute(sql`select 1 from whatsapp_outbox o join messages m
        on m.business_id=o.business_id and m.id=o.message_id
        where o.business_id=${business} and m.conversation_id=${thread}
          and o.state='uncertain' limit 1`);
      if (uncertain) return "uncertain" as const;
    }
    if (action === "reply") {
      const [saved] = await tx.execute(sql`insert into messages
        (id,business_id,conversation_id,channel_id,direction,body,staff_membership_id,occurred_at)
        values(${requestId},${business},${thread},${String(held.channel_id)},'outbound',${body?.data},${membershipId},clock_timestamp())
        on conflict (id) do nothing returning id`);
      if (!saved) return true;
      if (held.provider === "whatsapp") {
        await tx.execute(sql`insert into whatsapp_outbox(business_id,message_id) values(${business},${requestId})`);
      }
      await tx.execute(sql`update business_memberships set display_name=${staffName}
        where business_id=${business} and id=${membershipId} and display_name is null`);
    } else {
      await tx.execute(sql`update conversation_assignments set ended_at=clock_timestamp() where id=${assignment}`);
      await tx.execute(sql`update conversations set closed_at=clock_timestamp(), needs_human=false where id=${thread}`);
    }
    await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${business},${membershipId},${"assistant.handoff." + action},${thread})`);
    return true;
  }).catch((error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined;
    const timeout = z.object({ code: z.enum(["55P03", "57014"]) });
    if (timeout.safeParse(error).success || timeout.safeParse(cause).success) return "busy" as const;
    const serialization = z.object({ code: z.enum(["40001", "40P01"]) });
    if (serialization.safeParse(error).success || serialization.safeParse(cause).success) return false;
    throw error;
  });
  const notice = accepted === true ? "" : `&staffNotice=${accepted || "changed"}`;
  redirect(path + notice);
}
