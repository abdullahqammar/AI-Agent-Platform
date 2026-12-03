import { z } from "zod";
import type { createConnection } from "./connection.ts";

const pageSize = 25;
export const managedWhatsAppAuditAction = z.enum(["paused", "resumed", "registered"]);
type AuditAction = z.infer<typeof managedWhatsAppAuditAction>;
const auditCursor = z.tuple([z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith("0000")), z.uuid(), z.enum(["1", "2"])]);

export function parseManagedWhatsAppAuditCursor(value: string | string[] | undefined) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length !== 66) return null;
  const parsed = auditCursor.safeParse(value.split("_"));
  return parsed.success ? parsed.data : null;
}

export function readManagedWhatsAppAudit(
  client: ReturnType<typeof createConnection>,
  actor: string,
  businessId: string,
  cursor?: z.infer<typeof auditCursor>,
  action?: AuditAction,
  channelId?: string,
) {
  let authorized = false;
  return client.begin("isolation level repeatable read read only", async tx => {
    await tx`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${actor}`;
    if (!admin) return null;
    const [managed] = await tx`select 1 from managed_workspace_provisions where business_id=${businessId}`;
    if (!managed) return null;
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const [business] = await tx<{ name: string }[]>`select name from businesses where id=${businessId}`;
    if (!business) return null;
    authorized = true;

    const events = await tx<{
      id: string;
      operator: string;
      action: AuditAction;
      occurred_at: string;
      event_source: number;
      channel_id: string | null;
    }[]>`
      select id, operator, action, event_source, channel_id, to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as occurred_at
      from (
        (select id, actor_subject as operator, case when suspended then 'paused' else 'resumed' end as action, created_at, 1 as event_source, null::uuid as channel_id
          from managed_workspace_service_events where business_id=${businessId}
          ${(action === "registered" || channelId) ? tx`and false` : action ? tx`and suspended=${action === "paused"}` : tx``}
          ${cursor ? tx`and (created_at,id,1)<(${cursor[0]}::timestamptz,${cursor[1]}::uuid,${Number(cursor[2])}::int)` : tx``}
          order by created_at desc,id desc limit ${pageSize + 1})
        union all
        (select id, actor_subject as operator, 'registered' as action, created_at, 2 as event_source, channel_id
          from managed_whatsapp_registration_events where business_id=${businessId}
          ${action && action !== "registered" ? tx`and false` : tx``}
          ${channelId ? tx`and channel_id=${channelId}` : tx``}
          ${cursor ? tx`and (created_at,id,2)<(${cursor[0]}::timestamptz,${cursor[1]}::uuid,${Number(cursor[2])}::int)` : tx``}
          order by created_at desc,id desc limit ${pageSize + 1})
      ) recent order by created_at desc,id desc,event_source desc limit ${pageSize + 1}`;
    const last = events[pageSize - 1];
    const nextCursor = events.length > pageSize ? `${last.occurred_at}_${last.id}_${last.event_source}` : null;
    return { name: business.name, events: events.slice(0, pageSize), nextCursor };
  }).catch((error: unknown) => {
    if (authorized && error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return undefined;
    throw error;
  });
}
