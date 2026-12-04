import { eq, sql } from "drizzle-orm";
import { ArrowLeft, ArrowRight, Bot, Check, Link2, MessageCircle } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TenantAccessDenied } from "@/db";
import { agents, businesses } from "@/db/schema";
import { withWorkspaceRoles } from "../assistant/store";
import { credentialEncryptionAvailable, openCredential } from "@/lib/assistant/credential-vault";
import { whatsappAutomationEnabled } from "@/lib/whatsapp/automation";
import { whatsappCredentialRef, whatsappCredentialRevision, whatsappToken } from "@/lib/whatsapp/credentials";
import { readWhatsAppRouteConfiguration } from "@/lib/whatsapp/delivery";
import { saveWhatsAppCredential, saveWhatsAppSetup } from "./actions";

type Props = PageProps<"/workspaces/[businessId]/whatsapp">;

function setupReadTimedOut(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return [error, cause].some(value => value instanceof Error && "code" in value &&
    (value.code === "55P03" || value.code === "57014"));
}

async function readWhatsAppSetup(businessId: string) {
  let authorized = false;
  return withWorkspaceRoles(businessId, ["Owner"], async ({ tx }) => {
    authorized = true;
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const [business] = await tx.select({
      name: businesses.name,
      draft: businesses.whatsappSetup,
      suspended: businesses.whatsappSuspended,
      assistantReady: sql<boolean>`exists (select 1 from ${agents} where ${agents.businessId}=${businessId}
        and ${agents.active} and ${agents.publishedVersion} is not null)`,
    })
      .from(businesses).where(eq(businesses.id, businessId));
    const credentialRows = await tx.execute<{ id: string; phone: string; stored: boolean; encrypted_key: string | null; key_version: string | null; credential_ref: string | null; assigned_agents: string[]; inbound_recorded: boolean; delivery_recorded: boolean }>(sql`
      select c.id,c.external_account_id as phone,s.channel_id is not null as stored,
        s.encrypted_key,s.key_version,c.credential_ref,
        array(select a.id::text from agent_channels ac
          join agents a on a.business_id=ac.business_id and a.id=ac.agent_id
          where ac.business_id=c.business_id and ac.channel_id=c.id and a.active and a.published_version is not null) as assigned_agents,
        exists (select 1 from whatsapp_inbound_events e
          where e.business_id=c.business_id and e.channel_id=c.id) as inbound_recorded,
        exists (select 1 from conversations thread
          join messages m on m.business_id=thread.business_id and m.conversation_id=thread.id
          join whatsapp_outbox o on o.business_id=m.business_id and o.message_id=m.id
          join message_delivery_events e on e.business_id=m.business_id and e.message_id=m.id
          where thread.business_id=c.business_id and thread.channel_id=c.id and m.direction='outbound'
            and e.status in ('delivered','read')) as delivery_recorded
      from channel_connections c left join whatsapp_channel_credentials s
        on s.business_id=c.business_id and s.channel_id=c.id
      where c.business_id=${businessId} and c.provider='whatsapp' order by c.created_at,c.id`);
    const channels = credentialRows.map(({ encrypted_key, key_version, credential_ref, ...channel }) => {
      const value = encrypted_key ? openCredential(whatsappCredentialRef(businessId, channel.id), { encrypted_key, key_version }) : undefined;
      const readable = whatsappToken.safeParse(value).success;
      return {
        ...channel,
        referenced: credential_ref !== null,
        revision: whatsappCredentialRevision(credential_ref, channel.stored ? { encrypted_key, key_version } : undefined),
        encrypted: encrypted_key !== null,
        readable,
        invalidFormat: value !== undefined && !readable,
      };
    });
    const credentialHistory = await tx.transaction(historyTx => historyTx.execute<{
      id: string; action: string; target_id: string | null; membership_id: string | null; occurred_at: string;
    }>(sql`
      select id,action,target_id,membership_id,
        to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') as occurred_at
      from audit_events where business_id=${businessId}
        and action in ('whatsapp.credential.rotate','whatsapp.credential.revoke')
      order by created_at desc,id desc limit 15`)).catch((error: unknown) => {
      if (setupReadTimedOut(error)) return undefined;
      throw error;
    });
    return { business, channels, credentialHistory };
  }).catch((error: unknown) => {
    if (error instanceof TenantAccessDenied) notFound();
    if (authorized && setupReadTimedOut(error)) return undefined;
    throw error;
  });
}

