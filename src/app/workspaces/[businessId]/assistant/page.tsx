import { randomUUID } from "node:crypto";
import { latestFacts } from "../knowledge/library";
import { configuredWhatsAppConversationRoute } from "@/lib/whatsapp/delivery";
import { whatsappAutomationEnabled } from "@/lib/whatsapp/automation";
import { changeWhatsAppMode } from "../inbox/automation";
import { reviewWhatsAppPreference } from "../inbox/preferences";
import { preferenceRetentionDays, preferredLanguages } from "@/lib/whatsapp/preferences";
import { respond } from "../inbox/respond";
import Link from "next/link";
import { Fragment, Suspense } from "react";
import { notFound } from "next/navigation";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { TenantAccessDenied } from "@/db";
import { approvedModel, assistantConfig, businessTemplate, modelCatalog, usesRetiredModel } from "@/lib/assistant/config";
import { act } from "./actions";
import { Editor, SendMessage } from "./editor";
import { enforceManagedModel } from "@/lib/assistant/managed-model";
import { asAssistantManager, usesManagedModel } from "./store";

const measuredUsage = z.object({
  model: approvedModel,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

const whatsappDeliveryLabels = new Map([
  ["queued", "Queued for sending"],
  ["uncertain", "Delivery unconfirmed. Wait for a receipt before sending another reply."],
  ["accepted", "Accepted by WhatsApp"],
  ["sent", "Sent by WhatsApp"],
  ["delivered", "Delivered"],
  ["read", "Read"],
  ["blocked", "Sending blocked"],
  ["failed", "Delivery failed"],
]);

const uncertainReplyNotice = "Wait for WhatsApp to confirm the previous delivery before queueing another reply.";

const messagePageSize = 50;
const threadPageSize = 40;
const historyCursor = z.tuple([z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith("0000")), z.uuid()]);

type Props = PageProps<"/workspaces/[businessId]/assistant">;
async function readStudio(businessId: string, selection: {
  agent?: string; thread?: string;
  cursor?: z.infer<typeof historyCursor>; threadCursor?: z.infer<typeof historyCursor>;
}) {
  const { agent, thread, cursor, threadCursor } = selection;
  let authorized = false;
  return asAssistantManager(businessId, async ({ tx, membershipId }) => {
    authorized = true;
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const agents = await tx.execute(
      sql`select id,name,active,published_version,tested_version from agents order by created_at`,
    );
    const versions = agent
      ? await tx.execute(
          sql`select version,settings from agent_configurations where agent_id=${agent} order by version desc`,
        )
      : [];
    const conversationQuery = sql`select c.id,c.agent_version,c.needs_human,c.automation_epoch,c.test_mode,c.closed_at,u.name,ch.provider,ch.external_account_id,b.whatsapp_suspended,
      to_char(c.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as opened_at
      from conversations c
      join businesses b on b.id=c.business_id
      join customers u on u.business_id=c.business_id and u.id=c.customer_id
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where c.business_id=${businessId} and c.agent_id=${agent} and c.agent_version is not null`;
    const threads = agent ? await tx.execute(sql`${conversationQuery}
      ${threadCursor ? sql`and (c.created_at,c.id)<(${threadCursor[0]}::timestamptz,${threadCursor[1]}::uuid)` : sql``}
      order by c.created_at desc,c.id desc limit ${threadPageSize + 1}`) : [];
    const selected = threads.find(t => t.id === thread) ?? (agent && thread
      ? (await tx.execute(sql`${conversationQuery} and c.id=${thread}`))[0] : undefined);
    const messages = selected
      ? await tx.execute(
          sql`select m.id,m.direction,m.body,
            to_char(m.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as message_at,m.usage,m.knowledge_indexes,m.staff_membership_id,s.display_name,coalesce((select e.status::text from message_delivery_events e
            where e.business_id=m.business_id and e.message_id=m.id
            order by case e.status when 'read' then 4 when 'delivered' then 3 when 'failed' then 2 when 'sent' then 1 else 0 end desc,
              e.occurred_at desc limit 1),o.state) as whatsapp_state from messages m left join whatsapp_outbox o on o.business_id=m.business_id and o.message_id=m.id left join business_memberships s on s.business_id=m.business_id and s.id=m.staff_membership_id where m.business_id=${businessId} and m.conversation_id=${thread}
            ${cursor ? sql`and (m.occurred_at,m.id)<(${cursor[0]}::timestamptz,${cursor[1]}::uuid)` : sql``}
            order by m.occurred_at desc,m.id desc limit ${messagePageSize + 1}`,
        )
      : [];
    const [assignment] = selected?.needs_human ? await tx.execute<{ id: string; reply_window_open: boolean; pending_delivery: boolean; uncertain_delivery: boolean; generation_running: boolean }>(sql`
      select a.id, ${selected.provider === "whatsapp" ? sql`exists (
        select 1 from messages m where m.business_id=a.business_id and m.conversation_id=a.conversation_id
          and m.direction='inbound' and m.occurred_at between now()-interval '24 hours' and now()
      )` : sql`true`} as reply_window_open,
      ${selected.provider === "whatsapp" ? sql`exists (
        select 1 from messages m join whatsapp_outbox o on o.business_id=m.business_id and o.message_id=m.id
        where m.business_id=a.business_id and m.conversation_id=a.conversation_id and o.state in ('queued','uncertain')
      )` : sql`false`} as pending_delivery,
      ${selected.provider === "whatsapp" ? sql`exists (
        select 1 from messages m join whatsapp_outbox o on o.business_id=m.business_id and o.message_id=m.id
        where m.business_id=a.business_id and m.conversation_id=a.conversation_id and o.state='uncertain'
      )` : sql`false`} as uncertain_delivery,
      ${selected.provider === "whatsapp" ? sql`exists (
        select 1 from messages m join whatsapp_ai_attempts attempt
          on attempt.business_id=m.business_id and attempt.source_message_id=m.id
        where m.business_id=a.business_id and m.conversation_id=a.conversation_id and attempt.state='running'
      )` : sql`false`} as generation_running
      from conversation_assignments a where a.business_id=${businessId} and a.conversation_id=${thread}
        and a.membership_id=${membershipId} and a.ended_at is null`) : [];
    const [preference] = selected?.provider === "whatsapp" ? await tx.execute<{ id: string; language: string; expired: boolean; expires_at: string }>(sql`
      select p.id,p.language,p.expires_at<=now() as expired,
        to_char(p.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as expires_at
      from whatsapp_customer_preferences p
      join conversations c on c.business_id=p.business_id and c.customer_id=p.customer_id
        and c.channel_id=p.channel_id and c.agent_id=p.agent_id
      where c.business_id=${businessId} and c.id=${thread}`) : [];
    const facts = await latestFacts(tx, businessId);
    return { agents, versions, threads, selected, messages, assignment, facts, preference, managed: await usesManagedModel(tx, businessId) };
  }).catch((error) => {
    if (error instanceof TenantAccessDenied) notFound();
    const cause = error instanceof Error ? error.cause : undefined;
    if (authorized && cause instanceof Error && "code" in cause &&
        (cause.code === "55P03" || cause.code === "57014")) return undefined;
    throw error;
  });
}

async function Studio({ params, searchParams }: Props) {
  const { businessId } = await params;
  const query = await searchParams;
  const ids = z
    .object({
      agent: z.uuid().optional(),
      thread: z.uuid().optional(),
      version: z.coerce.number().int().positive().optional(),
    })
    .safeParse(query);
  if (!ids.success) notFound();
  const { agent, thread, version } = ids.data;
  const parseCursor = (value: string | string[] | undefined) =>
    typeof value === "string" && value.length === 64 ? historyCursor.safeParse(value.split("_")).data : undefined;
  const cursor = parseCursor(query.beforeMessage);
  const threadCursor = parseCursor(query.beforeThread);
  if ((query.beforeMessage !== undefined && (!thread || !cursor)) ||
      (query.beforeThread !== undefined && (!agent || !threadCursor))) notFound();
  const base = `/workspaces/${businessId}/assistant`;
  const data = await readStudio(businessId, { agent, thread, cursor, threadCursor });
  if (!data) return <main className="assistant-studio">
    <Link href={`/workspaces/${businessId}/inbox`}>Staff handoffs</Link>
    <h1>AI employee studio</h1>
    <p role="alert">The assistant studio could not be loaded. Reload this page to try again.</p>
  </main>;
  const current = data.agents.find((a) => a.id === agent);
  const row =
    data.versions.find(
      (v) => v.version === (data.selected?.agent_version ?? version),
    ) ?? data.versions[0];
  if ((agent && !current) || (thread && !data.selected)) notFound();
  const settings = row?.settings;
  const retired = !data.managed && usesRetiredModel(settings);
  const config = assistantConfig.parse(enforceManagedModel(row ? (retired ? { ...settings, model: "qwen2.5:7b" } : settings) : businessTemplate, data.managed));
  const factsByKey = new Map(data.facts.map(fact => [fact.key, fact]));
  const hasWithdrawnSource = config.knowledge.some(({ shared }) => {
    const fact = shared && factsByKey.get(shared.key);
    return shared && fact && fact.cutoff >= shared.revision;
  });
  const oldestShown = data.messages[messagePageSize - 1];
  const olderMessages = data.messages.length > messagePageSize ? `${oldestShown.message_at}_${oldestShown.id}` : null;
  const conversationPath = `${base}?agent=${agent}&thread=${thread}`;
  const lastThread = data.threads[threadPageSize - 1];
  const olderThreads = data.threads.length > threadPageSize ? `${lastThread.opened_at}_${lastThread.id}` : null;
  const historyPath = thread ? conversationPath : `${base}?agent=${agent}${version ? `&version=${version}` : ""}`;
  const formAction = act.bind(null, businessId);
  const staffAction = data.assignment && agent && thread ? respond.bind(null, businessId, agent, thread, data.assignment.id, randomUUID()) : undefined;
  const automationAction = agent && thread && typeof data.selected?.automation_epoch === "number"
    ? changeWhatsAppMode.bind(null, businessId, agent, thread, data.assignment?.id ?? null, data.selected.automation_epoch)
    : undefined;
  const conversationRoute = data.selected?.provider === "whatsapp" && agent &&
    typeof data.selected.external_account_id === "string"
    ? configuredWhatsAppConversationRoute(businessId, agent, data.selected.external_account_id)
    : undefined;
  const automationAllowed = conversationRoute !== undefined && whatsappAutomationEnabled(conversationRoute);
  const currentAssistantVersion = current?.active === true && current.published_version != null &&
    current.published_version === data.selected?.agent_version;
  const retention = preferenceRetentionDays();
  const languages = preferredLanguages();
  const savedPreference = data.preference;
  const savedLanguageLabel = savedPreference && languages.get(savedPreference.language);
  const preferenceAction = agent && thread ? reviewWhatsAppPreference.bind(null, businessId, agent, thread,
    savedPreference ? { id: savedPreference.id, expires_at: savedPreference.expires_at, language: savedPreference.language } : null) : undefined;
  const fields = (
    <>
      {agent && <input type="hidden" name="agent" value={agent} />}
      <input type="hidden" name="version" value={Number(row?.version ?? 1)} />
    </>
  );
  return (
    <main className="assistant-studio assistant-workbench">
      <Link href={`/dashboard?businessId=${businessId}`}>
        Workspace overview
      </Link>
      <h1>AI employee studio</h1>
      <nav aria-label="AI employees">
        <Link href={base} aria-current={!agent ? "page" : undefined}>New employee</Link>
        {data.agents.map((a) => (
          <Link key={String(a.id)} aria-current={a.id === agent ? "page" : undefined} href={base + "?agent=" + a.id}>
            {String(a.name)}
          </Link>
        ))}
      </nav>
      <nav className="employee-steps" aria-label="Employee setup">
        <a href="#employee-configuration">Configure</a>
        {agent && <>
          <a href="#employee-test">Test</a>
          <a href="#employee-publish">Publish</a>
        </>}
      </nav>
      <div className="workbench-content">
      {query.conversationChanged && <p role="alert">The conversation or assistant access changed while sending. Review the conversation and send your message again.</p>}
      {query.knowledgeChanged && <p role="alert">The draft or its shared knowledge changed. Review the sources before saving or publishing again.</p>}
      {current && (
        <p>
          {current.published_version ? `${current.active ? "Enabled" : "Disabled"} · Published version ${current.published_version}` : "Draft · Ready for testing"}
        </p>
      )}
      {agent && <p className="version-model">Version {Number(row.version)} · {data.managed ? "Platform-managed AI" : retired ? "Qwen2.5 3B (retired)" : modelCatalog[config.model].label}</p>}
      {thread && (
        <section className="chat-panel">
          <h2>Conversation with {String(data.selected?.name)}</h2>
          {data.selected?.provider === "whatsapp" && <details open={Boolean(query.preference)}>
            <summary>Customer preference</summary>
            <p>{retention ? `Save the customer’s confirmed reply language for this assistant for ${retention} days.` : "Saving preferences requires a configured retention policy."}</p>
            {query.preference === "save" && <p role="status">Preference saved.</p>}
            {query.preference === "remove" && <p role="status">Preference removed.</p>}
            {query.preference === "stale" && <p role="alert">This preference changed after you opened it. Review the current preference before submitting again.</p>}
            {query.preference === "busy" && <p role="alert">The preference change could not be saved right now. Check the current preference and try again.</p>}
            {query.preference === "invalid" && <p role="alert">Choose a preferred language or an available preference action and try again.</p>}
            {query.preference === "disabled" && <p role="alert">Saving this language is unavailable under the current preference policy.</p>}
            {savedPreference && <>
              <p>Saved language · {savedLanguageLabel ?? savedPreference.language}</p>
              <p>{savedPreference.expired ? "Expired" : "Expires"}{" "}
                <time dateTime={savedPreference.expires_at}>
                  {savedPreference.expires_at.slice(0, 19).replace("T", " ") + " UTC"}
                </time>
              </p>
              {!savedPreference.expired && (!savedLanguageLabel || !retention) &&
                <p>Saved preference is inactive under the current policy.</p>}
            </>}
            <form action={preferenceAction}>
              {retention && languages.size > 0 ? <>
                <label>Preferred reply language
                  <select name="language" defaultValue={savedLanguageLabel ? savedPreference?.language : ""} required>
                    <option value="" disabled>Choose a language</option>
                    {[...languages].map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                  </select>
                </label>
                <button name="action" value="save">Save preference</button>
              </> : null}
              {savedPreference && <button name="action" value="remove" formNoValidate>Remove preference</button>}
            </form>
          </details>}
          {(cursor || olderMessages) && <nav aria-label="Conversation history">
            {cursor && <Link href={conversationPath}>Latest messages</Link>}
            {olderMessages && <Link href={`${conversationPath}&beforeMessage=${encodeURIComponent(olderMessages)}`}>Older messages</Link>}
          </nav>}
          {data.messages.slice(0, messagePageSize).reverse().map(m => {
            const isTestReply = data.selected?.test_mode === true && m.direction === "outbound" && !m.staff_membership_id;
            const usage = isTestReply ? measuredUsage.safeParse(m.usage).data : undefined;
            const sourceIndexes = isTestReply &&
              data.selected?.agent_version === row?.version && Array.isArray(m.knowledge_indexes)
              ? [...new Set(m.knowledge_indexes.filter(index => Number.isInteger(index) && index >= 0 && index < config.knowledge.length))]
              : [];
            const deliveryLabel = whatsappDeliveryLabels.get(String(m.whatsapp_state));
            return (
            <Fragment key={String(m.id)}>
            <p className={m.direction === "inbound" ? "customer-message" : "assistant-message"}>
              <strong>
                {m.staff_membership_id ? "Staff · " + String(m.display_name ?? "Workspace member") : m.direction === "inbound" ? "Customer" : "Assistant"}
              </strong>{" "}
              {String(m.body)}
            </p>
            {deliveryLabel && <p className="muted">WhatsApp · {deliveryLabel}</p>}
            {staffAction && data.selected?.provider === "whatsapp" && !data.selected.closed_at &&
              m.direction === "outbound" && m.staff_membership_id && m.whatsapp_state === "queued" ?
              <form action={staffAction}>
                <input type="hidden" name="message" value={String(m.id)} />
                <button name="action" value="cancel">Cancel queued reply</button>
              </form> : null}
            {usage && (
              <p className="version-model">
                {modelCatalog[usage.model].label} · {usage.inputTokens} input tokens · {usage.outputTokens} output tokens
              </p>
            )}
            {sourceIndexes.length > 0 && (
              <details className="test-knowledge">
                <summary>Knowledge sent with this reply ({sourceIndexes.length})</summary>
                <dl>{sourceIndexes.map((index) => {
                  const source = config.knowledge[index];
                  const shared = source.shared;
                  const fact = shared && factsByKey.get(shared.key);
                  return <Fragment key={index}>
                    <dt>{source.title}</dt>
                    <dd>
                      <p>{shared ? `Workspace source · revision ${shared.revision}` : `Assistant configuration · version ${row?.version}`}</p>
                      {shared && fact && (
                        <p>
                          {fact.cutoff >= shared.revision
                            ? "This revision has since been retired."
                            : fact.revision > shared.revision ? `A newer revision (${fact.revision}) is available.` : "This is the current revision."}{" "}
                          <Link href={`/workspaces/${businessId}/knowledge#source-${fact.key}`}>Review workspace source</Link>
                        </p>
                      )}
                      {source.text}
                    </dd>
                  </Fragment>;
                })}</dl>
              </details>
            )}
            </Fragment>
            );
          })}
          {query.providerError && (
            <p role="alert">
              {query.providerError === "featureDisabled"
                ? "Local inference is unavailable in this workspace. Select an available model or ask your workspace owner about access."
                : query.providerError === "billing"
                ? "OpenAI reports exhausted API credit or quota. Your message was saved. Check API project billing before retrying."
                : query.providerError === "modelMissing"
                ? `Ollama could not find ${config.model}. Check ollama list on the computer running AgentFlow. Select an installed model, save a draft and start a new test.`
                : query.providerError === "offline"
                ? `AgentFlow could not reach Ollama. Open Ollama on the computer running AgentFlow and check that ollama list shows ${config.model}.`
                : query.providerError === "timeout"
                ? "Ollama took longer than 90 seconds. Try a shorter message after the model has loaded."
                : modelCatalog[config.model].provider === "ollama"
                ? `Ollama could not return a usable reply. Your message was saved. Test ${config.model} directly in Ollama, then send a message again.`
                : "OpenAI could not return a reply. Check the server’s OpenAI API key and provider availability, or save a draft using local Ollama."}
            </p>
          )}
          {query.staffNotice === "cancelled" && <p role="status">Queued WhatsApp reply cancelled.</p>}
          {query.staffNotice && query.staffNotice !== "cancelled" && <p role="alert">{query.staffNotice === "busy" ? "The staff action timed out. Check the conversation and try again." : query.staffNotice === "empty" ? "Enter a reply of up to 3,000 characters." : query.staffNotice === "suspended" ? "WhatsApp service is paused for this workspace." : query.staffNotice === "route" ? "WhatsApp routing is unavailable for this conversation. Contact your workspace owner." : query.staffNotice === "not-queued" ? "This reply is no longer queued and cannot be cancelled here." : query.staffNotice === "uncertain" ? uncertainReplyNotice : query.staffNotice === "pending" ? "Wait for queued replies or reconcile uncertain delivery before closing this conversation." : query.staffNotice === "window" ? "A recent customer message is required to queue a WhatsApp reply." : "The assignment changed. Check the queue before replying."}</p>}
          {query.automation === "busy" && <p role="alert">The conversation change timed out. Check the current assignment and try again.</p>}
          {query.automation === "pending" && <p role="alert">Wait for pending AI generation or delivery to finish before resuming automation.</p>}
          {query.automation === "suspended" && <p role="alert">WhatsApp service is paused. Automatic replies cannot resume until service is restored.</p>}
          {query.automation === "disabled" && <p role="alert">Automatic replies are disabled for this channel.</p>}
          {query.automation === "assistant-version" && <p role="alert">Automatic replies require this conversation’s assistant version to be active and published.</p>}
          {query.automation === "changed" && <p role="alert">The conversation changed. Check the current assignment.</p>}
          {data.selected?.provider === "whatsapp" && !data.selected.closed_at && data.selected.whatsapp_suspended === true &&
            <p role="status">WhatsApp service is paused. Staff can manage this conversation, and replies can resume after service is restored.</p>}
          {data.selected?.closed_at ? <p>Resolved by staff</p> : data.selected?.provider === "whatsapp" ? (
            !data.selected.needs_human ? (
              <form action={automationAction}><button name="mode" value="takeover">Take over conversation</button></form>
            ) : staffAction ? <>
              {data.selected.whatsapp_suspended !== true && (!conversationRoute
                ? <p role="status">WhatsApp routing is unavailable for this conversation. Contact your workspace owner.</p>
                : data.assignment?.uncertain_delivery ? <p role="status">{uncertainReplyNotice}</p>
                : data.assignment?.reply_window_open ? <form action={staffAction}>
                <label>WhatsApp reply<textarea name="body" required maxLength={3000} /></label>
                <button name="action" value="reply">Queue WhatsApp reply</button>
              </form> : <p role="status">The WhatsApp reply window is closed. Wait for a new message from the customer to reply here.</p>)}
              {data.assignment?.pending_delivery && <p role="status">Wait for queued replies or reconcile unconfirmed delivery before closing or resuming automatic replies.</p>}
              <form action={staffAction}>
                <button name="action" value="resolve" disabled={data.assignment?.pending_delivery}>Resolve and close conversation</button>
              </form>
              {data.selected.whatsapp_suspended !== true && <>
                {conversationRoute && !automationAllowed && <p role="status">Automatic replies are disabled for this channel. Staff replies are still available when the reply window is open.</p>}
                {automationAllowed && !currentAssistantVersion && <p role="status">Automatic replies require this conversation’s assistant version to be active and published.</p>}
                {data.assignment?.generation_running && <p role="status">Wait for the previous AI attempt to finish before resuming automatic replies.</p>}
                <form action={automationAction}>
                  <button name="mode" value="resume" disabled={!automationAllowed || !currentAssistantVersion || data.assignment?.pending_delivery || data.assignment?.generation_running}>Resume automatic replies</button>
                </form>
              </>}
            </> : <Link href={`/workspaces/${businessId}/inbox`}>Manage assignment</Link>
          ) : data.selected?.needs_human ? (
            <>
              <p>Awaiting staff follow-up</p>
              {staffAction ? <>
                <form action={staffAction}>
                  <label>Staff reply<textarea name="body" required maxLength={3000} /></label>
                  <button name="action" value="reply">Save in-app reply</button>
                </form>
                <form action={staffAction}>
                  <button name="action" value="resolve">Resolve and close conversation</button>
                </form>
              </> : <Link href={`/workspaces/${businessId}/inbox`}>Manage assignment</Link>}
            </>
          ) : (
            <form action={formAction}>
              {fields}
              <input type="hidden" name="thread" value={thread} />
              <label>
                Message
                <textarea name="message" required maxLength={3000} />
              </label>
              <SendMessage disabled={retired} />
              <button name="action" value="handoff" formNoValidate>
                Request staff handoff
              </button>
            </form>
          )}
        </section>
      )}
      <details id="employee-configuration" className="studio-card" key={agent ?? "new"} open={!agent}>
        <summary>{agent ? "Edit configuration and knowledge" : "Configure your employee"}</summary>
      <form action={formAction}>
        {fields}
        {retired && <p>This version used Qwen2.5 3B. Choose an available model, save a new draft and test it before publishing.</p>}
        <Editor key={String(agent) + String(row?.version)} initial={config} facts={data.facts} businessId={businessId} managedModel={data.managed} />
      </form>
      </details>
      {agent && <>
      <section id="employee-test" className="studio-card">
          <h2>Test with a customer question</h2>
          <p>Use a sample customer and a question your business gets often. This test stays in AgentFlow.</p>
          <form action={formAction}>
            {fields}
            <label>
              Customer name
              <input name="customer" placeholder="e.g. Demo customer" required maxLength={120} />
            </label>
            <button name="action" value="test" disabled={retired}>
              Start version test
            </button>
            <button
              name="action"
              value="chat"
              disabled={
                retired || !current?.active || current.published_version !== row.version
              }
            >
              Start published conversation
            </button>
          </form>
      </section>
      <section id="employee-publish" className="studio-card">
        <h2>Publish your employee</h2>
        {current?.active === true && current.published_version === row.version && <p>Published in AgentFlow. <Link href={`/dashboard?businessId=${businessId}#launch-heading`}>Review WhatsApp setup on Overview</Link>.</p>}
        <form action={formAction}>
            {fields}
            <p>
              {hasWithdrawnSource ? "Replace retired knowledge in a new draft and test it before publishing." : current?.tested_version === row.version ? "This version has completed a test reply." : "Get a successful test reply to unlock publishing."}
            </p>
            <button
              name="action"
              value="publish"
              disabled={retired || hasWithdrawnSource || current?.tested_version !== row.version}
            >
              Publish and enable
            </button>
            <button name="action" value="disable" disabled={!current?.active}>
              Disable
            </button>
          </form>
      </section>
      <details className="studio-card"><summary>Conversation history</summary>
          <ul>
            {data.threads.slice(0, threadPageSize).map((t) => (
              <li key={String(t.id)}>
                <Link href={base + "?agent=" + agent + "&thread=" + t.id}>
                  {String(t.name)} · {t.test_mode ? "Test" : "Published"} ·{" "}
                  {t.closed_at ? "Resolved" : t.needs_human ? "Needs staff" : "Open"}
                </Link>
              </li>
            ))}
          </ul>
          {(threadCursor || olderThreads) && <nav aria-label="Conversation list pages">
            {threadCursor && <Link href={historyPath}>Recent conversations</Link>}
            {olderThreads && <Link href={`${historyPath}&beforeThread=${encodeURIComponent(olderThreads)}`}>Older conversations</Link>}
          </nav>}
      </details>
      <details className="studio-card"><summary>Version history</summary>

          <nav>
            {data.versions.map((v) => (
              <Link
                key={Number(v.version)}
                href={base + "?agent=" + agent + "&version=" + v.version}
              >
                Version {Number(v.version)}
              </Link>
            ))}
          </nav>
      </details>
      </>}
      </div>
    </main>
  );
}
export default function Page(props: Props) {
  return (
    <Suspense fallback={<p>Loading assistants…</p>}>
      <Studio {...props} />
    </Suspense>
  );
}
