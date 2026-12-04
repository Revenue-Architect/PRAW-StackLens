# Memory & Context Extraction Rubric (`ingest_agent_context`)

Use this rubric in Step 2 immediately after `start_or_resume_audit` to pass on the business facts the user has already shared, before reading any app or asking interview questions. Send only what this audit needs.

## Extraction Rules

1. **Zero Fabrication:** Only include tools, roles, workflows, and constraints explicitly supported by visible user memory, custom instructions, active connected apps, or statements in the current conversation. Leave arrays empty rather than guessing.
2. **Strict PII & Secret Scrubbing:** Strip personal home addresses, phone numbers, SSNs/tax IDs, passwords, API keys, bank details, family names, and private health/financial figures before calling `ingest_agent_context`. Keep only professional/operational facts.
3. **Canonical Tool Normalization:** Normalize brand mentions into recognizable software names (e.g., `"QBO"` -> `"QuickBooks Online"`, `"GSuite"` / `"Gmail"` -> `"Google Workspace"`, `"O365"` -> `"Microsoft 365"`). Include custom, legacy and in-house tools as the user names them, and count spreadsheets, paper and shared inboxes as tools too.
4. **Workflow Pattern Abstraction:** Convert recurring prompt history into concise operational patterns (`"Weekly client invoice reconciliation from CSV exports"`, `"Drafting discovery follow-up emails from call transcripts"`) rather than quoting raw private messages.

## Field-by-Field Mapping for `ingest_agent_context`

| Payload Field | What to Include | What to Exclude |
|---|---|---|
| `role_summary` | 1–2 sentence summary of role, company type, and team size if known (e.g., "CTO at a 2-person AI consulting agency serving e-commerce and trades SMBs") | Personal demographics, home address, family details |
| `business_model` | Industry vertical, B2B/B2C/agency/SaaS model, primary revenue workflow | Private revenue figures or bank balances |
| `known_tools` | Everything the business is known to run on: apps, desktop programs, spreadsheets, paper books, shared inboxes | Consumer/entertainment apps unrelated to work unless explicitly audited |
| `recurring_prompts` | High-frequency recurring work tasks the user regularly delegates to the AI | One-off trivia, personal errands, or raw pasted client data |
| `active_connected_apps` | Any connectors, MCP servers, or plugins visibly enabled in the current host session | Disabled or hypothetical future apps |
| `stated_constraints` | Known non-negotiables (e.g., "strictly read-only on accounting", "avoid per-seat SaaS", "must run self-hosted where possible", "prefer draft-before-send") | Unverified assumptions |

## Post-Ingestion Check

After `ingest_agent_context` returns `matched_catalog_tools` and `unmatched_tools`, briefly confirm in 2–3 sentences what you already picked up, so the user can correct it before you ask which apps and files you may look at.
