import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getConnection } from "@/db/connection";
import { verifiedSession } from "@/lib/workspace";
import { configuredRoutes } from "@/lib/whatsapp/delivery";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6,
});
const usd = (micros: string) => currency.format(Number(micros) / 1_000_000);

async function Usage() {
  const session = await verifiedSession();
  if (!session) notFound();

  const rows = await getConnection().begin(async tx => {
    const [admin] = await tx`select 1 from platform_admins where user_id=${session.user.id}`;
    if (!admin) return null;
    const groups = [];
    const workspaceIds = new Set(configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).map(route => route.businessId));
    for (const workspaceId of workspaceIds) {
      await tx`select set_config('agentflow.business_id', ${workspaceId}, true)`;
      const usage = await tx<{
        business: string; assistant_id: string; assistant: string; model: string; price_version: string | null; attempts: number;
        input_tokens: string; output_tokens: string; estimated: string; held: string; unpriced: number;
      }[]>`
        select b.name as business,a.id as assistant_id,a.name as assistant,t.model,t.price_version,count(*)::int as attempts,
          coalesce(sum(t.input_tokens),0)::text as input_tokens,
          coalesce(sum(t.output_tokens),0)::text as output_tokens,
          coalesce(sum(t.estimated_cost_micros),0)::text as estimated,
          coalesce(sum(t.reserved_cost_micros) filter(where t.estimated_cost_micros is null),0)::text as held,
          count(*) filter(where t.reserved_cost_micros is null)::int as unpriced
        from whatsapp_ai_attempts t join businesses b on b.id=t.business_id
        join agents a on a.business_id=t.business_id and a.id=t.agent_id
        where t.business_id=${workspaceId} and t.created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
        group by b.id,a.id,b.name,a.name,t.model,t.price_version order by b.name,a.name,t.model,t.price_version`;
      groups.push(...usage.map(row => ({ ...row, key: `${workspaceId}-${row.assistant_id}-${row.model}-${row.price_version}` })));
    }
    return groups;
  });
  if (!rows) notFound();

  return <main className="assistant-studio">
    <Link href="/workspaces">Your workspaces</Link>
    <h1>WhatsApp AI usage</h1>
    <p>Today in UTC across configured WhatsApp workspaces. Costs reflect configured rates and recorded usage.</p>
    {rows.length === 0 ? <p>No WhatsApp AI attempts recorded today.</p> : rows.map(row => (
      <section key={row.key}>
        <h2>{row.business} · {row.assistant}</h2>
        <p>{row.model}{row.price_version ? ` · Rate version ${row.price_version}` : ""}</p>
        <p>{row.attempts} attempts · {row.input_tokens} input tokens · {row.output_tokens} output tokens</p>
        <p>Estimated {usd(row.estimated)} · Reserved {usd(row.held)}</p>
        {row.unpriced > 0 && <p>{row.unpriced} attempts recorded without prices.</p>}
      </section>
    ))}
  </main>;
}

export default function Page() {
  return <Suspense fallback={<p className="loading">Loading WhatsApp usage…</p>}><Usage /></Suspense>;
}
