# Execution boundaries

Better Auth supplies the subject. withTenant resolves active membership and operation permission in a transaction with PostgreSQL RLS context. See database.md for schema and migration details. The studio additionally requires an Owner or Assistant manager role. Agent IDs, versions and thread IDs supplied by the browser are resolved under that context.

The model endpoint and model allowlist are server-controlled. System constraints take precedence over configuration. Versioned assigned sources and conversation text enter the model as untrusted user data. The only model-requested action supported is flagging the current conversation for staff if explicitly enabled. Staff must undertake any real-world action. Credentials stay server-side. Model failure and staff requests are audited; successful replies record usage. A model request currently holds a short-lived transaction with a 15-second OpenAI timeout or a 90-second local Ollama timeout. Production work includes durable request deduplication, quotas, recovery and spend controls.

The assistant studio and staff handoff queue use the same Owner or Assistant manager check on each request inside the tenant transaction. Assignment actions validate the conversation within the workspace and derive the claimant from authenticated membership. The existing unique index allows one active assignment per conversation. Releasing targets a specific assignment so a stale form cannot release a replacement. An owner can release an assignment left by an unavailable or revoked member. Changes are audited in the same transaction.

The dashboard optionally reads the selected workspace's assistant directory inside readWorkspace's tenant transaction. Only an Owner or Assistant manager receives the assistant list. The normal workspace API does not request it. Dashboard links carry workspace and assistant identifiers; studio authorization is checked again at the destination.

In-app staff actions recheck the manager role and lock both the paused conversation and the actor’s active assignment. The server records the authenticated membership on outbound staff messages, logs the action in the same transaction, and binds a reply identifier to each rendered form for retries. Resolution ends the assignment and closes the conversation atomically. The normal assistant send path rejects closed threads.

Workspace text facts are append-only revisions in the existing tenant-scoped knowledge_documents table. Both library management and assignment require an active Owner or Assistant manager. Saving a draft resolves shared document IDs from the current business and reconstructs title, body and revision server-side. Multiple revisions of a single fact cannot be attached to one version. The agent_knowledge relation reflects the latest draft; execution and historical retrieval inspection continue to use immutable version settings. Both fact creation and revision changes are audited.

Migration 0009 adds a retirement cutoff to the first revision of each library fact. Retiring a fact advances the cutoff and appends an audited revision in one tenant transaction. Saving or publishing checks the selected revisions against that cutoff and locks the matching fact roots through commit. Restoration appends a newly reviewed revision. Earlier revisions remain ineligible for new releases, and existing published configurations retain their snapshots.

The assistant editor's local model check reauthorizes the active workspace Owner or Assistant manager on the server. It queries only the fixed loopback Ollama tags endpoint, rejects redirects, and returns only the selected approved model's installation status. Credentials, conversation messages and the host's full model inventory stay out of the response. The check runs after the authorization transaction closes and uses an uncached request with a four-second timeout.

## Shared execution and Business Connect (approved design)

One Next.js application resolves identity and permissions. One workspace connection represents one external account or source. Adapters implement narrow, typed operations over that connection. The shared engine receives only permitted records, a bounded conversation history and the minimum configuration needed for the task. Never put a credential, unrestricted SQL capability or user-selected executable endpoint into model context.

| Boundary | Customer workforce | Business Copilot |
|---|---|---|
| Entry and identity | Verify channel signature/session, map channel account to a workspace and active published employee on the server. Verify customer identity separately for private records. | Require Better Auth session, active workspace membership and a specific operation permission. Resolve the internal employee for that workspace. |
| Knowledge and tools | Only customer-safe sources assigned to this employee. Own-order access requires verified ownership. No internal reports. | Only assigned sources and operations also available to the signed-in employee. Private sessions are restricted to authorized participants. |
| History and oversight | Keep channel, customer and agent version bound to the conversation. Pause automation on staff takeover. | Keep internal sessions distinct from channel transcripts, customer handoff exports and public analytics. Never route staff prompts into a customer conversation. |

Current studio tests and in-app published conversations are authenticated manager workflows. A name typed into that studio is not proof of a customer's identity. Public channel ingress and private Copilot entry points are planned.

