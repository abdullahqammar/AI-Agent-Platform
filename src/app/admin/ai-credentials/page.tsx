import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getConnection } from "@/db/connection";
import { credentialEncryptionAvailable, platformOpenAIKeyStatus } from "@/lib/assistant/credential-vault";
import { modelCatalog } from "@/lib/assistant/config";
import { configuredManagedModel } from "@/lib/assistant/managed-model";
import { verifiedSession } from "@/lib/workspace";
import { changeOpenAIKey } from "./actions";

type Props = PageProps<"/admin/ai-credentials">;

function credentialReadTimedOut(error: unknown) {
  return error instanceof Error && "code" in error &&
    (error.code === "55P03" || error.code === "57014");
}

async function readCredentials(userId: string) {
  let authorized = false;
  return getConnection().begin("isolation level repeatable read read only", async tx => {
    await tx`select set_config('lock_timeout','3000',true), set_config('statement_timeout','10000',true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${userId}`;
    if (!admin) return null;
    authorized = true;
    const [stored] = await tx<{ encrypted_key: string | null; key_version: string | null; revision: string }[]>`
      select encrypted_key,key_version,extract(epoch from updated_at)::text as revision
      from platform_ai_credentials where provider='openai'`;
    const state = platformOpenAIKeyStatus(stored, process.env.AGENTFLOW_OPENAI_KEY);
    const history = await tx.savepoint(historyTx => historyTx<{
      id: string; operator: string; operation: "rotate" | "revoke"; occurred_at: string;
    }[]>`
      select id,actor_subject as operator,operation,
        to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') as occurred_at
      from platform_ai_credential_events
      where provider='openai' and operation in ('rotate','revoke')
      order by created_at desc,id desc limit 25`).catch((error: unknown) => {
      if (credentialReadTimedOut(error)) return undefined;
      throw error;
    });
    return { state, history, revision: stored?.revision ?? null };
  }).catch((error: unknown) => {
    if (authorized && credentialReadTimedOut(error)) return undefined;
    throw error;
  });
}

async function Credentials({ searchParams }: Props) {
  const session = await verifiedSession();
  if (!session) notFound();
  const credentials = await readCredentials(session.user.id);
  if (credentials === null) notFound();
  if (!credentials) return <main className="assistant-studio">
    <Link href="/admin">Platform administration</Link>
    <h1>AI credentials</h1>
    <p role="alert">Credential status could not be loaded. Reload this page to try again.</p>
  </main>;
  const model = configuredManagedModel();
  const encryptionAvailable = credentialEncryptionAvailable();
  const { result } = await searchParams;
  return <main className="assistant-studio">
    <Link href="/admin">Platform administration</Link>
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
      <p>{credentials.state}</p>
      <p>Managed assistants use this platform connection. Saving a key does not test it or send a request.</p>
      {result === "saved" && <p role="status">Encrypted key saved.</p>}
      {result === "revoked" && <p role="status">Key revoked for managed execution.</p>}
      {(result === "unavailable" || !encryptionAvailable) && <p role="alert">Credential encryption is unavailable. Check the server key configuration.</p>}
      {result === "busy" && <p role="alert">The credential change timed out. Check the current status and try again.</p>}
      {result === "stale" && <p role="alert">The platform key changed after this page opened. Check the current status before trying again.</p>}
      {result === "invalid" && <p role="alert">Enter a valid provider key or confirm revocation.</p>}
      {encryptionAvailable && <form action={changeOpenAIKey.bind(null, credentials.revision)}>
        <label>New provider key<input name="key" type="password" autoComplete="off" required maxLength={512} /></label>
        <button name="action" value="save">Save encrypted key</button>
      </form>}
      <form action={changeOpenAIKey.bind(null, credentials.revision)}>
        <label><input type="checkbox" name="confirm" required /> I understand managed AI requests will stop using this key.</label>
        <button name="action" value="revoke">Revoke platform key</button>
      </form>
    </section>
    <section aria-labelledby="credential-history">
      <h2 id="credential-history">OpenAI credential history</h2>
      <p>Up to 25 recent rotations and revocations recorded by AgentFlow.</p>
      {credentials.history === undefined ? <p role="status">Credential history could not be loaded. Reload this page to try again.</p>
        : credentials.history.length === 0 ? <p>No credential changes recorded.</p> : (
        <ul className="whatsapp-received-list">
          {credentials.history.map(event => <li key={event.id}>
            <strong>{event.operation === "rotate" ? "Key rotated" : "Key revoked"}</strong>
            <time dateTime={event.occurred_at}>{event.occurred_at.replace("T", " ").replace("Z", " UTC")}</time>
            <details><summary>Operator ID</summary><code>{event.operator}</code></details>
          </li>)}
        </ul>
      )}
    </section>
  </main>;
}

export default function Page(props: Props) {
  return <Suspense fallback={<p className="loading">Loading AI credentials…</p>}><Credentials {...props} /></Suspense>;
}
