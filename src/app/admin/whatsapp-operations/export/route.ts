import { getConnection } from "@/db/connection";
import { readWhatsAppOperationsReport, whatsAppOperationsQuery } from "@/db/whatsapp-operations";
import { verifiedSession } from "@/lib/workspace";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const session = await verifiedSession();
  const query = new URL(request.url).searchParams;
  const single = (key: string) => {
    const values = query.getAll(key);
    return values.length > 1 ? values : values[0];
  };
  const parsed = whatsAppOperationsQuery.safeParse({ workspace: single("workspace"), filter: single("filter") });
  if (!session || !parsed.success) return new Response(null, { status: 404, headers });
  const report = await readWhatsAppOperationsReport(getConnection(), session.user.id, parsed.data);
  if (report === null) return new Response(null, { status: 404, headers });
  if (!report || report.routingInvalid) return new Response(null, { status: 503, headers });

  return Response.json({
    generatedAt: new Date().toISOString(),
    workspaceId: parsed.data.workspace ?? null,
    filter: parsed.data.filter ?? null,
    configuredCount: report.configuredCount,
    queues: report.visibleRows.map(queue => ({
      workspace_id: queue.workspace_id,
      whatsapp_suspended: queue.whatsapp_suspended,
      queued: queue.queued,
      queued_behind_uncertain_delivery: queue.queued_behind_uncertain_delivery,
      oldest_queued_ms: queue.oldest_queued_ms,
      uncertain_delivery: queue.uncertain_delivery,
      oldest_uncertain_created_ms: queue.oldest_uncertain_created_ms,
      recent_blocked_replies: queue.recent_blocked_replies,
      recent_failed_deliveries: queue.recent_failed_deliveries,
      running: queue.running,
      expired: queue.expired,
      oldest_expired_lease_ms: queue.oldest_expired_lease_ms,
    })),
  }, {
    headers: {
      ...headers,
      "Content-Disposition": 'attachment; filename="whatsapp-queue-snapshot.json"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
