import type { createConnection } from "./connection.ts";

type Operations = {
  workspace_id: string;
  name: string;
  whatsapp_suspended: boolean;
  queued: number;
  oldest_queued_ms: number | null;
  uncertain_delivery: number;
  recent_blocked_replies: number;
  running: number;
  expired: number;
};

export function readWhatsAppOperations(
  client: ReturnType<typeof createConnection>,
  userId: string,
  workspaceIds: Iterable<string>,
) {
  return client.begin("read only", async tx => {
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;

    const rows: Operations[] = [];
    for (const workspaceId of new Set(workspaceIds)) {
      await tx`select set_config('agentflow.business_id', ${workspaceId}, true)`;
      const [row] = await tx<Operations[]>`
        select b.id as workspace_id, b.name, b.whatsapp_suspended, outbound.*,
          recent_blocked.recent_blocked_replies, generation.*
        from businesses b
        cross join lateral (
          select count(*) filter (where state='queued')::int as queued,
            (extract(epoch from min(created_at) filter (where state='queued')) * 1000)::float8 as oldest_queued_ms,
            count(*) filter (where state='uncertain')::int as uncertain_delivery
          from whatsapp_outbox where business_id=b.id and state in ('queued','uncertain')
        ) outbound
        cross join lateral (
          select count(*)::int as recent_blocked_replies
          from whatsapp_outbox where business_id=b.id and state='blocked'
            and created_at>=now()-interval '24 hours'
        ) recent_blocked
        cross join lateral (
          select count(*) filter (where lease_until>now())::int as running,
            count(*) filter (where lease_until<=now())::int as expired
          from whatsapp_ai_attempts where business_id=b.id and state='running'
        ) generation
        where b.id=${workspaceId}`;
      if (row) rows.push(row);
    }

    return rows.sort((a, b) => a.name.localeCompare(b.name) || a.workspace_id.localeCompare(b.workspace_id));
  });
}
