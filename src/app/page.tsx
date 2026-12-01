import { Suspense } from "react";
import { redirect } from "next/navigation";
import { SessionUnavailable, verifiedSession } from "@/lib/workspace";

async function Entry(): Promise<never> {
  try {
    const session = await verifiedSession();
    redirect(session ? "/dashboard" : "/login");
  } catch (error) {
    if (!(error instanceof SessionUnavailable)) throw error;
    redirect("/unavailable");
  }
}

export default function Page() {
  return <Suspense fallback={<p className="loading">Opening AgentFlow…</p>}><Entry /></Suspense>;
}
