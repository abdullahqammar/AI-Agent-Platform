import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { parseWhatsAppCostCursor, readUncertainWhatsAppAttempts } from "@/db/whatsapp-cost-reconciliation";
import { configuredRoutes } from "@/lib/whatsapp/delivery";
import { verifiedSession } from "@/lib/workspace";

type Props = PageProps<"/admin/whatsapp-usage/[workspaceId]">;

const usd = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
});

function formatMicros(micros: string) {
  return usd.format(`${BigInt(micros)}e-6` as `${number}`);
}

async function UnresolvedCosts({ params, searchParams }: Props) {
  const [{ workspaceId }, session, { after }] = await Promise.all([params, verifiedSession(), searchParams]);
  const cursor = parseWhatsAppCostCursor(after);
  if (!session || cursor === null || !z.uuid().safeParse(workspaceId).success) notFound();
  const routeConfigured = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).some(route => route.businessId === workspaceId);
  const report = await readUncertainWhatsAppAttempts(getConnection(), session.user.id, workspaceId, routeConfigured, cursor);
  if (!report) notFound();

  const workspacePath = `/admin/whatsapp-usage/${workspaceId}`;
  const exportQuery = cursor ? `?after=${encodeURIComponent(cursor.join("_"))}` : "";

  return <main className="assistant-studio">
    <Link href="/admin/whatsapp-usage">WhatsApp AI usage</Link>
    <h1>Unresolved AI attempts</h1>
    <p>{report.name} · Oldest attempts first</p>
    <dl aria-label="Workspace unresolved totals">
      <dt>Unresolved attempts across all dates</dt><dd>{report.summary.uncertain_attempts}</dd>
      <dt>Recorded reservations</dt><dd>{formatMicros(report.summary.reserved_micros)}</dd>
      <dt>Attempts without a reservation</dt><dd>{report.summary.unpriced_attempts}</dd>
    </dl>
    {report.attempts.length > 0 && <p>
      <a href={`${workspacePath}/export${exportQuery}`} download>Download displayed attempts (JSON)</a>
    </p>}
    {report.attempts.length === 0 ? <p>No unresolved attempts.</p> : <ul className="whatsapp-received-list">
      {report.attempts.map(attempt => <li key={attempt.reference}>
        <strong>{attempt.model}</strong>
        <time dateTime={attempt.occurred_at}>{attempt.occurred_at.replace("T", " ").replace("Z", " UTC")}</time>
        <p>{attempt.reserved_micros === null
          ? "No recorded reservation"
          : `${formatMicros(attempt.reserved_micros)} reserved`}</p>
        {attempt.price_version && <p>Rate version {attempt.price_version}</p>}
        {attempt.provider_request_id && <p>Provider request ID <code>{attempt.provider_request_id}</code></p>}
        <details><summary>Attempt reference</summary><code>{attempt.reference}</code></details>
      </li>)}
    </ul>}
    {(cursor || report.nextCursor) && <nav aria-label="Unresolved attempt pages">
      {cursor && <p><Link href={workspacePath}>First page</Link></p>}
      {report.nextCursor && <p><Link href={`?after=${encodeURIComponent(report.nextCursor)}`}>Next page</Link></p>}
    </nav>}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading unresolved AI attempts…</p>}>
    <UnresolvedCosts {...props} />
  </Suspense>;
}
