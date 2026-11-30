import { eq, sql } from "drizzle-orm";
import { ArrowLeft, ArrowRight, Bot, Check, MessageCircle } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TenantAccessDenied } from "@/db";
import { agents, businesses } from "@/db/schema";
import { withWorkspaceRoles } from "../assistant/store";
import { saveWhatsAppSetup } from "./actions";

type Props = PageProps<"/workspaces/[businessId]/whatsapp">;

async function Setup({ params, searchParams }: Props) {
  const { businessId } = await params;
  const { setup } = await searchParams;
  const [business] = await withWorkspaceRoles(businessId, ["Owner"], ({ tx }) =>
    tx.select({
      name: businesses.name,
      draft: businesses.whatsappSetup,
      suspended: businesses.whatsappSuspended,
      assistantReady: sql<boolean>`exists (select 1 from ${agents} where ${agents.businessId}=${businessId}
        and ${agents.active} and ${agents.publishedVersion} is not null)`,
    })
      .from(businesses).where(eq(businesses.id, businessId)),
  ).catch((error: unknown) => {
    if (error instanceof TenantAccessDenied) notFound();
    throw error;
  });
  if (!business) notFound();

  const base = `/workspaces/${businessId}`;
  return (
    <main className="channel-setup">
      <Link className="channel-back" href={`/dashboard?businessId=${businessId}`}><ArrowLeft size={17} /> Workspace overview</Link>
      <div className="channel-heading">
        <span className="channel-icon"><MessageCircle size={25} aria-hidden="true" /></span>
        <div><h1>WhatsApp setup</h1><p>{business.name}</p></div>
      </div>
      {business.suspended && <p className="alert-card" role="status">WhatsApp replies are paused. Incoming messages are retained. Contact your AgentFlow onboarding representative to resume service.</p>}
      <div className="channel-grid">
        <section className="channel-card" aria-labelledby="account-details">
          <h2 id="account-details">Business account details</h2>
          <p>In Meta’s WhatsApp API Setup screen, copy the business account ID and phone number ID.</p>
          <form key={setup === "saved" ? business.draft?.phoneNumberId : undefined} action={saveWhatsAppSetup.bind(null, businessId)}>
            <label>WhatsApp Business Account ID
              <input name="accountId" inputMode="numeric" pattern="[0-9]{5,32}" required defaultValue={business.draft?.accountId} />
            </label>
            <label>Phone number ID
              <input name="phoneNumberId" inputMode="numeric" pattern="[0-9]{5,32}" required defaultValue={business.draft?.phoneNumberId} />
              <small className="hint">Use the ID shown in Meta’s API Setup screen.</small>
            </label>
            {setup === "invalid" && <p role="alert">Enter both numeric IDs. Each ID must be 5–32 digits.</p>}
            <button className="channel-button">Save setup details <ArrowRight size={17} aria-hidden="true" /></button>
            {setup === "saved" && business.draft && <p role="status">Setup details saved.</p>}
          </form>
        </section>
        <aside className="channel-card channel-progress" aria-labelledby="setup-progress">
          <h2 id="setup-progress">Setup progress</h2>
          <ol className="channel-checklist">
            <li><Check size={18} aria-hidden="true" /><p><strong>Workspace created</strong><span>{business.name}</span></p></li>
            <li><Bot size={18} aria-hidden="true" /><p><strong>{business.assistantReady ? "Assistant published" : "Prepare your assistant"}</strong><Link href={`${base}/assistant`}>Manage assistants</Link></p></li>
            <li aria-current={!business.draft ? "step" : undefined}><MessageCircle size={18} aria-hidden="true" /><p><strong>{business.draft ? "Account details saved" : "Add account details"}</strong><span>{business.draft ? "Details saved. Connection verification pending." : "Enter your account details to start setup."}</span></p></li>
          </ol>
        </aside>
      </div>
    </main>
  );
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading WhatsApp setup…</p>}><Setup {...props} /></Suspense>;
}
