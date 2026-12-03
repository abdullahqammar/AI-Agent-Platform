import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getConnection } from "@/db/connection";
import { readWhatsAppRouteConfiguration } from "@/lib/whatsapp/delivery";
import { verifiedSession } from "@/lib/workspace";

async function readManagedWorkspaceCount(userId: string) {
  let authorized = false;
  return getConnection().begin("read only", async tx => {
    await tx`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    authorized = true;
    const [counts] = await tx<{ managed: string }[]>`
      select count(*)::text as managed from managed_workspace_provisions`;
    return counts.managed;
  }).catch((error: unknown) => {
    if (authorized && error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return undefined;
    throw error;
  });
}

async function PlatformAdministration() {
  const session = await verifiedSession();
  if (!session) notFound();
  const managedCount = await readManagedWorkspaceCount(session.user.id);
  if (managedCount === null) notFound();

  const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  const routedWorkspaces = new Set(routes?.map(route => route.businessId)).size;

  return <main className="assistant-studio">
    <Link href="/workspaces">Your workspaces</Link>
    <h1>Platform administration</h1>
    <div className="managed-console-grid">
      <section>
        <h2>Businesses</h2>
        {managedCount === undefined
          ? <p role="status">Managed workspace count is temporarily unavailable.</p>
          : <p>Managed workspaces provisioned · {managedCount}</p>}
        <Link href="/admin/managed-workspaces">Manage workspaces</Link>
      </section>
      <section>
        <h2>WhatsApp</h2>
        {routes === null ? <p role="alert">WhatsApp deployment routing settings are invalid.</p> : <>
          <p>Deployment routes · {routes.length}</p>
          <p>Workspaces with configured routes · {routedWorkspaces}</p>
        </>}
        <Link href="/admin/whatsapp-operations">WhatsApp operations</Link>
      </section>
      <section>
        <h2>AI infrastructure</h2>
        <p><Link href="/admin/ai-credentials">AI credentials and managed model</Link></p>
        <p><Link href="/admin/whatsapp-usage">WhatsApp AI usage and unresolved costs</Link></p>
      </section>
      <section>
        <h2>Site</h2>
        <Link href="/admin/settings/site-identity">Platform settings</Link>
      </section>
    </div>
  </main>;
}

export default function Page() {
  return <Suspense fallback={<p className="loading">Loading platform administration…</p>}>
    <PlatformAdministration />
  </Suspense>;
}
