# Finding the work

Use this in step 3. The goal is a short list of repeating work with a rough monthly count, from whatever the business has.

## Routes, best first

Take the first one that works for each system. Set `source.access` to match.

| What you have | What to do | `access` |
|---|---|---|
| An app you are connected to, including custom and in-house apps | Read it and count. Let the app or a query do the counting where it can. | `connected_app` |
| A legacy or desktop program (accounting, inventory, dispatch, point of sale) | Ask for a report from its own menu: export, print to PDF, or an emailed report. One month of transactions is enough. | `file` |
| Spreadsheets, including several copies of the same one | Ask which copy is current. Count rows by date. Note the duplicates as work. | `file` |
| Paper, a whiteboard, a wall calendar, a job book | Ask for a photo of one typical week and multiply up. | `file` |
| A screen you cannot reach any other way | Ask for a screenshot of the list view with its totals. | `file` |
| A shared or personal inbox, with the user's OK | Count messages by type in the last 30 days: quotes asked for, orders, invoices, complaints, schedule changes. Count only. | `connected_app` |
| Only someone's memory | Ask for the last real case: "Walk me through the last one. What set it off, what did you do next, what did you type where?" Then: "How many of those in a normal week?" | `conversation` |

## Counting

- Use the last 30 days. If that month was unusual, use a typical one and tell the user.
- If you could only read part of the data, say so and scale up openly.
- Two numbers disagree? Use the one from the system and ask the user about the gap. It often shows where work leaks.
- The same task shows up in two systems? Send it once, from the system of record. A second count replaces the first.
- Never make up a count. A count the user guessed is `conversation`.

## Where small businesses lose time

Look for these even if nobody mentions them:

- The same details typed into two or more places
- Quotes, invoices or orders copied from email into another program
- Chasing: unpaid invoices, missing paperwork, approvals, no-shows
- Answering the same customer questions
- Month-end or weekly reports put together by hand
- Requests that arrive by phone or text and are written down nowhere
- One person who is the only one who knows how something is done

## Recording it

- Work that moves through steps goes in `processes`. Use `project_board` for anything that is not sales, support or approvals, such as jobs, orders or repairs.
- A process shows where things wait. The typing, checking and chasing people do by hand usually belongs in `recurring_work`, even when it happens inside a process. Do not send the same job both ways.
- A process where every stage sees fewer than 10 items a month is mapped but not priced. If it still takes real time, send that work as `recurring_work`.
- If StackLens already scans an app through its own connection, leave that app's pipelines and automations to the scan.
- Everything else goes in `recurring_work`, titled as an action ("Copy supplier invoices into Sage").
- Fill in `starts_when` and `done_today` (stages take `done_today` too) whenever you know them. They become the instructions you will follow later, so include the awkward parts: which program, which file, what gets typed twice, what is checked by eye. Describe roles, not people.
- Anything already running by itself goes in `automations`, including scheduled reports, mail rules and macros.
