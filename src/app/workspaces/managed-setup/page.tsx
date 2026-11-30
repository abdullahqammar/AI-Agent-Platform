import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { verifiedSession } from "@/lib/workspace";
import { issueManagedSetupCode } from "@/lib/managed-setup-code";

async function ManagedSetup() {
  const session = await verifiedSession();
  if (!session) redirect("/login");
  const code = issueManagedSetupCode(session.user.id, process.env.BETTER_AUTH_SECRET!);
  return <main className="assistant-studio">
    <Link href="/workspaces">Your workspaces</Link>
    <h1>Managed setup code</h1>
    <p>Share this code privately with your AgentFlow onboarding contact to let them create one workspace for your account. The code expires in 15 minutes.</p>
    <label>Setup code<textarea readOnly rows={4} value={code} spellCheck={false} /></label>
  </main>;
}

export default function Page() {
  return <Suspense fallback={<p className="loading">Loading setup code…</p>}><ManagedSetup /></Suspense>;
}
