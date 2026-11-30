import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getConnection } from "@/db/connection";
import { modelCatalog } from "@/lib/assistant/config";
import { configuredManagedModel } from "@/lib/assistant/managed-model";
import { verifiedSession } from "@/lib/workspace";
import { changeOpenAIKey } from "./actions";

type Props = PageProps<"/admin/ai-credentials">;

async function Credentials({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session) notFound();
  const state = await getConnection().begin(async tx => {
    const [admin] = await tx`select 1 from platform_admins where user_id=${session.user.id}`;
    if (!admin) return null;
    const [stored] = await tx`select encrypted_key is not null as present from platform_ai_credentials where provider='openai'`;
    return stored ? stored.present ? "Encrypted key stored" : "Revoked" :
      process.env.AGENTFLOW_OPENAI_KEY ? "Deployment key configured" : "No key configured";
  });
  if (!state) notFound();
  const model = configuredManagedModel();
  const { result } = await searchParams;
  return <main className="assistant-studio">
    <Link href="/workspaces">Your workspaces</Link>
    <h1>AI credentials</h1>
    <section aria-labelledby="managed-model">
      <h2 id="managed-model">Managed assistant model</h2>
      {model
        ? <p>{modelCatalog[model].label} <code>{model}</code></p>
        : <p role="alert">The deployment model policy is invalid. Managed assistant execution is blocked.</p>}
      <p>This policy is set in deployment configuration. Live model availability has not been checked here.</p>
    </section>
    <section aria-labelledby="openai-credential">
      <h2 id="openai-credential">OpenAI platform key</h2>
      <p>{state}</p>
      <p>Managed assistants use this platform connection. Saving a key does not test it or send a request.</p>
      {result === "saved" && <p role="status">Encrypted key saved.</p>}
      {result === "revoked" && <p role="status">Key revoked for managed execution.</p>}
      {result === "unavailable" && <p role="alert">Credential encryption is unavailable. Check the server key configuration.</p>}
      {result === "invalid" && <p role="alert">Enter a valid provider key.</p>}
      <form action={changeOpenAIKey}>
        <label>New provider key<input name="key" type="password" autoComplete="off" required maxLength={512} /></label>
        <button name="action" value="save">Save encrypted key</button>
      </form>
      <form action={changeOpenAIKey}>
        <label><input type="checkbox" name="confirm" required /> I understand managed AI requests will stop using this key.</label>
        <button name="action" value="revoke">Revoke platform key</button>
      </form>
    </section>
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading AI credentials…</p>}><Credentials {...props} /></Suspense>;
}
