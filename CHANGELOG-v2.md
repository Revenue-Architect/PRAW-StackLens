# StackLens starter pack v2 (2026-12-04)

ChatGPT stays the first host. v2 fixes everything the v1 review found and widens scope from one person's tools to a whole business.

## Fixed (v1 review findings)

- **MCP 2026-07-28 alignment:** stateless core (no initialize/session id, `server/discover`, `Mcp-Method`/`Mcp-Name`, `resultType`), multi round-trip `input_required` instead of `elicitation/create`, `tasks/list` and `tasks/result` removed, `taskSupport` field dropped.
- **Client auth:** CIMD is the primary method and DCR is a fallback only. RFC 9207 `iss` is validated.
- **ChatGPT package:** `plugin.json` now follows the Agent Plugins schema with `extensions["com.openai"].interface` and `review.test_cases` (5 positive, 3 negative). `mcp.json` uses `streamable-http` with `auth.client.mode: "cimd"`. The panel entrypoint is now `_meta["openai/ui"].entrypoints` on `open_audit_panel`. Added a 512x512 `assets/logo.png`.
- **Gmail:** `gmail.metadata` can't use `q`, so the scanner now pages newest-first, caps at 5,000 messages and filters subjects server-side.
- **QuickBooks:** it has no read-only scope, so reads go through an app-side allowlist, recorded as `connector_grants.read_only_enforced_by`. Salesforce and DocuSign work the same way.
- **Annotations:** tools that persist state are now `readOnlyHint: false`. `open_audit_panel` returns `no_audit` instead of failing.
- **Consistency:**
  - The catalog slug is now `quickbooks`, matching the provider enum.
  - Category and risk-tier enums are aligned.
  - Interview batches are 2–3 questions, and unused slots roll to the weakest dimension.
  - Google and Apple billing intermediaries are resolved before catalog matching.
- **Catalog:** added `verified_at`, null on every entry until each one is checked. The stale Atlassian/Asana SSE URLs are fixed, and the guessed Microsoft and Salesforce MCP URLs are removed.
- **Validator:** now checks manifest fields and limits, test cases, path refs, the logo, annotations, UI links, and contract/SQL/catalog enum alignment. v1 now fails it with 81 errors.

## Added (business-wide scope)

- **Members and roles:** `workspace_members` (owner/admin/member) and the `invite_workspace_member` tool. Every signal is attributed to the member it came from. Personal inbox signals reach the business view only as per-tool counts.
- **Admin-level scans:** `scan_level: "admin"` covers Google Admin SDK and Entra org-wide app grants, seat counts and departments.
- **Process discovery:**
  - New tables: `process_maps` and `process_steps` for CRM pipelines, ticket queues, approval chains and project boards, with volume, stuck items, dwell time and manual touches.
  - `automation_inventory` covers Zapier, Make, n8n and native workflows, with 30-day runs and failures, plus a task-history CSV upload.
  - New `get_process_map` tool.
- **Cost-of-process model:** `workflow_cost_estimates` stores runs/month × minutes/run × hourly rate plus failure rework, each with its method and confidence. ROI ranking now uses monthly cost, and broken automations surface as **Fix first**.
- **Automation handoff:** the `generate_automation_handoff` tool and the `automation_handoffs` table. Each handoff carries a build spec, an export (n8n JSON, Make blueprint, Zapier steps or a Codex prompt), and a 10-run shadow test to finish within 24 hours.
- **Panel:** 5 tabs (Sources & Team, Discovered Stack, Processes, Interview, Roadmap). The First Domino card's primary action is Build this.
- **Milestones:** 7 instead of 5. New Milestone 4 covers admin scans and process discovery; new Milestone 5 covers the cost model and handoff.

## Still open before building

- Re-check OAuth scope names for each CRM, helpdesk, e-signature and automation provider against vendor docs (Milestone 4 step 6).
- Confirm the `@modelcontextprotocol/sdk` release that implements 2026-07-28, and check the exact method and field names against the spec text (Milestone 1).
- Verify the 40 catalog entries and set `verified_at`.
- Replace the `yourdomain.com` placeholders and record the demo video before submission.
- The public `mcp.schema.json` currently rejects per-server `extensions`, though OpenAI documents them. Only an upload to the plugin portal will show which one wins.
