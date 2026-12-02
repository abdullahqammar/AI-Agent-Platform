"use server";

import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { asAssistantManager } from "../assistant/store";

export async function assign(business: string, thread: string, cursor: string | undefined, view: "all" | "unassigned" | "mine", form: FormData) {
  if (!z.uuid().safeParse(thread).success) notFound();
  const result = await asAssistantManager(business, async ({ tx, membershipId }) => {
    const requested = z.enum(["claim", "release"]).safeParse(form.get("action"));
    const assignment = z.uuid().safeParse(form.get("assignment"));
    if (!requested.success || (requested.data === "release" && !assignment.success)) return "invalid";
    const action = requested.data;
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const [conversation] = await tx.execute(sql`select id from conversations
      where business_id=${business} and id=${thread} and needs_human
      and closed_at is null and agent_version is not null for update`);
    if (!conversation) return "changed";
    const [changed] = action === "claim"
      ? await tx.execute(sql`insert into conversation_assignments(business_id,conversation_id,membership_id)
          values(${business},${thread},${membershipId})
          on conflict (business_id,conversation_id) where ended_at is null do nothing returning id`)
      : await tx.execute(sql`update conversation_assignments set ended_at=clock_timestamp()
          where business_id=${business} and conversation_id=${thread} and id=${assignment.data} and ended_at is null
          and (membership_id=${membershipId} or exists (
            select 1 from business_memberships m join roles r on m.business_id=r.business_id and m.role_id=r.id
            where m.business_id=${business} and m.id=${membershipId} and m.active and r.name='Owner'
          )) returning id`);
    if (!changed) return "changed";
    await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${business},${membershipId},${"assistant.handoff." + action},${thread})`);
    return "saved";
  }).catch((error: unknown) => {
    // A simultaneous assignment can invalidate the repeatable-read snapshot.
    // Refresh the queue so the operator sees the winning assignment.
    const cause = error instanceof Error ? error.cause : undefined;
    const code = z.object({ code: z.enum(["40001", "40P01", "55P03", "57014"]) });
    const parsed = code.safeParse(cause).data ?? code.safeParse(error).data;
    if (!parsed) throw error;
    return parsed.code === "55P03" || parsed.code === "57014" ? "busy" : "changed";
  });
  const path = `/workspaces/${business}/inbox`;
  revalidatePath(path);
  const query = new URLSearchParams();
  if (view !== "all") query.set("view", view);
  if (cursor) query.set("after", cursor);
  if (result !== "saved") query.set("assignment", result);
  redirect(query.size ? path + "?" + query : path);
}
