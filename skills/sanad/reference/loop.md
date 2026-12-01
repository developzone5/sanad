# Sanad loop — one page

Loaded by the `sanad-implementation` stage. "Sanad Step N" anywhere means the step of that number here. Engine and roles: [engines.md](engines.md). Two files hold the rest, and this page wins when they differ:

- [review-checklist.md](review-checklist.md) — what a reviewer checks.
- [loop-rare-cases.md](loop-rare-cases.md) — the rare cases, and what each tool answer means.

`<notes>` is the task's notes folder. `<gate>` is `~/.claude/skills/gate/scripts`. After `node <gate>/sanad.mjs start --repo <repo> --notes <notes>`, `sanad.mjs next` prints every step that is due as a whole command: take the exact line from it. Its `WORKER:` line hands routine runs to a worker.

## The six rules — every task, every size

1. **Places first.** Before code, list every place that uses the rule or data the change touches, and how the repo already does the same kind of job (reused, or why not). The list comes from a search, never from memory or from the ticket. 🔒
2. **A test for every ticket line and every place.** A place with no test has a written reason. 🔒
3. **Every new test fails on the old code.** A test that cannot fail proves nothing.
4. **Tests, lint, types and the suite pass on the final code.** 🔒
5. **A second AI reviews. Every note it writes is fixed, or the user decides it.** The author never closes a note alone. 🔒
6. **The user checks in the browser and pushes.** The author never pushes or merges.

🔒 = a program refuses the next step: `pre-review.mjs` and `review-brief.mjs` (rules 1 and 2), the evidence receipt (rule 4), the stop and push guards (rules 4 and 5). Never reword a line to pass a lock.

## Size — the size check picks it

Before code: `node <gate>/sanad.mjs size --notes <notes> --files <planned files> --names <names>` saves the size; type none. `pre-review` reruns `size-check.mjs`; on `SIZE GREW` add `--up <size> --fact "<the missed fact>"`.

