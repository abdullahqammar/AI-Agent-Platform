import type { TransactionSql } from "postgres";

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
