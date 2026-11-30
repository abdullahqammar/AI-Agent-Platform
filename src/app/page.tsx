import { Suspense } from "react";
import { redirect } from "next/navigation";
import { SessionUnavailable, verifiedSession } from "@/lib/workspace";

async function Entry() {
  try {
    const session = await verifiedSession();
    redirect(session ? "/dashboard" : "/login");
  } catch (error) {
    if (!(error instanceof SessionUnavailable)) throw error;
    return <main className="access-message">
      <h1>Sign-in is temporarily unavailable</h1>
      <p>AgentFlow couldn’t check your session. Reload this page in a moment.</p>
    </main>;
  }
}

export default function Page() {
  return <Suspense fallback={<p className="loading">Opening AgentFlow…</p>}><Entry /></Suspense>;
}
