import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { managedWhatsAppAuditAction, parseManagedWhatsAppAuditCursor, readManagedWhatsAppAudit } from "@/db/managed-whatsapp-audit";
import { verifiedSession } from "@/lib/workspace";

type Props = PageProps<"/admin/managed-workspaces/[businessId]/audit">;

const labels = {
  paused: "WhatsApp paused",
  resumed: "WhatsApp resumed",
  registered: "WhatsApp channel registered",
};

async function WorkspaceAudit({ params, searchParams }: Props) {
  const [{ businessId }, session, { before, action, channel }] = await Promise.all([params, verifiedSession(), searchParams]);
  const parsedAction = managedWhatsAppAuditAction.optional().safeParse(action);
  const cursor = parseManagedWhatsAppAuditCursor(before);
  const channelId = z.uuid().optional().safeParse(channel);
  if (!parsedAction.success || !channelId.success || cursor === null || !session || !z.uuid().safeParse(businessId).success) notFound();

  const filter = parsedAction.data;
  const audit = await readManagedWhatsAppAudit(getConnection(), session.user.id, businessId, cursor, filter, channelId.data);
  if (audit === null) notFound();
  if (!audit) return <main className="assistant-studio">
    <Link href={`/admin/managed-workspaces?workspace=${businessId}`}>Managed workspace</Link>
    <h1>WhatsApp audit history</h1>
    <p role="alert">The audit history timed out. Reload this page to try again.</p>
  </main>;

  const path = `/admin/managed-workspaces/${businessId}/audit`;
  const pageHref = (selected?: typeof filter, before?: string, destination = path, selectedChannel?: string) => {
    const query = new URLSearchParams();
    if (selected) query.set("action", selected);
    if (selectedChannel) query.set("channel", selectedChannel);
    if (before) query.set("before", before);
    return query.size ? destination + "?" + query : destination;
  };

  return <main className="assistant-studio">
    <Link href={`/admin/managed-workspaces?workspace=${businessId}`}>Managed workspaces</Link>
    <h1>WhatsApp audit history</h1>
    <p>{audit.name} · Latest platform actions first</p>
    <p><Link href={`/admin/whatsapp-operations?workspace=${businessId}`}>Open workspace WhatsApp operations</Link></p>
    {channelId.data ? <p>
      Channel registrations for <code>{channelId.data}</code> · <Link href={pageHref(filter)}>Clear channel filter</Link>
    </p> : <nav aria-label="Audit action">
      <Link aria-current={!filter ? "page" : undefined} href={path}>All actions</Link>
      {managedWhatsAppAuditAction.options.map(action => <p key={action}>
        <Link aria-current={filter === action ? "page" : undefined} href={pageHref(action)}>{labels[action]}</Link>
      </p>)}
    </nav>}
    {audit.events.length > 0 && <p>
      <a href={pageHref(filter, cursor?.join("_"), path + "/export", channelId.data)} download>Download displayed audit events (JSON)</a>
    </p>}
    {audit.events.length === 0 ? <p>No WhatsApp management actions match this view.</p> : (
      <ul className="whatsapp-received-list">
        {audit.events.map(event => <li key={`${event.action}-${event.id}`}>
          <strong>{labels[event.action]}</strong>
          <time dateTime={event.occurred_at}>{event.occurred_at.slice(0, 19).replace("T", " ") + " UTC"}</time>
          <details><summary>Operator ID</summary><code>{event.operator}</code></details>
          {event.channel_id && <details><summary>Internal channel ID</summary><code>{event.channel_id}</code> <Link href={pageHref("registered", undefined, path, event.channel_id)}>Show this channel’s registrations</Link></details>}
        </li>)}
      </ul>
    )}
    {(cursor || audit.nextCursor) && <nav aria-label="Audit pages">
      {cursor && <p><Link href={pageHref(filter, undefined, path, channelId.data)}>First page</Link></p>}
      {audit.nextCursor && <p><Link href={pageHref(filter, audit.nextCursor, path, channelId.data)}>Older actions</Link></p>}
    </nav>}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading audit history…</p>}>
    <WorkspaceAudit {...props} />
  </Suspense>;
}
