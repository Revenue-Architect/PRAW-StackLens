# Codex Implementation Playbook (7 Sequential Milestones)

Paste one milestone at a time into Codex after placing this starter pack in your repository root. Verify each milestone with automated tests and MCP Inspector before advancing.

---

## Milestone 1: Core Next.js MCP Server, PostgreSQL Graph, Auth & Seed Catalog

**Prompt for Codex:**
> Read `docs/ARCHITECTURE-SPEC.md`, `docs/DATABASE-SCHEMA.sql`, `docs/MCP-TOOL-CONTRACTS.json`, and `apps/web/data/integration-catalog.seed.json`.
> Scaffold `apps/web` as a Next.js 15+ App Router TypeScript + Tailwind CSS project using Drizzle ORM against PostgreSQL 16 and `pg-boss` for background jobs.
> Implement:
> 1. Drizzle schema in `apps/web/lib/db/schema.ts` matching `docs/DATABASE-SCHEMA.sql`, plus AES-256-GCM envelope encryption in `apps/web/lib/db/crypto.ts`, plus a seed script loading `apps/web/data/integration-catalog.seed.json`.
> 2. OAuth 2.1 + PKCE accepting Client ID Metadata Documents (primary) with Dynamic Client Registration as fallback (`/api/oauth/authorize`, `/api/oauth/token`, `/api/oauth/register`), RFC 9207 `iss` in authorization responses, and discovery metadata routes (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`).
> 3. Public plain-text `/.well-known/openai-apps-challenge` route returning `process.env.OPENAI_APPS_CHALLENGE_TOKEN`.
> 4. Stateless Streamable HTTP MCP endpoint at `POST /mcp` targeting spec `2026-07-28` (pin an `@modelcontextprotocol/sdk` release that implements it): no initialize handshake or session id, `server/discover` returning capabilities and instructions, `Mcp-Method`/`Mcp-Name` header checks, `resultType` on every result, strict `Origin` header validation (HTTP `403` on untrusted origins), HTTP `202` empty body on notifications, HTTP `405` on GET/DELETE, and full `io.modelcontextprotocol/tasks` lifecycle handlers (`tasks/get`, `tasks/update`, `tasks/cancel`) backed by `mcp_tasks` with 256-bit random `task_id` bound to the calling workspace member (resolved from JWT `sub` via `workspace_members`).
> Include Vitest unit tests for origin checks, OAuth PKCE validation, and task state transitions.

**Acceptance Check:**
- `pnpm test` passes.
- `pnpm db:push && pnpm db:seed` loads all 40 tools cleanly.
- MCP Inspector (a version supporting `2026-07-28`) connects to `http://localhost:3000/mcp` and `server/discover` returns capabilities and instructions.

---

## Milestone 2: Core Audit Tools, Catalog Matcher & Capped 10-Question Interview Engine

**Prompt for Codex:**
> Implement the core audit MCP tools in `apps/web/lib/mcp/tools/` matching the exact JSON schemas and safety annotations in `docs/MCP-TOOL-CONTRACTS.json`:
> - `start_or_resume_audit` (business scope by default; accepts `invite_token` to join an existing workspace)
> - `invite_workspace_member` (owner/admin only; single-use SHA-256-hashed invite tokens)
> - `ingest_agent_context`
> - `get_next_interview_batch`
> - `submit_interview_answers`
> - `build_integration_roadmap`
> Implement `apps/web/lib/interview/confidence.ts` and `apps/web/lib/interview/planner.ts` enforcing:
> - Exact 5-dimension confidence scoring (`software`, `workflows`, `impact`, `governance`, `deployment`).
> - Hard ceiling of 10 total questions (`questions_asked <= 10`) enforced both in application logic and database constraints.
> - Batch size of 2–3 questions per turn (fewer only when the budget is smaller), stopping early if all 5 dimensions reach `>= 0.80`; unused per-dimension slots roll to the lowest-scoring dimension.
> Implement `apps/web/lib/mcp/catalog.ts` using the ROI/friction ranking formula and governance write-gate override from `docs/ARCHITECTURE-SPEC.md`.
> Write thorough unit and integration tests covering an end-to-end text-only audit without OAuth connectors, verifying that the interview never exceeds 10 questions across all members combined, that a `member` cannot invite or run admin scans, and that `read_only` tools never receive autonomous write recommendations.

**Acceptance Check:**
- Full text-only audit flow completes cleanly in MCP Inspector from `start_or_resume_audit` through `build_integration_roadmap`.
- Unit tests verify strict `questions_asked <= 10` enforcement and deterministic ROI ranking.

---

## Milestone 3: Passive Scanners, Connector Consent & Streaming ChatGPT Archive Parser

**Prompt for Codex:**
> Implement `start_connector_scan` (async MCP Task) and `get_export_upload_link`, plus the passive scanning layer in `apps/web/lib/scanners/`:
> 1. `fingerprinter.ts`: Matches `From` root domains against `integration_catalog.vendor_domains`, resolves Stripe/Paddle/Chargebee/Recurly/Apple/Google billing intermediaries from `From` display name and `Subject` **before** catalog matching, and assigns confidence tiers (`0.95`, `0.90`, `0.75`, `0.55`).
> 2. `google-workspace.ts`: Read-only OAuth (`gmail.metadata`, `calendar.readonly`, `drive.metadata.readonly`). `gmail.metadata` forbids the `q` parameter, so page messages newest-first with `format=metadata` (`From`, `Subject`, `Date`), stop at the lookback date or 5,000 messages, and filter subjects server-side; recurring calendar events, and SOP/spreadsheet Drive titles.
> 3. `microsoft-365.ts`: Read-only OAuth (`Mail.ReadBasic`, `Calendars.Read`, `Files.Read.All`) extracting matching Outlook header, calendar, and file metadata signals.
> 4. Third-party OAuth routes (`/api/oauth/connectors/[provider]/start` and `/callback`): when `start_connector_scan` finds a missing grant, return `resultType: "input_required"` (or move the task to `input_required`) with a `connect_url` per provider bound to `owner_sub`, then resume the `pg-boss` scan job automatically when the callback succeeds. QuickBooks requests the full accounting scope, so wrap its client in a read allowlist (`Vendor`, `Purchase`, `Bill` queries only) and store `read_only_enforced_by = 'app_allowlist'`.
> 5. `chatgpt-export.ts` + `/api/uploads/chatgpt-export`: Validates single-use SHA-256 `upload_tokens`, accepts a ZIP or JSON upload, stream-parses `conversations.json` with `stream-json` to cluster recurring user prompts and tool mentions, persists only aggregated workflow and tool rows, and deletes the temporary archive immediately in a `finally` block.
> Include fixture-based tests for `fingerprinter.ts` (including Stripe/Paddle intermediary receipts) and `chatgpt-export.ts`.

**Acceptance Check:**
- Simulated Gmail/Outlook headers + Stripe intermediary receipts map cleanly to `integration_catalog` slugs, and a Google Play receipt does not match `google_workspace`.
- A test proves the QuickBooks client rejects any non-allowlisted call.
- Sample 20MB synthetic `conversations.json` ZIP streams without exceeding 150MB RSS memory and leaves zero temp files behind.

---

## Milestone 4: Business-Wide Admin Scans & Process Discovery

**Prompt for Codex:**
> Implement Sections 3, 8 and 9 of `docs/ARCHITECTURE-SPEC.md` in `apps/web/lib/scanners/`:
> 1. `admin-inventory.ts`: Google Admin SDK (users, per-user third-party OAuth tokens, reports audit) and Microsoft Graph (users/departments, service principals and oauth2PermissionGrants, sign-in audit) behind `scan_level: "admin"`, allowed only for owner/admin. Write `discovered_tools` with `seat_count` and `observed_member_ids`.
> 2. `crm-pipelines.ts` (HubSpot, Salesforce, Pipedrive), `ticket-queues.ts` (Zendesk, Intercom, Jira), `approvals.ts` (DocuSign, Jira/Asana approvals, QuickBooks/Xero bill status): write `process_maps` + ordered `process_steps` with volume, `items_stuck` (open > step p90 dwell over 90 days), `median_dwell_hours`, and `manual_touch` from history/audit fields.
> 3. `automations.ts`: Zapier (OAuth), Make and n8n (API token entered on a StackLens web connect page, encrypted like OAuth tokens), and native HubSpot/Salesforce/Zendesk/Slack workflows into `automation_inventory` with 30-day runs and failures. Add an `automation_history_csv` upload path that parses Zapier task-history CSVs into the same table.
> 4. Workflow derivation: create `discovered_workflows` for every manual step with ≥ 10 items/month and for every automation whose follow-up step is manual; link them via `process_map_id`.
> 5. Providers without a read-only scope (Salesforce, DocuSign, QuickBooks) use an app-side allowlist client and `read_only_enforced_by = 'app_allowlist'`.
> 6. Re-check every OAuth scope name against the vendor's developer docs before registering apps; record what changed in the spec.
> Include fixture-based tests per provider (recorded API responses, no live calls) and a member-privacy test proving personal inbox signals reach the business view only as per-tool counts.

**Acceptance Check:**
- Fixtures for one HubSpot pipeline, one Zendesk queue, one DocuSign approval chain and a Zapier task-history CSV produce the expected `process_maps`, `process_steps`, `automation_inventory` and derived workflows.
- A `member` calling `start_connector_scan` with `scan_level: "admin"` is refused.
- Allowlist clients reject any non-allowlisted call.

---

## Milestone 5: Cost-of-Process Model & Automation Handoff

**Prompt for Codex:**
> Implement Sections 6, 10 and 11 of `docs/ARCHITECTURE-SPEC.md`:
> 1. `apps/web/lib/cost/model.ts`: compute `workflow_cost_estimates` from measured volume, interview minutes or category defaults, member/workspace hourly rate, and failure rework; store inputs in `inputs_json`. Ship the category default-minutes table as versioned JSON next to the catalog.
> 2. Update `build_integration_roadmap` to rank by `monthly_cost`, return `workflow_costs` and `broken_automations`, and put erroring automations in a **Fix first** group.
> 3. Implement `get_process_map` and `generate_automation_handoff`; exporters in `apps/web/lib/handoff/exporters.ts` for `n8n_workflow_json`, `make_blueprint_json`, `zapier_steps_md` and `codex_prompt_md`. Every handoff includes the 10-run, ≤ 24-hour shadow test with pass criteria.
> 4. Make the interview ask for minutes-per-run on the top workflows and the loaded hourly rate (owner/admin) within the existing 10-question cap.
> Tests: cost model unit tests with fixed inputs and expected outputs; exporter golden-file tests; an n8n export that imports into n8n's workflow JSON schema without errors.

**Acceptance Check:**
- Same inputs always give the same costs and ranking.
- Generated n8n JSON validates against n8n's workflow schema; Make blueprint and Zapier steps render for the same handoff.
- End-to-end fixture audit produces a roadmap whose First Domino has a monthly cost, a handoff export and a shadow test.

---

## Milestone 6: MCP Apps Conversation Panel UI (`ui://stacklens/audit-panel-v*.html`)

**Prompt for Codex:**
> Implement `open_audit_panel` and the interactive Conversation Panel UI at `apps/web/app/ui/audit-panel/page.tsx` as an MCP Apps UI resource (use the helpers in the pinned SDK release), and declare `_meta["openai/ui"].entrypoints: [{"type": "thread"}]` on `open_audit_panel`.
> Requirements:
> 1. `open_audit_panel` must work cleanly when invoked with empty arguments `{}`; with no audit it returns `status: "no_audit"` and the panel shows a single Start audit action.
> 2. Build a crisp, tactile, high-contrast 5-tab cockpit where the next action is always the most prominent element (no helper text or tooltips needed):
>    - Sticky top header with 5 confidence pills (`Software`, `Workflows`, `Impact`, `Governance`, `Surface`) and `X / 10 questions used`.
>    - Tab 1 (`Sources & Team`): Connect cards grouped by Tools / Processes / Automations (admin cards only for owner/admin), drop zone for `conversations.json` ZIP or automation history CSV, team strip with Invite.
>    - Tab 2 (`Discovered Stack`): Filterable table with confidence badges, seat counts, `Confirm` / `Abandoned` toggles invoking `submit_interview_answers` via `callServerTool`, and `+ Add Shadow Tool`.
>    - Tab 3 (`Processes`): One lane per pipeline/queue/approval chain from `get_process_map`, stages showing volume and stuck items, manual stages visually marked; automations listed beneath, erroring first.
>    - Tab 4 (`Adaptive Interview`): Structured form controls rendering the active 2–3 question batch from `get_next_interview_batch`.
>    - Tab 5 (`Integration Roadmap`): Cards lead with monthly cost, grouped by **Fix first**, **Ready Today**, **Orchestrated**, **Custom / Phase 2–3**. First Domino's primary button is Build this (`generate_automation_handoff`), showing the export and shadow-test checklist. Markdown/JSON export.
> 3. Ensure every tool also returns full Markdown/text content so text-only clients and ChatGPT Free/Go tiers function end-to-end without the panel.

**Acceptance Check:**
- Conversation Panel renders inside MCP Inspector UI preview and updates live via `ontoolresult` and `callServerTool`.
- Live test via custom HTTPS MCP connection in ChatGPT confirms OAuth login, panel open, and full audit run.

---

## Milestone 7: ChatGPT Plugin ZIP Builder & Directory Submission Validation

**Prompt for Codex:**
> Implement `scripts/build-chatgpt-zip.mts` to validate and bundle `plugin-chatgpt/` into `dist/stacklens-chatgpt-plugin.zip`:
> 1. Run `node scripts/validate-starter-pack.mjs` (manifest fields, interface limits, 5+3 test cases, `./` path refs, square logo, contract/schema alignment) and fail the build on any error.
> 2. Assert that NO `hooks/` directory or `hooks.json` exists in the archive (rejected by public OpenAI directory review).
> 3. Assert that `mcp.json` declares exactly one `streamable-http` HTTPS server with no `headers` and no secrets, and that no `apps` / `.app.json` reference exists.
> 4. Add a `pnpm build:chatgpt-plugin` script and verify the resulting ZIP unpacks cleanly with `plugin.json` at the archive root.

**Acceptance Check:**
- `pnpm build:chatgpt-plugin` exits 0 and outputs `dist/stacklens-chatgpt-plugin.zip`.
- Upload ZIP to the OpenAI Plugin Portal and verify automated metadata, skill, and MCP tool annotation scans pass.
