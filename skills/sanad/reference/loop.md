# Sanad loop — one page

"Sanad Step N" is that step here. Engine and roles: [engines.md](engines.md). This page wins over its two helpers:

- [review-checklist.md](review-checklist.md) — what a reviewer checks.
- [loop-rare-cases.md](loop-rare-cases.md) ("rare cases") — read when its case happens or for a tool answer.

`<notes>` is the task's notes folder; `<gate>` is `${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts`. After `sanad.mjs start --repo <repo> --notes <notes>`, `sanad.mjs next` prints each due step whole: use its exact line (below: short forms). Start its `ROUND:` line (`sanad.mjs round`) yourself, in the background.

## The six rules — every task, every size

1. **Places first.** Before code, a search (never memory or the ticket) lists every place that uses the touched rule or data, and how the repo already does this kind of job (reused, or why not). 🔒
2. **A test for every ticket line and every place.** A place with no test has a written reason. 🔒
3. **Every new test fails on the old code.**
4. **Tests, lint, types and the suite pass on the final code.** 🔒
5. **A second AI reviews. Every note it writes is fixed, or the user decides it.** The author never closes a note alone. 🔒
6. **The user checks in the browser and pushes.** The author never pushes or merges.

🔒 = a check program or a guard blocks the next step. Never reword a line to pass one.

## Size — the size check picks it

Before code, `sanad.mjs size --files <planned files> --names <names>` saves the size; type none. `pre-review` reruns `size-check.mjs`; on `SIZE GREW` add `--up <size> --fact "<the missed fact>"`.

