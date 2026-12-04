import { z } from "zod";
import { getConnection } from "@/db/connection";
import { parseWhatsAppCostCursor, readUncertainWhatsAppAttempts, whatsappCostReference } from "@/db/whatsapp-cost-reconciliation";
import { configuredRoutes } from "@/lib/whatsapp/delivery";
import { verifiedSession } from "@/lib/workspace";

const cacheHeaders = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: RouteContext<"/admin/whatsapp-usage/[workspaceId]/export">) {
  const [{ workspaceId }, session] = await Promise.all([context.params, verifiedSession()]);
  const query = new URL(request.url).searchParams;
  const cursor = parseWhatsAppCostCursor(query.get("after"));
  const references = query.getAll("reference");
  const lookup = whatsappCostReference.optional().safeParse(references.length > 1 ? references : references[0]);
  const notFound = () => new Response(null, { status: 404, headers: cacheHeaders });
  if (!session || cursor === null || !lookup.success || !z.uuid().safeParse(workspaceId).success) return notFound();

  const routeConfigured = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).some(route => route.businessId === workspaceId);
  const report = await readUncertainWhatsAppAttempts(getConnection(), session.user.id, workspaceId, routeConfigured, cursor, lookup.data);
  if (report === null) return notFound();
  if (!report) return new Response(null, { status: 503, headers: cacheHeaders });

  return Response.json({
    workspaceId,
    currency: "USD",
    hasMore: report.hasMore,
    nextCursor: report.nextCursor,
    workspaceTotals: report.summary,
    dailyUsage: report.dailyUsage,
    attempts: report.attempts,
  }, {
    headers: {
      ...cacheHeaders,
      "Content-Disposition": 'attachment; filename="unresolved-whatsapp-ai-attempts.json"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
