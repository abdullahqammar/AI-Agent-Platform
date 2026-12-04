import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { readWhatsAppRouteConfiguration } from "@/lib/whatsapp/delivery";
import { featureReleaseAndPreference } from "@/lib/feature-availability";
import { createWorkspaceEntitlementReader, type WorkspaceEntitlement } from "@/lib/workspace-entitlements";
import { verifiedSession } from "@/lib/workspace";
import { changeManagedWhatsAppService, provisionManagedWorkspace, registerWhatsAppChannel } from "./actions";

type Props = PageProps<"/admin/managed-workspaces">;

const pageSize = 25;

const featureLabels = {
  "local-inference": "Local inference",
  "whatsapp-automation": "WhatsApp automation",
};

function WorkspaceEntitlements({ businessId, entitlement }: { businessId: string; entitlement: WorkspaceEntitlement }) {
  const { released, preferred } = featureReleaseAndPreference("whatsapp-automation", businessId);
  const granted = entitlement.features.includes("whatsapp-automation");
  const labels = {
    direct: "Direct workspace grants",
    unassigned: "No entitlements assigned",
    "missing-plan": "Assigned plan is missing from the catalog",
    invalid: "Deployment entitlement settings are incomplete or invalid",
  };
  return <>
    <p>{entitlement.source === "plan" ? <>Plan <code>{entitlement.plan}</code></> : labels[entitlement.source]}
    {entitlement.features.length > 0 && <> · {entitlement.features.map(feature => featureLabels[feature]).join(", ")}</>}
    {entitlement.source === "plan" && entitlement.features.length === 0 && " · No feature grants"}</p>
    <p>WhatsApp automation controls · {released ? "released" : "release disabled"} · {granted ? "granted" : "grant missing"} · {preferred ? "preference enabled" : "preference disabled"}</p>
  </>;
}

