import { sql } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { TenantAccessDenied } from "@/db";
import { asAssistantManager } from "../../assistant/store";
import { reviewLearningSignal } from "./actions";

type Props = PageProps<"/workspaces/[businessId]/knowledge/review">;

const pageSize = 40;
const states = { pending: "Needs review", confirmed: "Confirmed", dismissed: "Dismissed" } as const;

async function readReview(businessId: string, selection: {
  assistantId?: string; findGap: boolean; gapId?: string; page: number; status: keyof typeof states;
}) {
  const { assistantId, findGap, gapId, page, status } = selection;
  let authorized = false;
  return asAssistantManager(businessId, async ({ tx }) => {
    authorized = true;
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const rows = await tx.execute<{
      id: string; thread: string; agent_id: string; assistant: string; excerpt: string | null; review: string;
      reviewed_at: string | null; reviewer: string | null; faq_key: string | null;
    }>(sql`
    with review_page as materialized (
      select s.id,s.business_id,s.created_at,c.id as thread,a.id as agent_id,a.name as assistant,
        left(m.body,240) as excerpt,s.review,
        to_char(s.reviewed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as reviewed_at,
        r.display_name as reviewer
      from assistant_learning_signals s
      join messages m on m.business_id=s.business_id and m.id=s.source_message_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join agents a on a.business_id=c.business_id and a.id=c.agent_id
      left join business_memberships r on r.business_id=s.business_id and r.id=s.reviewed_by
      where s.business_id=${businessId}
        ${assistantId ? sql`and a.id=${assistantId}` : sql``}
        and ${gapId ? sql`s.id=${gapId}` : findGap ? sql`false` : sql`s.review=${status}`}
      order by s.created_at desc,s.id desc limit ${pageSize + 1} offset ${(page - 1) * pageSize}
    ), linked_faqs as (
      select distinct on (s.id) s.id,root.library_key
      from review_page s join knowledge_documents root
        on root.business_id=s.business_id and root.source_ref='workspace-faq:gap:' || s.id::text
      where root.business_id=${businessId} and root.revision=1 and exists (
        select 1 from knowledge_documents revision
        where revision.business_id=root.business_id and revision.library_key=root.library_key
          and revision.revision>root.retired_through
      )
      order by s.id,root.created_at desc,root.id desc
    )
    select s.*,faq.library_key as faq_key from review_page s
    left join linked_faqs faq on faq.id=s.id
    order by s.created_at desc,s.id desc`);
    const assistants = findGap ? [] : await tx.execute<{ id: string; name: string }>(sql`
      select id,name from agents where business_id=${businessId} order by name,id`);
    return { rows, assistants };
  }).catch((error: unknown) => {
    if (error instanceof TenantAccessDenied) notFound();
    const cause = error instanceof Error ? error.cause : undefined;
    if (authorized && cause instanceof Error && "code" in cause &&
        (cause.code === "55P03" || cause.code === "57014")) return undefined;
    throw error;
  });
}

async function Review({ params, searchParams }: Props) {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const findGap = query.gap !== undefined;
  const gap = z.uuid().safeParse(query.gap);
  const assistant = typeof query.assistant === "string" && query.assistant.length > 0
    ? z.uuid().safeParse(query.assistant) : undefined;
  if (!findGap && assistant && !assistant.success) notFound();
  const assistantId = !findGap ? assistant?.data : undefined;
  const status = query.status === "confirmed" || query.status === "dismissed" ? query.status : "pending";
  const page = !findGap && typeof query.page === "string" && /^[1-9][0-9]{0,7}$/.test(query.page) ? Number(query.page) : 1;
  const pageLink = (target: number, filter = status) => {
    const params = new URLSearchParams({ status: filter, page: String(target) });
    if (assistantId) params.set("assistant", assistantId);
    return "?" + params;
  };
  const data = await readReview(businessId, { assistantId, findGap, gapId: gap.data, page, status });
  if (!data) return <main className="assistant-studio">
    <Link href={`/workspaces/${businessId}/knowledge`}>Business Connect</Link>
    <h1>Knowledge review</h1>
    <p role="alert">The knowledge review queue could not be loaded. Reload this page to try again.</p>
  </main>;
  const { rows, assistants } = data;
  const base = `/workspaces/${businessId}`;
  return <main className="assistant-studio">
    <Link href={base + "/knowledge"}>Business Connect</Link>
    <h1>Knowledge review</h1>
    <p>Review questions flagged when an assistant requested staff help. Confirming a gap leaves your published knowledge unchanged.</p>
    {query.result === "invalid" && <p role="alert">Choose an available review action and try again.</p>}
    {query.result === "busy" && <p role="alert">The review change timed out. Check the item and try again.</p>}
    {query.result === "stale" && <p role="alert">This item changed after you opened it. Review the current item before submitting again.</p>}
    {findGap && <p><Link href={base + "/knowledge/review"}>Show all review items</Link></p>}
    {!findGap && assistants.length > 1 && <form action={base + "/knowledge/review"} method="get">
      <input name="status" type="hidden" value={status} />
      <label htmlFor="review-assistant">Assistant</label>
      <select id="review-assistant" name="assistant" defaultValue={assistantId ?? ""}>
        <option value="">All assistants</option>
        {assistants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <button type="submit">Filter review items</button>
    </form>}
    {!findGap && <nav aria-label="Review status">
      {(Object.keys(states) as (keyof typeof states)[]).map(filter => <p key={filter}>
        <Link href={pageLink(1, filter)} aria-current={filter === status ? "page" : undefined}>{states[filter]}</Link>
      </p>)}
    </nav>}
    {rows.length === 0 && <p>{findGap ? "This knowledge gap is unavailable." : "No review items on this page."}</p>}
    {rows.slice(0, pageSize).map(row => <section key={row.id} aria-label={`Review item for ${row.assistant}`}>
      <h2>{row.assistant}</h2>
      <p>{row.review === "pending" ? "Needs review" : row.review === "confirmed" ? "Gap confirmed" : "Dismissed"}</p>
      {row.reviewed_at && <p>
        Last review by {row.reviewer ?? "a workspace team member"} ·{" "}
        <time dateTime={row.reviewed_at}>{row.reviewed_at.slice(0, 19).replace("T", " ")} UTC</time>
      </p>}
      {row.excerpt && <blockquote className="learning-excerpt">{row.excerpt}</blockquote>}
      <Link href={`${base}/assistant?agent=${row.agent_id}&thread=${row.thread}`}>Open source conversation</Link>
      {row.faq_key && <p><Link href={`${base}/knowledge#source-${row.faq_key}`}>Open linked FAQ</Link></p>}
      {row.review === "confirmed" && <p>
        <Link href={`${base}/knowledge?compose=faq&gap=${row.id}#add-faq`}>Write an FAQ for this gap</Link>
      </p>}
      <form action={reviewLearningSignal.bind(null, businessId, row.id, row.review, row.reviewed_at, page, findGap, assistantId)}>
        {row.review === "pending" ? <>
          <button name="review" value="confirmed">Confirm knowledge gap</button>
          <button name="review" value="dismissed">Dismiss</button>
        </> : <button name="review" value="pending">Reopen review</button>}
      </form>
    </section>)}
    {(page > 1 || rows.length > pageSize) && <nav aria-label="Review pages">
      {page > 1 && <p><Link href={pageLink(page - 1)}>Previous page</Link></p>}
      {rows.length > pageSize && <p><Link href={pageLink(page + 1)}>Next page</Link></p>}
    </nav>}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading knowledge review…</p>}><Review {...props} /></Suspense>;
}
