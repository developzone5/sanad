---
name: braintrust
effort: xhigh
description: Convene independent specialists and a separate boss using the task's selected Claude or Codex engine. Use for a Sanad-selected panel or an explicit braintrust request. All Codex roles and panel advisors use xhigh, except the Claude practical seats (high); the deliberation dial selects seat count and risk coverage, not runtime effort.
argument-hint: "<question> [engine=claude|codex] [effort=low|medium|high|xhigh|max] [advisors=N]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /braintrust — independent deliberation

Reuse the saved task engine; for a standalone task, ask once per [engines.md](../sanad/reference/engines.md), recommending the current chat engine. N independent specialists on that engine each argue from a distinct lens; a separate boss then reviews every report and makes the recommendation. Use native agents and the signed-in host; no new API keys or `.env` files. The braintrust is *input*; your synthesis is the *product*.

## Step 1 — Parse the effort dial + the question

Everything after `/braintrust` (or the topic of "ask the braintrust about…") is the QUESTION. Find an effort directive (a token like `effort=high`, or a natural word) and **strip it, and any `engine=`/`advisors=`/`model=` override, from the question**. An explicit directive always wins.

**Automatic invocation:** only on the `braintrust` route of [boss-routing.md](../sanad/reference/boss-routing.md) (complex, substantial, uncertain or sensitive implementation), which also holds what stays direct and what a continuation reuses. Explicit requests always run.

**Boss-only decision:** when the routing assessment names exactly one open question and no sensitive boundary (auth/tenant, DB/migration/concurrency, money, file/URL trust, dependency or data loss), the same boss answers it alone from the evidence pack: `PANEL: boss-only`, no seats, the same "What the user reads" block and decision record. Seat an expert only for a named open question its lens answers better than the boss; a sensitive boundary always seats its auditor.

**No directive → you pick the effort from risk and state the pick + reason in one line** (`effort: high — live-table migration, hard to reverse`):
- `medium` (baseline) — an ordinary reversible fix or feature (settled approach included), or non-sensitive design uncertainty: check the approach and its failure cases in one round.
- `high` — material risk, or ANY one-way-door or wide-impact signal: migration on a live table, auth/session/role change, money path, mass delete or data-loss risk, new dependency or infra piece, cross-cutting refactor.
- `xhigh`/`max` — explicit user request only. System-level one-way doors use `high`, keeping the DB/security auditors, concrete evidence and rollback analysis. Xhigh model effort alone adds no seats or rounds.
- `low` — only when the caller asks for a quick take; never auto-picked (trivial work convenes no braintrust).

Resolve uncertainty with a concrete fact check.

**Seat for the open questions, not a fixed bench.** List the open questions first; seat the one expert whose lens answers each. The dial caps the room:

| Dial | Specialists (plus 1 boss) |
|---|---|
| `low` / "quick" | 2 |
| `medium` (default) | 2–3 |
| `high` / "deep" | up to 4 |
| `xhigh` / `max` | up to 6 (explicit request only) |

Every size runs 1 specialist round + the boss review, each seat on its own model (below). Add a seat above the cap only for a named coverage gap, stated in one line.

### Expert model choices

This skill runs at xhigh (front matter). [engines.md](../sanad/reference/engines.md) is the one role/model map: each seat runs at its row's model and effort (xhigh, except the Claude practical seats: high). Deep-risk seats: Architect, Skeptic, Database, Security, Authenticity and added domain specialists. Practical seats: Pragmatist, Performance and Product. No global forced-max variable exists. The dial sets seat count and risk coverage, never models, review rounds or the session default. A seated auditor never replaces the design voice the question needs.

An explicit `model=` override changes specialists only, within the selected engine; the boss changes only on an explicit boss-model instruction. Verify model and effort in run metadata; never silently substitute or lower effort. `advisors=N` changes only the specialist count. Standalone braintrust creates one separate boss. A missing or too-vague question gets one clarifying question first.

