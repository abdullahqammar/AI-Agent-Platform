# WhatsApp release acceptance

## Local verification

Use a disposable AgentFlow PostgreSQL database and apply migrations with the existing restricted database role. Run the database, webhook, feature availability and provider adapter suites. The database suite injects mock provider transports and exercises concurrent claims, expired leases, duplicate deliveries, ambiguous provider responses, and competing budget reservations. Exercise the WhatsApp setup and staff flows in Chromium. Check that workspace owners and anonymous users cannot open the platform usage page.

Run the worker with both provider operation flags absent or set to false to exercise startup, polling and SIGTERM handling without contacting providers. Use an explicitly configured synthetic workspace route. The process logs aggregate progress, polling errors, a successful polling heartbeat at startup and at most once per minute during healthy polling, and graceful shutdown. If some routes fail, the worker still processes the other routes and logs an aggregate failure count at most once per minute during continued degradation. If all routes fail, the worker backs off. Queue discovery uses a three-second lock timeout and a ten-second per-statement timeout, scoped to each polling transaction. A fully successful cycle after an error emits a fresh heartbeat. Use a supervisor to restart the process after host or worker failure. Alert on missing successful polling with a threshold that accounts for cycle duration. These logs measure polling health. Verify delivery and provider availability separately.

With a local database and synthetic route settings loaded, run `node scripts/whatsapp-worker.mts --check` before starting the worker. It compares configured assistant routes with tenant-scoped WhatsApp channel assignments and active published assistants. Unmatched routes exit nonzero. With sending enabled in configuration, the check also exits nonzero if a matched route has no locally readable credential. When generation is enabled and a configured route passes the automatic reply feature gates, the check also verifies that a platform AI credential is locally readable. An unavailable or revoked credential or a missing or invalid daily budget for an eligible workspace exits nonzero. For each eligible matched route, the check validates the published assistant configuration using the same rules as generation and requires a valid versioned rate for its approved OpenAI model. Managed routes use the platform model policy. The daily budget must cover one full reservation at the configured rate. The preflight checks the configured limit independently of current consumption. The check reports counts and status and performs no job claims or provider requests. Paused routes may match their assignments.

Use `GET /api/health/ready` for application readiness. It checks the restricted runtime role, expected migration entries and forced row-level security on the WhatsApp AI attempt and outbound queue tables. Expect HTTP 200 with a migrated database and HTTP 503 during an outage or when the database fails these checks. The response is uncached and reports only readiness status. Set the supervisor probe timeout to allow for database connection failure. Check the worker and provider separately.

## Database restore exercise

The local PostgreSQL 18.4 drill used a disposable instance, applied the repository migrations to a fresh database, seeded two synthetic businesses, and restored a custom-format dump into a separate empty database. The checks compared migration journals, recovered both fixture rows, confirmed forced row-level security and verified that the restricted runtime role saw zero businesses without tenant context and only its selected business with tenant context.

Repeat the restore exercise in approved staging before launch:

1. Record the deployed revision, PostgreSQL version, migration journal, backup timestamp and the recovery objectives. Verify the backup can be retrieved and decrypted by authorized operators.
2. Restore into an empty isolated database using the approved restore role. Keep traffic, webhooks, workers and provider calls disabled. Restore approved role definitions and policies. Use separate protected configuration to supply required encryption key versions. Keep the key material out of the database backup.
3. Verify schema ownership, the migration journal, forced RLS, the restricted runtime role and synthetic cross-workspace separation. Check that the application can read the restored data and that encrypted records can be decrypted using approved test credentials without calling providers.
4. Inspect queued and uncertain outbound deliveries and held reservations before enabling any workers. Reconcile records against provider evidence before authorizing processing. Record restore time, recoverable data age, discrepancies and the cutover decision.
5. Keep the original database available until the restore is accepted. Roll back by routing to the previously approved database only after comparing writes made since cutover. Keep failed restores isolated.

## Prerequisites for an authorized live pilot

- Use an approved Meta test app, test WhatsApp Business account, test number and opted-in test recipient. Verify current eligibility, app permissions, Tech Provider or Embedded Signup requirements, messaging rules, regional restrictions and pricing from Meta before enabling customer traffic.
- Use an HTTPS staging callback and a staging database with a restricted runtime role, verified backups and a documented restore exercise. The checked-in database connector currently accepts a local development target. A hosted database connection policy and deployment configuration must be approved and implemented before a hosted pilot.
- Configure the webhook verify token and signing secret through protected server bindings. Provision a tenant-scoped WhatsApp channel and its assistant assignment. Add the verified app account, phone number, workspace and assistant IDs to the trusted route list.
- Bind a dedicated test credential to the channel reference. Configure the approved Graph API version, workspace feature release, entitlement and preference. Confirm the OpenAI project, approved model and synthetic test data. Supply approved, versioned model rates and a small explicit workspace budget before enabling generation.
- Start with outbound and generation disabled. Obtain specific approval for each live operation, including any spend. Use synthetic business facts and no production customer records.

## Pilot acceptance sequence

1. Complete the webhook subscription challenge. Verify that valid signed test text appears in the intended workspace and that duplicate delivery produces one message. Confirm that an unknown route does not receive a successful ingest acknowledgement.
2. Assign a test conversation to a staff member. Queue one manual reply and verify provider acceptance, delivery receipt, and visibility in the intended workspace only. Verify that a revoked staff assignment or channel credential prevents a new send. With mock generation and outbound providers, remove a language preference after a personalized reply is queued and before dispatch. Confirm that new personalized jobs block the send and hand off to staff. Before deploying migration 0031, review queued replies created by earlier versions because they have no preference snapshot.
3. Enable generation and dispatch for the approved route. Send an in-scope question. Verify that AgentFlow creates one reserved attempt, uses authorized knowledge, sends one reply, and records provider tokens and the final estimate.
4. Test staff takeover during generation and before dispatch. Verify that stale AI output cannot be queued or sent after takeover, and that staff cannot resume with unsettled outbound work.
5. Simulate timeouts and worker termination with mocks. Restart the worker and verify that unresolved attempts remain held for reconciliation. Verify that duplicate and out-of-order receipts do not regress the thread status.
6. In **Your workspaces → WhatsApp AI usage**, review unresolved attempts across UTC day boundaries. Treat the displayed reservations as estimates. Reconcile test usage with provider records, verify the approved message rules and costs, and record the release decision. Keep customer traffic disabled until known launch blockers are resolved.


## Offline AI cost review

Open **Platform administration → WhatsApp AI usage → Unresolved AI costs** and select a configured workspace. Download the displayed attempts as JSON for authorized offline review. Each file includes the current page of up to 50 unresolved attempts, with UTC timestamps, internal references, model, rate version and original reservations in USD micros. Use **Next page** to review older-to-newer results. The export includes a `hasMore` flag and a `nextCursor` value when another page is available.

Compare against approved provider records for the matching time and model. Internal references identify AgentFlow records. Record any ambiguity where provider evidence cannot establish the corresponding request. Keep the export with restricted operational records and follow the applicable retention rules. The export records reservation metadata and does not change budgets or accounting.
