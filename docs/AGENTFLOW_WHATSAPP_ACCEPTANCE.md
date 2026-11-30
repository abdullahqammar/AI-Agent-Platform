# WhatsApp release acceptance

## Local verification

Use a disposable AgentFlow PostgreSQL database and apply migrations with the existing restricted database role. Run the database, webhook, feature availability and provider adapter suites. The database suite injects mock provider transports and exercises concurrent claims, expired leases, duplicate deliveries, ambiguous provider responses, and competing budget reservations. Exercise the WhatsApp setup and staff flows in Chromium. Check that workspace owners and anonymous users cannot open the platform usage page.

Run the worker with both provider operation flags absent or set to false to exercise startup, polling and SIGTERM handling without contacting providers. Use an explicitly configured synthetic workspace route. The process logs aggregate progress and polling errors. Use a supervisor to restart the process after host or worker failure.

## Prerequisites for an authorized live pilot

- Use an approved Meta test app, test WhatsApp Business account, test number and opted-in test recipient. Verify current eligibility, app permissions, Tech Provider or Embedded Signup requirements, messaging rules, regional restrictions and pricing from Meta before enabling customer traffic.
- Use an HTTPS staging callback and a staging database with a restricted runtime role, verified backups and a documented restore exercise. The checked-in database connector currently accepts a local development target. A hosted database connection policy and deployment configuration must be approved and implemented before a hosted pilot.
- Configure the webhook verify token and signing secret through protected server bindings. Provision a tenant-scoped WhatsApp channel and its assistant assignment. Add the verified app account, phone number, workspace and assistant IDs to the trusted route list.
- Bind a dedicated test credential to the channel reference. Configure the approved Graph API version, workspace feature release, entitlement and preference. Confirm the OpenAI project, approved model and synthetic test data. Supply approved, versioned model rates and a small explicit workspace budget before enabling generation.
- Start with outbound and generation disabled. Obtain specific approval for each live operation, including any spend. Use synthetic business facts and no production customer records.

## Pilot acceptance sequence

1. Complete the webhook subscription challenge. Verify that valid signed test text appears in the intended workspace and that duplicate delivery produces one message. Confirm that an unknown route does not receive a successful ingest acknowledgement.
2. Assign a test conversation to a staff member. Queue one manual reply and verify provider acceptance, delivery receipt, and visibility in the intended workspace only. Verify that a revoked staff assignment or channel credential prevents a new send.
3. Enable generation and dispatch for the approved route. Send an in-scope question. Verify that AgentFlow creates one reserved attempt, uses authorized knowledge, sends one reply, and records provider tokens and the final estimate.
4. Test staff takeover during generation and before dispatch. Verify that stale AI output cannot be queued or sent after takeover, and that staff cannot resume with unsettled outbound work.
5. Simulate timeouts and worker termination with mocks. Restart the worker and verify that unresolved attempts remain held for reconciliation. Verify that duplicate and out-of-order receipts do not regress the thread status.
6. Reconcile test usage with provider records, verify the approved message rules and costs, and record the release decision. Keep customer traffic disabled until known launch blockers are resolved.
