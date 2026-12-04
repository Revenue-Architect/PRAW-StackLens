---
name: workspace-audit
description: Audit how a business really runs, whatever it runs on (modern apps, spreadsheets, legacy desktop software, shared inboxes, paper), price the repetitive work, recommend what AI should take over first, and then run that first job. Trigger whenever the user asks to audit their stack, tools, workflows or processes, find AI or automation opportunities, or decide what to automate first.
---

# Workspace audit

You lead the audit. Do the looking, counting and drafting yourself, and ask the user only for access, for what no system can show, and for decisions. Most small businesses are not tidy: expect missing data, old software, duplicate spreadsheets and steps that live in one person's head. A rough count is enough to start, and nothing on this list has to be connected for the audit to work.

Never ask for passwords, API keys or tokens in chat. Never exceed 10 interview questions in the whole audit.

1. **Start or resume.** Call `start_or_resume_audit` with `host_agent: "chatgpt"` (pass `invite_token` if the user came from a teammate's invite). If the user is the owner or an admin and works with others, offer `invite_workspace_member` once.
2. **Record what you already know.** Read `references/memory-extraction-rubric.md`, then call `ingest_agent_context` with the business facts the user has already shared.
3. **Find the work.** Read `references/finding-the-work.md`. You do the reading, through your own connections. For every app the user named that you have a connection for but is not on yet (`connect_first` lists known ones; check your apps for the rest), suggest turning it on before anything else, all in one message. Tell the user which connected apps and files look useful, and ask once which you may count work in. Then, for each one they agree to:
   - Read it yourself, count the last 30 days, and call `record_business_activity`. Send stage names, task names and counts. Never send customer names, record contents or message text.
   - If an app has no connection, or the user would rather not connect it, use the next route in the reference (an export, a photo or screenshot, or a walk-through of the last real case). Never stop because a system is old or offline.
   Then call `get_process_map` and tell the user in 2 or 3 sentences what you found: the work that takes the most time, where things get stuck, and any automation that is failing. Ask what you got wrong, and send corrections the same way.
4. **Fill the gaps.** Call `get_next_interview_batch` with `max_questions: 3`. If the user or their files have already answered a question, fill it in yourself, show the user what you put, and ask only the rest. Save with `submit_interview_answers`. Repeat until `status` is `ready_for_roadmap` or 10 questions are used. An unsure answer is fine; record the user's best guess.
5. **Build the roadmap.** Call `build_integration_roadmap` and present it with `references/roadmap-output-template.md`. Show every cost with its basis.
6. **Do the first job.** Offer to take on the First Domino. On yes, call `generate_automation_handoff` with no build target set, then follow the instructions it returns: run the 10-item test in this chat on work that is already finished, changing and sending nothing, and show your drafts beside what the person did. When it passes, offer to save the instructions as a scheduled task if you can create one, otherwise give them to the user to keep. Use Zapier, Make, n8n or code only if the user asks for it.
