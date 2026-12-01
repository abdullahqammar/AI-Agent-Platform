import type { TransactionSql } from "postgres";
import type { createConnection } from "./connection.ts";

export async function readUncertainWhatsAppCosts(tx: TransactionSql, workspaceId: string) {
  const [summary] = await tx<{
    uncertain_attempts: number;
    reserved_micros: string;
    unpriced_attempts: number;
    oldest_attempt_date: string | null;
  }[]>`
    select count(*)::int as uncertain_attempts,
      coalesce(sum(reserved_cost_micros),0)::text as reserved_micros,
      count(*) filter (where reserved_cost_micros is null)::int as unpriced_attempts,
      to_char(min(created_at) at time zone 'UTC','YYYY-MM-DD') as oldest_attempt_date
    from whatsapp_ai_attempts
    where business_id=${workspaceId} and state='uncertain' and estimated_cost_micros is null`;
  return summary;
}

export function readUncertainWhatsAppAttempts(
  client: ReturnType<typeof createConnection>,
  userId: string,
  workspaceId: string,
) {
  return client.begin("read only", async tx => {
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    await tx`select set_config('agentflow.business_id', ${workspaceId}, true)`;
    const [workspace] = await tx<{ name: string }[]>`select name from businesses where id=${workspaceId}`;
    if (!workspace) return null;
    const attempts = await tx<{
      reference: string; model: string; price_version: string | null; reserved_micros: string | null; occurred_at: string;
    }[]>`
      select source_message_id as reference,model,price_version,reserved_cost_micros::text as reserved_micros,
        to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') as occurred_at
      from whatsapp_ai_attempts
      where business_id=${workspaceId} and state='uncertain' and estimated_cost_micros is null
      order by created_at,source_message_id limit 51`;
    return { name: workspace.name, attempts: attempts.slice(0, 50), hasMore: attempts.length > 50 };
  });
}
