# Integration Roadmap Output Template

Present the output of `build_integration_roadmap` using this exact structure. Keep recommendations concrete, grounded in verified stack evidence, and bound to the user's explicit governance tiers.

---

## 1. Audit Scorecard & Coverage

State the audit completion metrics in one compact summary table:

| Dimension | Final Confidence | Discovery Sources Used |
|---|---|---|
| Software Inventory | `XX%` | e.g., ChatGPT Context, Google Workspace Metadata, QBO Vendors |
| Workflow Reality | `XX%` | e.g., Recurring Calendar + ChatGPT Export |
| Bottleneck Economics | `XX%` | Adaptive Interview (`X / 10` questions used) |
| Governance & Write Gates | `XX%` | Explicit user approval boundaries |
| Execution Surface | `XX%` | Target host(s) & delivery channel |

---

## 2. Confirmed Software Stack (Active vs. Abandoned / Shadow IT)

Present a clean table of every confirmed active tool:

| Software | Category | Seats / Teams | Discovery Source | Integration Readiness | Governance Tier |
|---|---|---|---|---|---|
| Example: Shopify | E-commerce | 4 / Ops, Support | Admin scan + Memory | Official MCP + Native ChatGPT App | `human_approval` |

Follow with a single short paragraph listing any detected tools marked **Abandoned** (candidates for SaaS spend cleanup) and any **Shadow / Custom Tools** not in the standard catalog that require webhook or custom API bridging.

---

## 3. Process Map

One line per pipeline, queue or approval chain from `get_process_map`: name, monthly volume, the stage where items stick most (items stuck, median wait), and which stages are manual.

## 4. Priced Bottleneck Workflows (Ranked by Monthly Cost × Pain)

| Rank | Workflow | Process / Stage | Involved Tools | Runs / Month | Min / Run | Monthly Hours | Monthly Cost | Cost Basis (method, confidence) | Pain (1–5) | Risk Tier |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | ... | ... | ... | ... | ... | ... | ... | measured_volume, 0.9 | ... | ... |

## 5. Fix First (Broken or Stalled Automations)

List automations from `broken_automations` (erroring, paused, or > 5% failures) with platform, failures in 30 days, and estimated monthly rework cost. Omit this section if none.

---

## 6. Prioritized AI Integration Roadmap

Group concrete integration actions into three implementation tiers, explicitly noting compatibility across **ChatGPT (Phase 1)**, **Claude Cowork/Code (Phase 2)**, and **Hermes Agent (Phase 3)**:

### Tier A — Ready Today (Native Connectors & Official Remote MCPs)
List integrations that can be connected immediately with OAuth and zero custom glue code. For each item specify: Target Workflow, Tool + Official MCP/Connector, Allowed Read/Write Actions, and Required Guardrail.

### Tier B — Orchestrated Integrations (Managed Aggregators & Webhooks)
List tools lacking direct official MCPs that should be wired through Composio, n8n, Make, or Zapier using tightly scoped triggers and deterministic payload schemas.

### Tier C — Custom API / Local Agent Automations (Claude / Hermes Phase 2–3)
List workflows touching local files, desktop apps, self-hosted servers, or legacy APIs that belong in Claude Cowork local folders or a Hermes Agent skill/cron loop rather than a cloud chat sandbox.

---

## 7. Governance & Write-Gate Matrix

Explicitly restate the non-negotiable boundaries confirmed during the interview:

| System | Permitted Autonomous Actions | Human-Approval Required | Strictly Prohibited |
|---|---|---|---|
| Accounting (e.g., QBO/Xero) | Read reports, flag anomalies | Draft invoices/bills | Posting to ledger, initiating payments |

---

## 8. Recommended First Domino (Start Here Today)

Close with ONE concrete, highest-ROI / lowest-friction implementation blueprint containing:
1. **Workflow Name, Monthly Hours and Monthly Cost Saved** (with cost basis).
2. **Exact Connection Path** (native connector, official MCP URL, or aggregator the business already uses).
3. **Exact Guardrail & Shadow Test** (10 real runs in draft/review mode, completed within 24 hours, with pass criteria).
4. **Build It** — offer `generate_automation_handoff`; when run, include its export (n8n JSON, Make blueprint, Zapier steps, or Codex prompt).
