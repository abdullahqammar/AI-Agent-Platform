"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { asAssistantManager } from "../assistant/store";

export async function saveFact(business: string, key: string, previous: number, form: FormData) {
  const path = `/workspaces/${business}/knowledge`;
  const action = z.enum(["save", "createFaq", "retire", "restore"]).safeParse(form.get("action") ?? "save").data;
  if (!action) redirect(path + "?notice=invalid");
  const gapInput = form.get("gap");
  const fields = z.object({
    title: z.string().trim().min(1).max(2000),
    body: z.string().trim().min(1).max(6000),
  }).safeParse(Object.fromEntries(form));
  if (action !== "retire" && !fields.success) redirect(path + "?notice=invalid");

  const saved = await asAssistantManager(business, async ({ tx, membershipId }) => {
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const libraryKey = z.uuid().parse(key);
    const [latest] = await tx.execute(sql`select d.revision,d.title,d.body,d.source_ref,root.retired_through from knowledge_documents d
      join knowledge_documents root on root.business_id=d.business_id and root.library_key=d.library_key and root.revision=1
      where d.business_id=${business} and d.library_key=${libraryKey} order by d.revision desc limit 1`);
    if ((latest?.revision ?? 0) !== previous) return false;
    if (!latest && action !== "save" && action !== "createFaq") return false;
    if (latest && action === "createFaq") return false;
    let sourceRef = latest?.source_ref ?? (action === "createFaq" ? "workspace-faq" : "workspace-text");
    if (action === "createFaq" && gapInput !== null) {
      const gap = z.uuid().safeParse(gapInput);
      if (!gap.success) return "gapUnavailable";
      const [confirmed] = await tx.execute(sql`select id from assistant_learning_signals
        where business_id=${business} and id=${gap.data} and review='confirmed' for share`);
      if (!confirmed) return "gapUnavailable";
      sourceRef = `workspace-faq:gap:${gap.data}`;
    }
    const retired = latest && Number(latest.revision) <= Number(latest.retired_through);
    if (action === "restore" ? !retired : retired) return false;
    const title = action === "retire" ? String(latest.title) : fields.data!.title;
    const body = action === "retire" ? String(latest.body) : fields.data!.body;
    const [row] = await tx.execute(sql`insert into knowledge_documents
      (business_id,library_key,revision,title,body,source_ref,status,processed_at)
      values(${business},${libraryKey},${previous + 1},${title},${body},${String(sourceRef)},'ready',now())
      on conflict on constraint workspace_fact_revision do nothing returning id`);
    if (!row) return false;
    if (action === "retire") {
      await tx.execute(sql`update knowledge_documents set retired_through=${previous + 1}
        where business_id=${business} and library_key=${libraryKey} and revision=1`);
    }
    const event = { createFaq: "knowledge.faq.created", save: "knowledge.revision.saved", retire: "knowledge.fact.retired", restore: "knowledge.fact.restored" }[action];
    await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${business},${membershipId},${event},${String(row.id)})`);
    return true;
  }).catch((error: unknown) => {
    const reason = z.object({ code: z.enum(["40001", "40P01", "55P03", "57014"]) });
    const cause = error instanceof Error ? error.cause : undefined;
    const code = reason.safeParse(cause).data?.code ?? reason.safeParse(error).data?.code;
    if (code === "40001") return false;
    if (code) return "busy";
    throw error;
  });
  if (saved === "busy") {
    const query = new URLSearchParams({ notice: "busy" });
    if (action === "createFaq") {
      query.set("compose", "faq");
      const gap = z.uuid().safeParse(gapInput);
      if (gap.success) query.set("gap", gap.data);
    }
    redirect(path + "?" + query);
  }
  if (saved === "gapUnavailable") redirect(path + "?notice=gapUnavailable");
  if (saved) {
    revalidatePath(path);
    revalidatePath(`/workspaces/${business}/assistant`);
  }
  const notice = { createFaq: "faqSaved", save: "saved", retire: "retired", restore: "restored" }[action];
  redirect(path + "?notice=" + (saved ? notice : "changed"));
}