## Step 2 — Pick the advisors (genuinely distinct lenses)

Every seat is a **production-level expert** (framed in Step 4), not a debate persona. Pick lenses that diverge; redundancy wastes the room. Each linked guide is the one source of that expert's duties and validated, scoped instruction improvements; load only the seated experts' guides. Roster (pick by the open questions, within the cap):

1. **[Pragmatist](experts/pragmatist.md)** — minimum scope, reuse, simpler alternatives.
2. **[Architect](experts/architect.md)** — boundaries, shared contracts, maintainability.
3. **[Skeptic / red-teamer](experts/skeptic.md)** — hidden assumptions, concrete failure scenarios.
4. **[Performance & scale](experts/performance.md)** — resource budgets, bottlenecks, scale.
5. **[User / product advocate](experts/product.md)** — user journeys, roles, locales, unhappy paths.
6. **[Database optimizer](experts/database.md)** — queries, indexes, transactions, migrations.
7. **[Security auditor](experts/security.md)** — trust boundaries, authorization, abuse cases.
8. **[Authenticity reviewer](experts/authenticity.md)** — product-specific visual, code and copy quality.
9. **[Client state](experts/client-state.md)** — URL, cache, storage, timers, tabs; sequences and every caller of a changed setter.
10. **[Test designer](experts/test-designer.md)** — the ticket's lines as numbered test cases, sequences and edges included.
11. **Boss / final reviewer** — the selected engine's boss; it starts reading with the specialists, and only its decision waits for their reports (not another blind opinion): it reviews every report and decides (Step 6).