- **Small** — one side (page or server) and no risk signal. No experts, no break plan. Fresh eyes and the other engine, started with the proof's first two runs. One round; the suite is left to CI.
- **Medium** — both sides, a query, the shared API or another medium signal. Breaks only with a risk signal. Fresh eyes and the other engine, one round, the full suite.
- **Big** — access, money, a migration, concurrency, files or URLs, a dependency, or a function with more than 10 callers. The boss routes ([boss-routing.md](boss-routing.md)); experts plan first (`/braintrust`); then the full review round.
- **Text only** (the check says tiny) — Small without rules 1 to 3: no list and no test. Lint, a look at the screen, the two reviews.
- **Tests only** (owner's yes; switch `sanad.testsOnlyLane`) — only tests change: no places list, no second look; the proof of each new or changed test, the two reviews, the suite once.
- **go quick** (owner's plan answer) — no review: `sanad.mjs quick --words "<their words>"`; reports start NOT REVIEWED; the owner pushes.

**Budget** per size (`sanad.budgetSmall`, `budgetMedium`, `budgetBig`): once used up, open items but a Blocker or a Bug go to the end list.

**One job per PR.** Over about 400 logic lines or 30 code files, `pre-review` asks the user: split it, or keep it as one job (`one-job.mjs --keep "<their words>"`)?

## Step 1 — Understand

1. **Test machine.** With `git config sanad.remoteHost` set, start `bash ~/.claude/scripts/remote/remote-preflight.sh --connect` in the background (`--db` only for a server proof). The app starts only for the browser check. Server proofs: Warm copies in [loop-rare-cases.md](loop-rare-cases.md).
2. **Lines file.** Save the ticket text as it is, then `node <gate>/lines.mjs --from <ticket text file> --out <notes>/lines.md`: every line becomes T1..Tn, and the text is kept as `<notes>/ticket.md`. No ticket → the user's own words are the lines, plus `--no-ticket --repo <repo>`. When chat words differ from the ticket, quote both and ask which one holds.
3. **Read the code.** The method or component, its callers and what it calls. Meanwhile a `sonnet-worker` runs item 4; item 6 starts once `places.md` exists; the plan waits for both.
4. **Places list (rule 1).** Name what the change touches: each function, rule, helper, constant, error code, text key and field. Then:
   `node <gate>/places.mjs --repo <repo> --names <name1,name2,...> --out <notes>/places.md`
   The search is exact: give both spellings of a field (`DueAt,dueAt`).
   Open each place it lists: another way to the same rule, role, screen, API field, export or report? Its name joins `--names`; run again.
5. **Check lines.** `<notes>/check.md`: one line per result the change must prove. Each line starts with its source: `[T2]` (a ticket line), `[change]` (what the change itself touches, a place included), `[rule: <project rule>]` or `[design]` (my own choice: reviewers attack it). The lines are numbered C1, C2, ... in order; write no number. They are the task's `Done means`. Nothing else becomes a check line.
6. **Second look (rule 1).** `node <gate>/siblings.mjs --brief --notes <notes> --repo <repo>`, then launch its `LAUNCH` line: a second AI names each place with the same rule or defect the list misses. Save it as `<notes>/siblings-report.md`, then: `siblings.mjs --record <notes>/siblings-report.md --notes <notes>`. Each `S<n>` line gets `→ P<n>` (add its name to the places search, then close that place too) or `→ none: <reason>`. Its `OUTSIDE PR` lines wait for the end list. Its `J<n>` lines are hints, never a design pick: `→ reuse` or `→ not: <why>`.
7. **Close every place.** In `places.md` each place ends with `→ C<n>` or `→ none: <why this place needs no change and no test>`. A place that holds two rules gets a check line for each: `→ C2, C3`. Many places at once: `node <gate>/places.mjs --close <notes>/places.md --set "file:<path>=none: <reason>"`, never a hand-made script; read the list it prints, and give a place you did not open its own outcome.
8. **Size line.** `▸ size: small | medium | big — <reason> · places: <n>`. Then the plan, with the PR plan and any design choice in it: the one stop before code. Wait for the user's go.

## Step 1.5 — Check the facts

A fact outside the changed code (another system, real data, configuration) is proven with a dated sample from the target environment: the normal case and the empty case. A fact that cannot be proven now is an open assumption, named to the user. A new or stricter rule on a field that already has rows: count the rows that break it; those rows become test data.

Exit: `▸ checked: <n> facts confirmed, <m> not sure yet`.

## Step 2 — Design

Every size starts from the `J<n>` lines.

- **Small and Medium:** before item 6, `<notes>/design.md`: the design in 3 lines, then `NOT: <way> — <why>`. The second look judges it (`D1`): `→ follow` or `→ not: <why>`, shown to the user.
- **Medium:** when a query's shape changes, one Database optimizer seat reads the planned query before code; each finding is fixed in the plan or becomes a proof at the gate.
- **Big:** `/braintrust` before code; two Architects each propose a design, blind to each other, and the boss picks; its verdict is the plan. Owner's choice: [loop-rare-cases.md](loop-rare-cases.md).

After the go, a choice with my pick that can be undone is no question: `DECIDED: <choice> — <reason>` (`notes.mjs decide --kind mine`), and on. Ask at once only when it cannot be undone, adds or removes what a user sees beyond the ticket, or has no pick.

## Step 3 — Build and prove

DB writes, migrations, transactions, workers or exports → [backend-scaling.md](backend-scaling.md) first.

1. **Tests.** A `sonnet-worker` writes them beside the fix, from the ticket and check lines and the planned breaks, never from the fix's code; I own its diff. One test per check line, tagged `[Cn]` in its title, with the ticket line it proves quoted in a comment above it. A test goes through the public entry point. Its input breaks only the rule under test; a test of the first error also has a second error. A data write runs on the real database provider. More: Tests in [loop-rare-cases.md](loop-rare-cases.md).
2. **Fix.** The change that fixes the rule in every place that shares it: the list's places and any other place with that rule or data. Finish every edit before the proof: a later edit voids it.
3. **Cheap checks first.** Commit, then `node <gate>/pre-review.mjs --before-proof` with Step 3.5 item 1's options. Fix and commit until it passes: one proof per round, after it.
4. **Breaks** (Big; Medium with a risk signal). `<notes>/breaks.json` comes from the tool, never typed: `node <gate>/breaks.mjs add --breaks <notes>/breaks.json --repo <repo> --file <f> --line <n> (--put <text> | --put-file <file>) --must-fail <words>` reads the text to break from the file (`seed` first: an entry per new test). One break per rule; `mustFail` names only that rule's tests.
5. **Proof (rule 3).**
   `node <gate>/red-proof.mjs --repo <repo> --old <base> --files <fix files> --breaks <notes>/breaks.json --then-green --log <notes>/proof.log -- <test command for the changed test files>`
   No break plan: no `--breaks`, add `--strict-tests` (one run). The server and page proofs may start together. Never show a red run by hand.
6. **Suite (rule 4).** While fixing, run only the touched test files. A slower suite runs once, on the final tree, with no edit while it runs. Checks run through the evidence helper (`/gate`), never straight over ssh.
7. **Browser check (rule 6).** `bash ~/.claude/scripts/remote/remote-web.sh start`, quote its `READY` line; the rest: Browser check in [loop-rare-cases.md](loop-rare-cases.md).

Exit: `▸ built: <n> files changed, <n> tests pass, checks clean`.

## Step 3.5 — Review

1. **Checks before review**, one command, all green:
   `node <gate>/pre-review.mjs --was <size> --notes <notes>`
2. **The brief**, always from the tool, never typed or copied:
   `node <gate>/review-brief.mjs --pin --notes <notes> [--proof-log <notes>/proof.log] --engine <claude|codex> --size <size>`
3. **Launch** every line of `<notes>/launch.md` in one message; round 1 starts beside the proof. Big: the risk files with their trace list, fresh eyes and the other engine (a Codex task: its whole diff too). No source edit while they read.
4. **Notes (rule 5).** Each line of a report's `NOTES:` block is a note (Small, Medium: five, the rest on its `also:` line for the end list); a report without one goes back to its reviewer once. The guards number notes (`notes.mjs list --open`). Each gets one answer through `notes.mjs answer` (`--fixed`, `--refuted`, or `--user` after `notes.mjs decide` saved the user's words). It refuses what the guards refuse and prints the lines to send, one per line, in a message with no tool call:
   `NOTE <n>: fixed — <what changed and the test that proves it>`
   `NOTE <n>: user — "<the user's exact words>"`
   `NOTE <n>: refuted — <the note check's evidence>` (never a Blocker or a Question)
   There is no other answer. Before fixing, a note's fenced test runs on the reviewed code, and the note check ([loop-rare-cases.md](loop-rare-cases.md)) tries to disprove the rest; only a note it refuted may take the third line, and the ship brief lists those. A note fixable inside the ticket is fixed, never asked; a related bug too, on every sibling path.
5. **End list.** What needs the user's words (a known limit, a separate PR, an `OUTSIDE PR` line) is asked once, at the end, in one list (`notes.mjs ask`), my recommended answer on each line; one reply answers it. The ship brief lists every `DECIDED` line.
6. **Fix round.** List the notes by cause and fix each cause once, with a test of the case and of another input of its kind. Answer every note, commit, pass `pre-review.mjs --before-proof`. With breaks, the fix's proof is partial (`--changed-since <the last reviewed commit>`) once a break run passed, full after the last check; without, the one-run proof again. The suite runs once, at the end (Small: CI). The proof and a fresh reviewer (brief: `review-brief.mjs --notes <notes> --recheck`) start in the same message; it re-checks the changed lines and their callers, plus the risk reviewer for a fix on a sensitive boundary; a fix over the limit is read whole as its own diff, also once by the other engine's fresh eyes. **Stop rule:** past the stop round (Small, Medium: 1; Big: 3 or `sanad.stopRound`), every new note but a Blocker or a Bug (a ticket line not met is a Bug; a bad-data note with no real source is no Bug) waits for the end list (item 5), never asked in the middle. Past it, a fix gets the short check, no round: its lines and what they call or feed; only a Blocker or Bug it causes. The step ends when the latest report has no open note.
7. **Verdict.** One plain sentence for the user, then the line `notes.mjs verdict --review` prints, on its own line, plain, in a message with no tool call:
   `REVIEW: PASS|FAIL — bugs <found>/<fixed>, goals tested <k>/<k> ✓, untested <n>, open: <none|list>`
   PASS needs `open: none`. The only allowed open item is the user's browser check, named as pending.

## Step 4 — Gate

Run `/gate` (`notes.mjs verdict --gate` needs `--tests <passed>/<run> --build --attack --security --ran`: each the real result): the Definition of Done and the security checklist, each claim with its real quoted output. Every check line is ticked with its evidence. A code change at the gate goes back through a re-check (Step 3.5, item 6). A red gate goes back to Step 3.

## Step 5 — Ask to ship

Run `sanad.mjs pr-body` (writes `<notes>/pr-body.md`), `check-pr-body.mjs` on it, then `node <gate>/sanad.mjs ready`, then give the ship brief per `/ship`, and the one push command for the user. Wait for the explicit yes; a yes to the task was never a yes to the push. After the push: the lines `sanad.mjs next` prints, and the task's line in `memory/task-metrics.md`.