async function readRegister(userId: string, page: number, workspaceId: string | undefined, invalidLookup: boolean) {
  const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  const routeByPhone = new Map((routes ?? []).map(route => [route.phoneNumberId, route]));
  let authorized = false;
  return getConnection().begin("isolation level repeatable read read only", async tx => {
    await tx`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    authorized = true;
    const provisioned = invalidLookup ? [] : await tx<{ business_id: string; created_date: string }[]>`
      select business_id,to_char(created_at at time zone 'UTC','YYYY-MM-DD') as created_date from managed_workspace_provisions
      ${workspaceId ? tx`where business_id=${workspaceId}` : tx``}
      order by created_at desc,business_id limit ${pageSize + 1} offset ${(page - 1) * pageSize}`;
    const rows = [];
    for (const provision of provisioned.slice(0, pageSize)) {
      const businessId = provision.business_id;
      await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
      const [workspace] = await tx<{
        name: string;
        draft: { accountId: string; phoneNumberId: string } | null;
        suspended: boolean;
        service_epoch: number;
        assistant_count: number;
        published_count: number;
        disabled_count: number;
        channels: { phone: string; credential_ref_set: boolean; credential_revoked: boolean; published_agent_ids: string[] }[];
      }[]>`
        select b.name,b.whatsapp_setup as draft,b.whatsapp_suspended as suspended, b.whatsapp_service_epoch as service_epoch, stats.*,
          coalesce((
            select jsonb_agg(jsonb_build_object(
              'phone',ch.external_account_id,'credential_ref_set',ch.credential_ref is not null,
              'credential_revoked',secret.channel_id is not null and secret.encrypted_key is null,
              'published_agent_ids',array(select a.id::text from agent_channels ac
                join agents a on a.business_id=ac.business_id and a.id=ac.agent_id
                where ac.business_id=ch.business_id and ac.channel_id=ch.id and a.active and a.published_version is not null)
            ))
            from channel_connections ch left join whatsapp_channel_credentials secret
              on secret.business_id=ch.business_id and secret.channel_id=ch.id
            where ch.business_id=b.id and ch.provider='whatsapp'
          ),'[]'::jsonb) as channels
        from businesses b
        cross join lateral (
          select count(*)::int as assistant_count,
            count(*) filter (where active and published_version is not null)::int as published_count,
            count(*) filter (where not active)::int as disabled_count
          from agents where business_id=b.id
        ) stats where b.id=${businessId}`;
      const matched = (workspace?.channels ?? []).filter(channel => {
        const route = routeByPhone.get(channel.phone);
        return route?.businessId === businessId && route.agentId && channel.published_agent_ids.includes(route.agentId);
      });
      const draftRoute = workspace?.draft && routeByPhone.get(workspace.draft.phoneNumberId);
      const hasMatchingDraftRoute = draftRoute?.businessId === businessId && Boolean(draftRoute.agentId) &&
        draftRoute.accountId === workspace?.draft?.accountId;
      const draftRegistered = Boolean(hasMatchingDraftRoute && matched.some(channel => channel.phone === draftRoute?.phoneNumberId));
      const registrationRoute = hasMatchingDraftRoute && !draftRegistered ? draftRoute : undefined;
      const [readyAssistant] = registrationRoute ? await tx`
        select 1 from agents a join agent_configurations cfg
          on cfg.business_id=a.business_id and cfg.agent_id=a.id and cfg.version=a.published_version
        where a.business_id=${businessId} and a.id=${registrationRoute.agentId ?? null} and a.active` : [];
      rows.push({ businessId, createdDate: provision.created_date, name: workspace?.name ?? "Workspace unavailable",
        assistantCount: workspace?.assistant_count ?? 0, publishedCount: workspace?.published_count ?? 0,
        disabledCount: workspace?.disabled_count ?? 0,
        available: Boolean(workspace), serviceEpoch: workspace?.service_epoch ?? 0, suspended: workspace?.suspended ?? false,
        hasDraft: Boolean(workspace?.draft), routeCount: matched.length,
        draftRegistered, assistantRequired: Boolean(registrationRoute && !readyAssistant),
        registrationTarget: readyAssistant && registrationRoute
          ? { accountId: registrationRoute.accountId, phoneNumberId: registrationRoute.phoneNumberId, agentId: registrationRoute.agentId }
          : undefined,
        credentialCount: matched.filter(channel => channel.credential_ref_set && !channel.credential_revoked).length,
        revokedCredentialCount: matched.filter(channel => channel.credential_revoked).length });
    }
    return { workspaces: rows, hasNext: provisioned.length > pageSize, routingInvalid: routes === null };
  }).catch((error: unknown) => {
    if (authorized && error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return undefined;
    throw error;
  });
}

async function ManagedWorkspaces({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session) notFound();
  const { result, page: pageParam, workspace } = await searchParams;
  const lookup = typeof workspace === "string" ? workspace.trim() : "";
  const requested = z.uuid().safeParse(lookup);
  const page = !lookup && typeof pageParam === "string" && /^[1-9][0-9]{0,7}$/.test(pageParam) ? Number(pageParam) : 1;
  const register = await readRegister(session.user.id, page, requested.data, Boolean(lookup && !requested.success));
  if (register === null) notFound();
  if (!register) return <main className="assistant-studio managed-console">
    <Link href="/admin">Platform administration</Link>
    <h1>Managed workspaces</h1>
    <p role="alert">The workspace register timed out. Reload this page to try again.</p>
  </main>;
  const { workspaces, hasNext, routingInvalid } = register;
  const readEntitlement = createWorkspaceEntitlementReader();
  return <main className="assistant-studio managed-console">
    <Link href="/admin">Platform administration</Link>
    <h1>Managed workspaces</h1>
    {routingInvalid && <p role="alert">WhatsApp deployment routing settings are invalid. Correct the route list before registering channels.</p>}
    <p>Ask the customer to sign in, open Your workspaces, and generate a managed setup code.</p>
    {result === "created" && <p role="status">Workspace created. The customer can open it from Your workspaces.</p>}
    {result === "provisioning-busy" && <p role="alert">Workspace creation timed out. Retry with the same setup code if it is still valid.</p>}
    {result === "used" && <p role="status">This setup code has already been used.</p>}
    {result === "invalid" && <p role="alert">Check the workspace details, the customer’s email, and whether their code is still valid.</p>}
    {result === "suspended" && <p role="status">WhatsApp service paused. Queued replies were blocked.</p>}
    {result === "service-stale" && <p role="alert">WhatsApp service changed after this page opened. Review the current status before trying again.</p>}
    {result === "busy" && <p role="alert">The service change timed out. Check the current state and try again.</p>}
    {result === "resumed" && <p role="status">WhatsApp service resumed. Previously blocked replies stay blocked.</p>}
    {result === "registered" && <p role="status">WhatsApp channel registered. Live verification is still pending.</p>}
    {result === "registration-stale" && <p role="alert">This WhatsApp setup changed after the page opened. Review the current setup before registering.</p>}
    {result === "registration-busy" && <p role="alert">Channel registration timed out. Try again.</p>}
    {result === "already-registered" && <p role="status">This WhatsApp channel is already registered.</p>}
    {result === "route-required" && <p role="alert">The customer’s setup draft must match a platform-authorized route.</p>}
    {result === "assistant-required" && <p role="alert">Publish and enable the assistant assigned to this route before registering it.</p>}
    {result === "channel-unavailable" && <p role="alert">This number is unavailable for registration.</p>}
    <div className="managed-console-grid">
    <section aria-labelledby="provision-workspace">
      <h2 id="provision-workspace">Provision customer workspace</h2>
      <form action={provisionManagedWorkspace}>
        <label>Customer email<input name="email" type="email" required maxLength={254} /></label>
        <label>Managed setup code<textarea name="code" required maxLength={1024} autoComplete="off" spellCheck={false} /></label>
        <label>Business name<input name="businessName" required maxLength={160} /></label>
        <label>Location name<input name="locationName" required maxLength={160} /></label>
        <label>Timezone<input name="timezone" required defaultValue="UTC" /></label>
        <label>Address <span className="optional">(optional)</span><input name="address" maxLength={500} /></label>
        <button>Create managed workspace</button>
      </form>
    </section>
    <section aria-labelledby="managed-register">
      <h2 id="managed-register">{lookup ? "Managed workspace lookup" : "Recent managed workspaces"}</h2>
      <p>Entitlements come from deployment settings. Feature access also requires platform release and workspace preference.</p>
      <form action="/admin/managed-workspaces" method="get">
        <label>Workspace ID<input name="workspace" defaultValue={lookup.slice(0, 36)} maxLength={36} required /></label>
        <button>Find managed workspace</button>
        {lookup && <Link href="/admin/managed-workspaces">Show recent workspaces</Link>}
      </form>
      {lookup && !requested.success && <p role="alert">Enter a valid workspace ID.</p>}
      {workspaces.length === 0 ? (
        !lookup || requested.success ? <p>{lookup
          ? "No managed workspace matches this ID."
          : page === 1 ? "No managed workspaces have been provisioned yet." : "No managed workspaces on this page."}</p> : null
      ) : (
        <ul className="whatsapp-received-list">
          {workspaces.map(workspace => <li key={workspace.businessId}>
            <strong>{workspace.name}</strong>
            <time dateTime={workspace.createdDate}>{workspace.createdDate} UTC</time>
            {workspace.routeCount > 0 && <p>
              {workspace.routeCount} configured routes with published assistants · {workspace.credentialCount} credential references present
              {workspace.revokedCredentialCount > 0 && ` · ${workspace.revokedCredentialCount} revoked`}
            </p>}
            {!routingInvalid && workspace.hasDraft && !workspace.draftRegistered && <p>{workspace.registrationTarget
              ? "WhatsApp route matched · channel registration pending"
              : workspace.assistantRequired
                ? "WhatsApp route matched · publish and enable the assigned assistant"
                : "WhatsApp setup draft saved · matching route needed"}</p>}
            {!routingInvalid && !workspace.hasDraft && workspace.routeCount === 0 && <p>WhatsApp setup pending</p>}
            {workspace.available && <p>
              Assistants · {workspace.assistantCount} total · {workspace.publishedCount} enabled and published
              {" · "}{workspace.assistantCount - workspace.publishedCount - workspace.disabledCount} enabled drafts
              {" · "}{workspace.disabledCount} disabled
            </p>}
            {workspace.available && workspace.routeCount > 0 && <p>
              <Link href={`/admin/whatsapp-operations?workspace=${workspace.businessId}`}>View WhatsApp queue</Link>
            </p>}
            {workspace.available && <p><Link href={`/admin/whatsapp-usage/${workspace.businessId}`}>Review unresolved AI costs</Link></p>}
            {workspace.available && <WorkspaceEntitlements businessId={workspace.businessId} entitlement={readEntitlement(workspace.businessId)} />}
            {workspace.available && (
              <form className="managed-service-control" action={changeManagedWhatsAppService.bind(null, workspace.businessId, workspace.serviceEpoch, page, requested.data)}>
                <span>{workspace.suspended ? "WhatsApp paused" : "WhatsApp service allowed"}</span>
                <button name="action" value={workspace.suspended ? "resume" : "pause"}>
                  {workspace.suspended ? "Resume WhatsApp" : "Pause WhatsApp"}
                </button>
                <small>{workspace.suspended
                  ? "Resuming keeps previously blocked replies blocked."
                  : "Pausing blocks queued replies. Replies already submitted to WhatsApp may still be delivered."}</small>
              </form>
            )}
            {workspace.registrationTarget && (
              <form action={registerWhatsAppChannel.bind(null, workspace.businessId, workspace.registrationTarget, page, requested.data)}>
                <button>Register WhatsApp channel</button>
              </form>
            )}
            {workspace.available && <Link href={`/admin/managed-workspaces/${workspace.businessId}/audit`}>WhatsApp audit history</Link>}
            <details><summary>Workspace ID</summary><code>{workspace.businessId}</code></details>
          </li>)}
        </ul>
      )}
      {(page > 1 || hasNext) && <nav aria-label="Managed workspace pages">
        {page > 1 && <p><Link href={`?page=${page - 1}`}>Previous page</Link></p>}
        {hasNext && <p><Link href={`?page=${page + 1}`}>Next page</Link></p>}
      </nav>}
    </section>
    </div>
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading managed setup…</p>}><ManagedWorkspaces {...props} /></Suspense>;
}