async function Setup({ params, searchParams }: Props) {
  const [{ businessId }, { setup, credential }] = await Promise.all([params, searchParams]);
  const data = await readWhatsAppSetup(businessId);
  if (!data) return <main className="channel-setup">
    <Link className="channel-back" href={`/dashboard?businessId=${businessId}`}>Workspace overview</Link>
    <h1>WhatsApp setup</h1>
    <p role="alert">WhatsApp setup could not be loaded. Reload this page to try again.</p>
  </main>;
  const { business, channels, credentialHistory } = data;
  const phoneSuffixes = new Map(channels.map(channel => [channel.id, channel.phone.slice(-4)]));
  if (!business) notFound();

  const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  const routeByPhone = new Map((routes ?? [])
    .filter(route => route.businessId === businessId).map(route => [route.phoneNumberId, route]));
  const encryptionAvailable = credentialEncryptionAvailable();
  const manageable = channels.filter(channel => channel.referenced || channel.stored || routeByPhone.has(channel.phone));
  const routeForDraftNumber = business.draft && routeByPhone.get(business.draft.phoneNumberId);
  const draftRoute = routeForDraftNumber?.accountId === business.draft?.accountId ? routeForDraftNumber : undefined;
  const routedChannel = channels.find(channel => channel.phone === draftRoute?.phoneNumberId);
  const assigned = draftRoute?.agentId && routedChannel?.assigned_agents.includes(draftRoute.agentId);
  const connection = routes === null ? "WhatsApp connection temporarily unavailable"
    : !draftRoute ? "Awaiting platform route authorization"
    : !draftRoute.agentId ? "Awaiting a published assistant assignment"
    : !routedChannel ? "Awaiting channel registration"
    : !assigned ? "Awaiting a published assistant assignment"
    : "Channel and assistant configured";

  const base = `/workspaces/${businessId}`;
  const next = (() => {
    if (business.suspended) return {
      title: "WhatsApp service is paused",
      detail: "Contact your AgentFlow onboarding representative to resume service before running a delivery test.",
    };
    if (!business.assistantReady) return {
      title: "Publish an AI employee",
      detail: "Test a draft and publish it before connecting the employee to your business number.",
      href: `${base}/assistant`, label: "Open AI employee studio",
    };
    if (!business.draft) return {
      title: "Add your WhatsApp account details",
      detail: "Enter your Meta business account and phone number IDs.",
      href: "#account-details", label: "Go to account details",
    };
    if (!assigned || !routedChannel) return {
      title: "Complete channel setup",
      detail: "Your account details are saved. Contact your AgentFlow onboarding representative to complete the connection.",
    };
    if (!routedChannel.readable) return {
      title: "Check your sending credential",
      detail: "Complete the credential check before attempting an outbound test.",
      href: "#channel-credentials", label: "Review channel credentials",
    };
    if (!routedChannel.inbound_recorded || !routedChannel.delivery_recorded) return {
      title: routedChannel.inbound_recorded ? "Verify an outbound reply" : "Verify an inbound message",
      detail: "Use an approved test conversation. Check the inbox and wait for a delivery receipt before using the channel with customers.",
      href: `${base}/inbox`, label: "Open conversations",
    };
    return {
      title: "Inbound and outbound activity recorded",
      detail: "Review the recorded conversation and confirm service is approved before using the channel with customers.",
      href: `${base}/inbox`, label: "Open conversations",
    };
  })();
  return (
    <main className="channel-setup">
      <Link className="channel-back" href={`/dashboard?businessId=${businessId}`}><ArrowLeft size={17} /> Workspace overview</Link>
      <div className="channel-heading">
        <span className="channel-icon"><MessageCircle size={25} aria-hidden="true" /></span>
        <div><h1>WhatsApp setup</h1><p>{business.name}</p></div>
      </div>
      {business.suspended && <p className="alert-card" role="status">WhatsApp replies are paused. Messages already sent to WhatsApp may still be delivered. Contact your AgentFlow onboarding representative to resume service.</p>}
      <section className="channel-card channel-next" aria-labelledby="channel-next">
        <h2 id="channel-next">{next.title}</h2>
        <p>{next.detail}</p>
        {next.href && (next.href.startsWith("#") ? <a className="channel-button" href={next.href}>{next.label}</a>
          : <Link className="channel-button" href={next.href}>{next.label}</Link>)}
      </section>
      <div className="channel-grid">
        <section className="channel-card" aria-labelledby="account-details">
          <h2 id="account-details">Business account details</h2>
          <p>In Meta’s WhatsApp API Setup screen, copy the business account ID and phone number ID.</p>
          <form key={business.draft ? JSON.stringify(business.draft) : "new-draft"} action={saveWhatsAppSetup.bind(null, businessId, business.draft)}>
            <label>WhatsApp Business Account ID
              <input name="accountId" inputMode="numeric" pattern="[0-9]{5,32}" required defaultValue={business.draft?.accountId} />
            </label>
            <label>Phone number ID
              <input name="phoneNumberId" inputMode="numeric" pattern="[0-9]{5,32}" required defaultValue={business.draft?.phoneNumberId} />
              <small className="hint">Use the ID shown in Meta’s API Setup screen.</small>
            </label>
            {setup === "busy" && <p role="alert">Saving setup details timed out. Try again.</p>}
            {setup === "stale" && <p role="alert">The WhatsApp setup changed after this page opened. Review the current details before saving.</p>}
            {setup === "invalid" && <p role="alert">Enter both numeric IDs. Each ID must be 5–32 digits.</p>}
            <button className="channel-button">Save setup details <ArrowRight size={17} aria-hidden="true" /></button>
            {setup === "saved" && business.draft && <p role="status">Setup details saved.</p>}
          </form>
        </section>
        <aside className="channel-card channel-progress" aria-labelledby="setup-progress">
          <h2 id="setup-progress">Setup progress</h2>
          <ol className="channel-checklist">
            <li><Check size={18} aria-hidden="true" /><p><strong>Workspace created</strong><span>{business.name}</span></p></li>
            <li><Bot size={18} aria-hidden="true" /><p><strong>{business.assistantReady ? "Assistant published" : "Prepare your assistant"}</strong><Link href={`${base}/assistant`}>Manage AI employees</Link></p></li>
            <li aria-current={!business.draft ? "step" : undefined}><MessageCircle size={18} aria-hidden="true" /><p><strong>{business.draft ? "Account details saved" : "Add account details"}</strong><span>{business.draft ? "Draft saved for onboarding." : "Enter your account details to start setup."}</span></p></li>
            {business.draft && <li aria-current="step">
              <Link2 size={18} aria-hidden="true" />
              <p><strong>{connection}</strong>
                {routes === null && <span>Your account details are saved. Contact your AgentFlow onboarding representative about the connection.</span>}
                {draftRoute && assigned && <span>{business.suspended
                  ? "Automatic replies are paused with WhatsApp service."
                  : whatsappAutomationEnabled(draftRoute)
                    ? "Automatic replies are enabled in configuration."
                    : "Automatic replies are disabled in configuration."}</span>}
                {routedChannel && !routedChannel.readable && <span>{
                  routedChannel.invalidFormat ? "The stored token format is invalid. Save a replacement in Channel credentials."
                    : routedChannel.encrypted ? "The stored token cannot be decrypted. Check channel credentials."
                    : routedChannel.stored ? "The token is revoked in AgentFlow. Save a new token to restore sending."
                    : routedChannel.referenced ? "A deployment credential reference is present. Confirm its configuration with your onboarding representative."
                    : "Save a WhatsApp token under Channel credentials before sending replies."
                }</span>}
                {routedChannel && <span>{routedChannel.inbound_recorded
                  ? "Inbound message recorded for this number."
                  : "No inbound message recorded for this number yet."}</span>}
                {routedChannel && <span>{routedChannel.delivery_recorded
                  ? "Outbound delivery receipt recorded for this number."
                  : "No outbound delivery receipt recorded for this number yet."}</span>}
              </p>
            </li>}
          </ol>
        </aside>
      </div>
      {manageable.length > 0 && (
        <section className="channel-card" aria-labelledby="channel-credentials">
          <h2 id="channel-credentials">Channel credentials</h2>
          <p>Store or revoke a credential for a configured number. Saving a token does not verify it with Meta.</p>
          {credential === "saved" && <p role="status">Encrypted WhatsApp credential saved.</p>}
          {credential === "revoked" && <p role="status">WhatsApp credential revoked in AgentFlow. Queued replies were blocked.</p>}
          {credential === "busy" && <p role="alert">The credential change timed out. Check the current status and try again.</p>}
          {credential === "stale" && <p role="alert">This credential changed after the page opened. Check its current status before trying again.</p>}
          {credential === "invalid" && <p role="alert">Choose a credential action and enter a valid token or confirm revocation.</p>}
          {credential === "channel" && <p role="alert">The platform must configure this channel before a token can be saved.</p>}
          {(credential === "unavailable" || (!encryptionAvailable && manageable.some(channel => routeByPhone.has(channel.phone)))) &&
            <p role="alert">Credential encryption is unavailable. Contact your AgentFlow onboarding representative before entering a new token.</p>}
          {manageable.map(channel => <section key={channel.id} className="channel-credential-entry">
            <h3>Phone number ID ending in {channel.phone.slice(-4)}</h3>
            <p>{channel.encrypted ? (channel.readable ? "Encrypted credential stored and readable" : channel.invalidFormat ? "Stored credential format is invalid" : "Stored credential cannot be decrypted") : channel.stored ? "Revoked" : channel.referenced ? "Deployment credential reference present" : "No credential stored"}</p>
            {encryptionAvailable && routeByPhone.has(channel.phone) && (
              <form action={saveWhatsAppCredential.bind(null, businessId, channel.id, channel.revision)}>
                <label>New WhatsApp token<input type="password" name="token" required maxLength={2048} autoComplete="off" /></label>
                <button className="channel-button" name="action" value="rotate">Save encrypted token</button>
              </form>
            )}
            {(!channel.stored || channel.encrypted) && (channel.referenced || channel.encrypted) && (
              <form action={saveWhatsAppCredential.bind(null, businessId, channel.id, channel.revision)}>
                <label><input type="checkbox" name="confirm" required /> Block this credential in AgentFlow</label>
                <button className="secondary" name="action" value="revoke">Revoke WhatsApp token</button>
              </form>
            )}
          </section>)}
        </section>
      )}
      {credentialHistory === undefined && <p role="status">Recent credential changes could not be loaded. Reload this page to try again.</p>}
      {credentialHistory && credentialHistory.length > 0 && <section className="channel-card" aria-labelledby="credential-history">
        <h2 id="credential-history">Recent credential changes</h2>
        <ul className="whatsapp-received-list">
          {credentialHistory.map(event => {
            const suffix = event.target_id && phoneSuffixes.get(event.target_id);
            return <li key={event.id}>
              <strong>{event.action === "whatsapp.credential.rotate" ? "Token rotated" : "Token revoked"}</strong>
              <time dateTime={event.occurred_at}>{event.occurred_at.replace("T", " ").replace("Z", " UTC")}</time>
              {suffix && <p>Phone number ID ending in {suffix}</p>}
              {event.membership_id && <details><summary>Operator membership ID</summary><code>{event.membership_id}</code></details>}
            </li>;
          })}
        </ul>
      </section>}
    </main>
  );
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading WhatsApp setup…</p>}><Setup {...props} /></Suspense>;
}
