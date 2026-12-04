# Implementation sequence

The full capability inventory is in section 6 of the master product blueprint. Track status, dependencies, acceptance evidence, launch blockers and Owner decisions in the [master completion register](AGENTFLOW_MASTER_COMPLETION_REGISTER.md).

Apply the standing autonomous development directive in [AGENTS.md](../AGENTS.md). Complete a task → Test → Review → Fix → Commit → Push → Select the next task → Continue immediately. Verify and push each milestone and update acceptance evidence. Record external blockers and Owner decisions here or in the master completion register, then proceed with independent work.

## First MVP release

A business owner should be able to enter business details and approved knowledge, test and publish an assistant, connect a WhatsApp Business number, and manage conversations and human handoffs from AgentFlow without writing code. WhatsApp is the first external channel. Website chat follows WhatsApp acceptance.

Complete signed webhook intake and durable deduplication before enabling real deliveries. Then link verified numbers to an authorized workspace and published assistant, add guided connection and test steps, and verify a reply and staff takeover with an approved Meta test number. Workspace owners can save their Meta account and phone number IDs as an audited draft from the dashboard. The draft does not activate a channel. The webhook authenticates Meta deliveries and stores deduplicated text messages for deployment-authorized routes under workspace row-level security. Route configuration requires a matching WhatsApp channel record and an explicit account, phone-number ID, and workspace mapping in `AGENTFLOW_WHATSAPP_ROUTES`. The workspace setup draft does not provision a route. Unrouted text returns a retryable response. Staff Handoffs shows received messages from the selected workspace. Routes can include an optional `agentId` for an active, published assistant already assigned to that channel. New deliveries on such routes create or extend a tenant-scoped staff conversation. Messages received before assistant assignment remain visible in the received-message view. Assigned staff can queue WhatsApp replies from AgentFlow. A single-job dispatcher submits messages through a configured Graph API version after checking scope, current assignment, recent inbound activity, and credentials. Provider acceptance and ambiguous outcomes are tracked separately. Signed delivery receipts update the thread and can reconcile ambiguous sends when Meta returns the opaque message correlation. An opt-in continuous worker discovers outbound jobs and prepares Customer AI replies from the pinned published assistant and bounded thread context. Durable generation leases recover expired jobs to staff without replaying an ambiguous provider request. Staff can take over or resume eligible conversations. Workspace cost reservations use configured versioned rates and daily budgets. Platform admins can review usage and reservations for configured workspaces. Live worker deployment, provider acceptance, and invoice reconciliation remain pending. See the [WhatsApp acceptance runbook](AGENTFLOW_WHATSAPP_ACCEPTANCE.md) for the authorized pilot sequence.

| Milestone | Dependency | Acceptance |
| --- | --- | --- |
| Owner-assisted and self-service provisioning | Separate platform and workspace authority | Managed workspace creation uses a signed customer setup code and grants ownership only to the customer. Channel activation, suspension, revocation, entitlements and support controls remain launch work |
| Core account and workspace isolation | Local auth and PostgreSQL | Registration, multi-business creation, switching and denial of foreign IDs in the browser and API |
| First assistant and team controls | Workspace permissions | Live provider Q&A grounded in assigned sources, persisted handoff, invitations, revocation and role-specific UI/API tests |
| Platform administration and Site Identity | Separate platform-admin authority | Audited asset replacement, safe fallback, metadata propagation and cache invalidation |
| Central feature controls | Platform authority and workspace roles | Deny unavailable, unentitled or disabled capabilities at every execution entry point |
| Channels, tools and workforce workflows | Agent versions, tenant-scoped context, event processing | Signed WhatsApp ingress, deduplication, retries, assignments and staff takeover with authorized provider setup |
| Commercial services and model routing | Entitlements, metering and provider approval | Per-business subscriptions, idempotent provider events, spend accounting and disabled-by-default model eligibility |
| Enterprise orchestration and operations | Released controls, reliable jobs and audit | Bounded handoffs and budgets, recovery, reporting, additional channels and workspace isolation under load |

