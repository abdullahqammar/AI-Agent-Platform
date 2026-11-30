import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getConnection } from "@/db/connection";
import { configuredRoutes } from "@/lib/whatsapp/delivery";
import { verifiedSession } from "@/lib/workspace";

async function PlatformAdministration() {
  const session = await verifiedSession();
  if (!session) notFound();

  const summary = await getConnection().begin("read only", async tx => {
    const [admin] = await tx`select 1 from platform_admins where user_id=${session.user.id}`;
    if (!admin) return null;
    const [counts] = await tx<{ managed: string }[]>`
      select count(*)::text as managed from managed_workspace_provisions`;
    return counts;
  });
  if (!summary) notFound();

  const routes = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  const routedWorkspaces = new Set(routes.map(route => route.businessId)).size;

  return <main className="assistant-studio">
    <Link href="/workspaces">Your workspaces</Link>
    <h1>Platform administration</h1>
    <div className="managed-console-grid">
      <section>
        <h2>Businesses</h2>
        <p>Managed workspaces provisioned · {summary.managed}</p>
        <Link href="/admin/managed-workspaces">Manage workspaces</Link>
      </section>
      <section>
        <h2>WhatsApp</h2>
        <p>Deployment routes · {routes.length}</p>
        <p>Workspaces with configured routes · {routedWorkspaces}</p>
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
