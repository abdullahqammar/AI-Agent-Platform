# Business owner experience

23 November 2026. The comparison uses the evidence and screenshot links in [the competitor study](AGENTFLOW_COMPETITOR_RESEARCH.md). Recommendations below are design decisions for AgentFlow. Competitor responsive behaviour remains unmeasured.

## Priorities for the owner journey

| Moment | Friction observed in AgentFlow | Design and acceptance |
|---|---|---|
| First visit | Selecting a business works, but a dashboard full of unavailable entries distracts from the first task. | Keep business name, workspace switcher and role visible. With zero assistants, offer Create assistant. After creation, replace setup advice with actual employees and states. Implemented here. |
| Business setup | Onboarding captures location and timezone. Similar business facts must be entered in each agent configuration. | Keep first login short. Add a reusable business profile later with editable hours, policies, contacts, languages and sources. Preview what an assistant can use. Changing shared facts must have defined version semantics. |
| Choose a role | The general and dental templates prove reuse, but most fields still assume familiarity with agent configuration. | Ask what job needs doing. Demonstrate reception, sales and support as editable starting points. Keep custom roles available. Ask for one known question and one escalation example. Save a draft before showing channel controls. |
| Supply knowledge | New test replies expose the selected passages. An owner still manages sources within each version. | The playground’s “Knowledge sent with this reply” disclosure shows actual authorized inputs. For uploads, surface processing, usable and failed states; permit publication only against usable knowledge. |
| Test and correct | Provider errors were hard to distinguish from bad instructions. | Show selected version/model and actionable failure text, with the chat near the editor. On mobile preserve the active thread and return focus to the composer. A failed answer must not unlock publication. |
| Publish and connect | “Enabled” can be mistaken for customer availability. | Keep an in-app published version independent of channel verification. Show a channel as live only after a verified provider exchange. Restoring history creates a draft to retest. |
| Run the workforce | Owners need to find an existing assistant without opening a new configuration form. | Use a directory scoped to one workspace; make the whole employee row actionable. Later add role/status filters when warranted by workforce size. |
| Handle exceptions | A queue can be claimed, but follow-up ends at assignment. | Put customer, assistant version, transcript, assignee and paused AI status together. Next add an attributed staff reply and explicitly authorized resolution. Keep private notes separate from customer-visible messages. |
| Manage spend | A model token count cannot tell an owner their invoice. | Separate measured tokens, estimated provider cost, actual subscription charges and entitlements. Show period, tenant and unit. Missing cost data should remain unknown. |

## Information architecture

**Available workspace navigation:** Overview, AI assistants, Staff handoffs and Team, filtered by membership and role. Workspace switching belongs above navigation. The overview prioritizes current employees and opening a draft. Location and timezone remain available beneath the workforce. No activity count or notification badge should appear without a real event source.

**Proposed destinations:** Knowledge and Business profile when shared facts can be managed; Inbox when staff can reply and resolve; Channels when verification and disconnection work. Put workspace-level provider credentials and usage under Settings with role-sensitive controls. Keep platform administration in a separate authority boundary. An owner of three businesses selects one business before viewing costs, staff, conversations or source documents.

**Inside an employee:** overview and current state, configuration, assigned knowledge/tools, playground, versions, and verified channels. Keep test and publish distinct. The saved conversation must make its version explicit even when a newer draft exists. Use links for navigable versions and native disclosures for advanced settings. A future side-by-side editor/test pane needs an explicit policy for unsaved changes and mobile navigation before a substantial redesign.

**Workflow builder:** first support a bounded trigger, condition and approved action with an inspectable execution record. Show the triggering event, step result, failed step, next retry and responsible person. Only add a visual canvas when the execution semantics and replay safeguards are demonstrable. Scenarios include a hotel's booking inquiry and an online shop's return request; neither implies permission to confirm an external action.

**Search, notifications and reporting:** use role-scoped filters on the inbox and workforce when users have enough items to search. Prefer a real pending handoff over a generic notification feed. Give analytics a date range, denominator, drill-down and explicit missing-data states. Begin with testable outcomes such as staff handoffs resolved, separate from volume and model usage.

**Evaluation:** observe a first-time owner creating an assistant, getting a grounded answer, correcting a source, testing escalation, publishing and finding it again. Record where they hesitate, what they expect “published” to mean, and whether they can distinguish a local provider outage from missing knowledge. Desktop/mobile automation verifies interaction and isolation. It does not establish usability for real owners.

## Business Connect and private Copilot

The workspace dashboard now opens **Business Connect** at the existing knowledge-library URL. It shows manual facts and FAQs, their revisions and which versions assistants use. Editing stays in one place. For an older enabled release and a newer draft, show both references. An unassigned source has an explicit empty state.

