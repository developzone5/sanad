---
name: sanad
effort: medium
description: "Entry point for every user request. Take the engine from the owner's setting sanad.engine; only when none is set and Codex is installed, ask once per new task for Claude or Codex (no Codex: Claude, not asked), recommending the current chat engine. Route bounded work directly and uncertain or sensitive work through the selected engine. All Codex roles use xhigh; preserve verification and publishing approval."
argument-hint: "<task> [engine=claude|codex] [effort=low|medium|high|xhigh|max]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /sanad — the task loop

Every request enters here. Route by intent, then load only what the route needs. Nothing is pushed without the explicit yes.

## Step 0 — Choose engine, then route

For a new actionable task, take the engine from `git config --get sanad.engine` and say it in one line. Codex is optional: when it is not on this machine and no setting is set, the engine is Claude, with the one line `ENGINE: claude — Codex is not on this machine; not asked`. Only when no setting is set and Codex is here, ask **"Which engine for this task?"**, current chat engine recommended first, and wait. The rest of the choice: [engines.md](reference/engines.md). Claude keeps medium routing; **Codex stays xhigh for every role and stage**.

- **Teaching / explanation** → read the relevant code, then answer or give one teaching step, in the CLAUDE.md reply shape. No build, no tests, no panel, no reviewer. Nothing else from this skill loads.
- **Check my work / PR review / a question during a task** → the smallest relevant check (or `ship/reference/pr-review.md` for a PR). Report what it proves and what stays unverified. Not a gate, not permission to publish. The task then continues.
- **Implement / fix / continue implementation** (a feature, behavior change, bug fix, migration, refactor with behavior risk; a one-line behavior change is not cosmetic) → for a new task first run `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad-timer.mjs request` once (without it the report marks the start `(estimate)`). Route before edits per [boss-routing.md](reference/boss-routing.md). Then invoke the internal `sanad-implementation` skill (xhigh) through the host's native skill mechanism; it runs Steps 1–5 of [reference/loop.md](reference/loop.md) with [reference/execution.md](reference/execution.md). Reuse a valid route and its decisions for an unchanged continuation.
- **Docs/comment edits, trivial mechanical fixes** (typo, rename, one obvious line) → direct, with proportionate verification.
- **Already-reviewed PR being cherry-picked or promoted** → [promotion.md](../ship/reference/promotion.md).

Route each new request by its intent, not by the project or the previous turn. No route waives security, destructive-action or publishing controls, or an unfinished check. An effort label does not change runtime effort; if the host cannot activate the required effort, say so.

## Rules on every route