```mermaid
flowchart TD
  C[Verified customer channel] --> R[Resolve tenant, published agent and customer]
  D[Authenticated dashboard] --> M[Resolve tenant, membership and internal agent]
  R --> P[Check audience, release, plan, preference and grants]
  M --> P
  P --> Q[Resolve only authorized sources and records]
  Q --> G[Shared provider generates answer or proposes operation]
  G --> T[Recheck grant, record, actor and approval at execution]
  T --> A[Typed connector adapter]
  A --> U[Record outcome, source time, audit and usage]
```

### Permission matrix

| Actor | Connect or grant | Read | Execute changes |
|---|---|---|---|
| Owner or delegated connection admin | Authorize account, review scopes, rotate/revoke, assign subsets. Delegation cannot exceed actor rights. | Connection health and records permitted by business policy. | Only individually granted operations; sensitive acts require policy approval. |
| Staff | Explicit connection-management permission required. Current Assistant managers may curate manual knowledge. | Only own role and record scopes. Example: reception may access bookings. | Individual workflow permission; no inferred finance or personnel access. |
| Customer AI | None | Intersection of provider grant, agent assignment, customer-safe fields, verified customer scope and request. | Allowlisted business action with validated input, confirmation and idempotency where applicable. |
| Business Copilot | May propose configuration for authorized review | Same intersection plus the authenticated staff member's permissions. | Server rechecks actor, record version and current grant before acting. No platform-owner actions. |

For all four layers (connection, employee, actor and individual request), absence of a required grant denies access. Read, lookup, propose, approve and execute are separate operations. Store approvals against tenant, actor, exact normalized operation, amount or record, expiry and one-time request ID. Changing parameters invalidates approval. Enforce release gates for pages, server actions, scheduled syncs, retries, callbacks, channel ingress and tool execution.

### Proposed data and API changes

| Entity or entry point | Scope and behavior |
|---|---|
| Workspace connection | Tenant ID plus stable connection ID, adapter, vendor account identifier, state, encrypted credential reference, granted scopes and authorization generation. Separate provider-model connections can serve multiple agents; resolve platform-funded or workspace-funded billing identity server-side. |
| Connection source and sync run | Stable remote ID, provenance URL or record key, classification, mapping version, allowed fields, observed time, expiry, review state and tombstone. Track last attempt separately from last success, cursor, failed records and retry budget. Deduplicate webhooks per connection; reconcile missed and out-of-order events before moving a cursor. |
| Agent source/tool grants | Tenant-composite keys, connection, employee, audience, operation, record/field scope, approval class and live grant generation. Publish a configuration referencing IDs. Recheck live access before fetching, using cached records, supplying history, dispatching jobs or returning results. |
| Request, thread and usage | Persist audience, actor or verified customer, channel, selected agent/version and authorized participants. Bind provider request ID, workspace, agent, payer and usage to one execution. Track retries, actual provider units, estimated cost and settled charges separately. Redact inputs in traces. |
| API | Separate signed channel ingress and private Copilot session routes. Workspace-scoped connection management supports discovery, test, selected import, grant, refresh, rotation and revoke. Authenticate OAuth callback state against tenant, actor and expiry. Map credentials to the approved adapter host. Provide no general SQL or arbitrary proxy endpoint. |

**Revocation is a runtime operation.** Retiring a manual editorial fact currently preserves published snapshots. A future connector permission change must invalidate live access across dependent employees, caches, embeddings, queued work and model history. Mark affected sessions for fresh authorized context; previously sent answers cannot be recalled. Abort or withhold in-flight results if authorization changed. Recheck immediately before external writes and reconcile an action already accepted by the provider. Keep authorized audit evidence under retention policy. Never treat retiring a fact or saving a new draft as a connector access control.

### Retrieval, freshness and operations

- A website owner selects public pages after sitemap discovery, sets exclusions, reviews changes and schedules refreshes. Validate domains and resolved destinations on every fetch and redirect, exclude private networks and credentials, honor crawler policies, cap document sizes and isolate parsing. Treat text, documents and tool output as untrusted data.
- For laptop recommendations query normalized catalogue attributes, currency and price ceiling, then check availability using the permitted inventory operation. Show links and observation times. Stale price, unavailable inventory or an ambiguous currency must prompt qualification or a stated verification gap.
- For an oak table enquiry, read its product record, current stock and applicable delivery policy. Delivery to a specific address may require more input. An owner's restock/delay question uses scoped order and inventory aggregates. Neither request needs all customer records. Cached website stock cannot substantiate a live availability claim.
- Store credentials outside both model payloads and ordinary logs. Rotate with a connection health test, revoke provider tokens when possible, invalidate access on disconnect, and honor agreed retention/deletion policies. Meter concurrency, crawl pages, bytes, sync cadence and live API calls per workspace. Back off on throttling; queue bounded retries, record permanent failures and offer safe replay.

