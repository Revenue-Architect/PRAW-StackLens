# StackLens Auditor — Phase 1 ChatGPT Ecosystem Starter Pack

This starter pack (v2) contains the architecture spec, PostgreSQL Workspace Graph schema, machine-readable MCP `2026-07-28` tool contracts (12 tools), a 40-tool SMB/AI integration catalog seed, the distributable `plugin-chatgpt/` package and Skill bundle, and a 7-milestone Codex execution plan. It audits a whole business: members and roles, admin-level app inventories, CRM pipelines, ticket queues, approval chains and existing automations, with a cost-of-process model and a build handoff for the first automation.

## Package Contents

- `docs/ARCHITECTURE-SPEC.md` — Full Phase 1 ChatGPT design plus forward-compatibility contracts for Phase 2 (Claude Cowork/Code) and Phase 3 (Hermes Agent).
- `docs/CODEX-MILESTONES.md` — Seven sequential, copy-pasteable Codex prompts with acceptance criteria and MCP Inspector verification steps.
- `docs/DATABASE-SCHEMA.sql` — PostgreSQL 16 schema for the host-agnostic Workspace Graph, MCP Tasks state machine, encrypted OAuth connector vault, and integration catalog.
- `docs/MCP-TOOL-CONTRACTS.json` — Exact JSON Schema input/output contracts and safety annotations for all 12 MCP tools.
- `apps/web/data/integration-catalog.seed.json` — 40-tool seed catalog covering productivity, CRM, accounting, e-commerce, field service, operational databases, and automation platforms.
- `plugin-chatgpt/plugin.json` — Agent Plugins manifest with `extensions["com.openai"]` interface metadata and review test cases.
- `plugin-chatgpt/assets/logo.png` — 512x512 placeholder logo.
- `plugin-chatgpt/mcp.json` — Remote `streamable-http` MCP server configuration (OAuth 2.1 + PKCE, CIMD with DCR fallback).
- `plugin-chatgpt/skills/workspace-audit/SKILL.md` — Core orchestration skill enforcing passive-first discovery and the strict 10-question interview cap.
- `plugin-chatgpt/skills/workspace-audit/references/memory-extraction-rubric.md` — Structured rubric for mining existing AI host memory safely without PII leakage.
- `plugin-chatgpt/skills/workspace-audit/references/roadmap-output-template.md` — Final deliverable structure separating Confirmed Stack, Bottleneck Economics, Ready-to-Connect Integrations, Governance Gates, and First Domino.
- `scripts/validate-starter-pack.mjs` — Zero-dependency Node.js validator for manifests, review test cases, path refs, catalog/SQL enum alignment, contract annotations, and skill references.

## v2 changes

See `CHANGELOG-v2.md`.

## Recommended First Step in Codex

1. Unzip this archive into a fresh Git repository root.
2. Run `node scripts/validate-starter-pack.mjs` to confirm all starter assets pass validation.
3. Feed `docs/ARCHITECTURE-SPEC.md`, `docs/DATABASE-SCHEMA.sql`, `docs/MCP-TOOL-CONTRACTS.json`, and Milestone 1 from `docs/CODEX-MILESTONES.md` into Codex.
4. Proceed sequentially through Milestones 2–7, validating each stage with MCP Inspector before moving forward.

## Running the app (Milestones 1-6 built)

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # fill in DATABASE_URL and the keys from scripts/dev-keys.ts
pnpm db:push && pnpm db:seed                    # applies docs/DATABASE-SCHEMA.sql, loads 40 catalog tools
pnpm test                                       # needs Postgres; set TEST_DATABASE_ADMIN_URL to a superuser URL
pnpm build && pnpm start                        # MCP endpoint: http://localhost:3000/mcp
pnpm smoke                                      # live OAuth + full text-only audit against the running server
pnpm --filter web build:panel                   # after editing apps/web/ui/audit-panel (pnpm build runs it too)
pnpm build:chatgpt-plugin -- --release --mcp-url=https://api.example.com/mcp   # dist/stacklens-chatgpt-plugin.zip
```

`build:chatgpt-plugin` runs the starter-pack validator, refuses anything public directory review rejects (hooks,
app definitions, headers or secrets in `mcp.json`, more than one server, non-HTTPS), and writes a reproducible ZIP with
`plugin.json` at the root. Without `--release`, placeholder URLs are warnings so local builds work.

The Conversation Panel (`ui://stacklens/audit-panel-v2.html`) is bundled from `apps/web/ui/audit-panel` into one
self-contained HTML string. Preview it at `/ui/audit-panel`; `tests/ui/panel.test.ts` drives it inside an MCP Apps
host (AppBridge in Chromium) against the real server.

Built so far: OAuth 2.1 authorization server (CIMD first, DCR fallback, PKCE S256, RFC 8707/9207, rotating refresh tokens),
stateless MCP `2026-07-28` endpoint with the tasks extension, workspace members and invites (`/join`), the 10-question
interview and roadmap (M2), connector scans and automation-history upload (M3), business-wide admin scans, process maps and
automation inventory (M4), the cost-of-process model and automation handoffs with shadow tests (M5), and the MCP Apps
Conversation Panel (M6), and the ChatGPT plugin ZIP builder (M7).

The UI follows the Dayline identity with KaizenOS controls (Revenue-Architect/dayline `docs/08-ui-system.md`): a black frame
(warm off-white in dark) around one floating panel, Hanken Grotesk, pill buttons and 10 px fields, vermilion only for the
next action, ink ramps for process order, and status always shown with a glyph. Panel tokens live in
`apps/web/ui/audit-panel/styles.css`; the standalone pages share `apps/web/lib/ui/brand.ts`.