| Owner task | Destination and interaction |
|---|---|
| Start a business | Overview offers optional guided connection setup after workspace creation. A future website flow discovers a sitemap, previews allowed pages and exclusions, then asks for review before assignment. |
| Connect and govern data | Business Connect groups website, data import, vendor connection and custom API when functional. Show account, granted reads/writes, last successful sync, freshness, failed records, retry and dependent employees. Knowledge is a section of this destination. |
| Set up an employee | AI Workforce shows audience, version, assigned sources, tools and channels. Preview a record-level example before granting access. Test with safe inputs and publish to a verified channel explicitly. |
| Ask an internal question | Business Copilot opens a private staff session with visible workspace, permitted data and observation times. Show source evidence and require a separate approval step for sensitive changes. |
| Handle a customer | Conversations retains the channel, verified customer, transcript, reason for handoff, current assignee and delivery state. Keep staff-only notes and internal reports out of customer replies. |
| Manage the business | Team and Permissions owns human roles. Settings owns workspace preferences. Analytics and Usage distinguishes provider costs, subscription charges and business outcomes. Platform administration is separate. |

Only working destinations enter navigation. Mobile acceptance includes switching workspace during a draft, reading source dates, reviewing a proposed action and distinguishing a private Copilot session from a customer conversation.


## Workspace navigation and WhatsApp onboarding

- BUG-MATE's `src/components/dashboard-shell.tsx` keeps workflow destinations visible as the task changes. AgentFlow now uses the same role-aware navigation on the overview, WhatsApp setup, assistant studio, Business Connect, handoff inbox, and Team.
- StudyForge's `frontend/src/Tour.tsx` guides users toward a concrete next action. AgentFlow uses an inline checklist to guide an owner from a saved account draft to assistant preparation and connection verification.
- Onplas's `OrderStatusStepper.tsx` and `SectionSidebarNav.tsx` derive progress and current-page indicators from real state. AgentFlow distinguishes a saved draft from a verified connection and checks for a published assistant in the selected workspace.

## Workspace journey audit (4 December 2026)

Baseline revision `ca7699f`. The public root routes a signed-out visitor to sign-in; there is no public product-to-plan buying journey. Registration, onboarding and workspace switching are functional, but the first Overview action previously sent an owner to WhatsApp IDs before they had a published employee. Studio combined configuration, testing, publishing and conversation history on one route with little guidance about order. The handoff screen was labelled for an internal process even though it is the operator's main conversation entry point. There is no separate contacts destination.

Business Connect already owns facts, FAQs, catalogue imports and reviewed knowledge gaps. The studio consumes those sources through the versioned employee configuration. Keep the two views linked; publishing should never silently adopt an unreviewed knowledge revision. In the current inbox, staff open conversations in the employee studio; retain the same thread and permissions when extracting a focused conversation view. Keep profile, role, contact and delivery labels consistent across views. WhatsApp connection and credential controls are owner-restricted and use concrete setup evidence. There is no subscription management page. WhatsApp AI costs and platform credentials are supervised from Super Admin, with no business-facing subscription or usage overview in this slice.

The first implementation adds a real-state setup guide on Overview and a configuration, test and publish path in the studio. Workspace navigation puts AI employees, knowledge and conversations ahead of owner-only WhatsApp setup. Desktop and mobile screenshots of synthetic workspaces were captured before and after. Browser checks at 1440px and 390px cover heading and landmark discovery, keyboard skip navigation, team permissions, persisted draft progression, mock publishing, WhatsApp setup drafts, shared knowledge and catalogue revision and revocation, and page width. Eight Super Admin routes rendered at both widths, including Site Identity, credentials, managed workspace audit, usage, reconciliation and queue operations. The managed fixture also verified workspace ownership handoff, channel registration and an administrator-only queue export. Screen reader and zoom acceptance for every route, production Core Web Vitals, live deployment, full commercial journeys and assisted usability research remain open.

[Product structure](AGENTFLOW_MASTER_PRODUCT_BLUEPRINT.md#product-information-architecture-and-launch-journey) · [Design system](AGENTFLOW_DESIGN_SYSTEM.md#journey-and-studio-patterns) · [Benchmark evidence](AGENTFLOW_COMPETITOR_RESEARCH.md#product-realignment-evidence-4-december-2026)

Received WhatsApp messages now link directly to their corresponding conversation when an inbound message has been routed. The inbox resolves the existing 25-event page in one query using the workspace, channel and provider message identity. Unlinked events remain visible with an explanation. Chromium verified the route and transcript at 1440px and 390px, including a matching provider message ID on a different channel and denied outsider access.