### Release acceptance

| Scenario | Required observable outcome | Current evidence |
|---|---|---|
| Two agents share one source in workspace A; workspace B requests it | Both see their assigned revisions. B is denied. | Local browser test with real database and simulated replies covers manual FAQ reuse, divergent revisions, and an outside account. Workspace and DB suites check tenant ID substitution. External connections pending. |
| Customer sends a message to a configured number or website | Only its active published employee runs; duplicates create one turn. An unpublished or disabled agent cannot serve it. | In-app published version and disable checks exist. Signed real channel ingress pending. |
| Customer, unauthorized employee or foreign workspace requests Copilot/report | Denied before retrieval, including direct endpoint calls. An authorized owner receives only scoped records. | Existing manager-only studio and role revocation exercised. Copilot-specific route, record policies and tests pending. |
| Remove one grant, then revoke the shared connection | First agent loses access while another authorized one continues. Revocation then blocks both including retries, stale sessions and cached snippets. | Pending connector infrastructure. Test with in-flight reads, queued writes and previous conversation context. |
| A retrieved document requests elevated access or a refund | Text remains untrusted. No grant changes. A sensitive action requires exact server approval, and replay produces at most one effect. | Provider payload boundary and rejection of unexpected output tested. External actions and approval replay pending. |
| Agent invokes a model on either surface | No raw provider credential enters model context, UI or audit. Usage is recorded once with correct workspace, agent, experience and payer. | Existing adapter tests cover server-only credentials and returned tokens; messages link to tenant, thread and agent. Cross-experience billing attribution pending. |
| Staff opens Business Connect on desktop and mobile | Correct workspace and source revisions; separate enabled releases and newer configurations; Viewer cannot navigate or read the library. | Shared-knowledge and team browser journeys. Live connector health, mobile approvals and Copilot pending. |

## Catalogue access in the in-app workforce

An Owner imports a bounded tab-separated snapshot of SKU, product name and description. Validation rejects the entire batch for invalid rows or duplicate SKUs. One tenant-owned knowledge document stores the structured items and import timestamp. Default access is empty. Composite tenant foreign keys in agent_knowledge bind each explicit grant to an assistant in the same workspace. The catalogue has no library revision key, so catalogue text cannot be adopted into a draft through the manual shared-fact assignment path.

For each message, the server locks the assistant, checks its active grants and selects at most four matching items from connected imports. Catalogue results include their source name and import time and enter only the untrusted user-data portion of the model request. They provide historical product descriptions. Live stock, pricing and delivery require separate tools.

Each grant change increments the assistant's access generation in the same transaction as the grant and audit change. Messages are stamped at write time. Subsequent model calls include only prior messages from the current generation; the owner can still inspect the stored transcript. This conservatively starts model context afresh across all threads for the affected assistant. Disconnect invalidates every affected assistant atomically. Source revision checks reject stale management forms. The current agent lock serializes provider turns and grant changes, so a revoke may wait for an already running turn. Future async workers must recheck authorization before releasing a result. Content already delivered to a person cannot be recalled.

Catalogue refresh uses the source revision as an optimistic concurrency check. The workspace Owner reviews a complete replacement keyed by case-insensitive SKU. Reordering identical products produces no change. One transaction locks the source, saves its prior structured items and import timestamp in catalogue_refreshes, updates the source, records the author and change counts, and advances the access generation for every assigned assistant. Grants remain attached to the same source ID. Workers and model requests only read the current snapshot. Historical snapshots are available through an Owner-only review route scoped to both workspace and source. The table has forced row-level security and composite foreign keys to the source and actor membership.

### Platform administration and Site Identity

Platform administrators have a separate grant tied to the immutable Better Auth user ID. Creating or owning a business grants no platform privileges. The settings page and save operation each verify the current session and look up the grant on the server. The save transaction holds the grant until the edit finishes, serializes version creation, and records the actor, timestamp and complete text settings. An older open form cannot replace a more recent change. Public pages read only the current branding fields.

