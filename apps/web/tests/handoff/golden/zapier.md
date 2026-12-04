# Zap: Move Sales Pipeline deals past "Appointment scheduled"

Before turning it on: in Storage by Zapier set `stacklens_shadow` to `true`. Set it to `false` once the shadow test passes.

1. **Trigger — HubSpot CRM**: A Sales Pipeline item reaches "Appointment scheduled"
2. **HubSpot CRM: deals read** — Fetch the full record that fired the trigger. Map: `record_id` ← `{{trigger.id}}`
3. **QuickBooks Online: customers read** — Look up the matching record in QuickBooks Online. Map: `match_on` ← `{{record.email || record.name}}`
4. **ChatGPT (OpenAI): Conversation** — You prepare one step of "Move Sales Pipeline deals past "Appointment scheduled"". Draft what a person would do to move it to "Qualified to buy". Reply as JSON: {"summary": one line for the approver, "changes": the exact field changes}. Never invent values that are not in the record. Do not use or repeat: bank details. Map only permitted fields into the prompt. Output fields: `record_id` ← `{{record.id}}`, `next_stage` ← `Qualified to buy`, `summary` ← `{{draft.summary}}`, `changes` ← `{{draft.changes}}`
5. **Human in the Loop by Zapier: Request approval** — Dana (owner) approves or rejects the draft. Assign to Dana (owner).
6. **Storage by Zapier: Get value** — key `stacklens_shadow`
7. **Paths by Zapier**
   - Path A "Shadow mode on" (rule: Storage value `stacklens_shadow` is `true`): **Storage by Zapier: Set value** — log the draft. Nothing is written.
   - Path B "Live" (rule: `stacklens_shadow` is `false` and the approval step returned Approved): **QuickBooks Online: invoices create** — Apply the approved change in QuickBooks Online. Map: `record_id` ← `{{record.id}}`, `changes` ← `{{draft.changes}}`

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