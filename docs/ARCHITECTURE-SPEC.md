# StackLens Auditor — Phase 1 Architecture Specification (ChatGPT Ecosystem)

## Executive Summary

StackLens Auditor is a deep workspace, tool, memory, and workflow discovery system designed as **one shared remote MCP backend wrapped by three progressively deeper host plugins**:

1. **Phase 1 (This Spec) — ChatGPT Ecosystem Plugin:** Bundles reusable Skills, a Streamable HTTP MCP server (`2026-07-28`), an interactive MCP Apps Conversation Panel UI, read-focused OAuth discovery across the whole business (members, roles, admin-level inventories), process discovery (existing automations and run history, CRM pipelines, ticket queues, approval chains), automation run-history upload, a strictly capped 10-question adaptive interview, a cost-of-process model, and a build handoff for the first automation.
2. **Phase 2 (Forward Compatible) — Claude Ecosystem Plugin (Cowork + Claude Code):** Connects to the exact same remote MCP server and Workspace Graph while adding local working folder/SOP inspection, repo config scanning, and parallel sub-agent orchestration.
3. **Phase 3 (Forward Compatible) — Hermes Agent Native Plugin:** Connects to the same remote MCP server while adding direct `~/.hermes/` session transcript, markdown memory, skill telemetry, active memory provider (Honcho/Mem0/Supermemory), cron, and `[SILENT]` drift monitoring.

---

## 1. Tech Stack & Protocol Targets

| Layer | Technology Choice | Rationale |
|---|---|---|
| **Runtime & Web Host** | Next.js 15+ (App Router, TypeScript, Tailwind CSS) on Docker or Vercel | Matches official MCP Apps Next.js starter and serves both `/mcp` and Conversation Panel UI from one origin |
| **MCP Server & UI Bridge** | `@modelcontextprotocol/sdk` (a release that implements `2026-07-28`; confirm before Milestone 1) + MCP Apps extension | Targets MCP `2026-07-28` stateless Streamable HTTP, Tasks extension (`io.modelcontextprotocol/tasks`), multi round-trip requests (`resultType: "input_required"`) for missing input, and MCP Apps UI resources linked via `_meta.ui.resourceUri` |
| **Database & Queue** | PostgreSQL 16 + Drizzle ORM + `pg-boss` | Stores relational Workspace Graph, durable MCP Tasks, encrypted OAuth tokens, and async scan jobs without Redis |
| **MCP Client Auth** | OAuth 2.1 + PKCE with Client ID Metadata Documents (`cimd`, primary) and Dynamic Client Registration (`dcr`, fallback only; deprecated in `2026-07-28`) | Required for authenticating ChatGPT and Codex users to the remote MCP server. Validate the RFC 9207 `iss` parameter |
| **Third-Party SaaS Auth** | Separate read-focused OAuth 2.0 apps. Consent starts from the panel's connect cards, or from a `connect_url` returned by `start_connector_scan` (`resultType: "input_required"`) in text-only clients | Keeps third-party consent and tokens out of LLM chat context |

---

## 2. Target Monorepo Layout

