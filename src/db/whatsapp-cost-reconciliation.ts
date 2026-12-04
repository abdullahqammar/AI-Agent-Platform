import { z } from "zod";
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

export const whatsappCostReference = z.union([z.uuid(), z.string().regex(/^req_[A-Za-z0-9]{1,123}$/)]);

const costCursor = z.tuple([z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith("0000")), z.uuid()]);

export function parseWhatsAppCostCursor(value: string | string[] | null | undefined) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length !== 64) return null;
  const parsed = costCursor.safeParse(value.split("_"));
  return parsed.success ? parsed.data : null;
}

export function readUncertainWhatsAppAttempts(
  client: ReturnType<typeof createConnection>,
  userId: string,
  workspaceId: string,
  routeConfigured: boolean,
  cursor?: z.infer<typeof costCursor>,
  reference?: string,
) {
  let authorized = false;
  return client.begin("isolation level repeatable read read only", async tx => {
    await tx`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    await tx`select set_config('agentflow.business_id', ${workspaceId}, true)`;
    const [workspace] = await tx<{ name: string; managed: boolean }[]>`
      select name,exists(select 1 from managed_workspace_provisions where business_id=${workspaceId}) as managed
      from businesses where id=${workspaceId}`;
    if (!workspace || (!workspace.managed && !routeConfigured)) return null;
    authorized = true;
    const summary = await readUncertainWhatsAppCosts(tx, workspaceId);
    const dailyUsage = await tx<{
      day: string; attempts: number; input_tokens: string; output_tokens: string;
      estimated_micros: string; held_micros: string; unpriced_attempts: number;
    }[]>`
      select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as day,
        count(*)::int as attempts, coalesce(sum(input_tokens),0)::text as input_tokens,
        coalesce(sum(output_tokens),0)::text as output_tokens,
        coalesce(sum(estimated_cost_micros),0)::text as estimated_micros,
        coalesce(sum(reserved_cost_micros) filter (where estimated_cost_micros is null),0)::text as held_micros,
        count(*) filter (where reserved_cost_micros is null)::int as unpriced_attempts
      from whatsapp_ai_attempts
      where business_id=${workspaceId}
        and created_at >= (date_trunc('day', now() at time zone 'UTC') - interval '29 days') at time zone 'UTC'
        and created_at < (date_trunc('day', now() at time zone 'UTC') + interval '1 day') at time zone 'UTC'
      group by 1 order by 1 desc`;
    const attempts = await tx<{
      reference: string; model: string; price_version: string | null; reserved_micros: string | null; occurred_at: string; provider_request_id: string | null;
    }[]>`
      select source_message_id as reference,model,price_version,provider_request_id,reserved_cost_micros::text as reserved_micros,
        to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as occurred_at
      from whatsapp_ai_attempts
      where business_id=${workspaceId} and state='uncertain' and estimated_cost_micros is null
      ${reference ? reference.startsWith("req_")
        ? tx`and provider_request_id=${reference}`
        : tx`and source_message_id=${reference}`
        : tx``}
      ${cursor ? tx`and (created_at,source_message_id)>(${cursor[0]}::timestamptz,${cursor[1]}::uuid)` : tx``}
      order by created_at,source_message_id limit 51`;
    const lastShown = attempts[49];
    const nextCursor = attempts.length > 50 ? `${lastShown.occurred_at}_${lastShown.reference}` : null;
    return { name: workspace.name, managed: workspace.managed, summary, dailyUsage, attempts: attempts.slice(0, 50), hasMore: nextCursor !== null, nextCursor };
  }).catch((error: unknown) => {
    if (authorized && error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return undefined;
    throw error;
  });
}
