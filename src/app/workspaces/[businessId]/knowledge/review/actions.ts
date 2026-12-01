"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { asAssistantManager } from "../../assistant/store";

export async function reviewLearningSignal(businessId: string, signalId: string, current: string, reviewedAt: string | null, page: number, form: FormData) {
  z.uuid().parse(signalId);
  const state = z.enum(["pending", "confirmed", "dismissed"]);
  const expected = state.parse(current);
  const next = state.parse(form.get("review"));
  if ((expected === "pending") === (next === "pending")) return;
  const saved = await asAssistantManager(businessId, async ({ tx, membershipId }) => {
    const changed = await tx.execute(sql`update assistant_learning_signals
      set review=${next},reviewed_by=${membershipId},reviewed_at=clock_timestamp()
      where id=${signalId} and business_id=${businessId} and review=${expected}
        and reviewed_at is not distinct from ${reviewedAt}::timestamptz returning id`);
    if (changed.length) await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${businessId},${membershipId},${"assistant.learning_signal." + next},${signalId})`);
    return changed.length > 0;
  });
  const path = `/workspaces/${businessId}/knowledge/review`;
  revalidatePath(path);
  const query = new URLSearchParams({ status: expected, page: String(page) });
  if (!saved) query.set("result", "stale");
  redirect(path + "?" + query);
}
