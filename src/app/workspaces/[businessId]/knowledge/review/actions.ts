"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { asAssistantManager } from "../../assistant/store";

export async function reviewLearningSignal(businessId: string, signalId: string, current: string, reviewedAt: string | null, page: number, singleGap: boolean, assistantId: string | undefined, form: FormData) {
  if (!z.uuid().safeParse(signalId).success) notFound();
  const state = z.enum(["pending", "confirmed", "dismissed"]);
  const expected = state.parse(current);
  const result = await asAssistantManager(businessId, async ({ tx, membershipId }) => {
    const requested = state.safeParse(form.get("review"));
    if (!requested.success || (expected === "pending") === (requested.data === "pending")) return "invalid";
    const next = requested.data;
    const changed = await tx.execute(sql`update assistant_learning_signals
      set review=${next},reviewed_by=${membershipId},reviewed_at=clock_timestamp()
      where id=${signalId} and business_id=${businessId} and review=${expected}
        and reviewed_at is not distinct from ${reviewedAt}::timestamptz returning id`);
    if (changed.length) await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${businessId},${membershipId},${"assistant.learning_signal." + next},${signalId})`);
    return changed.length ? "saved" : "stale";
  });
  const path = `/workspaces/${businessId}/knowledge/review`;
  if (result === "saved") revalidatePath(path);
  const query = new URLSearchParams(singleGap ? { gap: signalId } : { status: expected, page: String(page) });
  if (!singleGap && assistantId) query.set("assistant", assistantId);
  if (result !== "saved") query.set("result", result);
  redirect(path + "?" + query);
}
