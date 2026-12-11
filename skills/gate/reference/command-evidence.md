# Commands, regressions and smoke evidence

Run setup, the check and cleanup as separate commands. For red-before-green, use
`scripts/red-proof.mjs` (it swaps in the old fix files, runs the test once and
restores them byte for byte; its own exit is 0 for RED, so no failed check is
left), then run the test itself after the fix. Its `--break` form proves a test of
code that already works by changing one exact text for the run.
Never repeat a stash/pop bundle to satisfy a hook. An unclear old bundle stays
unverified until its real failed steps are understood; a green unrelated test
cannot clear it. ESLint warnings with native exit 0 are warnings, not command
errors; enforce a zero-warning policy separately.

For publishing evidence, use `scripts/evidence.mjs`. It starts one native
executable with an argv array (`shell:false`), saves stdout/stderr before any
summary, and returns the native failure exit. It records command, cwd, timing,
exit/signal and log paths, and the Git content tree before and after the run.
Publishing needs both trees to match the outgoing commit in the same repository;
a caller-supplied `source` label cannot prove that. Keep check specs and output
outside the repository so they do not change the checked tree.

Write an external JSON spec with `executable`, `args`, absolute `cwd` and
`outputRoot`, optionally `timeoutMs`, `maxBytes`, and `secrets` to mask. Use a
native executable; Windows `.cmd` scripts need their native runner. On Windows,
use the verified `node.exe` path as `executable`, with the installed
`node_modules/npm/bin/npm-cli.js` followed by `run`, `build` (or the real check)
in `args`; for TypeScript use `node_modules/typescript/bin/tsc` followed by
`--noEmit`, `--project`, and the real app config. Resolve these paths locally.
Recognized package entrypoints (such as these) count; arbitrary Node scripts are not checks.
No credentials in the spec or the arguments. Known secret environment values and
common credential fields are masked. Logs have an 8 MB default per-stream limit;
going over it fails the check instead of certifying cut evidence. Summarize the
saved logs only after collecting completion.

```powershell
node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/evidence.mjs --spec "<absolute path to>/gate-check.json"
```

The Stop/push scanner accepts this helper's standalone completion receipt for
build/test commands. The publishing guard also needs matching source identity in
that collected receipt; direct terminal checks alone cannot allow a push or draft
PR. Red and green specs can be different files: matching uses the run's cwd and
argv. A missing receipt, nonzero native exit, pending result, another test or
another directory never gives a pass.

For HTTP smoke scripts, import `assertHttp` and `withCleanup` from the same module.
`assertHttp` needs `url` and `expectedStatus`. Pass `options` for the real verb,
content type and body, `expectedCode`/`codePath` for the API error code, and an
`assertState` callback that asserts the persisted state, read back on its own.
It rejects transport failures, redirects, wrong statuses/codes, invalid JSON and
oversize bodies. A denial test can expect 404; HTTP 000 or 415 is not the same.
The callback must assert the real result; a no-op callback is not evidence.

Provider checks run as standalone commands whose failures reach the tool. For a
successful HTTP probe put `--fail-with-body` (or `--fail`) first after `curl`;
plain curl can exit zero on HTTP 500 and earns no provider credit. For an
expected 401/403/404, run a standalone `node ...smoke.mjs` (or another supported
smoke-script runner) using `assertHttp`, and pass on its failure exit. Do not pipe
the command into a display tool or add a successful cleanup command after it.
Collect background completion before the gate verdict. A failed provider check
stays open until the same check succeeds; an unrelated health check cannot clear
it. Quote the running build/migration identity with the business result: a
localhost response alone does not show which version served it.
Curl config files, multiple transfers and options that turn failure checking off
get no direct credit: use an asserted smoke script. Direct curl credit covers one
explicit local HTTP(S) URL without URL globbing and common separately spelled
options; other forms use an asserted smoke script. PowerShell probes must not
hide HTTP errors: `-ErrorAction Stop` is supported, `-SkipHttpErrorCheck`
(switch-value forms too) is not.

### Recover a check that cannot be retried

The guard keeps failed command identities and uncollected launches on purpose; a
typo fixed into a different command does not erase the first failure. First
collect or cancel the owned process and confirm it exited. Never rerun
destructive setup just to clear a marker. If the first command cannot rightly
succeed (a typo, an obsolete target), retire it in the same session with one
plain line at line start, in a text-only message:

`CHECK RETIRED: {"failed":"<exact failed command>","replacement":"<exact replacement command>","reason":"<why it cannot pass>"}`

Then run the replacement. The guards clear that failure only when the named
replacement passes after the line; a running check, a malformed line or a
replacement that never passes retires nothing. Retire only a failure you
understand; a real failure is fixed, never retired. Remove credentials from both
commands.
Reuse of a completed review for unchanged committed content: [promotion.md](../../ship/reference/promotion.md);
session recovery alone needs no new paid review. Never copy a receipt as new
evidence or quietly drop an unresolved failure.

Wrap owned fixture cleanup in `withCleanup(action, cleanup)`. A failed probe and a
failed cleanup both stay failures, also when both fail. Never end a script with an
unconditional successful cleanup/print that hides the probe's failure.

For side-effect regressions, use recording fakes, mock call checks or persisted
readback. Cite the trigger, assertion and how it was observed. A no-op
cache/search mock proves neither a call nor its absence.
