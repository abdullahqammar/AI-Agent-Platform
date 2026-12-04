import { z } from "zod";
import { getConnection } from "@/db/connection";
import { managedWhatsAppAuditAction, parseManagedWhatsAppAuditCursor, readManagedWhatsAppAudit } from "@/db/managed-whatsapp-audit";
import { verifiedSession } from "@/lib/workspace";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: RouteContext<"/admin/managed-workspaces/[businessId]/audit/export">) {
  const [{ businessId }, session] = await Promise.all([context.params, verifiedSession()]);
  const query = new URL(request.url).searchParams;
  const before = query.getAll("before");
  const cursor = parseManagedWhatsAppAuditCursor(before.length > 1 ? before : before[0]);
  const actions = query.getAll("action");
  const action = managedWhatsAppAuditAction.optional().safeParse(actions.length > 1 ? actions : actions[0]);
  const channel = query.getAll("channel");
  const channelId = z.uuid().optional().safeParse(channel.length > 1 ? channel : channel[0]);
  const notFound = () => new Response(null, { status: 404, headers });
  if (!action.success || !channelId.success || !session || cursor === null || !z.uuid().safeParse(businessId).success) return notFound();

  const audit = await readManagedWhatsAppAudit(getConnection(), session.user.id, businessId, cursor, action.data, channelId.data);
  if (audit === null) return notFound();
  if (!audit) return new Response(null, { status: 503, headers });

  return Response.json({
    workspaceId: businessId,
    action: action.data ?? null,
    channelId: channelId.data ?? null,
    events: audit.events.map(({ id, operator, action, occurred_at, channel_id }) => ({ id, operator, action, occurred_at, channel_id })),
    nextCursor: audit.nextCursor,
  }, {
    headers: {
      ...headers,
      "Content-Disposition": 'attachment; filename="whatsapp-audit-events.json"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
