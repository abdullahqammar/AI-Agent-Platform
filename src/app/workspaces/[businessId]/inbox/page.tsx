import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { z } from "zod";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { TenantAccessDenied } from "@/db";
import { conversations, messages, whatsappInboundEvents } from "@/db/schema";
import { asAssistantManager } from "../assistant/store";
import { assign } from "./actions";

type Props = PageProps<"/workspaces/[businessId]/inbox">;

const pageSize = 40;
const inboxFilters = { all: "All open", unassigned: "Unassigned", mine: "Assigned to me" } as const;
const inboxCursor = z.tuple([z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith("0000")), z.uuid()]);

async function readInbox(businessId: string, filter: keyof typeof inboxFilters, cursor?: z.infer<typeof inboxCursor>) {
  let authorized = false;
  return asAssistantManager(businessId, async ({ tx, membershipId }) => {
    authorized = true;
    await tx.execute(sql`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`);
    const rows = await tx.execute<{ id: string; agent_id: string; customer: string; assistant: string;
      opened_at: string; test_mode: boolean; needs_human: boolean; provider: string; assignment_id: string | null; membership_id: string | null; assignee: string | null; can_release: boolean }>(
      sql`select c.id,c.agent_id,u.name as customer,a.name as assistant,c.test_mode,c.needs_human,ch.provider,
        to_char(c.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as opened_at,
        assignment.id as assignment_id,assignment.membership_id,staff.display_name as assignee,
        (assignment.membership_id=${membershipId} or r.name='Owner') as can_release
        from conversations c
        join customers u on u.business_id=c.business_id and u.id=c.customer_id
        join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
        join agents a on a.business_id=c.business_id and a.id=c.agent_id
        join business_memberships me on me.business_id=c.business_id and me.id=${membershipId}
        join roles r on r.business_id=me.business_id and r.id=me.role_id
        left join conversation_assignments assignment on assignment.business_id=c.business_id
          and assignment.conversation_id=c.id and assignment.ended_at is null
        left join business_memberships staff on staff.business_id=c.business_id and staff.id=assignment.membership_id
        where c.business_id=${businessId} and c.closed_at is null and c.agent_version is not null
          and (c.needs_human or ch.provider='whatsapp')
        ${filter === "unassigned" ? sql`and c.needs_human and assignment.id is null`
          : filter === "mine" ? sql`and c.needs_human and assignment.membership_id=${membershipId}` : sql``}
        ${cursor ? sql`and (c.created_at,c.id)>(${cursor[0]}::timestamptz,${cursor[1]}::uuid)` : sql``}
        order by c.created_at,c.id limit ${pageSize + 1}`);
    const recent = tx.select({
      id: whatsappInboundEvents.id,
      businessId: whatsappInboundEvents.businessId,
      channelId: whatsappInboundEvents.channelId,
      providerMessageId: whatsappInboundEvents.providerMessageId,
      sender: whatsappInboundEvents.sender,
      body: whatsappInboundEvents.body,
      occurredAt: whatsappInboundEvents.occurredAt,
    }).from(whatsappInboundEvents)
      .where(eq(whatsappInboundEvents.businessId, businessId))
      .orderBy(desc(whatsappInboundEvents.occurredAt), desc(whatsappInboundEvents.id))
      .limit(25).as("recent_whatsapp");
    const received = await tx.select({
      id: recent.id, sender: recent.sender, body: recent.body, occurredAt: recent.occurredAt,
      thread: conversations.id, agent: conversations.agentId,
    }).from(recent)
      .leftJoin(messages, and(eq(messages.businessId, recent.businessId),
        eq(messages.channelId, recent.channelId), eq(messages.externalMessageId, recent.providerMessageId),
        eq(messages.direction, "inbound")))
      .leftJoin(conversations, and(eq(conversations.businessId, messages.businessId),
        eq(conversations.channelId, messages.channelId), eq(conversations.id, messages.conversationId),
        isNotNull(conversations.agentVersion)))
      .orderBy(desc(recent.occurredAt), desc(recent.id));
    return { rows, received };
  }).catch(error => {
    if (error instanceof TenantAccessDenied) notFound();
    const cause = error instanceof Error ? error.cause : undefined;
    if (authorized && cause instanceof Error && "code" in cause &&
        (cause.code === "55P03" || cause.code === "57014")) return undefined;
    throw error;
  });
}

