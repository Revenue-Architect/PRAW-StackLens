---
name: workspace-audit
description: Audit a business's software stack, processes (CRM pipelines, ticket queues, approval chains), existing automations and recurring workflows to price them and recommend concrete AI integrations and automations, then hand off a build spec for the first one. Trigger whenever the user asks to audit their stack, scan their tools/workflows/processes, find AI automation opportunities, or decide what to automate first.
---

# Workspace Audit & Integration Roadmap Workflow

Execute this workflow strictly in order. Never ask the user for passwords, API keys, or raw tokens in chat. Never exceed 10 total interview questions across the entire audit.

1. **Initialize or Resume:** Call `start_or_resume_audit` with `host_agent: "chatgpt"` (pass `invite_token` if the user arrived from a teammate's invite). Read the member role, 5-dimension confidence scores and remaining question budget. If the user is owner/admin and works with others, offer `invite_workspace_member` once so teammates can add their own tools and answers.
2. **Capture Existing Agent Context:** Read `references/memory-extraction-rubric.md`. Synthesize any tools, roles, recurring requests, connected apps, and constraints already known from the user's ChatGPT memory, custom instructions, and current conversation. Call `ingest_agent_context` immediately so the user never repeats facts you already know.
3. **Run Passive Discovery First:** Before asking any interview questions, offer two optional, read-only passive discovery paths:
   - Ask which systems to scan and invoke `start_connector_scan`. Lead with process systems because they reveal the most: CRM (`hubspot`, `salesforce`, `pipedrive`), helpdesk (`zendesk`, `intercom`, `jira`), approvals (`docusign`, `asana`), and automation platforms (`zapier`, `make`, `n8n`); then workspace hubs (`google_workspace`, `microsoft_365`, `slack`, `notion`) and accounting (`quickbooks`, `xero`). For owner/admin, use `scan_level: "admin"` on Google/Microsoft to cover the whole business. If it returns connect links, give the user those links (or point them to the panel's connect cards) and continue once they connect.
   - Offer `get_export_upload_link` for their ChatGPT `conversations.json` export, or with `purpose: "automation_history_csv"` for a Zapier task-history export when no automation platform is connected.
   - After scans, call `get_process_map` and summarize in 2–3 sentences: the most stuck stage, the most manual high-volume step, and any broken automation.
   If the user declines passive scanning, proceed directly to Step 4.
4. **Run the Capped Adaptive Interview (Max 10 Questions):** Call `get_next_interview_batch` with `max_questions: 3`. Present only the returned questions concisely (or invite the user to complete them in the StackLens Conversation Panel). Once answered, call `submit_interview_answers`. Repeat until `get_next_interview_batch` returns `status: "ready_for_roadmap"` or `questions_asked` reaches `10`.
5. **Generate the Integration Roadmap:** Call `build_integration_roadmap` with `target_hosts: ["chatgpt", "claude", "hermes"]`. Format the deliverable strictly following `references/roadmap-output-template.md`: Confirmed Stack, Process Map, Priced Bottleneck Workflows, Fix First, Ready-to-Connect Integrations, Governance Guardrails, and the single recommended First Domino. Always show each cost with its method and confidence.
6. **Hand Off the First Automation:** Offer to build the First Domino. On yes, call `generate_automation_handoff` (default target from the roadmap) and present the build steps, the export, and the 10-run shadow test to complete within 24 hours.