Build all stages within the agreed project. Activate commercial and advanced capabilities only after operational acceptance and owner release.

In-app handoff triage now supports workspace-wide discovery, claiming and releasing assignments. Assigned staff can now reply in-app and explicitly close the conversation.

## Delivery checkpoints

| Stage | Status | Next evidence |
| --- | --- | --- |
| Core workspaces and teams | Implemented and locally exercised | Maintain isolation and revocation checks as new surfaces are added. |
| First AI employee | In-app drafts, publishing, shared FAQs, test history, staff handoff and a local model installation check are implemented | On the AgentFlow host with Ollama, get an answer from assigned knowledge, reload the conversation, then trigger and verify a handoff. |
| Platform administration | Site Identity text, image uploads, fallback, and sharing settings verified locally on desktop and mobile | Verify metadata and public asset delivery in the approved deployed environment. |
| Stage 1 channels and business workflows | In-app channel available. External channel acceptance open | Verify WhatsApp webhook signatures, duplicate delivery handling and staff takeover using an authorized test number. |
| Stage 2 commercial controls | Planned, unreleased | Enforce platform availability, plan entitlements and workspace preferences server-side. Verify workspace billing events and usage attribution before commercial activation. |
| Stage 3 workforce operations | Planned, unreleased | Verify bounded multi-agent handoffs, retries, budgets, additional channels and reporting under the same permissions and feature controls. |

The Windows provider test and the platform-admin work can proceed independently. A model installation check verifies the selected tag. A successful model reply and a persisted handoff are separate acceptance steps.

## Benchmark-informed sequence

The live dashboard directory closes the gap between creating an assistant and finding it again. First verify a grounded reply, persisted history and a model-requested handoff with an authorized live provider. Extend shared business knowledge and add safe retrieval inspection before file ingestion or channel rollout. Platform admin authority precedes Site Identity and centrally enforced availability. Workspace entitlements, credential ownership and idempotent usage records precede commercial activation and bounded orchestration. See [gap analysis](AGENTFLOW_PRODUCT_GAP_ANALYSIS.md) for decisions and [UX benchmark](AGENTFLOW_UX_UI_BENCHMARK.md) for acceptance.

The playground now records the knowledge supplied to successful test replies. Owners can now manage shared text facts, choose revisions per assistant and test updated drafts without changing published versions. Owners can retire and restore facts and identify active assistants using them. Shared FAQ authoring now supports approved question-and-answer pairs and revision selection per assistant. Next prove grounded answers and handoff with a live local model. Document and website ingestion require validation, isolated storage and processing before release.

## Business Connect and Business Copilot sequence

1. **Current Stage 1 foundation.** Business Connect uses the shared facts and FAQ library. Inspect assignments in the latest configuration and the enabled release of each assistant. Keep local Ollama acceptance and platform authority/Site Identity on the core roadmap.
2. **Structured catalogue foundation.** Read-only product imports now use tenant-scoped sources and per-assistant grants. The first acceptance covers synthetic imports, individual revocation, full disconnect and old-thread history isolation. Owners can review SKU-level changes, replace a snapshot and inspect the previous products. Platform administration and server-side release controls precede external connector rollout.
3. **Stage 1 expansion.** Add website discovery, review and refresh, then a read-only live inventory adapter selected for an actual pilot. Add explicit audience and authenticated staff sessions before a read-only Business Copilot pilot. Test the furniture customer and owner scenarios. Customer delivery through WhatsApp still requires separate provider acceptance.
4. **Stage 2, disabled pending release.** Build central availability, workspace entitlements and preferences; secure platform-managed/BYOK credentials, usage budgets, plan limits and audited approval for operational tools. Add a CRM or calendar connector against verified pilot demand.
5. **Stage 3, disabled pending release.** Broader ERP, custom integrations, bounded delegation, replayable multi-step jobs, additional channels and advanced analytics. Use operational measurements to justify cloud infrastructure changes.