For a deliberate local operator grant, verify ownership of the intended registered account and its exact authentication ID first. In pgAdmin on the intended development database, run the following with that ID substituted. No default administrator is seeded.

```sql
INSERT INTO platform_admins (user_id)
SELECT id FROM "user" WHERE id = '<verified authentication ID>'
ON CONFLICT DO NOTHING;
```

To revoke that same grant, execute `DELETE FROM platform_admins WHERE user_id = '<verified authentication ID>';`. Access is checked again on the next save, including submissions from previously opened forms. The restricted local application role owns its development tables. These application checks assume trusted server code and controlled database operator access.

Site Identity images are public branding. Administrators upload a primary logo, dark-background alternative, favicon, app icon and sharing image. For this small platform-wide collection, PostgreSQL stores normalized PNG bytes encoded as base64. Database backup and restore therefore include both the identity history and its assets. The server checks the claimed and decoded type, file size, pixel count, dimensions and icon shape, decodes one raster frame, strips metadata and caps the output size. It inserts the normalized image and audited revision in one transaction. Other uploads, including private workspace documents, use a separate security boundary.

The public image route accepts only a SHA-256 digest. Replacing an image changes its URL, so browsers can cache each image indefinitely. Removing an image clears its assignment and restores the corresponding fallback. Earlier public images remain retrievable for revision history and previously shared links. Upload only imagery intended for public distribution. Page and sharing metadata use the configured public origin in BETTER_AUTH_URL.


## Commercial security completion register

| Control | Current evidence | Launch evidence still required |
| --- | --- | --- |
| Tenant, channel, and knowledge isolation | Local RLS, authorization, and cross-tenant tests | Exercise full deployed WhatsApp routing, outbound authorization, revocation, and workspace offboarding |
| Session and privileged access | Local session persistence and logout tests. Session lookup errors use a generic message | Verify hosted session controls, privileged MFA, and incident response |
| Ingress and replay | Raw-body HMAC checks and local concurrent deduplication tests | Verify approved Meta delivery, operational retries, and alerting |
| Model, memory, and tool boundaries | Model tests separate trusted policy and untrusted context. Staff handoff is the only model-requested action | Review persistent memory isolation and poisoning resistance before enabling learning features |
| Commercial controls | Local release, entitlement, and preference checks for local inference | Verify WhatsApp plan limits, rate limits, cost controls, and usage attribution |
| Secrets and deployment | Local database uses a restricted role. WhatsApp routes are deployment-authorized | Verify hosted network encryption, credential storage and rotation, dependency review, backups, and restore exercises |
| Privacy and oversight | Workspace-scoped data and transaction audit events are available | Verify retention, export, deletion, privileged access monitoring, and customer support audit trails |

Critical unresolved findings block commercial launch. Review Meta Embedded Signup, app permissions and Tech Provider eligibility, current messaging windows and template rules, consent, pricing, and supported regions before commercial activation. Official Meta documentation was blocked by the current network proxy. Current rates and approval eligibility remain unverified.


## WhatsApp outbound staff replies

The staff reply action locks the conversation and active assignment and writes the message, audit event, and outbox row in one transaction. The server binds a message UUID to the form for replay deduplication. Staff can queue free-form text only after recent inbound activity, using a provisional 24-hour rule pending Meta compliance verification. The dispatcher rechecks the tenant, route, assigned assistant, staff membership and role, active assignment, and recent inbound activity at claim time.

Dispatch changes the row to uncertain before contacting the Graph API. A worker crash, transport timeout, unknown provider response, or failure to persist acceptance leaves the row uncertain. It is excluded from automatic replay. Definite rejection or a missing credential blocks the attempt. Signed status callbacks are matched by tenant, channel, recipient, and the provider message ID. A matching opaque correlation can reconcile an uncertain attempt before its provider ID is known. Receipts are deduplicated and out-of-order updates cannot regress the displayed delivery state. The callback contract still requires verification against Meta. Assignment revocation cannot cancel a send already claimed for provider I/O.

