import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { readWhatsAppOperations } from "@/db/whatsapp-operations";
import { readWhatsAppRouteConfiguration } from "@/lib/whatsapp/delivery";
import { verifiedSession } from "@/lib/workspace";

const utc = new Intl.DateTimeFormat("en", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
});

type Props = PageProps<"/admin/whatsapp-operations">;

async function Operations({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session) notFound();

  const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  const query = await searchParams;
  const workspace = z.uuid().optional().safeParse(query.workspace);
  const filter = z.literal("attention").optional().safeParse(query.filter);
  if (!workspace.success || !filter.success) notFound();
  const workspaceIds = (routes ?? []).map(route => route.businessId)
    .filter(id => !workspace.data || id === workspace.data);
  const rows = await readWhatsAppOperations(getConnection(), session.user.id, workspaceIds);
  if (rows === null) notFound();

  const attentionOnly = filter.data === "attention";
  const visibleRows = attentionOnly ? rows?.filter(row =>
    row.uncertain_delivery > 0 || row.recent_failed_deliveries > 0 ||
    row.recent_blocked_replies > 0 || row.expired > 0
  ) : rows;
  const path = "/admin/whatsapp-operations";
  const filterQuery = new URLSearchParams();
  if (workspace.data) filterQuery.set("workspace", workspace.data);
  if (!attentionOnly) filterQuery.set("filter", "attention");
  const filterUrl = filterQuery.size ? `${path}?${filterQuery}` : path;

  return <main className="assistant-studio">
    <Link href="/admin">Platform administration</Link>
    <h1>WhatsApp operations</h1>
    {workspace.data && <Link href="/admin/whatsapp-operations">Show all WhatsApp workspaces</Link>}
    <p>Queue and lease status and delivery failures across workspaces with configured WhatsApp routes.</p>
    <p>Worker heartbeat and live provider health are unavailable here.</p>
    {rows === undefined && <p role="alert">Loading queue status timed out. Refresh to try again.</p>}
    {rows && routes === null && <p role="alert">WhatsApp route configuration is invalid. Check the deployed route list.</p>}
    {routes !== null && rows?.length === 0 && <p>{workspace.data ? "No configured WhatsApp routes were found for this workspace." : "No workspaces have configured WhatsApp routes."}</p>}
    {routes !== null && rows && rows.length > 0 && <nav aria-label="Queue filters">
      <Link href={filterUrl}>{attentionOnly ? "Show all queue statuses" : "Show queues that need attention"}</Link>
    </nav>}
    {attentionOnly && rows && rows.length > 0 && <>
      <p>Showing uncertain deliveries, recent failures or blocks, and expired AI leases.</p>
      {visibleRows?.length === 0 && <p>No queues need attention.</p>}
    </>}
    {visibleRows?.map(row => <section key={row.workspace_id}>
      <h2>{row.name}</h2>
      <p>{row.whatsapp_suspended ? "WhatsApp processing paused" : "WhatsApp processing allowed"}</p>
      {row.managed && <Link href={`/admin/managed-workspaces?workspace=${row.workspace_id}`}>
        Manage WhatsApp for {row.name}
      </Link>}
      <dl>
        <dt>Queued replies</dt><dd>{row.queued}</dd>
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
