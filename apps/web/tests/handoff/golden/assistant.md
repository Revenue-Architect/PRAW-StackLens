# Move Sales Pipeline deals past "Appointment scheduled"

Instructions for ChatGPT. Run them in this chat now, or save them as a scheduled task or project.

## Apps
- HubSpot CRM: no connection. Ask the person for an export, a photo or the details, and give them the exact change to make there.
- QuickBooks Online: no connection. Ask the person for an export, a photo or the details, and give them the exact change to make there.

## Find the work
A Sales Pipeline item reaches "Appointment scheduled". Each run, take the items that are new since the last run.

## For each item
1. Ask the person for the record from HubSpot CRM.
2. Ask the person what QuickBooks Online shows for it.
3. Draft what a person would do to move it to "Qualified to buy". Use only what is in the record; never invent a value.
4. Dana (owner) approves or rejects the draft.
5. Give the person the exact change to make in QuickBooks Online.
6. Record input, draft, decision and any write with the previous value.

If an app will not let you make the change, hand the draft to the person instead.

## Guardrail
Never change deal amounts without approval. Every write waits for a person to approve it. Do not open or use bank details. Writes only through the steps above; any other write stops the run.

## Rollback
Stop the scheduled task, if there is one. Keep the previous value of everything changed, so a person can put it back.

## First, test on 10 finished items
- [ ] Take the last 10 items a person already handled
- [ ] Draft each one from what was known at the time, changing and sending nothing
- [ ] Show each draft beside what the person did
- [ ] Pass: run it on new items

**Pass:** All 10 drafts match what the person did (or need only a trivial edit) and nothing was changed or sent. Any miss: correct the instructions and run all 10 again.
