# Evidence that catches bugs after a green build

For a behavior change. More reviewers do not replace a missing check.

## Define the outcome before implementing

Write 3–8 `Done means` items from the user's request. Each names a concrete
input or state, the expected visible result, and how it is checked. Include the
sibling operations, roles, locales and boundaries the change really affects.
The independent reviewer builds attack scenarios from the request and the code
before it reads the author's test list.

## Choose proof for the failure mechanism

- **Query, schema, collation, uniqueness, locking or migration:** use the real
  database provider. InMemory/SQLite tests help but cannot prove MySQL SQL or DDL.
  After a schema change, search raw SQL siblings and run the affected queries.
  Test delete→recreate for soft-deleted unique keys, and partial-apply→retry for
  startup migrations when they apply.
- **API/DTO/state change:** send the real request and read the result back. Cover
  the affected create/edit/delete/bulk/substitute paths, omitted optional
  parameters and owned-resource denial. A test sees the business result, not just
  a 200. Use duplicate/concurrent requests where relevant.
- **List, aggregate, overlay or export:** test more rows than the page-size clamp,
  plus an empty result. Compare the shown or returned count with its true source. Record the
  data size; small fixtures prove nothing beyond their range.
- **Metric, ranking or threshold:** write `one unit = …` before and after the
  change. Test one actor doing the action N times beside N actors doing it once;
  the result must follow the stated unit. Compare seed/demo data with what
  production now writes: a number proven on seed rows can count something else on
  real ones. The on-screen label names the unit.
- **Entry points:** list every control and path that triggers the behavior —
  button, link/anchor, card or row click, keyboard, tour/demo, other API or job
  callers. Each gets a test, a user-checklist step or an out-of-scope reason;
  proof through one control does not cover a sibling control.
- **Opt-in real-provider tests:** when a changed path is proven only by an
  environment-gated test that CI skips, run it after the last edit with the
  variable set and quote its result (a skip is not a pass). Say in the PR body
  that CI does not run it.
- **UI:** the user renders the changed control and completes the given flow.
  Include affected roles and EN/AR/RTL or empty/error/loading cases when relevant.
  Record their result; a typecheck or API response is separate evidence.
- **Logging/deployment:** expected failures must not become incident noise.
  After deployment, smoke the change and look for new errors. Record the
  commit/image tested; local success does not verify a deployed build.

Run only the scenarios that apply, with a reason for each category that does not.
Label manual evidence from the user as human-provided. If a needed environment or
tool is missing, record the unverified criterion and report FAIL; never invent a
request, screenshot, SQL result or passing review.

## User-owned browser acceptance

The user does browser acceptance. Prepare the verified local URL, test
account/role and a short action → expected-result checklist. Reuse known local
setup. Keep credentials out of committed evidence and reviewer requests. Record
the user's real reply, tested branch/diff, role, locale and flow; label it
human-provided. An existing bug report can give the before-state, labelled
user-reported; ask for post-fix confirmation without inventing a red run.
Pending acceptance does not block static review or other checks, but it prevents
a full GATE: PASS. A failed case goes back to fixing. Recheck only the cases a
later UI or environment change affects.

**Test cases format.** Write the checklist as test cases only, never a restatement of the ticket. Per ticket: a heading with the ticket
key and its PR(s); the page or route and the design frame to compare; then
numbered cases, one line each: `<account/role>: <action> → <expected result>`,
with on-screen labels in the UI's language. Every requirement line of the ticket
gets at least one case. With no ticket, the user's request lines and the task's
`Done means` take its place, under a heading with a short task name. Add the edge
cases that apply: the wrong role and another user's or tenant's item, an empty
list, boundary values (min/max, exactly at a deadline), late and closed states,
offline or a failed request, and both locales plus phone width when the UI
changed. The same file is what the user pastes into the tracker and tests from;
record their result per case number.

Do not create or run browser automation just for this acceptance unless asked.
One exception: Sanad's own browser check (`gate/scripts/browser-check.mjs`) runs
before the user's check whenever the change touches a page: each page, once per
role and language the ticket names, in the installed Edge or Chrome. Its table
and screenshot paths go in the final report; a failed row is fixed or written as a
note with its reason, never left out. With no accounts record for the project it
is reported `not done` in one line and no app is started. It adds nothing to the
project and does not replace the user's own check.

For a browser-only navigation/layout/wiring fix, this manual before/after
evidence can satisfy UI reproduction and acceptance without a new executable
browser test; say that no automated browser regression was added. Existing applicable
tests stay. Changed non-UI logic, API/auth/tenant boundaries, data writes and provider
behavior keep their required automated/runtime proof; manual UI acceptance
exempts neither them nor defects in retained code.

## Review and ship the code that was checked

The existing bug hunter and requirements auditor own these checks; add a
specialist only for an uncovered domain, and keep their contexts independent.
Every blocking finding is reproduced, fixed and checked again. A reported bug
gets a regression test that fails before the fix and passes after, except
browser-only acceptance under the rule above. Smoke assertions and native logs:
[command-evidence.md](command-evidence.md). Keep setup/restore apart from the
identical red and green test command; never repeat state-changing setup to clear
an old hook marker.

For each applicable automated escaped-bug CLASS/CATCH (browser-only cases under
the rule above), record the regression's file/name, triggering state and visible
assertion, plus the real failing and passing commands and results. Keep the test
with the fix. Prose in a memory file, a test name without its assertion, or a
passing total is no regression guard. Read the fake/mock: proving no cache/search
side effect needs a recording fake or explicit mock check; a no-op dependency
cannot prove it. Missing required proof stays open; for unrelated classes, explain
why they do not apply instead of adding unrelated tests.

Shared model/concurrency changes, every writer of the entity, failed-write side
effects and new API error codes in EN and AR: [execution.md](../../sanad/reference/execution.md),
"Review once, follow up on the fix". Relational behavior needs the real-provider
proof above. Review scope on follow-ups: Sanad Step 3.5 and execution.md. Every follow-up
verifies changed paths, affected consumers and interactions. Incomplete prior
evidence never certifies omitted scope.
CI on the PR head and when a PR may be marked ready: `/ship` step 5. Green checks
prove the tested criteria, not the absence of all bugs.
