import Link from "next/link";
import { z } from "zod";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Building2, MapPin, Globe2, Bot } from "lucide-react";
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
  const published = workforce?.find(agent => agent.active && agent.publishedVersion);
  const draft = workforce?.find(agent => !agent.publishedVersion);
  const nextStep = !workforce?.length ? { href: studio, label: "Create AI employee" }
    : published ? (owner ? { href: whatsapp, label: "Open WhatsApp setup" } : null)
    : draft ? { href: `${studio}?agent=${draft.id}#employee-test`, label: "Test employee" }
    : { href: `${studio}?agent=${workforce[0].id}`, label: "Review employee" };
  return <div className="workspace">
    <WorkspaceSidebar business={business} role={role} user={session.user} />
    <main id="workspace-content" tabIndex={-1} className="workspace-main"><header><span>Workspace overview</span><span className="role-label">{role}</span></header>
      <div className="workspace-body"><div className="welcome"><p className="muted">Your business workspace</p><h1>{business.name}</h1><p>Welcome, {session.user.name}. Your workspace is ready.</p></div>
        {workforce && <section className="launch-guide" aria-labelledby="launch-heading">
          <div>
            <h2 id="launch-heading">Launch your WhatsApp employee</h2>
            <p>Give your employee a role and business knowledge, test how it answers, then connect WhatsApp.</p>
          </div>
          <ol>
            <li><strong>Create an employee</strong><span>{workforce.length ? "Employee created" : "Choose a name, role and responsibilities"}</span></li>
            <li><strong>Test and publish</strong><span>{published ? "Published employee available" : "Try a customer question before publishing"}</span></li>
            <li><strong>Connect WhatsApp</strong><span>{!owner ? "A workspace owner manages this step" : business.whatsappSuspended ? "WhatsApp replies are paused" : business.whatsappSetup ? "Account details saved. Check connection status in setup." : "Connect and verify your business number"}</span></li>
          </ol>
          {nextStep && <Link className="channel-button" href={nextStep.href}>{nextStep.label} <ArrowRight size={17} aria-hidden="true" /></Link>}
        </section>}
        {workforce && <section className="workforce-directory" aria-labelledby="workforce-heading">
          <div className="workforce-header"><h2 id="workforce-heading">Your AI workforce</h2>
            {workforce.length > 0 && <Link className="workforce-create" href={studio}>Create employee</Link>}
          </div>
          {workforce.length === 0
            ? <p>Employees you create will appear here.</p>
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
    </main>
  </div>;
}
export default function Page(props: DashboardProps) { return <Suspense fallback={<p className="loading">Loading workspace…</p>}><Dashboard {...props} /></Suspense>; }