**Seat rules:**
- The **Database optimizer** sits when the task touches the database (schema/migration, EF/LINQ or raw SQL, indexes, transactions, pagination, data volume, reused queries at a new scale). The **Security auditor** sits for auth, tenant data access, money, file/URL handling or user input. Inside `/sanad`, the Step 1 impact triage decides both; an unseated domain still gets its standing checks at the gate.
- The **Client state** seat sits when the change touches values the browser keeps (URL parameters, the server-data cache, storage, timers, cross-tab state; the size check's client-state signal). The **Test designer** sits whenever the task has a ticket, QA report or requirement list. Both are added seats with a named reason, outside the cap.
- The **Architect** is in every Sanad Big room. Its brief carries the `J<n>` lines of `<notes>/siblings.md` (how the repo already does this kind of job) and the user's words, not the author's design; it proposes the best design, reusing the repo's pattern unless it names why not. Every seat's question is "what is the best way?", never "check this design". **Two competing designs:** seat the Architect twice, in one message, blind to each other: one reuse-first (from the `J<n>` lines), one goal-first (the simplest design that meets every ticket line, free hand). The boss scores both on the ticket lines, risk and cost, picks one, may take the best part of the other, and records why the other lost. The second Architect is outside the cap.
- The **Pragmatist** (argues what NOT to build) is in every room. Seat the Skeptic for failure cases, the Architect for shared contracts/boundaries outside Big rooms, Performance for scale, the Product advocate for roles/locales/journeys, Authenticity for product-specific quality. `advisors=N` sets the count directly. Keep at least one design voice: auditors alone produce an audit, not a design decision.

**Expert sweep:** each seated auditor also sweeps EVERY dimension its domain touches, in one extra return field:
- **Database optimizer → `DB SWEEP:`** — schema & migration cost on a live table, migration crash-loop safety (idempotent under startup AutoMigrate), column types/charset fit the data (utf8mb4, decimal money, UTC time), an index for every WHERE/JOIN/ORDER BY, query shape (`EXPLAIN`, N+1), transaction scope & locking, concurrency/idempotency of writes, pagination, data growth, rollback path.
- **Security auditor → `SEC SWEEP:`** — authorization (authn + every verb, ownership/IDOR, tenant isolation), session/token lifecycle, input validation & injection sinks, secret handling, abuse/replay/enumeration, legit-feature abuse at volume (rate limit / quota / cost cap per surface), response over-exposure (returns only what the screen needs), and the negative tests the change must ship (anon→401, wrong-role→403, not-owner→404).

One line per dimension, marked `✓ cleared`, `→ finding` or `? unchecked` (named, never silently skipped). The sweep is the authoritative verdict on its domain. `/gate` must prove every `→ finding` addressed AND resolve every `? unchecked`: check it at the gate, or justify in the verdict why it stays unchecked. An unchecked line is a debt, never a waiver.

Optional domain swaps: pure UX → a **Designer**; infra/ops → an **SRE**; data modeling → a **Data modeler**. **New UI, pages, components or user-facing copy → the Authenticity reviewer joins** as an added seat; it never evicts an advocate or an auditor.

### One owner per concern

Each seated expert owns the scope its roster line names and gets the shared evidence pack. A cross-domain concern is flagged and routed to its owner, not re-analysed. The executor gathers common facts once; specialists read the pack plus only the source their concern needs, never rescanning the whole repository or recreating the same setup. The boss checks reports for support, coverage and contradictions, opening cited source only to settle a specific doubt; it does not redo each audit. One concern has one finding record, one owner and one disposition; other experts' observations attach to it.

Focused follow-ups keep the same experts and boss. Keep reports and their source/evidence identity across continuations; changed facts invalidate only affected conclusions, unchanged reports are reused. This design decision does not replace the later independent review of the code or its required tests.

## Step 3 — Build the evidence pack (before convening)

Advisors argue well only about facts. Before spawning anyone, collect the ground truth and distill a compact **evidence pack** (≤ ~40 lines), given verbatim to every advisor:

- **The actual code** the decision touches: read the real files/methods, never from memory; quote the load-bearing lines.
- **Stack and playbooks:** the stack line and the guides line from `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/stack.mjs --repo <repo> --guides` (versions from the repo, never from memory). The guides line names the exact [playbooks](playbooks/) of the stack found (`dotnet.md`, `react.md`, `nextjs.md`, `mysql.md`, `sqlserver.md`, `postgresql.md`) and the seats it calls for (Database only with a database or an ORM, Client state only with React or Next.js); every seat prompt names those paths, and an unproven stack gets no playbook. Each seated expert gets the lines tagged for its seat in them: [DB] → Database, [SEC] → Security, [PERF] → Performance, [STATE] → Client state, [TEST] → Test designer, [PRODUCT] → Product, [ALL] → everyone. The Skeptic and the boss get every tagged line. A line marked *(version)* is checked against the stack line before it is cited.
- **Hard constraints:** stack and versions, scale, existing repo patterns, deadlines stated in chat. When data is touched, scale means real NUMBERS (row counts of the touched tables, expected traffic/growth) for the Performance and DB seats. A number you cannot get is a known unknown; advisors never invent one.
- **Deploy reality:** instance count, deploy mechanism (containers, startup AutoMigrate, health checks), what keeps serving during a rollout, backup/restore posture. Unknown → a known unknown, never a guess.
- **Prior art:** decisions recorded in `specs/*.md` or memory. A recorded decision is reopened only by naming it and saying why.
- **Expert learning:** each seated expert's current linked guide, saved corrections included; the boss gets the same guidance, to tell an absent rule from an overlooked one.
- **Test machine:** only when the owner asked for the second PC in this task (`sanad.mjs remote --words`; a saved `git config sanad.remoteHost` alone does not count): its name, each `sanad.remoteAddress`, the repository path there and the database container, with the preflight's `READY` line, so a probe runs there at once.
- **Known unknowns:** what you could not verify. Hiding them produces confident nonsense.

An abstract question (no repo) gets a pack of constraints plus chat context. Skip the pack only for a pure-preference question with no facts, and say so.

## Step 4 — Convene (parallel, single round)

Spawn the K advisors **concurrently**: one native subagent call each (per engines.md), all in **one message**. Round 1 is blind: no advisor sees another's position.

**Start all workers of a stage at once.** In every stage whose workers do not depend on each other — the experts here, the reviewers, the note checkers, the proofs — launch them all at the same time, never one after another. Experts, reviewers and note checkers are not heavy on this PC, so they always start together. Proofs start together only inside the core limit: on one PC through the existing workers and this PC's heavy-job lock (one heavy job at a time), on the second PC as it allows. The task report (`sanad-timer.mjs task-report`) shows each stage's worker count, whether they ran together (every worker started before the first one finished) and its wall time, and names a stage that ran one after another with its reason; for proofs on one PC that reason is the heavy-job lock, which is expected.

<!-- 2026-12-15 (owner, 1.5.0 item 18) -->
**The final reviewer starts with the experts.** Launch the boss in the same message as the experts: it reads the code and the ticket (the evidence pack and the source it cites) at the same time as they do. Only its verdict waits for their reports; they are sent to it as they come (Step 6).

<!-- 2026-12-15 (owner, 1.5.0 item 19) -->
**A late seat does not hold the panel.** A seat with no report 15 minutes after the panel started is late: name it in one line, `LATE: <seat> — no report after 15 minutes; its report is added when it comes`, and the boss decides from the reports in hand. When the late report comes, it is added to the record and the boss reviews it (one `EXPERT REVIEW:` line), changing only the decision it affects. Time aims are never enforced on the work: the late seat is not stopped, the panel only stops waiting for it.

Give each advisor:

- the full question and the **evidence pack** verbatim;
- the **scope** as text, in one block: `SCOPE (the owner's own words for this task/PR): <words>`. The scope is the owner's own words: `<notes>/scope.md` when the builder saved his words for this PR there, else the ticket text (`ticket.md`). With it, the rule: A finding or idea outside this scope: write one line `OUTSIDE PR: <line>` — it goes to the end list through the tool; it is not a finding to fix now and not a question to the owner. <!-- 2026-12-15 (owner, 1.5.0 item 2) -->
- its own current linked guide and distinct scope (not the other experts' guides), and the playbook lines tagged for its seat (Step 3);
- a charge to **prove, not only argue**: quick read-only probes are expected. The Database expert runs `EXPLAIN` on the local database copy when one runs, the Security auditor writes the exact request that would break the rule, Client state and the Skeptic write the exact click or call sequence. A probe that cannot run is named under `CONFIDENCE`;
- its lens by name, framed as a **production-level expert** ("you are a staff+ engineer who has run this domain in production at scale"), told to **argue hard and independently, not hedge toward consensus**, from operational reality (real data volume, live traffic, the hot-table migration). Advice assumes live users and irreplaceable data: it must survive deploy day (near-zero downtime, a crash mid-rollout), the 3am incident (detect, mitigate, roll back) and 10× growth; never textbook generalities;
- the boundary **advise only — read anything, change nothing** (no file edits, no state-changing commands, no commits). What the panel recommends is done after the synthesis, by you, under the normal rules;
- a cap of **40 tool uses** (no time cap): the pack's files and their direct callers, not the whole repository; stop once the position is stable;
- the return template below: one line per point, no paragraphs. **Whole report ≤ 300 words** (the sweep field excepted); longer is off-template:
  - `POSITION:` 1–2 lines.
  - `RECOMMENDATIONS:` 2–3 concrete ones, each carrying an `evidence:` line naming the pack fact or file it rests on — or an explicit `assumption:` tag when it rests on none. Never an untagged claim.
  - `RISK:` the biggest failure mode they see.
  - `TRAPS:` options that look right but fail here (hidden cost, will not scale, breaks a rule of this codebase) — one line each with the reason, or `none`.
  - `DISSENT:` where they disagree with the naive/default answer.
  - `CONFIDENCE:` high / medium / low, with the one fact that would change their mind.
  - A choice only the user can make goes last, in a NOTES block, one line each: `NOTES:`, then `Question | <file:line or T<n>> | "<the line that leaves it open>" | <the ask>`, then `END NOTES`. The guards read only that block; with nothing to ask, leave it out.
  - **Seated auditors add their sweep field** (`DB SWEEP:` / `SEC SWEEP:`, Step 2): required for those two seats, never dropped for brevity.

Launch each advisor with its engine-mapped deep-risk or practical agent type, at its engines.md effort, read-only; the prompt names the seat and its role guide. Use the host's real runtime controls for a supported explicit model override. After the reports, resume the separate boss for Step 6 at every panel size.

Each linked guide defines its seat's **signature deliverable** (the Skeptic's ranked failure list, the Architect's one-way door, Performance's numbers, the DB optimizer's exact indexes, the Security auditor's written attack…). A report missing it, or giving vague generalities, is off-template.

**Failed or off-template advisor:** re-ask that seat once, quoting the missing requirement, and record the follow-up so the boss does not repeat it. Still broken → give the boss the available evidence and name the missing report; never fabricate it. Missing material expertise keeps the final verdict incomplete.

> For a large braintrust (`high` and above) with Workflow orchestration available, you MAY run it as a Workflow: fan out specialists once → collect reports → one boss review. The skill invocation is the opt-in. Parallel subagent calls are the simple default.

## Step 5 — Collect once

Collect each completed report with its evidence and pass the full reports to the boss. No all-to-all cross-review round, second chair or extra synthesis critic. Only the boss may ask the responsible expert for a targeted clarification on a material open issue.

## Step 6 — Boss reviews each expert and decides

**The user picks the design** only with `git config sanad.designChoice true` (Sanad [loop.md](../sanad/reference/loop.md) Step 2; the case: [loop-rare-cases.md](../sanad/reference/loop-rare-cases.md), "Two competing designs"). Then the boss does not pick alone: it returns both designs with its recommendation, and the executor shows them to the user in six lines before code.

Resume the existing separate Sanad routing **Boss** (engine-mapped, xhigh, verified in run metadata); when it cannot resume, follow boss-routing.md ("Reuse the boss and evidence"): one replacement, no new routing, never two bosses active. Standalone braintrust with no routing boss: spawn ONE separate boss, even when the main session already uses the boss model. Give it the original request verbatim, the same SCOPE block and outside rule the experts got (Step 4), the evidence pack, the seated-role list, every full report, the guidance each expert received and any follow-up answers. It started reading the code and the ticket with the experts (Step 4); its verdict comes once their reports are in, a late seat named and not waited for. The boss is read-only: it may inspect cited source to check claims, never edit, implement or publish.

The boss reviews each seated expert, auditors included:
- One `EXPERT REVIEW: <role> — accepted | correction needed | unresolved — <evidence and reason>` line per role. Check factual support, scope, missed failure cases, contradictions and the role's required deliverable. Name missing reports; agreement is not evidence.
- **Queue expert coaching:** for a supported gap, record the omission, evidence, why it matters and the future check in the existing decision/evidence record. A finding that affects this task is resolved now; coaching and lessons-file edits (in Sanad's data folder, never the plugin's files) wait until the PR is open and the handoff delivered ([expert-learning.md](reference/expert-learning.md)), with no follow-up just to improve guidance. The expert may challenge a wrong correction with evidence; boss feedback is not automatically fact.
- A material correction uses any existing follow-up answer first; else one focused follow-up to the responsible expert, never repeating an answered or exhausted one. The executor relays it to the same expert and back to the same boss. Update only the affected decision; no panel restart, no re-review of cleared reports; an unresolved issue stays visible as incomplete.
- Settle disagreements from the request and verified evidence. Keep every DB/security finding and unchecked item with its disposition; never silently drop an auditor's concern or widen the requested feature.
- Produce the recommendation below and `BOSS VERDICT: complete | incomplete`, naming any missing required expertise or unresolved material issue. A missing/failed boss or a material gap means incomplete; never fabricate its review or swap in an unlabelled main-agent synthesis. Sanad's fact-acceptance and publishing rules still apply.

The executor presents the boss's recommendation with attribution, records the decision and keeps pending coaching notes with the evidence. Pending coaching does not make the verdict incomplete; unresolved task findings do. The deferred coaching, its lessons-file edits (by the executor only) and its separate report follow expert-learning.md. Keep per-expert review details available, not dumped into chat.

The boss delivers **one** answer:

- **The recommendation**, decisive; never punted back to the user.
- **Why**, weaving in each advisor's best point **with attribution** ("Architect flagged the migration coupling…", "Skeptic's objection holds…").
- **The key tradeoff** and what you choose *against*.
- **Options scored** — every real option raised, one line each: `<option> — works <0-10> · risk low|medium|high · fits our code <0-10>`. "Works" = solves the stated problem; "fits" = matches how this codebase already does it. Scores rest on the reports' evidence, not taste.
- **Traps** — options that look good but are wrong here, one line each with the reason (from the `TRAPS:` lines and your own review). `none` is valid.
- **Production plan** (required): rollout order (e.g. expand-migrate → deploy → contract), rollback path, the signal that it broke in prod (log line / alert / metric), and the blast radius + data-loss risk if it dies mid-rollout. An unknown here is an open risk, never silence.
- **Open risks / what to verify next.**
- **Done means** — 3–8 checkable lines that define *finished* for THIS task, each verifiable by a named test, a request + expected status, or a rendered screen. Written from the user's side (what they see, in every locale served) and the operator's (the log line / metric proving it ran). Include the negative cases the change touches (anon→401, wrong role→403, not-owner→404) and its unhappy states (empty, error, slow). It is the build contract: `/sanad` Step 3.5's requirements auditor checks each line, `/gate` ticks each with evidence. Vague lines ("works correctly", "handles errors") are off-template.

Every panel size ends with the same boss decision; larger panels add no critique rounds. More deliberation needs an explicit user request or new evidence affecting the decision, with its scope stated.

**Weigh evidence over eloquence.** An `evidence:`-backed recommendation outranks a well-argued `assumption:`. If the winner rests on an assumption, say so and name what to verify before committing.

Never paste raw advisor transcripts; quote at most a line per advisor.

### What the user reads

The chat shows only this block, in CLAUDE.md's plain words and the developer's language: at most 6 short lines, everyday words, sentences ≤ 15 words, no jargon (a needed technical word gets a 2–4 word plain meaning). Expert reviews, production plan details and Done means stay in the decision record and spec, shown on request.

```
Decision: <what we will do, in one plain sentence>
Why: <the main reason, one line>
Options: <A> works 8 · risk low · fits 9 | <B> works 6 · risk high · fits 4
Trap: <the option that looks good but is wrong> — <why, one line>   (or: Trap: none)
Safe rollout: <how it goes live and how we undo it, one line>
Check next: <the one open risk to verify, or "nothing open">
```

End with a **decision record**, one paste-ready line in the Decisions format:

`- <decision> — chose X over Y because <core reason> (braintrust, <UTC date>)`

If a `specs/<feature>.md` exists for the work, append the line to its Decisions section and say you did.

## Rules

- **One selected engine.** All roles stay on the task's chosen Claude or Codex engine. Never silently mix providers or fall back after a quota error.
- **Diversity is the value.** No early convergence or repeated takes.
- **Attribute honestly.** Say plainly when advisors agreed; when they split, show the split and still pick a side.
- **Lead with the recommendation.** The braintrust makes the *answer* better, not the *reply* longer; depth lives in the record.
