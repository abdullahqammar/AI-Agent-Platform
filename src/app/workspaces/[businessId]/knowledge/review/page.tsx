import { sql } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TenantAccessDenied } from "@/db";
import { asAssistantManager } from "../../assistant/store";
import { reviewLearningSignal } from "./actions";

type Props = PageProps<"/workspaces/[businessId]/knowledge/review">;

async function Review({ params }: Props) {
  const { businessId } = await params;
  const rows = await asAssistantManager(businessId, ({ tx }) => tx.execute<{
    id: string; thread: string; agent_id: string; assistant: string; excerpt: string | null; review: string;
  }>(sql`
    select s.id,c.id as thread,a.id as agent_id,a.name as assistant,left(m.body,240) as excerpt,s.review
    from assistant_learning_signals s
    join messages m on m.business_id=s.business_id and m.id=s.source_message_id
    join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
    join agents a on a.business_id=c.business_id and a.id=c.agent_id
    where s.business_id=${businessId}
    order by (s.review='pending') desc,s.created_at desc,s.id desc limit 40`)).catch((error: unknown) => {
    if (error instanceof TenantAccessDenied) notFound();
    throw error;
  });
  const base = `/workspaces/${businessId}`;
  return <main className="assistant-studio">
    <Link href={base + "/knowledge"}>Business Connect</Link>
    <h1>Knowledge review</h1>
    <p>Review questions flagged when an assistant requested staff help. Confirming a gap leaves your published knowledge unchanged.</p>
    {rows.length === 0 && <p>No review items yet.</p>}
    {rows.map(row => <section key={row.id} aria-label={`Review item for ${row.assistant}`}>
      <h2>{row.assistant}</h2>
      <p>{row.review === "pending" ? "Needs review" : row.review === "confirmed" ? "Gap confirmed" : "Dismissed"}</p>
      {row.excerpt && <blockquote className="learning-excerpt">{row.excerpt}</blockquote>}
      <Link href={`${base}/assistant?agent=${row.agent_id}&thread=${row.thread}`}>Open source conversation</Link>
      <form action={reviewLearningSignal.bind(null, businessId, row.id, row.review)}>
        {row.review === "pending" ? <>
          <button name="review" value="confirmed">Confirm knowledge gap</button>
          <button name="review" value="dismissed">Dismiss</button>
        </> : <button name="review" value="pending">Reopen review</button>}
      </form>
    </section>)}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading knowledge review…</p>}><Review {...props} /></Suspense>;
}
