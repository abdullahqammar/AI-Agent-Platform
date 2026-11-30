import Link from "next/link";
import { z } from "zod";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, MessageCircle, Building2, MapPin, Globe2, Bot } from "lucide-react";
import { verifiedSession, workspaceStore, readWorkspace } from "@/lib/workspace";
import { TenantAccessDenied } from "@/db";
import { Brand } from "@/components/brand";
import { Logout } from "@/components/logout";
import { WorkspaceSidebar } from "@/components/workspace-sidebar";

type DashboardProps = Pick<PageProps<"/dashboard">, "searchParams">;

async function Dashboard({ searchParams }: DashboardProps) {
  const session = await verifiedSession();
  if (!session) redirect("/login");
  const { businessId } = await searchParams;
  const selected = z.uuid().optional().safeParse(businessId);
  if (!selected.success) notFound();
  const target = selected.data ?? (await workspaceStore().identity(session.user.id)).homeBusinessId;
  if (!target) redirect("/onboarding");
  let workspace;
  try { workspace = await readWorkspace(session.user.id, target, true); }
  catch (error) {
    if (!(error instanceof TenantAccessDenied)) throw error;
    return <main className="access-message"><Brand /><h1>Workspace access unavailable</h1><p>Your membership or permissions may have changed. Contact your business owner.</p><Link href="/workspaces">Your workspaces</Link><Logout /></main>;
  }
  const { business, role, locations, workforce } = workspace;
  const studio = `/workspaces/${business.id}/assistant`;
  const whatsapp = `/workspaces/${business.id}/whatsapp`;
  const owner = role === "Owner";
  return <main className="workspace">
    <WorkspaceSidebar business={business} role={role} user={session.user} />
    <section className="workspace-main"><header><span>Workspace overview</span><span className="role-label">{role}</span></header>
      <div className="workspace-body"><div className="welcome"><p className="muted">Your business workspace</p><h1>{business.name}</h1><p>Welcome, {session.user.name}. Your workspace is ready.</p></div>
        {owner && <section className="whatsapp-launch" aria-labelledby="whatsapp-launch">
          <span className="channel-icon"><MessageCircle size={25} aria-hidden="true" /></span>
          <div><h2 id="whatsapp-launch">{business.whatsappSetup ? "Continue WhatsApp setup" : "Set up WhatsApp"}</h2><p>{business.whatsappSetup ? "Account details saved. Connection verification is pending." : "Start with your Meta business account and phone number IDs."}</p></div>
          <Link className="channel-button" href={whatsapp}>Open WhatsApp setup <ArrowRight size={17} aria-hidden="true" /></Link>
        </section>}
        {workforce && <section className="workforce-directory" aria-labelledby="workforce-heading">
          <div className="workforce-header"><h2 id="workforce-heading">Your AI workforce</h2>
            <a className="workforce-create" href={studio}>Create assistant</a>
          </div>
          {workforce.length === 0
            ? <p>Give your first assistant a role and business knowledge, then try a customer question.</p>
            : <ul>{workforce.map(agent => <li key={agent.id}>
                <a href={`${studio}?agent=${agent.id}`}>
                  <Bot size={19} aria-hidden="true" /><strong>{agent.name}</strong>{" "}
                  <span>{agent.active && agent.publishedVersion ? `Enabled · v${agent.publishedVersion}` : agent.publishedVersion ? "Disabled" : "Draft"}</span>
                </a>
              </li>)}</ul>}
        </section>}
        <section className="workspace-details" aria-label="Business details"><div><Globe2 size={20} /><p>Business timezone<strong>{business.timezone}</strong></p></div><div><Building2 size={20} /><p>Your role<strong>{role}</strong></p></div></section>
        <section className="locations"><h2>Locations</h2>{locations.map(location => <article key={location.id}><MapPin size={22} /><div><h3>{location.name}</h3>{location.address && <p>{location.address}</p>}<p className="muted">{location.timezone}</p></div></article>)}</section>

      </div>
    </section>
  </main>;
}
export default function Page(props: DashboardProps) { return <Suspense fallback={<p className="loading">Loading workspace…</p>}><Dashboard {...props} /></Suspense>; }