- **Changing Sanad itself** (the sanad plugin repo): read [workflow-changes.md](reference/workflow-changes.md) first. A project task never reads it.
- **Work on another PC:** before the first command that runs on another machine (Orca `--environment`, SSH), read [remote-host.md](reference/remote-host.md). Start remote agents and wait for their reports only through its two scripts.
- **A bug the user reports in shipped or PR'd work** goes through the loop as CLAUDE.md "Routing" says.
- **Project incident records stay in the project.** A teammate or post-PR finding becomes a check in THAT project (its tests, lint, rules file), never a line in this file, the global CLAUDE.md or a reviewer prompt; global text stays stack-neutral. Expert instruction gaps: [expert-learning.md](../braintrust/reference/expert-learning.md), after the PR is open.
- **What Sanad keeps per repo** (in the Sanad state folder, never in the repo; all under `${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts`): `learnings.mjs add|list|drop` (what each task learned, tied to the file it came from; an `OLD` one is checked against the code before use), `backlog.mjs path|show|add|close` (the one backlog file: the end list's items outside the ticket, added once the user's answer keeps them out of the PR; a state folder inside the repo is refused). Per task: `linked-tickets.mjs` (the plan's `LINKED TICKETS:` lines), `helper-tests.mjs` (only the tests that read a changed helper run), `sanad-timer.mjs task-report` (the `TASK REPORT:`). Every setting: [settings.md](reference/settings.md).
- **A cycle, not a script.** Red gate → rebuild; invalidated decision → re-convene; every loop-back stated in one line. **Skips are stated, never silent.** **User steering** is answered at once; separate work is queued explicitly. **The ship ask is the hard stop** — no stage, effort or mode removes it.

## Reporting contract — how the loop talks

- **Plain words in chat.** Every line the user sees follows CLAUDE.md "How you talk" (Codex: `~/.codex/AGENTS.md`); Sanad's labels stay in files, records and agent prompts. The chat uses the plain shapes below.
- **The developer's language.** Reply in the language of the developer's latest message. Arabic: simple Arabic, no English word inside an Arabic sentence; a code name, command, file or branch goes alone on its own line or in a code block. Machine lines keep their English label (`▸ size:`, `LANE:`, `REVIEW:`, `GATE:`, `NOTE <n>:`, `ENGINE:`); the words around them follow the developer's language.
- **The first task is explained as it goes.** On the developer's first task (no `first-task.json` in the state folder yet), `sanad.mjs next` prints one `EXPLAIN:` line per due step: say it to the developer in plain words, in their language, beside the step's line. Every task ends with `EXPLAIN THE TASK:` from `sanad.mjs end`: three plain lines, what was asked or wrong, what changed, how it was checked; the ship brief opens with them. A direct-route change ends with the same three lines; a plain question is not a task.
- One line per stage, as it happens:
  - Size of the job (route `direct` / `review` / `braintrust`): `▸ size: text only | small | medium | big, experts plan first — <reason> · places: <n>`
  - Facts checked before building: `▸ checked: <n> facts confirmed, <m> not sure yet`
  - PR plan before building (Medium and Big): `▸ PRs: <n> — <reason>`, then one short line per PR (order, tickets, what it holds, size, base), inside the plan the owner reads before the go: one stop, not two. Small says `1 PR` on its size line.
  - Build: `▸ built: <n> files changed, <n> tests pass`
  - On every size, one step line for each step, so a skipped step shows at once: `▸ places`, `▸ tests`, `▸ fix`, `▸ checks before the proof`, `▸ red`, `▸ checks`, `▸ review started`, `▸ suite` (any size says "left to CI" only when the owner said yes to the CI question, else "CI: the full suite runs here once — …"), then the review and gate lines. Their order is the step order of [loop.md](reference/loop.md); `sanad.mjs next` prints the step that is due. A step that does not apply says so in its line.
- **Waiting or stuck.** Whenever the session waits on a background job for more than one minute, one status line says what it waits for, since when, and how long that job took last time (`wait-job.mjs` prints it as `WAITING:`; first run: no earlier run). It updates in place each minute, not as new lines. A job that has run twice its last time is named as slow (`SLOW:`) with the one command to look at it. Nothing is stopped by this rule. Never wait in the foreground for a CI run, a remote check or a review while another part of the task is ready to move: the wait goes to the background and the next ready part starts at once.
- **Questions come at the plan stop only.** After the go, a choice takes the safe default, recorded for the end list (`DECIDED:`); only a one-way door, the push and PR approval, the browser check and a blocker with no safe default stop for the user. A short reply ("go", "ok", "تم") is a full answer. A turn never ends with a step left to do.
- **A question to the user about a ticket quotes the ticket line that leaves it open.** A reviewer's or helper's product question is answered from the ticket's Expected, Requirements and Acceptance lines first.
- Review and gate keep their machine lines (`REVIEW:` / `GATE:`), never a `▸` line, with one plain sentence on the line before each, e.g. `🟢 A second AI checked the change and found no problems.` A reviewer note is answered by its own `NOTE <n>:` line (loop.md Step 3.5), in words the user understands. Notes that need the user's decision go on the end list, one short line each, with a recommended answer.
- **Running list for multi-item work.** With 3 or more items (review comments, bugs, acceptance steps), keep one numbered list in the user's words, each line marked 🟢 done · 🟡 working on it · 🔵 not started · 🔴 blocked. Show it when work starts, after each item changes state, and when the user asks for status. Same numbers throughout; new items join at the end.
- Zero prose between stages. No "now I will…", no restating the task.
- Braintrust result to the user: the 6-line "What the user reads" block only; the full record goes to the spec.
- The final message is the ship brief ONLY, in `/ship`'s format (the three `EXPLAIN THE TASK:` lines first, then Risk / Not done / Where it goes, one line each), then the ask. Under 14 lines. Its Time line comes from the `TASK REPORT:` (time per stage and tokens, beside the size's aim: Small about 15 minutes of work, Medium 25 to 30, Medium in a risky area 45 to 55, Big 45 to 55 per PR; aims are shown, never limits).
- **What the change achieved, shown unasked.** At "ready for your try", before the way to try it, the chat shows by itself, in the owner's language, the summary `before-now.mjs show` prints from `<notes>/before-now.md`: a two-column "before / now" table, one row per behaviour that changed, plain words, no code (the owner's one exception to "no tables"); the one or two files worth reading, one line why; what the deploy needs outside the repo, or "nothing". A split task keeps it per PR; the handover and the final report show every PR's table.
- **Every reply in a task.** The answer goes in the first line; at most five short lines; plain words, and every term gets a one-line explanation; one question at a time, saying what happens on yes and what happens on no. A finding the owner must decide is shown in four plain lines (what happens, who is affected, my recommendation with its reason and any risk it leaves, the answer wanted with what follows yes and no), never in the reviewer's words. Every command is written in the form of the shell it runs in (forward slashes in Bash, also on Windows).
- **A clock time in a report** (a task's start or end, a PR's open time) comes from `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad-timer.mjs now` (local time, zone and UTC offset), quoted as it prints; never from `date` or `TZ=… date` (Git Bash on Windows has no zone files and prints UTC labelled as local).
- Detail is pull, not push: keep the evidence ready and give it only when asked.
