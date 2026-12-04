import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { parseWhatsAppCostCursor, readUncertainWhatsAppAttempts, whatsappCostReference } from "@/db/whatsapp-cost-reconciliation";
import { formatMicrodollars } from "@/lib/whatsapp/cost-format";
import { configuredRoutes } from "@/lib/whatsapp/delivery";
import { verifiedSession } from "@/lib/workspace";

type Props = PageProps<"/admin/whatsapp-usage/[workspaceId]">;

async function UnresolvedCosts({ params, searchParams }: Props) {
  const [{ workspaceId }, session, { after, reference }] = await Promise.all([params, verifiedSession(), searchParams]);
  const cursor = parseWhatsAppCostCursor(after);
  const lookup = whatsappCostReference.optional().safeParse(reference);
  if (!session || cursor === null || !lookup.success || !z.uuid().safeParse(workspaceId).success) notFound();
  const routeConfigured = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).some(route => route.businessId === workspaceId);
  const report = await readUncertainWhatsAppAttempts(getConnection(), session.user.id, workspaceId, routeConfigured, cursor, lookup.data);
  if (report === null) notFound();
  if (!report) return <main className="assistant-studio">
    <Link href="/admin/whatsapp-usage">WhatsApp AI usage</Link>
    <h1>Unresolved AI attempts</h1>
    <p role="alert">The report timed out. Reload this page to try again.</p>
  </main>;

  const workspacePath = `/admin/whatsapp-usage/${workspaceId}`;
  function reportQuery(after?: string) {
    const query = new URLSearchParams();
    if (lookup.data) query.set("reference", lookup.data);
    if (after) query.set("after", after);
    return query.size ? `?${query}` : "";
  }
  const exportQuery = reportQuery(cursor?.join("_"));

  return <main className="assistant-studio">
    <Link href="/admin/whatsapp-usage">WhatsApp AI usage</Link>
    <h1>Unresolved AI attempts</h1>
    <p>{report.name} · Oldest attempts first</p>
    {report.managed && <p><Link href={`/admin/managed-workspaces?workspace=${workspaceId}`}>Open managed workspace</Link></p>}
    <form action={workspacePath} method="get">
      <label>Attempt reference or provider request ID <input name="reference" required maxLength={127} defaultValue={lookup.data} /></label>
      <button type="submit">Find attempt</button>
      {lookup.data && <Link href={workspacePath}>Show all unresolved attempts</Link>}
    </form>
    <dl aria-label="Workspace unresolved totals">
      <dt>Unresolved attempts across all dates</dt><dd>{report.summary.uncertain_attempts}</dd>
      <dt>Recorded reservations</dt><dd>{formatMicrodollars(report.summary.reserved_micros)}</dd>
      <dt>Attempts without a reservation</dt><dd>{report.summary.unpriced_attempts}</dd>
    </dl>
    {(report.attempts.length > 0 || report.dailyUsage.length > 0) && <p>
      <a href={`${workspacePath}/export${exportQuery}`} download>Download attempts, totals and daily usage (JSON)</a>
    </p>}
    {report.attempts.length === 0 ? <p>{lookup.data ? "No unresolved attempt matches this reference." : "No unresolved attempts."}</p> : <ul className="whatsapp-received-list">
      {report.attempts.map(attempt => <li key={attempt.reference}>
        <strong>{attempt.model}</strong>
        <time dateTime={attempt.occurred_at}>{attempt.occurred_at.replace("T", " ").replace("Z", " UTC")}</time>
        <p>{attempt.reserved_micros === null
          ? "No recorded reservation"
          : `${formatMicrodollars(attempt.reserved_micros)} reserved`}</p>
        {attempt.price_version && <p>Rate version {attempt.price_version}</p>}
        {attempt.provider_request_id && <p>Provider request ID <code>{attempt.provider_request_id}</code></p>}
        <details><summary>Attempt reference</summary><code>{attempt.reference}</code></details>
      </li>)}
    </ul>}
    {(cursor || report.nextCursor) && <nav aria-label="Unresolved attempt pages">
      {cursor && <p><Link href={workspacePath + reportQuery()}>First page</Link></p>}
      {report.nextCursor && <p><Link href={reportQuery(report.nextCursor)}>Next page</Link></p>}
    </nav>}
    <section aria-labelledby="daily-workspace-usage">
      <h2 id="daily-workspace-usage">Daily usage</h2>
      <p>Last 30 UTC dates, including today. Amounts reflect recorded estimates and held reservations.</p>
      {report.dailyUsage.length === 0 ? <p>No usage recorded in this period.</p> : <ul>
        {report.dailyUsage.map(day => <li key={day.day}>
          <time dateTime={day.day}>{day.day} UTC</time>
          <p>{day.attempts} attempts · {day.input_tokens} input tokens · {day.output_tokens} output tokens</p>
          <p>{formatMicrodollars(day.estimated_micros)} estimated · {formatMicrodollars(day.held_micros)} reserved</p>
          {day.unpriced_attempts > 0 && <p>{day.unpriced_attempts} attempts without a recorded reservation</p>}
        </li>)}
      </ul>}
    </section>
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading unresolved AI attempts…</p>}>
    <UnresolvedCosts {...props} />
  </Suspense>;
}
