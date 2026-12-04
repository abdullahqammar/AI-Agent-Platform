"use server";

import { sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { whatsappConversationAutomationEnabled } from "@/lib/whatsapp/automation";
import { asAssistantManager } from "../assistant/store";

export async function changeWhatsAppMode(business: string, agent: string, thread: string, assignment: string | null, epoch: number, form: FormData) {
  z.uuid().parse(agent);
  z.uuid().parse(thread);
  z.number().int().nonnegative().parse(epoch);
  const mode = z.enum(["takeover", "resume"]).parse(form.get("mode"));
  if (mode === "resume") z.uuid().parse(assignment);
  const result = await asAssistantManager(business, async ({ tx, membershipId }) => {
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    if (mode === "resume") {
      // Keep the service lock ahead of the conversation lock, as in worker dispatch.
      const [service] = await tx.execute<{ whatsapp_suspended: boolean }>(sql`
        select whatsapp_suspended from businesses where id=${business} for share`);
      if (!service || service.whatsapp_suspended) return "suspended";
    }
    const [current] = await tx.execute<{ needs_human: boolean; external_account_id: string; automation_epoch: number }>(sql`select c.needs_human,ch.external_account_id,c.automation_epoch
      from conversations c join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where c.business_id=${business} and c.id=${thread} and c.agent_id=${agent}
        and c.closed_at is null and ch.provider='whatsapp' for update of c`);
    if (!current || current.automation_epoch !== epoch || (mode === "resume" && !current.needs_human)) return "changed";
    if (mode === "resume") {
      if (!whatsappConversationAutomationEnabled(business, agent, current.external_account_id)) return "disabled";
      const [eligible] = await tx.execute<{ current_version: boolean | null }>(sql`
        select (employee.active and employee.published_version=c.agent_version) as current_version
        from conversation_assignments a
        join conversations c on c.business_id=a.business_id and c.id=a.conversation_id
        join agents employee on employee.business_id=c.business_id and employee.id=c.agent_id
        where a.business_id=${business} and a.conversation_id=${thread}
          and a.id=${assignment} and a.membership_id=${membershipId} and a.ended_at is null`);
      if (!eligible) return "changed";
      if (!eligible.current_version) return "assistant-version";
      const [pending] = await tx.execute(sql`select 1 from whatsapp_outbox o join messages m
        on m.business_id=o.business_id and m.id=o.message_id
        where o.business_id=${business} and m.conversation_id=${thread}
          and o.state in ('queued','uncertain') limit 1`);
      const [generating] = await tx.execute(sql`select 1 from whatsapp_ai_attempts a join messages m
        on m.business_id=a.business_id and m.id=a.source_message_id
        where a.business_id=${business} and m.conversation_id=${thread} and a.state='running' limit 1`);
      if (pending || generating) return "pending";
      await tx.execute(sql`update conversation_assignments set ended_at=clock_timestamp()
        where business_id=${business} and conversation_id=${thread} and ended_at is null`);
      await tx.execute(sql`update conversations set needs_human=false,automation_epoch=automation_epoch+1 where id=${thread}`);
    } else {
      if (current.needs_human) return "changed";
      await tx.execute(sql`update conversations set needs_human=true,automation_epoch=automation_epoch+1 where id=${thread}`);
      await tx.execute(sql`update whatsapp_outbox o set state='blocked',preference_id=null,preference_expires_at=null from messages m
        where m.business_id=o.business_id and m.id=o.message_id and m.conversation_id=${thread}
          and o.business_id=${business} and o.source_message_id is not null and o.state='queued'`);
      await tx.execute(sql`insert into conversation_assignments(business_id,conversation_id,membership_id)
        values(${business},${thread},${membershipId})
        on conflict (business_id,conversation_id) where ended_at is null do nothing`);
    }
    await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${business},${membershipId},${"whatsapp.automation." + mode},${thread})`);
    return mode;
  }).catch((error: unknown) => {
    const timeout = z.object({ code: z.enum(["55P03", "57014"]) });
    const cause = error instanceof Error ? error.cause : undefined;
    if (timeout.safeParse(error).success || timeout.safeParse(cause).success) return "busy";
    const retryable = z.object({ code: z.enum(["40001", "40P01"]) });
    if (retryable.safeParse(error).success || retryable.safeParse(cause).success) return "changed";
    throw error;
  });
  redirect(`/workspaces/${business}/assistant?agent=${agent}&thread=${thread}&automation=${result}`);
}
