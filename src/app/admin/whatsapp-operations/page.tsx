import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getConnection } from "@/db/connection";
import { readWhatsAppOperationsReport, whatsAppOperationsQuery } from "@/db/whatsapp-operations";
import { verifiedSession } from "@/lib/workspace";

const utc = new Intl.DateTimeFormat("en", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});

type Props = PageProps<"/admin/whatsapp-operations">;

async function Operations({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session) notFound();

  const parsed = whatsAppOperationsQuery.safeParse(await searchParams);
  if (!parsed.success) notFound();
  const { workspace, filter } = parsed.data;
  const report = await readWhatsAppOperationsReport(getConnection(), session.user.id, parsed.data);
  if (report === null) notFound();

  const attentionOnly = filter === "attention";
  const path = "/admin/whatsapp-operations";
  const filterQuery = new URLSearchParams();
  if (workspace) filterQuery.set("workspace", workspace);
  if (!attentionOnly) filterQuery.set("filter", "attention");
  const filterUrl = filterQuery.size ? `${path}?${filterQuery}` : path;
  const exportQuery = new URLSearchParams();
  if (workspace) exportQuery.set("workspace", workspace);
  if (filter) exportQuery.set("filter", filter);
  const exportUrl = `${path}/export${exportQuery.size ? `?${exportQuery}` : ""}`;

  return <main className="assistant-studio">
    <Link href="/admin">Platform administration</Link>
    <h1>WhatsApp operations</h1>
    {workspace && <Link href="/admin/whatsapp-operations">Show all WhatsApp workspaces</Link>}
    <p>Queue and lease status and delivery failures across workspaces with configured WhatsApp routes.</p>
    <p>Worker heartbeat and live provider health are unavailable here.</p>
    {report === undefined && <p role="alert">Loading queue status timed out. Refresh to try again.</p>}
    {report?.routingInvalid && <p role="alert">WhatsApp route configuration is invalid. Check the deployed route list.</p>}
    {report && !report.routingInvalid && report.configuredCount === 0 && <p>{workspace ? "No configured WhatsApp routes were found for this workspace." : "No workspaces have configured WhatsApp routes."}</p>}
    {report && !report.routingInvalid && report.configuredCount > 0 && <nav aria-label="Queue filters">
      <Link href={filterUrl}>{attentionOnly ? "Show all queue statuses" : "Show queues that need attention"}</Link>
    </nav>}
    {attentionOnly && report && report.configuredCount > 0 && <>
      <p>Showing uncertain deliveries, recent failures or blocks, and expired AI leases.</p>
      {report.visibleRows.length === 0 && <p>No queues need attention.</p>}
    </>}
    {report && !report.routingInvalid && <p><a href={exportUrl} download>Download queue snapshot (JSON)</a></p>}
    {report?.visibleRows.map(row => <section key={row.workspace_id}>
      <h2>{row.name}</h2>
      <p>{row.whatsapp_suspended ? "WhatsApp processing paused" : "WhatsApp processing allowed"}</p>
      {row.managed && <>
        <p><Link href={`/admin/managed-workspaces?workspace=${row.workspace_id}`}>Manage WhatsApp for {row.name}</Link></p>
        <p><Link href={`/admin/managed-workspaces/${row.workspace_id}/audit`}>WhatsApp audit history for {row.name}</Link></p>
      </>}
      <dl>
        <dt>Queued replies</dt><dd>{row.queued}</dd>
        <dt>Queued replies waiting for an earlier delivery</dt><dd>{row.queued_behind_uncertain_delivery}</dd>
        {row.oldest_queued_ms !== null && <>
          <dt>Oldest queued reply</dt><dd>{utc.format(row.oldest_queued_ms)} UTC</dd>
        </>}
        <dt>Uncertain deliveries</dt><dd>{row.uncertain_delivery}</dd>
        {row.oldest_uncertain_created_ms !== null && <>
          <dt>Oldest reply with uncertain delivery was queued</dt><dd>{utc.format(row.oldest_uncertain_created_ms)} UTC</dd>
        </>}
        <dt>Blocked replies queued in the past 24 hours</dt><dd>{row.recent_blocked_replies}</dd>
        <dt>Replies with a delivery failure in the past 24 hours</dt><dd>{row.recent_failed_deliveries}</dd>
        <dt>Active AI generation leases</dt><dd>{row.running}</dd>
        <dt>Expired AI generation leases</dt><dd>{row.expired}</dd>
        {row.oldest_expired_lease_ms !== null && <>
          <dt>Oldest expired AI lease</dt><dd>{utc.format(row.oldest_expired_lease_ms)} UTC</dd>
        </>}
      </dl>
    </section>)}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading WhatsApp operations…</p>}>
    <Operations {...props} />
  </Suspense>;
}