Connector priority weighs repeated customer demand, a clear system of record, least-privilege scopes, test accounts and maintenance burden. After catalogue/import and website pilots, compare Shopify and WooCommerce for inventory, calendar systems for booking availability, HubSpot and Salesforce for CRM, and Drive, Sheets, Microsoft 365 or WordPress for selected content. ERP/suppliers and payment/order mutations need stronger approval and reconciliation. Each new vendor needs a named pilot and verified scopes before production enablement.

Platform administrator authorization and versioned Site Identity settings underpin the administration area. Local production-browser acceptance covers image slots, fallback, validation, and independent social metadata. Keep public reads limited to explicitly published identity data and verify asset delivery again on the deployed host.

## Four-week delivery target

| Week | Delivery focus | Evidence |
| --- | --- | --- |
| 1 | Feature controls, Site Identity, and first-assistant acceptance | Denial at server entry points, local regression tests, and an approved live-provider reply with a persisted handoff |
| 2 | Business Connect and workspace usability | Test source review, revision provenance, assignment, and revocation in the workspace |
| 3 | Channel reliability and commercial controls | Verify signed, deduplicated WhatsApp delivery with an approved test number. Verify entitlement and usage attribution locally |
| 4 | Release readiness | Verify recovery, isolation, and accessibility for completed capabilities. Record open acceptance evidence and owner release decisions |

Use BUG-MATE’s `src/components/dashboard-shell.tsx` and `src/components/analysis-results.tsx` as references for stable navigation and evidence panels. Apply these patterns to the assistant directory, handoff inbox, and operational audit views. Use StudyForge’s `frontend/src/Source.tsx` and `frontend/src/Tour.tsx` as references for source inspection and optional onboarding. Adapt the patterns to AgentFlow’s own interface and preserve server-side tenant checks when exposing evidence.

The first feature-control policy gates workspace Ollama checks and reply execution. The server reads comma-separated feature names from `AGENTFLOW_RELEASED_FEATURES` and exact `workspace UUID:feature` entries from `AGENTFLOW_WORKSPACE_ENTITLEMENTS` and `AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES`. For local inference, use the feature identifier `local-inference`. Leave entries absent to deny access. Workspace owners can set an audited preference from the Team page. An explicit workspace preference overrides the deployment preference default. Platform release and workspace plan assignments are deployment-controlled. Define plan features in `AGENTFLOW_FEATURE_PLANS` as a JSON object such as `{"standard":[],"managed-inference":["local-inference"]}`. Assign plans in `AGENTFLOW_WORKSPACE_PLANS` as a JSON object keyed by workspace UUID with plan keys as values. When either plan setting is present, both must be valid and the assigned plan must include the feature. When both are absent, existing direct entitlement configuration is used. Platform administrators can inspect recognized plan assignments and entitlement configuration problems under Managed workspaces. Billing and paid subscriptions remain separate requirements.

## Journey-first commercial acceptance

1. Start in Overview and reach a real draft, a successful version test and a published employee on desktop and mobile. Keep business identity, navigation and the next action clear. Verify that an untested version cannot publish.
2. Connect and verify WhatsApp after publication. Show ownership, credential availability, paused state and inbound and outbound proof where relevant. A saved configuration is never presented as live activation. Exercise the same path from self-service registration and approved managed provisioning.
3. Show conversations, contact history, assignment, takeover, reply, failure and delivery in context. Verify duplicate and uncertain delivery, role isolation, disabled automation, provider failure and customer recovery using synthetic fixtures.
4. Close the commercial loop with subscription selection and management, authorized usage visibility, billing records and an audited operator handoff. Commercial policy approval and authorized hosted and live acceptance remain launch prerequisites. Preserve the later Admin AI and workforce milestones.