- **Small** — one side (page or server), no risk signal. No experts, no breaks. One round.
- **Medium** — both sides, a query, the shared API or another medium signal. Breaks only with a risk signal. One round.
- **Big** — access, money, a migration, concurrency, files or URLs, a dependency, or a function with over 10 callers. The boss routes ([boss-routing.md](boss-routing.md)); experts plan first; then the full review round.
- **Text only** (the check says tiny) — Small without rules 1 to 3. Lint, a look at the screen, the two reviews.
- **Tests only** (owner's switch `sanad.testsOnlyLane`) — only tests change: no places, no second look; each test's proof, the two reviews, the suite once.
- **go quick** (owner's plan answer) — no review: `sanad.mjs quick --words "<their words>"`; reports start NOT REVIEWED; the owner pushes.

**Full suite.** On every size it is left to the repo's CI when that CI runs the suite of each side; otherwise it runs here once, at the end. With `sanad.suite` set, the CI must run that same command.

**Time.** The task ends with one `TASK REPORT:` (time per stage, tokens), printed once; its tokens sum every session log with replies in the task's time. It shows the aim (Small about 15 minutes of work, Medium 25 to 30, Big 45 to 55) and the budget (`sanad.budgetSmall`, `budgetMedium`, `budgetBig`). Both are shown, never limits: nothing stops at them, and no note moves to the end list because of them.

**One job per PR.** Over about 400 logic lines or 30 code files, `pre-review` keeps the work as one job (the safe default, saved as my decision). The user answers "split it, or keep it as one job" on the end list (`one-job.mjs --keep "<their words>"`), or says "split it" at the push approval. A short answer ("ok") counts only as the user's whole newest message.

## Step 1 — Understand

1. **Test machine.** One PC is the default. A saved `git config sanad.remoteHost` only says where the second PC is; it is never a reason to use it. Sanad uses it only when the owner asks for it in plain words for this task. After `sanad.mjs start`, record that ask with `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad.mjs remote --repo <repo> --notes <notes> --words "<the owner's exact words>"`, then start `remote-preflight.sh --connect` in the background ([remote-host.md](remote-host.md)). No ask, or a refused one: the whole task runs on this PC. Server proof: rare cases, Warm copies.
2. **Lines file.** Save the ticket text as is; `lines.mjs --from <ticket text file>` numbers its lines T1..Tn (`<notes>/lines.md`; text kept as `<notes>/ticket.md`). No ticket: the user's words. A commit subject needs a ticket ID only when the ticket text holds one; `--no-ticket` is needed only under `git config sanad.ticketRequired true`. The task's own ID is the first ID of its first line that is not a link line (a link word and a colon: rare cases); every other ID is a linked ticket. Chat and ticket differ: quote both in the plan, ask which holds.
3. **Read the code** (CLAUDE.md, Read before you touch). `sanad.mjs start --names` runs item 4 and item 6's brief at once; the plan waits for both.
4. **Places list (rule 1).** Name each touched function, rule, helper, constant, error code, text key and field:
   `places.mjs --names <name1,name2,...>`
   The search is exact: give both spellings (`DueAt,dueAt`).
   Open each place: another way to the same rule, role, screen, API field, export or report? Add its name; run again.
5. **Check lines.** `<notes>/check.md`: one line per result to prove, led by its source: `[T2]` (ticket line), `[change]` (a touched place or thing), `[rule: <project rule>]` or `[design]` (my choice; reviewers attack it). The tool numbers them C1, C2, .... They are the task's whole `Done means`.
6. **Second look (rule 1).** Launch the `LAUNCH` line of `siblings.mjs --brief`: a second AI names places with the same rule or defect the list misses. `siblings.mjs --record` its saved report. Each `S<n>` gets `→ P<n>` (searched, closed too) or `→ none: <reason>`; `J<n>` lines are hints: `→ reuse` or `→ not: <why>`.
7. **Close every place.** Each place in `places.md` ends `→ C<n>`, `→ none: <why no change, no test>` or `→ keep: <what fixing it breaks>`. The ticket's fault in a place is fixed here with its test, never in a separate PR; only `keep:` (with a `KEEP` line in the plan) leaves it. A touched place with a `[P<n>]` test closes itself; one with two rules gets two check lines (`→ C2, C3`). Many at once: `places.mjs --close` (rare cases).
8. **Size line.** `▸ size: small | medium | big — <reason> · places: <n>`. Then the plan (PR plan, design choices, each visible change not asked for, the `LINKED TICKETS:` lines `next` prints, and the `BROWSER ACCOUNTS:` question once for a page change with no accounts saved): the one stop before code, and the only place for a question. A clash with a linked ticket is said here; a linked ticket's own text, read from a connector, is saved as `<notes>/linked/<ID>.md`. While the user reads, start the background lines `next` prints with the plan: warm the proof copies, build, write `<notes>/test-brief.md`. Nothing waits on them. The build line is an incremental build that holds this PC's heavy-job lock (`test-machine-lock.mjs run -- <build>`). Wait for the user's go.

## Step 1.5 — Check the facts

A fact outside the changed code (another system, real data, config) needs a dated sample from the target environment, normal and empty case, or it is an open assumption told to the user. A new or stricter rule on a field with rows: count the rows that break it; they become test data.

Exit: `▸ checked: <n> facts confirmed, <m> not sure yet`.

## Step 2 — Design

Every size starts from the `J<n>` lines.

- **Small and Medium:** before item 6, `<notes>/design.md`: the design in 3 lines, then `NOT: <way> — <why>`. The second look judges it (`D1`): `→ follow` or `→ not: <why>`, shown to the user.
- **Medium:** a changed query shape: one Database optimizer seat reads the planned query before code; each finding: fixed in the plan, or a gate proof.
- **Big:** `/braintrust` before code; two blind Architects propose designs; the boss's pick is the plan. Owner's choice: rare cases.

After the go, nothing is asked. A choice takes my pick, or the safe default when I have none (it can be undone and adds nothing a user sees beyond the ticket): `DECIDED: <choice> — <reason>` (`notes.mjs decide --kind mine`), and on; it goes on the end list. Only these stop for the user after the go: a one-way door (CLAUDE.md "Conflicts and one-way doors"), the push and PR approval, the browser check, and a blocker with no safe default.

## Step 3 — Build and prove

1. **Tests.** A `sanad:sonnet-worker` writes them beside the fix from the ticket and check lines and breaks, never the fix's code. One test per check line, `[Cn]` in its title, its ticket line quoted above; through the public entry point; input breaks only the rule under test (a first-error test has a second error too). Data writes run on the real database provider. More: rare cases, Tests.
2. **Fix** the rule in every place with that rule or data, listed or not. Finish every edit before the proof: a later edit voids it.
3. **All checks together.** Commit; once my own read of the commit is recorded, the round job starts `pre-review.mjs --before-proof`, the proof and the tests together, beside the reviews. A failed check is fixed in a commit of its own, which gets its own proof and re-check. One proof per round. Heavy jobs (suite, test runs, proofs, builds, and `pre-review`'s build check) take this PC's lock one at a time (rare cases, Locks).
4. **Breaks** (Big; Medium with a risk signal). `<notes>/breaks.json` comes from `breaks.mjs` (`seed`, then `add (--put <text> | --put-file <file>) --must-fail <words>`), never typed. One break per rule; `mustFail` names only its tests.
5. **Proof (rule 3).** `red-proof.mjs --old <base> --files <fix files> --breaks <notes>/breaks.json --then-green -- <test command>`.
   No break plan: no `--breaks`, add `--strict-tests` (one run). Server and page proofs may run together. Never show a red run by hand.
6. **Suite (rule 4)** as CLAUDE.md "Verify fast" says; no edit while it runs, never straight over ssh (an ssh run goes through the evidence helper: remote-host.md).
7. **Browser check (rule 6).** Every page change: `browser-check.mjs run` installs its tool when missing, starts the app and ends with `FOR YOUR CHECK:` (link, account, checklist); on `not done`, quote it with its reason, go on. The rest: rare cases, Browser check.

Exit: `▸ built: <n> files changed, <n> tests pass, checks clean`.

## Step 3.5 — Review

1. **Checks before review**, all green: `pre-review.mjs --was <size>`.
2. **The brief**, always from the tool, never typed or copied: `review-brief.mjs --pin --engine <claude|codex> --size <size>`.
3. **Launch** every line of `<notes>/launch.md` in one message, beside the checks, the proof and the tests: fresh eyes and the other engine (Codex, or without Codex the second reviewer: Fable, else Sonnet, never Opus); Big adds the risk files with their trace list (Codex: the whole diff too). No source edit while they read.
4. **Notes (rule 5).** Each line of a report's `NOTES:` block is a note (Small, Medium: five; the rest on its `also:` line, for the end list); a report without the block goes back once. The guards number them (`notes.mjs list --open`). Answer each once via `notes.mjs answer` (`--user` only after `notes.mjs decide` saved the user's words); it prints only lines the guards accept, to send one per line in a message with no tool call:
   `NOTE <n>: fixed — <what changed and the test that proves it>`
   `NOTE <n>: user — "<the user's exact words>"`
   `NOTE <n>: refuted — <the note check's evidence>` (never a Question)
   Before fixing, a note's fenced test runs on the reviewed code; the note check (rare cases) tries to disprove the rest. Only a note it refuted takes the third line. A note fixable inside the ticket is fixed, never asked. The user's answer to a note needs 8 characters or more of their whole message, as typed; a shorter one leaves it open.
5. **End list.** What needs the user's words (a known limit, an `OUTSIDE PR` line) is asked once, at the end, in one list (`notes.mjs ask`), my pick on each line, with my `DECIDED:` choices; one reply answers it, one word too. Items outside the ticket go to the repo's backlog file only once the user's answer keeps them out of this PR (`notes.mjs decide --kind outside --words "<their words>"`); a review brief lists the backlog as still open.
6. **Fix round.** List the notes by cause; fix each cause once, testing the case and another of its kind; answer every note; commit; pass `pre-review.mjs --before-proof`. With breaks, the fix's proof is partial (`--changed-since <the last reviewed commit>`) once a break run passed, full after the last check; without, the one-run proof again. The last round's proof is always whole. Its fast check runs only the tests that read the changed files (rare cases, Fast test loop). The suite runs once, at the end (left to CI when the repo's CI runs it). The proof and a fresh reviewer (`review-brief.mjs --recheck`), plus the risk reviewer for a fix on a sensitive boundary, start in one message; a fix over the limit is read whole, once also by the other engine's fresh eyes. **Rounds:** the round count is shown, never a limit; review goes on until every note is closed. On Small and Medium a fix after the first round gets the short check of its lines and what they call or feed; Big gets a full re-check. The step ends when the latest report has no open note.
7. **Verdict.** One plain sentence, then, alone and plain, the line `notes.mjs verdict --review` prints, in a message with no tool call:
   `REVIEW: PASS|FAIL — bugs <found>/<fixed>, goals tested <k>/<k> ✓, untested <n>, open: <none|list>`
   PASS needs `open: none`; only the user's browser check may stay open, named as pending.

## Step 4 — Gate

Step 5 runs it; type no result. A code change at the gate takes a re-check (Step 3.5, item 6); a red gate goes back to Step 3.

## Step 5 — Ask to ship

Run `sanad.mjs pr-body`, then `notes.mjs verdict --gate` (its `PR text` item checks the text); follow its output; the ship brief opens with the three `EXPLAIN THE TASK:` lines; load neither `/gate` nor `/ship`. After the push: the lines `sanad.mjs next` prints, and the task's line in `memory/task-metrics.md`.