```text
stacklens-auditor/
├── apps/
│   └── web/                                # Next.js app (MCP server + OAuth + UI)
│       ├── app/
│       │   ├── .well-known/
│       │   │   ├── openai-apps-challenge/route.ts
│       │   │   ├── oauth-protected-resource/route.ts
│       │   │   └── oauth-authorization-server/route.ts
│       │   ├── mcp/route.ts                # Streamable HTTP POST /mcp endpoint
│       │   ├── api/
│       │   │   ├── oauth/
│       │   │   │   ├── authorize/route.ts  # MCP user auth
│       │   │   │   ├── token/route.ts
│       │   │   │   ├── register/route.ts   # DCR endpoint
│       │   │   │   └── connectors/[provider]/
│       │   │   │       ├── start/route.ts  # Third-party SaaS OAuth start
│       │   │   │       └── callback/route.ts
│       │   │   └── uploads/
│       │   │       └── chatgpt-export/route.ts
│       │   └── ui/
│       │       └── audit-panel/page.tsx    # Bundled as ui://stacklens/audit-panel-v*.html
│       ├── lib/
│       │   ├── mcp/
│       │   │   ├── server.ts               # McpServer setup, instructions, tool/resource registration
│       │   │   ├── tasks.ts                # io.modelcontextprotocol/tasks manager
│       │   │   ├── tools/                  # One module per MCP tool
│       │   │   └── catalog.ts              # Integration catalog matching engine
│       │   ├── scanners/
│       │   │   ├── google-workspace.ts     # Gmail metadata + Calendar + Drive metadata
│       │   │   ├── microsoft-365.ts        # Outlook headers + Calendar + SharePoint + Entra
│       │   │   ├── slack-notion.ts         # Channel/bot/database workflow signals
│       │   │   ├── accounting.ts           # QuickBooks/Xero vendor list SaaS detector
│       │   │   ├── admin-inventory.ts      # Google Admin SDK + Entra org-wide app grants
│       │   │   ├── crm-pipelines.ts        # HubSpot/Salesforce/Pipedrive stages + history
│       │   │   ├── ticket-queues.ts        # Zendesk/Intercom/Jira queues
│       │   │   ├── approvals.ts            # DocuSign/Jira/Asana/accounting approvals
│       │   │   ├── automations.ts          # Zapier/Make/n8n + native workflow inventory and runs
│       │   │   └── fingerprinter.ts        # Domain + billing intermediary normalizer
│       │   ├── cost/
│       │   │   └── model.ts                # Cost-of-process model (Section 10)
│       │   ├── handoff/
│       │   │   └── exporters.ts            # n8n / Make / Zapier / Codex exports
│       │   ├── interview/
│       │   │   ├── confidence.ts           # 5-dimension deterministic confidence scorer
│       │   │   └── planner.ts              # Max-10 adaptive question generator
│       │   └── db/
│       │       ├── schema.ts               # Drizzle PostgreSQL schema (mirrors DATABASE-SCHEMA.sql)
│       │       └── crypto.ts               # AES-256-GCM envelope encryption for OAuth tokens
│       └── data/
│           └── integration-catalog.seed.json
├── plugin-chatgpt/                         # Zipped and uploaded to OpenAI Plugin Portal
│   ├── plugin.json
│   ├── mcp.json
│   ├── assets/
│   │   └── logo.png                        # 512x512 square logo (interface.logo)
│   └── skills/
│       └── workspace-audit/
│           ├── SKILL.md
│           └── references/
│               ├── memory-extraction-rubric.md
│               └── roadmap-output-template.md
└── scripts/
    ├── validate-starter-pack.mjs
    └── build-chatgpt-zip.mts
```

---

## 3. Passive Discovery Sources & Fingerprinting Specification

### Zero-Retention Policy for Raw Payloads
Never persist raw email bodies, raw message contents, or raw chat transcripts in PostgreSQL. Stream-parse incoming payloads, extract structured metadata and anonymized signal counters into `discovered_tools.evidence_signals` and `discovered_workflows.evidence_summary`, and delete raw buffers/temp files immediately upon job completion.

### Source Matrix

