import type { createConnection } from "./connection.ts";

export async function countExpiredCustomerPreferences(
  client: ReturnType<typeof createConnection>,
  businessId: string,
): Promise<number | undefined> {
  return client.begin("read only", async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [row] = await tx<{ expired: number }[]>`
      select (select count(*)::int from whatsapp_customer_preferences p
        where p.business_id=b.id and p.expires_at<=statement_timestamp()) as expired
      from businesses b where b.id=${businessId}`;
    return row?.expired;
  });
}

export async function purgeExpiredCustomerPreferences(
  client: ReturnType<typeof createConnection>,
  workspaceIds: Iterable<string>,
  signal?: AbortSignal,
) {
  let purged = 0;
  let failedWorkspaces = 0;
  for (const businessId of new Set(workspaceIds)) {
    if (signal?.aborted) break;
    try {
      const removed = await client.begin(async tx => {
        await tx`select set_config('agentflow.business_id', ${businessId}, true),
          set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
        return tx`
          with expired as (
            select id from whatsapp_customer_preferences
            where business_id=${businessId} and expires_at<=statement_timestamp()
            order by expires_at,id limit 50 for update skip locked
          ), removed as (
            delete from whatsapp_customer_preferences p using expired
            where p.business_id=${businessId} and p.id=expired.id returning p.id
          )
          insert into audit_events(business_id,action,target_id)
          select ${businessId},'whatsapp.preference.expired',id from removed returning id`;
      });
      purged += removed.length;
    } catch {
      failedWorkspaces++;
    }
  }
  return { purged, failedWorkspaces };
}