async function Inbox({ params, searchParams }: Props) {
  const [{ businessId }, { assignment, after, view }] = await Promise.all([params, searchParams]);
  const filter = view === "unassigned" || view === "mine" ? view : "all";
  const parsed = typeof after === "string" && after.length === 64 ? inboxCursor.safeParse(after.split("_")) : undefined;
  if (after !== undefined && !parsed?.success) notFound();
  const cursor = parsed?.data;
  const inbox = await readInbox(businessId, filter, cursor);
  if (!inbox) return <main className="assistant-studio">
    <Link href={`/dashboard?businessId=${businessId}`}>Workspace overview</Link>
    <h1>Staff handoffs</h1>
    <p role="alert">The conversation queue could not be loaded. Reload this page to try again.</p>
  </main>;
  const { rows, received } = inbox;
  const last = rows[pageSize - 1];
  const next = rows.length > pageSize ? `${last.opened_at}_${last.id}` : null;
  const href = (view: keyof typeof inboxFilters, after?: string) => {
    const path = `/workspaces/${businessId}/inbox`;
    const query = new URLSearchParams();
    if (view !== "all") query.set("view", view);
    if (after) query.set("after", after);
    return query.size ? `${path}?${query}` : path;
  };
  const returnCursor = cursor?.join("_");
  return <main className="assistant-studio">
    <Link href={`/dashboard?businessId=${businessId}`}>Workspace overview</Link>
    <h1>Staff handoffs</h1>
    {assignment === "busy" && <p role="alert">The assignment update timed out. Check the current assignment and try again.</p>}
    {assignment === "changed" && <p role="alert">The assignment changed. Check who is currently assigned.</p>}
    {assignment === "invalid" && <p role="alert">Choose an available assignment action and try again.</p>}
    <nav aria-label="Conversation queue">
      {(Object.keys(inboxFilters) as (keyof typeof inboxFilters)[]).map(view => <p key={view}>
        <Link aria-current={view === filter ? "page" : undefined} href={href(view)}>{inboxFilters[view]}</Link>
      </p>)}
    </nav>
    {rows.length === 0 && <p>No open conversations on this page.</p>}
    {rows.slice(0, pageSize).map(row => <section key={row.id}>
      <h2><Link href={`/workspaces/${businessId}/assistant?agent=${row.agent_id}&thread=${row.id}`}>{row.customer}</Link></h2>
      <p>{row.assistant} · {row.provider === "whatsapp" ? "WhatsApp" : row.test_mode ? "Test conversation" : "Published conversation"}</p>
      <p>{row.membership_id ? "Assigned to " + (row.assignee ?? "a workspace member") : row.needs_human ? "Unassigned" : "Automatic mode"}</p>
      {row.needs_human && <form action={assign.bind(null, businessId, row.id, returnCursor, filter)}>
        {row.assignment_id && <input type="hidden" name="assignment" value={row.assignment_id} />}
        {row.membership_id
          ? row.can_release && <button name="action" value="release">Release assignment</button>
          : <button name="action" value="claim">Assign to me</button>}
      </form>}
    </section>)}
    {(returnCursor || next) && <nav aria-label="Conversation pages">
      {returnCursor && <p><Link href={href(filter)}>First page</Link></p>}
      {next && <p><Link href={href(filter, next)}>More conversations</Link></p>}
    </nav>}
    <section aria-labelledby="whatsapp-received">
      <h2 id="whatsapp-received">Received WhatsApp messages</h2>
      {received.length === 0 ? <p>No WhatsApp messages received yet.</p> : (
        <>
          <p>Showing up to 25 messages. Open a linked conversation to review its history and reply options.</p>
          <ul className="whatsapp-received-list">
            {received.map(message => (
              <li key={message.id}>
                <strong>+{message.sender}</strong>
                <time dateTime={message.occurredAt.toISOString()}>
                  {message.occurredAt.toISOString().slice(0, 16).replace("T", " ")} UTC
                </time>
                <p>{message.body}</p>
                {message.agent && message.thread
                  ? <Link href={`/workspaces/${businessId}/assistant?agent=${message.agent}&thread=${message.thread}`}>Open conversation<span className="sr-only"> with +{message.sender}</span></Link>
                  : <p className="muted">No conversation linked to this message.</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p>Loading staff handoffs…</p>}><Inbox {...props} /></Suspense>;
}
