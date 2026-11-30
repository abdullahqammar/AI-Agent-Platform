import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { isPlatformAdmin } from "@/lib/platform-identity";
import { verifiedSession } from "@/lib/workspace";
import { provisionManagedWorkspace } from "./actions";

type Props = PageProps<"/admin/managed-workspaces">;

async function ManagedWorkspaces({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session || !await isPlatformAdmin(session.user.id)) notFound();
  const { result } = await searchParams;
  return <main className="assistant-studio">
    <Link href="/workspaces">Your workspaces</Link>
    <h1>Managed workspace setup</h1>
    <p>Ask the customer to sign in, open Your workspaces, and generate a managed setup code.</p>
    {result === "created" && <p role="status">Workspace created. The customer can open it from Your workspaces.</p>}
    {result === "used" && <p role="status">This setup code has already been used.</p>}
    {result === "invalid" && <p role="alert">Check the workspace details, the customer’s email, and whether their code is still valid.</p>}
    <section aria-labelledby="provision-workspace">
      <h2 id="provision-workspace">Provision customer workspace</h2>
      <form action={provisionManagedWorkspace}>
        <label>Customer email<input name="email" type="email" required maxLength={254} /></label>
        <label>Managed setup code<textarea name="code" required maxLength={1024} autoComplete="off" spellCheck={false} /></label>
        <label>Business name<input name="businessName" required maxLength={160} /></label>
        <label>Location name<input name="locationName" required maxLength={160} /></label>
        <label>Timezone<input name="timezone" required defaultValue="UTC" /></label>
        <label>Address <span className="optional">(optional)</span><input name="address" maxLength={500} /></label>
        <button>Create managed workspace</button>
      </form>
    </section>
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading managed setup…</p>}><ManagedWorkspaces {...props} /></Suspense>;
}
