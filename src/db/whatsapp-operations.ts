import { z } from "zod";
import { readWhatsAppRouteConfiguration } from "../lib/whatsapp/delivery.ts";
import type { createConnection } from "./connection.ts";

type Operations = {
  workspace_id: string;
  name: string;
  whatsapp_suspended: boolean;
  managed: boolean;
  queued: number;
  queued_behind_uncertain_delivery: number;
  oldest_queued_ms: number | null;
  uncertain_delivery: number;
  oldest_uncertain_created_ms: number | null;
  recent_blocked_replies: number;
  recent_failed_deliveries: number;
  running: number;
  expired: number;
  oldest_expired_lease_ms: number | null;
};

export function readWhatsAppOperations(
  client: ReturnType<typeof createConnection>,
  userId: string,
  workspaceIds: Iterable<string>,
) {
  let authorized = false;
  return client.begin("isolation level repeatable read read only", async tx => {
    await tx`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    authorized = true;

    const rows: Operations[] = [];
    for (const workspaceId of new Set(workspaceIds)) {
      await tx`select set_config('agentflow.business_id', ${workspaceId}, true)`;
      const [row] = await tx<Operations[]>`
        select b.id as workspace_id, b.name, b.whatsapp_suspended,
          exists (select 1 from managed_workspace_provisions where business_id=b.id) as managed, outbound.*,
          case when outbound.queued > 0 and outbound.uncertain_delivery > 0 then (
            select count(*)::int from whatsapp_outbox queued
            join messages m on m.business_id=queued.business_id and m.id=queued.message_id
            where queued.business_id=b.id and queued.state='queued'
              and exists (select 1 from messages prior
                join whatsapp_outbox pending on pending.business_id=prior.business_id and pending.message_id=prior.id
                where prior.business_id=m.business_id and prior.conversation_id=m.conversation_id
                  and pending.state='uncertain')
          ) else 0 end as queued_behind_uncertain_delivery,
          recent_blocked.recent_blocked_replies, delivery.recent_failed_deliveries, generation.*
        from businesses b
        cross join lateral (
          select count(*) filter (where state='queued')::int as queued,
            (extract(epoch from min(created_at) filter (where state='queued')) * 1000)::float8 as oldest_queued_ms,
            count(*) filter (where state='uncertain')::int as uncertain_delivery,
            (extract(epoch from min(created_at) filter (where state='uncertain')) * 1000)::float8 as oldest_uncertain_created_ms
          from whatsapp_outbox where business_id=b.id and state in ('queued','uncertain')
        ) outbound
        cross join lateral (
          select count(*)::int as recent_blocked_replies
          from whatsapp_outbox where business_id=b.id and state='blocked'
            and created_at>=now()-interval '24 hours'
        ) recent_blocked
        cross join lateral (
          select count(distinct failure.message_id)::int as recent_failed_deliveries
          from message_delivery_events failure
          join whatsapp_outbox o on o.business_id=failure.business_id and o.message_id=failure.message_id
          where failure.business_id=b.id and failure.status='failed'
            and failure.occurred_at between now()-interval '24 hours' and now()
            and not exists (select 1 from message_delivery_events success
              where success.business_id=failure.business_id and success.message_id=failure.message_id
                and success.status in ('delivered','read'))
        ) delivery
        cross join lateral (
          select count(*) filter (where lease_until>now())::int as running,
            count(*) filter (where lease_until<=now())::int as expired,
            (extract(epoch from min(lease_until) filter (where lease_until<=now())) * 1000)::float8 as oldest_expired_lease_ms
          from whatsapp_ai_attempts where business_id=b.id and state='running'
        ) generation
        where b.id=${workspaceId}`;
      if (row) rows.push(row);
    }

    return rows.sort((a, b) => a.name.localeCompare(b.name) || a.workspace_id.localeCompare(b.workspace_id));
  }).catch((error: unknown) => {
    if (authorized && error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return undefined;
    throw error;
  });
}

export const whatsAppOperationsQuery = z.object({
  workspace: z.uuid().optional(),
  filter: z.literal("attention").optional(),
});

export async function readWhatsAppOperationsReport(
  client: ReturnType<typeof createConnection>,
  userId: string,
  query: z.infer<typeof whatsAppOperationsQuery>,
) {
  const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  const workspaceIds = (routes ?? []).map(route => route.businessId)
    .filter(id => !query.workspace || id === query.workspace);
  const rows = await readWhatsAppOperations(client, userId, workspaceIds);
  if (rows == null) return rows;

  const visibleRows = query.filter === "attention" ? rows.filter(row =>
    row.uncertain_delivery > 0 || row.recent_failed_deliveries > 0 ||
    row.recent_blocked_replies > 0 || row.expired > 0
  ) : rows;
  return { routingInvalid: routes === null, configuredCount: rows.length, visibleRows };
}