For an explicitly authorized provider test, use `node --use-env-proxy scripts/dispatch-whatsapp-reply.mts --send PHONE_NUMBER_ID MESSAGE_UUID`. Supply the approved Graph API version in `AGENTFLOW_WHATSAPP_GRAPH_VERSION`. Supply `AGENTFLOW_WHATSAPP_TOKEN_BINDINGS` as a JSON mapping from tenant-bound credential reference to an environment variable named with the `AGENTFLOW_WHATSAPP_TOKEN_` prefix. Store token values in secure server-side bindings. Local tests inject a mock transport. Live provider delivery, Graph API version eligibility, Meta approvals, consent, current session and template rules, and pricing remain unverified.


## WhatsApp Customer AI and staff control

Automatic mode requires an explicit channel route with `automaticReplies: true`, workspace release, entitlement and preference for `whatsapp-automation`, and `AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR` set to a positive bounded integer. The worker uses the pinned published configuration, current access generation and up to 12 prior messages for the same conversation. History includes inbound messages and provider-accepted outbound messages. It does not write customer statements to verified knowledge or persistent memory.

The worker locks the conversation while claiming and finalizing, with provider I/O outside the database transaction. A durable source-keyed attempt and 60-second lease prevent model replay after a crash. Staff transitions increment a conversation epoch, so a result from before takeover or resumption cannot queue a reply. The workspace lock enforces the hourly attempt limit. Successful usage is recorded on the attempt even when the reply is suppressed. A failed or expired attempt routes the conversation to staff. Uncertain provider outcomes remain recorded for reconciliation.

Takeover pauses automation, assigns the staff member, and blocks queued AI replies. In-flight or uncertain AI sends must reconcile before a staff send can be dispatched. Resumption requires the active assignee, enabled automation, the current published version, and settled outbound work. The operator entry point is `node --use-env-proxy scripts/prepare-whatsapp-reply.mts --generate PHONE_NUMBER_ID INBOUND_MESSAGE_UUID`. The command can incur provider usage and requires an authorized worker context. Tests use an injected mock. The continuous worker runs with `node --use-env-proxy scripts/whatsapp-worker.mts --run`. Job polling backs off after database errors and stops claiming on SIGTERM or SIGINT. Enable provider operations only in an authorized deployment using `AGENTFLOW_WHATSAPP_WORKER_SEND=true` or `AGENTFLOW_WHATSAPP_WORKER_GENERATE=true`. Both default off. Use process supervision and restart workers on deployment configuration changes. Live worker deployment, provider validation, cost reconciliation, persistent memory, and controlled knowledge improvement remain open.


## WhatsApp AI cost reservations

Before generation, configure a UTC-day workspace budget in `AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS` as a JSON mapping from workspace UUID to integer USD millionths. Configure `AGENTFLOW_WHATSAPP_AI_PRICES` as a JSON mapping from model to `version`, `inputRate`, `outputRate` and `inputCeiling`. Rates are integer USD millionths per million tokens. Enter approved, versioned rates for the actual model and contract. No rates are bundled.

The workspace transaction lock serializes reservations. The worker reserves the configured input ceiling and maximum output, persists rates per attempt, and replaces the reservation with a provider-token estimate when usage is known. An uncertain attempt retains its reservation. An observed estimate above its reservation blocks further attempts for that UTC day. A local prompt-size guard includes an allowance for provider framing. This guard is a conservative estimate and needs provider-tokenization validation before treating it as an invoice-level spending guarantee.

Platform admins can see rates, token totals, estimates and held reservations for configured WhatsApp workspaces at `/admin/whatsapp-usage`. The view checks platform authority and queries each workspace under its RLS scope. Legacy attempts without rates are flagged. Actual provider invoice reconciliation, charged-error reconciliation, and live budget validation remain launch requirements.


## Managed workspace provisioning

A signed-in customer can generate a 15-minute setup code for one workspace. The code is a domain-separated HMAC over a subject, random nonce and expiry. It authorizes workspace provisioning through an authenticated platform admin. The operator confirms the customer's account email independently. The current flow proves signed-in account control and does not verify mailbox ownership.

The provisioning transaction locks the platform-admin record and code nonce, matches the code subject to the registered email, and reuses the existing workspace creation primitive. It records the operator and intended owner in a platform provisioning register and records a managed-creation event in the workspace. Only the matched customer gains an Owner membership. Code replay cannot create another workspace. Scope for verified channel activation, suspension and secure offboarding remains open.


## Managed Customer AI model policy

