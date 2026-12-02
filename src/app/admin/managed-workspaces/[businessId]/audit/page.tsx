import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { parseManagedWhatsAppAuditCursor, readManagedWhatsAppAudit } from "@/db/managed-whatsapp-audit";
import { verifiedSession } from "@/lib/workspace";

type Props = PageProps<"/admin/managed-workspaces/[businessId]/audit">;

const labels = {
  paused: "WhatsApp paused",
  resumed: "WhatsApp resumed",
  registered: "WhatsApp channel registered",
};

async function WorkspaceAudit({ params, searchParams }: Props) {
  const [{ businessId }, session, { before }] = await Promise.all([params, verifiedSession(), searchParams]);
  const cursor = parseManagedWhatsAppAuditCursor(before);
  if (cursor === null || !session || !z.uuid().safeParse(businessId).success) notFound();

  const audit = await readManagedWhatsAppAudit(getConnection(), session.user.id, businessId, cursor);
  if (!audit) notFound();

  return <main className="assistant-studio">
    <Link href={`/admin/managed-workspaces?workspace=${businessId}`}>Managed workspaces</Link>
    <h1>WhatsApp audit history</h1>
    <p>{audit.name} · Latest platform actions first</p>
    {audit.events.length === 0 ? <p>No WhatsApp management actions recorded.</p> : (
      <ul className="whatsapp-received-list">
        {audit.events.map(event => <li key={`${event.action}-${event.id}`}>
          <strong>{labels[event.action]}</strong>
          <time dateTime={event.occurred_at}>{event.occurred_at.slice(0, 19).replace("T", " ") + " UTC"}</time>
          <details><summary>Operator ID</summary><code>{event.operator}</code></details>
        </li>)}
      </ul>
    )}
    {(cursor || audit.nextCursor) && <nav aria-label="Audit pages">
      {cursor && <p><Link href={`/admin/managed-workspaces/${businessId}/audit`}>First page</Link></p>}
      {audit.nextCursor && <p><Link href={`?before=${encodeURIComponent(audit.nextCursor)}`}>Older actions</Link></p>}
    </nav>}
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading audit history…</p>}>
    <WorkspaceAudit {...props} />
  </Suspense>;
}
