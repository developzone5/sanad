# Boss chooses the implementation route

Roles below are logical; launch their counterpart for the task's engine ([engines.md](engines.md)).

Teaching, explanations, checking work without implementation, standalone review and documentation-only work stay direct, with no boss. Equivalent promotions and unchanged continuations reuse their completed decisions and evidence.

**Self-route Small and Medium work.** The executor routes it without the boss and shows one `▸ size: ...` line: `direct` for a text-only edit, `review` for a Small or Medium task. Call the boss when the size check says Big, or when scope, risk or approach is uncertain. In doubt → boss. Self-routing changes who decides, not the proof: the six rules of [loop.md](loop.md) apply on every route.

**Size from facts.** Before the size line, run `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/size-check.mjs --repo <repo> --files <planned files, comma-separated> --names <the places list names>` and put its size and stack line on the size line. It maps what the change touches to tiny, small, medium or big by fixed rules (access, schema or queries, money, files and URLs, concurrency, dependencies, the shared API, server and page code together, callers, change size). Money only shown on a page is Medium, with the seat "the server computes and checks this amount" (1.6.5 item L): sure page code, in a file that sends no payment and no amount. Money in server code, page code that sends one, and any file the check cannot tell stay Big. Before code, a big signal (access, money, concurrency, files or URLs, a schema change by content) found only in the body of a named function is a `LOOK` line, not the size (1.6.5 item 4; this widens the 2026-11-30 rule, which did so for page signals only). Medium signals (a query, the shared API, a server entry and the others), the attributes and signature above a body (`[Authorize]`, a route), file paths and names, dependencies and the callers rule still size the plan, so a planned query keeps its Database expert before code. The size record keeps each `LOOK` line with its file path. A big `LOOK` line goes to the second look as a question, adds the risk files seat to a Small or Medium task's first review (the ready check owes it too), and keeps the review: `sanad.quickUpTo` never takes the quick lane for it. A size record that does not hold them (saved before 1.6.5) counts as if it had one. Size up freely; never down, except on the user's verbatim words, and once by the size check itself: after the code is committed, before the first review is pinned, the finished change is measured again, and a lower answer is used, never below the change's own risk, with one line that says so (1.6.3 item 3, loop-rare-cases.md, Size again; it wins over "never down" there only). Then: tiny → `direct`; small → `review` as Small; medium → `review` as Medium, with the seats the script names; big → the boss routes. `pre-review` runs it again on the real change: `SIZE GREW` (exit 1) adds what the larger size needs before review, and its callers list goes into every review brief.

**The places list comes with the size.** The size line carries its count: `▸ size: small — <reason> · places: 6`. More than 10 places is never Small: size it Medium, or call the boss when the approach is unclear.

## The boss assessment (uncertain or sensitive work)

Gather a compact factual packet once: original request, affected source and callers, intended behavior, known DB/security/shared-state boundaries, material uncertainty and existing evidence. No full-repository scan, test run or panel only to classify. Reuse the packet later.

While the boss reads, start the test-machine preflight, the ticket lines file and the places list (loop.md Step 1); they never wait for the route.

Launch one separate read-only boss (role table in [engines.md](engines.md)), verify its model and effort in run metadata, and keep its agent/session ID. The parent keeps its own effort; do not change global effort. The boss may read targeted source or ask for one missing fact that changes routing. It does not implement, audit or spawn specialists here. A named material unknown is a reason for the braintrust route, not an endless search. Missing requested behavior still needs the user's answer.

Return at most four short lines:

`ROUTE: direct | review | braintrust — reason and supporting source`
`CHECKS: required proof and reviewer risk: routine | sensitive (or not applicable)`
`PANEL: none | risk dial + required expert roles`
`OPEN: none | named uncertainty`

## Route rules

- **direct:** a bounded cosmetic or mechanical edit with no application behavior, access, data or shared-contract change. Implement it, or give the named files and exact change to the engine's mechanical worker and read its whole diff as your own; self-review the diff; run the relevant visual/static checks. No panel. User-owned browser acceptance still applies. Before publishing any code or configuration: one completed independent review (Sanad Step 3.5) and source-bound verification through the evidence helper, then the gate and approval. Only documentation-only diffs may omit code review; cosmetic or mechanical wording cannot waive it. Mark truly irrelevant checks not applicable.
- **review:** a Small or Medium task: an understood, reversible behavior fix or addition, with a proven local cause and approach and no big signal. The loop runs in full with the review its size gives (loop.md); completed checks are reused. No specialist panel, except one Database optimizer seat before coding when a query's shape changes (loop.md Step 2).
- **braintrust:** complex or substantial scope, unresolved design/cause uncertainty, or material auth/tenant/session, DB migration/transaction/locking/concurrency, money, file/URL trust-boundary, dependency, infrastructure, shared-contract or data-loss risk. Convene the panel under braintrust's seat rules; two Architects always sit, blind to each other, one reuse-first from the `J<n>` lines and one goal-first, and the boss picks between their designs. Then implement, review and gate. Sensitive or unresolved cross-component work gets the Step 3.5 review at `sensitive` risk; design complexity alone may stay `routine`. An extra boss-model review needs a named gap (Sanad Step 3.5). A query-shape change alone (a new, split or merged query, a changed aggregate) takes the `review` route with the one Database seat.

Route from impact and uncertainty, not diff length or the words bug, frontend or simple. A one-line authorization change requires braintrust. An explicit request for braintrust always convenes it. Approval for dependencies, destructive operations and publishing holds on every route. An unavailable boss is an incomplete routing step: report it, do independent read-only work where useful, and never fabricate a decision or silently use another model.

## Reuse the boss and evidence

Save the route, reason, checks, source identity and boss ID in the task record. The boss does not approve each edit, test or continuation. On the braintrust route, launch the specialists once, then resume this same boss with their reports and its first assessment for the final design verdict; that review is required, and the first route is no substitute. If resumption is unavailable, give the saved assessment to one replacement and say so, without repeating completed work.

If later evidence shows a sensitive boundary or breaks scope/approach, pause dependent edits and ask the same boss to reassess that fact; keep unaffected work. No repeated routing for unchanged requests. Implementation review stays independent of the design boss. Skill improvements from boss feedback: after the PR opens, under braintrust/reference/expert-learning.md.

Examples: spacing/color → direct; proven local click-handler bug, no trust boundary → review; tenant check or database migration → braintrust; new multi-step flow with unsettled design → braintrust; explain a component → direct answer, no boss; unchanged continuation → its saved route and boss.