| Discovery Source | Access Mechanism | Exact Read-Only Scopes / Inputs | Extracted Passive Signals |
|---|---|---|---|
| **ChatGPT Context & Memory** | Bundled Skill calls `ingest_agent_context` | Visible ChatGPT memory, custom instructions, active conversation | Role summary, known tools, recurring prompt topics, connected apps, stated constraints |
| **Any system the business runs on** (connected app, legacy program, spreadsheet, shared inbox, paper) | The host agent reads it with the user's OK and calls `record_business_activity`. `source.access` says how: `connected_app`, `file` (export, scan, photo, screenshot) or `conversation` | Stage names and counts, recurring tasks with times per month, what sets them off and how they are done today, automations with run counts. Never customer names, record contents or message text | `process_maps`, `automation_inventory`, priced `discovered_workflows`. Agent counts score 0.10 below our own scans; numbers the user recalled are `self_reported` |
| **Google / M365 admin (org-wide)** | Admin OAuth, `scan_level: "admin"`, owner/admin role only | Google: `admin.directory.user.readonly`, `admin.directory.user.security` (third-party OAuth token inventory per user), `admin.reports.audit.readonly`. M365: `Directory.Read.All`, `Application.Read.All`, `AuditLog.Read.All` (admin consent) | Every third-party app granted by any user with seat counts, departments, last-used dates; shadow IT across the business |
| **CRM pipelines** (HubSpot, Salesforce, Pipedrive) | OAuth; HubSpot `crm.objects.deals.read` + `crm.schemas.deals.read`; Pipedrive `deals:read`; Salesforce `api` (no read-only scope: app allowlist + read-only integration user) | Pipelines, stages, deal counts per stage, stage dwell times from stage-history fields, owner of each move (person vs workflow) | `process_maps(kind='crm_pipeline')` + `process_steps` with `manual_touch` and `items_stuck` |
| **Ticket queues** (Zendesk, Intercom, Jira Service Mgmt) | OAuth; Zendesk `read`; Intercom read permissions; Jira `read:jira-work` | Queues/views, ticket volume 30d, first-response and resolution times, macro and trigger usage, tags that repeat | `process_maps(kind='ticket_queue')` |
| **Approval chains** (DocuSign, Jira/Asana approvals, QuickBooks/Xero bill approval status) | OAuth read scopes (DocuSign `signature` is the only scope: app allowlist to envelope list/status endpoints) | Envelopes/approvals sent 30d, recipients in order, time waiting at each signer/approver | `process_maps(kind='approval_chain')` |
| **Existing automations** (Zapier, Make, n8n, plus native HubSpot/Salesforce/Zendesk/Slack workflows) | Zapier OAuth (Zap list + status); Make and n8n API token entered on the StackLens connect page, never chat; run-history CSV upload as fallback (`purpose: "automation_history_csv"`) | Each automation's trigger, actions, status, runs and failures over 30d, owner | `automation_inventory`; erroring/paused automations become fix-first roadmap items |
| **Google Workspace** | Third-party OAuth (connect card / `connect_url`) | `gmail.metadata`, `calendar.readonly`, `drive.metadata.readonly` (optional admin: `admin.directory.user.security`) | Billing/receipt/welcome sender domains (`From`, `Subject`, `Date`), recurring calendar blocks, SOP/tracker spreadsheet titles |
| **Microsoft 365** | Third-party OAuth (connect card / `connect_url`) | `Mail.ReadBasic`, `Calendars.Read`, `Files.Read.All` (optional admin: `Application.Read.All`) | Outlook header receipt fingerprinting, recurring meetings, SharePoint/OneDrive SOP filenames, Entra enterprise app grants |
| **Slack / Notion** | Third-party OAuth (connect card / `connect_url`) | Slack: `channels:read`, `team:read`, `bots:read`; Notion: `read_content` | Installed Slack bots/webhooks revealing existing automations; Notion database titles revealing manual trackers |
| **QuickBooks / Xero** | Third-party OAuth (connect card / `connect_url`) | Xero: read-only scopes (`accounting.contacts.read`, `accounting.transactions.read`). QuickBooks: only the full `com.intuit.quickbooks.accounting` scope exists, so read-only is enforced by an app-side allowlist (query `Vendor`, `Purchase`, `Bill` only) and stated on the connect card; stored as `connector_grants.read_only_enforced_by = 'app_allowlist'` | Active paid SaaS subscriptions (catches software that never sends receipts to the user's personal inbox) |

### Scope and verification note
OAuth scope names for the CRM, helpdesk, e-signature and automation providers above are from current vendor docs as best known on 2026-12-04 and must be re-checked against each vendor's developer docs at Milestone 4 before app registration. Any provider without a read-only scope uses `connector_grants.read_only_enforced_by = 'app_allowlist'` and says so on its connect card.

### Scope re-check (Milestone 4, 2026-12-04)

The [release QA scope table](RELEASE-QA.md#vendor-scopes) records the current registrations and links to each vendor’s documentation.
Checked against vendor developer docs before app registration. Changes from the table above:
- **Xero:** apps created on or after 2026-03-02 must use granular scopes. Read bills with `accounting.invoices.read` (replaces `accounting.transactions.read`); `accounting.contacts.read` is unchanged.
- **HubSpot:** every scope is read-only. `workflows.all.read` is an optional scope because workflows need a Professional or Enterprise plan, and HubSpot refuses the install when a required scope is missing from the plan. Calls still pass the allowlist (GET plus the search and batch-read POSTs only).
- **Pipedrive:** `deals:read` does not cover `/deals/{id}/flow` or `/changelog`; stage history needs `recents:read` as well. Scopes are set on the app registration, not the authorize URL.
- **Zapier:** use `zap:account:all` (all Zaps the user can see, with steps). Zapier documents a `zap:runs` scope but no run-history endpoint, so run and failure counts come from the task-history CSV upload.
- **Make:** API token with `scenarios:read` (lists scenarios and `GET /scenarios/{id}/logs`); base URL is zone-specific (`https://{zone}.make.com/api/v2`).
- **Google Admin:** `admin.directory.user.security` confirmed for `tokens.list`.
- **Salesforce** (`api`) and **DocuSign** (`signature`) have no read-only scope: SOQL and envelope-list allowlists.
- Every business source (CRM, helpdesk, approvals, accounting, automations) goes through `ReadOnlyClient` (`lib/connectors/allowlist.ts`) whatever its scope, as defence in depth.

### Email Receipt Fingerprinting Rules (`lib/scanners/fingerprinter.ts`)
1. Google: the `gmail.metadata` scope does **not** allow the `q` search parameter. Page `users.messages.list` newest-first, fetch `format=metadata` with `metadataHeaders=From,Subject,Date` in batches, stop at the lookback date or a hard cap of 5,000 messages, and apply the subject filter server-side:
   `invoice | receipt | subscription | "welcome to" | "reset your password" | statement | "payment received"`
   Microsoft 365: use Graph `$filter`/`$search` on `receivedDateTime` and `subject` with `Mail.ReadBasic`.
2. Extract root domain from `From` address and match against `integration_catalog.vendor_domains`.
3. Normalize payment intermediaries (`stripe.com`, `paddle.com`, `chargebee.com`, `recurly.com`, and Apple/Google billing senders such as `email.apple.com` and `payments-noreply@google.com`). Resolve intermediaries **before** catalog domain matching so a Google Play receipt is not counted as Google Workspace by parsing the merchant prefix in the `From` display name or `Subject` line (`"Your receipt from <Vendor>"`, `"Invoice from <Vendor>"`).
4. Confidence scoring per detected tool:
   - `0.95`: Verified via Accounting vendor list or SSO Enterprise App grant
   - `0.90`: `>= 2` billing/receipt emails within last 90 days
   - `0.75`: `1` billing/receipt email within last 90 days OR Slack bot / Notion / ChatGPT export corroboration
   - `0.55`: Single older welcome/verification email (91–180 days) or single uncorroborated mention in ChatGPT context

---

## 4. Remote MCP Server Contract (`2026-07-28`)

### Transport & HTTP Rules (`POST /mcp`, stateless core)
- No `initialize` handshake and no `Mcp-Session-Id`: every request carries protocol version, client identity and capabilities in `_meta`. Implement the required `server/discover` RPC.
- Require `Mcp-Method` on every request and `Mcp-Name` on `tools/call`, `resources/read`, `prompts/get`; include `resultType` on every result.
- Validate `Origin` header strictly; return HTTP `403` on untrusted origins.
- Return HTTP `202` with an empty body for JSON-RPC notifications.
- Change notifications use `subscriptions/listen` (opt-in), not a `GET /mcp` stream; return HTTP `405` for `GET` / `DELETE`.
- Missing input (e.g. a provider not yet connected) is returned as `resultType: "input_required"` with `inputRequests` and opaque `requestState`; the client retries with `inputResponses`. Do not use `elicitation/create` (replaced).
- Advertise `io.modelcontextprotocol/tasks` and support `tasks/get`, `tasks/update`, `tasks/cancel`. `tasks/list` and `tasks/result` are removed. Long calls return `CreateTaskResult`.
- Generate `task_id` values as 256-bit cryptographically random base64url strings bound to `owner_sub`.
- Verify every method/field name above against the published spec text at Milestone 1; this section was written from the release post and secondary summaries.

### Server Instructions (<= 512 chars, served via `server/discover`)
```text
StackLens maps a business's tools and work to rank what AI should take over. Order: 1) start_or_resume_audit; 2) ingest_agent_context; 3) with the user's OK, read their apps through your own connections (suggest turning one on before asking for a file), count the work and send it with record_business_activity; 4) get_next_interview_batch (max 10 questions total); 5) build_integration_roadmap; 6) generate_automation_handoff, then offer to run it. Never ask for passwords or API keys.
```

### Tool Summary (Full JSON Schemas in `docs/MCP-TOOL-CONTRACTS.json`)
1. `open_audit_panel` — Read-only panel entrypoint accepting `{}`. Binds `ui://stacklens/audit-panel-v*.html` and declares `_meta["openai/ui"].entrypoints: [{"type": "thread"}]`. With no audit yet, returns `status: "no_audit"` and the panel shows one Start audit action.
2. `start_or_resume_audit` — Initializes or resumes an `audit_run` for `owner_sub` and returns current confidence scores and remaining question budget.
3. `ingest_agent_context` — Records existing host memory, tools, recurring prompts, connected apps, and constraints.
4. `start_connector_scan` — Async MCP Task scanning selected cloud providers; when a grant is missing it returns `input_required` with a `connect_url` per provider and resumes after the OAuth callback.
5. `get_export_upload_link` — Issues a 15-minute single-use signed upload URL for an automation run-history CSV.
6. `get_next_interview_batch` — Computes 5-dimension confidence and returns next 2–3 highest-information-gain questions (strict max 10 total).
7. `submit_interview_answers` — Persists answers, updates `discovered_tools` / `discovered_workflows`, and recalculates confidence.
8. `build_integration_roadmap` — Joins confirmed stack, workflows, process maps and existing automations against `integration_catalog`, prices each workflow (Section 10), ranks integrations by ROI/friction, and outputs JSON + Markdown roadmap.
9. `invite_workspace_member` — Owner/admin creates a single-use invite link; the teammate joins from their own ChatGPT account and adds their own signals and answers.
10. `get_process_map` — Read-only view of pipelines, queues, approval chains and automations with stage volumes, stuck items and manual touches.
11. `generate_automation_handoff` — Turns a roadmap item (default First Domino) into instructions the AI assistant runs itself, with a test on 10 finished items. Exports n8n JSON, a Make blueprint, a Zapier step list or a Codex prompt on request.
12. `record_business_activity` — Records counts the host agent took from any system the user agreed to include.

---

## 5. Adaptive 10-Question Interview Engine (`lib/interview/`)

### Five Confidence Dimensions (`0.00` to `1.00`)
1. **`software`**: `0.40 * (has_cloud_or_billing_scan ? 1 : 0) + 0.40 * min(1, confirmed_or_high_conf_tools / 5) + 0.20 * (user_verified_stack ? 1 : 0)`
2. **`workflows`**: `0.35 * (detected_workflows_with_2_plus_signals / max(1, total_detected_workflows)) + 0.35 * (has_process_map_or_automation_scan ? 1 : 0) + 0.30 * (user_confirmed_workflows ? 1 : 0)`
3. **`impact`**: `0.40` once top 3 workflows have `measured_volume` cost estimates; `0.85` once they also have `minutes_per_run` from the interview (or measured), a `pain_score`, and the workspace `default_hourly_rate` is set.
4. **`governance`**: `0.00` passively. Reaches `0.90` once high-risk tools have explicit `risk_tier` (`read_only`, `human_approval`, `autonomous_safe`) and PII/compliance rules confirmed.
5. **`deployment`**: `0.40` if `primary_host` is known; reaches `0.90` once delivery surface and First Domino workflow are locked.

### Hard Constraints
- Stop generating questions immediately when all 5 dimensions are `>= 0.80` OR `questions_asked >= 10`.
- Allocate at most 2 questions per dimension (Q1–Q2 Software, Q3–Q4 Workflows, Q5–Q6 Impact, Q7–Q8 Governance, Q9–Q10 Deployment/First Domino).
- Batch questions 2–3 at a time (fewer only when the remaining budget is smaller) so users finish in 3–4 compact turns.
- Slots are a ceiling, not a reservation: when a dimension is already `>= 0.80`, its unused slots go to the lowest-scoring dimension.

---

## 6. Roadmap Scoring Formula (`lib/mcp/catalog.ts`)

For every candidate integration linking a confirmed workflow `w` and catalog entry `c`:

```text
roi_score = (w.monthly_cost * (1 + 0.1 * (w.pain_score - 3)) * host_readiness_multiplier) / setup_friction_weight
```

Where:
- `w.monthly_cost` comes from `workflow_cost_estimates` (Section 11). When it is missing, fall back to `w.weekly_hours_est * 4.33 * default_hourly_rate`.
- `host_readiness_multiplier`: `1.3` if native MCP server or native host connector exists for the target host; `1.0` if managed aggregator/webhook exists; `0.75` if custom API build required.
- `setup_friction_weight`: `1.0` (1-click native connector), `1.5` (official remote MCP + OAuth), `2.2` (managed aggregator like Composio/n8n/Zapier), `3.5` (custom API/webhook/local agent build).
- Governance override: If any tool in the workflow is marked `read_only`, suppress write-action automations and generate a draft-and-review pattern instead.

---

## 7. MCP Apps Conversation Panel UI (`ui://stacklens/audit-panel-v*.html`)

- Registered as an MCP Apps UI resource (confirm MIME type and helper names in the SDK release used).
- Linked to `open_audit_panel`, `start_or_resume_audit`, and `build_integration_roadmap` via `_meta.ui.resourceUri`; `open_audit_panel` also carries `_meta["openai/ui"].entrypoints: [{"type": "thread"}]` so it opens as a ChatGPT conversation panel.
- Every tool must return complete structured text fallback so users on ChatGPT Free/Go tiers or text-only clients get the full audit workflow without the panel.
- **UI Layout:**
  - Sticky header: 5 confidence pills (`Software`, `Workflows`, `Impact`, `Governance`, `Surface`) + `X / 10 questions used`.
  - Tab 1 (`Sources & Team`): Connect cards grouped by what they reveal (Tools, Processes, Automations). Admin-only cards appear only for owner/admin. Only sources set up on the server are shown. Drop zone accepts an automation history CSV. Team strip shows members and an Invite button.
  - Tab 2 (`Discovered Stack`): Filterable tool table with confidence badges, seat counts and departments (admin scans), `Confirm` / `Abandoned` toggles (calling `submit_interview_answers` via `callServerTool`), and `+ Add Shadow Tool`.
  - Tab 3 (`Processes`): One lane per pipeline/queue/approval chain; each stage shows volume and stuck items, with manual stages visually marked. Existing automations listed beneath, erroring ones first.
  - Tab 4 (`Adaptive Interview`): Dynamic form cards for the active 2–3 question batch.
  - Tab 5 (`Integration Roadmap`): Monthly cost per workflow leads each card. Cards grouped by **Fix first (broken automations)**, **Ready Today**, **Orchestrated**, **Custom / Phase 2–3**. The First Domino card's primary action is Build this, which calls `generate_automation_handoff` and shows the export plus the 10-run shadow test checklist.

---

## 8. Business-Wide Scope

- A workspace is a business. The creator is `owner`; `invite_workspace_member` adds `admin` or `member` via a single-use link. Every row that stores signals records the member it came from.
- Admin scans (`scan_level: "admin"`) need owner/admin role and cover the whole org; personal scans cover only the connecting member.
- Members' personal inbox signals feed the business view only as aggregated counts per tool (never sender addresses or subjects).
- The 10-question cap is per audit run, shared by all members. Any member can answer from the panel; governance and hourly-rate questions are routed to owner/admin.

## 9. Process Discovery

- Each scanner writes `process_maps` + ordered `process_steps`. `manual_touch` is true when stage changes come from a person (history/audit fields), false when from a workflow or automation.
- `items_stuck` counts items open longer than that step's p90 dwell over the last 90 days.
- A workflow is created for every step with `manual_touch = true` and volume ≥ 10/month, and for every cross-tool hand-off where an automation fires but the follow-up step is manual.
- `automation_inventory` rows with `status = 'erroring'` or failure rate > 5% become **Fix first** roadmap items, priced by `failed_runs_30d × minutes_to_fix`.

## 10. Cost-of-Process Model (`lib/cost/model.ts`)

```text
runs_per_month   = measured volume (stage entries, tickets, envelopes, automation runs) | else self-reported frequency
minutes_per_run  = interview answer | measured dwell where the step is purely manual | category default (flagged)
monthly_hours    = runs_per_month * minutes_per_run / 60 + failure_rework_hours_month
monthly_cost     = monthly_hours * (member.hourly_rate ?? workspace.default_hourly_rate)
confidence       = 0.9 measured volume + interview minutes; 0.7 measured volume + default minutes; 0.5 self-reported only
```

- Category default minutes live in a versioned table shipped with the catalog and are always labeled as estimates.
- The roadmap shows each cost with its method and confidence so the user sees what it rests on.
- Implementation notes (Milestone 5, 2026-12-04): measured dwell is stored in `inputs_json` but never used as minutes, because dwell is waiting time, not work time. Frequency-only workflows priced with default minutes get confidence 0.3. Defaults live in `apps/web/data/category-default-minutes.json` (versioned). Failed automation runs add 15 minutes of rework each unless the interview gives a rework figure. The roadmap re-prices every workflow on each build, ranks by `monthly_cost`, and picks the First Domino by ROI among non-custom items.

## 11. Automation Handoff

- `generate_automation_handoff` produces a build spec (trigger, ordered steps with app + action, field mapping, guardrail, rollback) and one export: `n8n_workflow_json`, `make_blueprint_json`, `zapier_steps_md`, or `codex_prompt_md`.
- Build target: the AI assistant runs the work (`native_connector`, written as plain instructions). The one exception is a workflow no connector or export reaches when the business already uses Zapier, Make or n8n (from `automation_inventory`). Other targets are built on request.
- A tool counts as connected for a host when the host agent read it directly or listed it in `active_connected_apps`. A tool known only from a file takes the `export_file` path (readiness 1.0, friction 2.2).
- Every handoff includes a shadow test: 10 real runs in draft/review mode within 24 hours, with pass criteria (outputs match what a person would have done, zero writes outside the guardrail). Status moves `draft → exported → shadow_testing → live`.

## 12. Security, Privacy & OpenAI Directory Checklist

1. Serve `GET /.well-known/openai-apps-challenge` publicly as `text/plain` with **no mTLS** even if `/mcp` later uses mTLS.
2. Bind every `mcp_tasks.task_id`, OAuth `state`, and signed upload URL to verified JWT `owner_sub`.
3. Request read-only scopes wherever the provider offers them; where it doesn't (QuickBooks), enforce an app-side read allowlist and say so on the connect card. Encrypt stored tokens at rest with AES-256-GCM.
4. Purge uploaded files immediately after extracting structured signals. Full ChatGPT history exports are not accepted: OpenAI plugin guideline 6.4 bars requesting full conversation histories.
5. Exclude `hooks/` and any `apps` / `.app.json` reference from the public plugin ZIP (both block public submission).
6. Declare `mcp.json` in the **initial** ChatGPT plugin ZIP upload (cannot be added retroactively to a skills-only plugin; max 1 remote MCP server per directory plugin).
7. Annotate every tool with accurate `readOnlyHint`, `destructiveHint`, and `openWorldHint` flags. Tools that persist audit state (including roadmap, interview batch and upload token) are `readOnlyHint: false`.
8. `plugin.json` follows the Agent Plugins schema (`$schema` `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`) with `extensions["com.openai"].interface` (displayName ≤30, shortDescription ≤30, longDescription, developerName, category, logo, website/support/privacy/terms URLs) and `review.test_cases` (exactly 5 positive, 3 negative) plus `demo_recording_url`.
9. `mcp.json` declares one `streamable-http` server with `extensions["com.openai"].auth = {"type": "oauth", "client": {"mode": "cimd"}}`. No headers, no secrets. Note: the public `mcp.schema.json` currently rejects per-server `extensions`; OpenAI documents it anyway, so the portal upload is the real test.
10. Serve the `/.well-known/openai-apps-challenge` token on the MCP host or an eligible parent domain.
