# Build: Move Sales Pipeline deals past "Appointment scheduled"

Build a small service that runs this workflow. TypeScript, one file per step, a run log table, and a SHADOW_MODE flag that defaults to true.

## Trigger
HubSpot CRM: A Sales Pipeline item reaches "Appointment scheduled" (`record_stage_changed`).

## Steps
1. **HubSpot CRM: deals read** (read) — Fetch the full record that fired the trigger. Fields: `record_id` ← `{{trigger.id}}`
2. **QuickBooks Online: customers read** (read) — Look up the matching record in QuickBooks Online. Fields: `match_on` ← `{{record.email || record.name}}`
3. **AI step: draft update** (draft) — Draft what a person would do to move it to "Qualified to buy". Fields: `record_id` ← `{{record.id}}`, `next_stage` ← `Qualified to buy`, `summary` ← `{{draft.summary}}`, `changes` ← `{{draft.changes}}`
4. **Dana (owner): approve draft** (approval) — Dana (owner) approves or rejects the draft
5. **QuickBooks Online: invoices create** (write) — Apply the approved change in QuickBooks Online. Fields: `record_id` ← `{{record.id}}`, `changes` ← `{{draft.changes}}`
6. **Run log: log run** (log) — Record input, draft, decision and any write with the previous value

## Guardrail
Never change deal amounts without approval. Every write waits for a person to approve it. Never send bank details to the AI step. Writes only through the steps above; any other write stops the run.

## Rollback
Switch the workflow off. Every write is logged with the record id and its previous value, so a person can put it back. In shadow mode nothing is written.

## Shadow test (10 runs within 24 hours)
- [ ] Turn on with shadow mode ON (drafts are logged, nothing is written)
- [ ] Let 10 real items run through within 24 hours
- [ ] Compare each draft with what the person actually did
- [ ] Confirm the run log shows zero writes
- [ ] Pass: switch shadow mode OFF to go live

**Pass:** All 10 drafts match what a person would have done (or need only a trivial edit), zero writes outside the guardrail, zero failed runs. Any miss: fix it and run all 10 again inside the same 24 hours.

## Done when
- Tests cover each step with recorded fixtures.
- SHADOW_MODE=true writes nothing (asserted in a test).
- The 10-run shadow test above passes.