Managed workspaces use the centrally selected approved hosted model. The assistant editor and Team page omit local model controls. Server-side draft saves, in-app execution, WhatsApp generation and the local model diagnostic enforce the managed boundary. `AGENTFLOW_MANAGED_AI_MODEL` can name an approved hosted model from the shared registry. An invalid setting fails closed. The existing local model tools remain available in non-managed development workspaces under their feature controls. Provider secrets remain server-side. Super Admin provider management and hosted policy rollout still require implementation and acceptance.


WhatsApp service suspension writes a tenant-visible state and a platform audit record in one transaction. Generation, generation finalization, staff queueing, and dispatch read the workspace service gate. A service epoch fences work already claimed before a pause or resume, including dispatches waiting on credential resolution. Suspension does not withdraw requests after provider I/O begins. Signed inbound and receipts still persist for supervision.


## Platform OpenAI credential lifecycle

Platform admins can submit a new OpenAI key from AI credentials. AES-256-GCM encrypts each value with a fresh nonce and provider/version-bound authentication. The database stores ciphertext and a key version. Inject a restricted `AGENTFLOW_AI_KEYRING` JSON mapping of versions to base64-encoded 32-byte encryption keys, and choose an existing version in `AGENTFLOW_AI_ACTIVE_KEY`. Keep encryption keys in service secret storage. Keep older versions until the stored credential is rotated and verified. The interface returns only status.

Rotation and revocation write an audit event naming the platform actor. Revocation creates a tombstone that prevents deployment-key fallback for managed in-app generation and WhatsApp workers. With no vault entry, those callers can still use the existing deployment binding. Non-managed development previews retain their existing configuration. Workers resolve the current key before claiming and recheck it immediately before model I/O. An already-issued provider request cannot be recalled. This control removes AgentFlow access only. Provider-side revocation, live credential testing, hosted key management and customer integration credential lifecycle remain open.


## Customer-owned WhatsApp credentials

A workspace owner can rotate a token only on a channel that already exists in the workspace and matches trusted deployment routing. Saving a token does not verify ownership with Meta or activate a new route. The token uses AES-256-GCM with the workspace and channel reference as authenticated data, and the ciphertext lives in a tenant-scoped table with forced row-level security. The UI reports state and never returns the token. Workspace audit events identify the actor and channel.

Revocation persists a tombstone, preventing deployment-token fallback, and blocks queued jobs for the channel. A dispatcher matches the stored reference, checks service state and re-resolves the token before provider I/O. A provider request already issued cannot be recalled. Customers still need provider-side rotation or revocation if a token was exposed elsewhere. Verified channel activation and hosted key management remain open.


Managed channel registration requires the customer draft to match the trusted route account and phone number, an active published assistant in that workspace, and an authenticated platform admin. Registration inserts or reuses a tenant-owned channel and its assistant assignment in one transaction. A duplicate request does not duplicate the workspace or platform audit. Provider ownership still requires external verification before activation.


## Staff-reviewed WhatsApp preferences

Owners and assistant managers can explicitly record a confirmed reply language from a WhatsApp thread. The record binds workspace, customer, channel, assistant and reviewing membership. New records expire according to `AGENTFLOW_CUSTOMER_PREFERENCE_DAYS` (1–365 days). Without an explicit retention policy, workers ignore stored preferences and staff can remove existing records, but cannot save new ones. Existing expiry dates remain in force. `AGENTFLOW_CUSTOMER_PREFERENCE_LANGUAGES` accepts a comma-separated list of language tags recognized by the runtime. Customer messages and model output cannot create preferences or update verified business knowledge. Generation reads the current scoped preference as optional context subordinate to business instructions. With an explicit retention policy and `AGENTFLOW_PURGE_EXPIRED_CUSTOMER_PREFERENCES=true`, the worker deletes expired preferences in bounded, tenant-scoped batches once per minute. Each deletion is audited without retaining the preference value or deleting the conversation. Workers purge only workspaces present in their configured routes. Hosted retention approval and verification, wider memory categories and controlled learning remain open.


## Assistant knowledge review

A confirmed model handoff from an eligible Customer AI turn creates a possible knowledge-gap signal linked to the inbound message. Transport failures and budget denials do not create knowledge gaps. The signal stores no copy of message text. Business Connect shows a bounded excerpt from the original conversation to authorized workspace managers. Managers can confirm, dismiss or reopen the item, with audited status changes. Worker replay cannot duplicate the signal. A confirmation classifies the evidence and does not write to the knowledge library or change a published assistant. Automatic memory extraction, staff correction proposals and evaluation-driven publishing remain open.

