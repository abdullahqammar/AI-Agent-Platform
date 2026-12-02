import journal from "../../../../../drizzle/meta/_journal.json";
import { getConnection } from "@/db/connection";

const expectedMigrations = journal.entries.map(entry => entry.when);
const tenantTables = [
  "businesses", "business_memberships", "conversations", "messages", "knowledge_documents",
  "assistant_learning_signals", "whatsapp_customer_preferences", "whatsapp_ai_attempts", "whatsapp_outbox",
];

export async function GET() {
  let ready = false;
  try {
    const [check] = await getConnection().begin("read only", async tx => {
      await tx`select set_config('statement_timeout', '2000', true), set_config('lock_timeout', '1000', true)`;
      return tx<{ ready: boolean }[]>`
        select current_user = 'agentflow_app'
          and exists (select 1 from pg_roles where rolname=current_user and not (rolsuper or rolcreatedb or rolcreaterole or rolbypassrls))
          and (select count(*) from public.__drizzle_migrations where created_at in ${tx(expectedMigrations)}) = ${expectedMigrations.length}
          and (select count(*) from pg_class
            where relnamespace='public'::regnamespace and relname in ${tx(tenantTables)}
              and relrowsecurity and relforcerowsecurity) = ${tenantTables.length} as ready`;
    });
    ready = check?.ready === true;
  } catch {
    // Keep database configuration and failure details out of the public response.
  }

  return Response.json({ status: ready ? "ready" : "unavailable" }, {
    status: ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
