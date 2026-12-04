import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { readUncertainWhatsAppCosts } from "@/db/whatsapp-cost-reconciliation";
import { verifiedSession } from "@/lib/workspace";
import { formatMicrodollars } from "@/lib/whatsapp/cost-format";
import { readWhatsAppRouteConfiguration } from "@/lib/whatsapp/delivery";
import { whatsappDailyBudget } from "@/lib/whatsapp/pricing";

async function readUsage(userId: string) {
  let authorized = false;
  return await getConnection().begin("isolation level repeatable read read only", async tx => {
    await tx`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    authorized = true;
    const groups = [];
    const unresolved = [];
    const budgets = [];
    const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
    if (routes === null) return { routingInvalid: true as const };
    const workspaceIds = new Set(routes.map(route => route.businessId));
    for (const workspaceId of workspaceIds) {
      await tx`select set_config('agentflow.business_id', ${workspaceId}, true)`;
      const [workspace] = await tx<{ name: string }[]>`select name from businesses where id=${workspaceId}`;
      if (!workspace) continue;
      const summary = await readUncertainWhatsAppCosts(tx, workspaceId);
      if (summary.uncertain_attempts > 0) unresolved.push({ workspaceId, name: workspace.name, ...summary });
      const usage = await tx<{
        business: string; assistant_id: string; assistant: string; model: string; price_version: string | null; attempts: number;
        input_tokens: string; output_tokens: string; estimated: string; held: string; unpriced: number; over_reservation: boolean;
      }[]>`
        select b.name as business,a.id as assistant_id,a.name as assistant,t.model,t.price_version,count(*)::int as attempts,
          coalesce(sum(t.input_tokens),0)::text as input_tokens,
          coalesce(sum(t.output_tokens),0)::text as output_tokens,
          coalesce(sum(t.estimated_cost_micros),0)::text as estimated,
          coalesce(sum(t.reserved_cost_micros) filter(where t.estimated_cost_micros is null),0)::text as held,
          count(*) filter(where t.reserved_cost_micros is null)::int as unpriced,
          coalesce(bool_or(t.estimated_cost_micros > t.reserved_cost_micros),false) as over_reservation
        from whatsapp_ai_attempts t join businesses b on b.id=t.business_id
        join agents a on a.business_id=t.business_id and a.id=t.agent_id
        where t.business_id=${workspaceId} and t.created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
        group by b.id,a.id,b.name,a.name,t.model,t.price_version order by b.name,a.name,t.model,t.price_version`;
      budgets.push({
        workspaceId,
        name: workspace.name,
        limit: whatsappDailyBudget(workspaceId),
        overReservation: usage.some(row => row.over_reservation),
        estimated: usage.reduce((total, row) => total + BigInt(row.estimated), BigInt(0)),
        held: usage.reduce((total, row) => total + BigInt(row.held), BigInt(0)),
        unresolvedCount: summary.uncertain_attempts,
      });
      groups.push(...usage.map(row => ({ ...row, key: `${workspaceId}-${row.assistant_id}-${row.model}-${row.price_version}` })));
    }
    unresolved.sort((a, b) => a.name.localeCompare(b.name) || a.workspaceId.localeCompare(b.workspaceId));
    budgets.sort((a, b) => a.name.localeCompare(b.name) || a.workspaceId.localeCompare(b.workspaceId));
    return { routingInvalid: false as const, groups, unresolved, budgets };
  }).catch((error: unknown) => {
    if (authorized && error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return undefined;
    throw error;
  });
}

async function openCostReport(form: FormData) {
  "use server";
  const workspace = z.uuid().safeParse(form.get("workspace"));
  if (!workspace.success) redirect("/admin/whatsapp-usage?lookup=invalid");
  redirect(`/admin/whatsapp-usage/${workspace.data}`);
}

type Props = PageProps<"/admin/whatsapp-usage">;

async function Usage({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session) notFound();
  const [report, { lookup }] = await Promise.all([readUsage(session.user.id), searchParams]);
  if (report === null) notFound();
  if (!report) return <main className="assistant-studio">
    <Link href="/admin">Platform administration</Link>
    <h1>WhatsApp AI usage</h1>
    <p role="alert">The usage report timed out. Reload this page to try again.</p>
  </main>;

  return <main className="assistant-studio">
    <Link href="/admin">Platform administration</Link>
    <h1>WhatsApp AI usage</h1>
    <section aria-labelledby="workspace-cost-lookup">
      <h2 id="workspace-cost-lookup">Find unresolved costs by workspace</h2>
      <form action={openCostReport}>
        <label>Workspace ID <input name="workspace" required maxLength={36} /></label>
        <button>Open unresolved costs</button>
      </form>
      {lookup === "invalid" && <p role="alert">Enter a valid workspace ID.</p>}
      <p>Find the workspace ID in <Link href="/admin/managed-workspaces">Managed workspaces</Link>. Managed workspace reports remain available after a route is removed.</p>
    </section>
    {report.routingInvalid ? <p role="alert">WhatsApp deployment routing settings are invalid. Route-based usage is unavailable.</p> : <>
    <p>Today in UTC across configured WhatsApp workspaces. Costs reflect configured rates and recorded usage.</p>
    <section aria-labelledby="daily-budgets">
      <h2 id="daily-budgets">Daily AI budgets</h2>
      <p>Today’s recorded usage includes estimates and outstanding reservations. A configured budget is required for automatic replies.</p>
      {report.budgets.length === 0 ? <p>No configured WhatsApp workspaces.</p> : <ul>
        {report.budgets.map(row => {
          const recorded = row.estimated + row.held;
          const remaining = row.limit === undefined ? undefined : BigInt(row.limit) - recorded;
          return <li key={row.workspaceId}>
            <strong>{row.name}</strong>
            <p>{formatMicrodollars(recorded)} recorded · {row.limit === undefined ? "No valid budget configured" : `${formatMicrodollars(row.limit)} daily limit`}</p>
            {remaining !== undefined && (remaining > BigInt(0)
              ? <p>{formatMicrodollars(remaining)} remaining today</p>
              : <p>Daily budget reached.</p>)}
            {row.held > BigInt(0) && <p>{formatMicrodollars(row.estimated)} estimated · {formatMicrodollars(row.held)} reserved today</p>}
            <p><Link href={`/admin/whatsapp-usage/${row.workspaceId}#daily-workspace-usage`}>View daily usage</Link></p>
            {row.unresolvedCount > 0 && <p><Link href={`/admin/whatsapp-usage/${row.workspaceId}`}>Review unresolved attempts</Link></p>}
            {row.overReservation && <p>An attempt exceeded its reservation. New AI generation is blocked for the rest of the UTC day.</p>}
          </li>;
        })}
      </ul>}
    </section>
    {report.groups.length === 0 ? <p>No WhatsApp AI attempts recorded today.</p> : report.groups.map(row => (
      <section key={row.key}>
        <h2>{row.business} · {row.assistant}</h2>
        <p>{row.model}{row.price_version ? ` · Rate version ${row.price_version}` : ""}</p>
        <p>{row.attempts} attempts · {row.input_tokens} input tokens · {row.output_tokens} output tokens</p>
        <p>Estimated {formatMicrodollars(row.estimated)} · Reserved {formatMicrodollars(row.held)}</p>
        {row.unpriced > 0 && <p>{row.unpriced} attempts recorded without prices.</p>}
      </section>
    ))}
    <section aria-labelledby="unresolved-costs">
      <h2 id="unresolved-costs">Unresolved AI costs</h2>
      <p>Uncertain attempts across all dates for configured WhatsApp workspaces. Reserved amounts are estimates held at execution time.</p>
      {report.unresolved.length === 0 ? <p>No unresolved attempts.</p> : <ul>
        {report.unresolved.map(row => <li key={row.workspaceId}>
          <Link href={`/admin/whatsapp-usage/${row.workspaceId}`}>{row.name}</Link>
          <p>{row.uncertain_attempts} uncertain attempts · {formatMicrodollars(row.reserved_micros)} reserved</p>
          {row.oldest_attempt_date && <p>Oldest attempt {row.oldest_attempt_date} UTC</p>}
          {row.unpriced_attempts > 0 && <p>{row.unpriced_attempts} attempts without a recorded reservation.</p>}
        </li>)}
      </ul>}
    </section>
    </>}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading WhatsApp usage…</p>}><Usage {...props} /></Suspense>;
}