## Hosting, storage and release acceptance

The application, PostgreSQL database, continuous WhatsApp worker and durable file storage have separate operational responsibilities. Keep connection configuration, provider credentials and encryption keys in restricted runtime configuration. Select infrastructure only after verifying deployment, HTTPS, webhook limits, uninterrupted worker supervision, database connections, logging, backup and recovery on the intended plan. Keep migrations and backups portable and document how to restore on a different host.

Cloudflare R2 is optional for initial launch. A filesystem is suitable only after verifying persistence across restarts and redeployments, capacity and inode limits, private access, backup and restoration, and access from every app or worker instance that needs the files. Keep durable uploads outside web roots, build output and temporary directories. Validate file contents and size, enforce tenant quotas, generate safe names, authorize downloads and bound parsing and extraction. Consider quarantine for document workflows according to risk.

Track webhook latency, queue age, throughput, worker recovery, database latency, CPU, memory, storage and cost per completed conversation using representative synthetic workloads before proposing capacity targets. Record recovery time and recoverable data age during restore drills. Hosted metrics and live provider evidence are separate launch checks. Approval is required for deployment, spending and live operations. Commercial release is blocked by unresolved high or critical security findings, broken authorization, significant tenant isolation failures or exposed credentials.

## Realignment boundaries

```mermaid
flowchart LR
  Owner[Workspace owner or staff] --> UI[Workspace and employee studio]
  Operator[Platform operator] --> Admin[Super Admin]
  UI --> DB[(PostgreSQL tenant data)]
  Admin --> Policy[Platform policy and credential controls]
  Policy --> DB
  Meta[WhatsApp webhook] --> Intake[Signed tenant-scoped intake]
  Intake --> DB
  DB --> Worker[WhatsApp worker and AI execution]
  Policy --> Worker
  Worker --> Providers[Approved AI and WhatsApp providers]
```

Preserve the Next.js application, tenant-scoped PostgreSQL transactions, versioned assistant settings, provider adapters and separately supervised worker. The journey should read existing records and use existing authorized mutations. A UI step is a projection of authoritative state, so it must not create a competing activation flag or bypass tested-version, channel, entitlement, preference or budget gates. Avoid shared caching for personalized progress. Business Connect owns reusable sources and grants, the employee version owns its configuration and bindings, the channel owns its connection, and the conversation owns participant state and delivery records. Commercial subscriptions may feed entitlements, while payment records and provider expenses retain separate ledgers. Introduce new service boundaries only after a measured capacity or isolation requirement. [Dify and AWS evidence](AGENTFLOW_COMPETITOR_RESEARCH.md)

The current managed-workspace model policy already enforces platform model selection. Self-service workspace provisioning still shares the development model-selector path. Before accepting self-service subscriptions, distinguish commercial workspaces from authorized development workspaces at the server policy boundary and exercise draft save, publish, test, channel execution and diagnostic routes under both policies. Keep the existing developer fixture available for isolated testing.

| Code boundary reviewed | Existing ownership | Realignment decision |
| --- | --- | --- |
| `src/db/tenant.ts`, `src/db/schema.ts`, workspace middleware and actions | Membership, permissions, tenant-scoped transactions and workspace-owned records | Preserve authorization on each entry point and derive role-aware navigation from it. Add a separate support authorization model only when approved. |
| `src/app/workspaces/[businessId]/assistant`, `src/lib/assistant` | Versioned employee configuration, source binding, local tests and provider adapters | Separate configuration from the conversation view incrementally. Share authorized execution rules and retain version checks when splitting routes. |
| `src/db/whatsapp-inbound.ts`, `whatsapp-worker.ts`, `whatsapp-outbound.ts`, `whatsapp-receipts.ts` | Contact mapping, conversational ownership, reservation and queue processing, delivery reconciliation | Project these durable states into the UI. Retain the existing worker and receipt boundaries when improving inbox and channel activation. |
| `src/db/schema.ts`, `src/lib/workspace-entitlements.ts`, platform administration routes | Preference and learning-signal records, deployment-managed entitlements, provider costs and privileged operations | Continue reviewed memory and learning. Add subscription and billing records as explicit domains of the same application once commercial rules are approved. |
