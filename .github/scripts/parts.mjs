#!/usr/bin/env node
// parts.mjs — CI: the parts of the test run, each a job of its own that runs at the same time as the others.
// 2026-12-11 (owner): "Split it into jobs that run at the same time … the gate suite cut into several parts of about equal
// time … Every test still runs, each exactly once. Add a check that fails the run when a test file is in no part or in two
// parts." One job ran both suites one after the other: 50 min 49 s (PR #105, run 48630319786: hooks 7 min, gate 43 min).
//
// A part names a tests folder and its files. A part with no file list runs its whole folder. A new test file goes into one part
// by hand: the check fails until it does. The gate parts were balanced by the time of each file in run 48630319786 (about 1000 s
// of test time each); the walks take 12 of those minutes alone, so they are a part of their own.
// 2026-12-23 (owner, 1.6.5): "No Windows part may be over about 9 minutes." The last run on Windows took up to 13.7 of its 15
// minutes, and 1.6.5 adds 120 test files. Balanced again by each file's time in that run (50745405193), the new files by our own
// runs: the hook suite in two parts, four new gate parts, the .NET build alone, and the walks in three.
//
//   node parts.mjs check [<repo>]    exit 0: every test file is in exactly one part · 1: it is not (each problem named)
//   node parts.mjs matrix [<repo>]   the check, then the GitHub matrix lines: matrix={"part":[…]} (Windows and Linux,
//                                    one job a part) and macos={"group":["a+b",…]} (macOS, the parts in MACOS_GROUPS)
//
// 2026-12-11 (owner, any machine): macOS jobs wait in GitHub's queue for a free Mac. Run 3 (48829389367) got 1 to 3 at
// once, and a job that waited 15 minutes was cancelled. So macOS runs MACOS_JOBS jobs in all: each runs its group's
// parts one after the other, and the first group's job also validates (tests.yml). Every part is in exactly one group
// (macosProblems), so every test still runs once on macOS. The groups balance the macOS times of runs 2 and 3.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GATE = 'skills/gate/tests', HOOKS = 'hooks/tests';
export const PARTS = [
  // The part named `hooks` gets TypeScript in tests.yml, for native-runners.test.mjs.
  { name: 'hooks', folder: HOOKS, files: [
    'ask-decision.test.mjs', 'guard-gaps.test.mjs', 'heartbeat.test.mjs', 'last2-notes-hooks.test.mjs',
    'machine-check.test.mjs', 'native-runners.test.mjs', 'note-block-review.test.mjs', 'note-block.test.mjs',
    'one-home.test.mjs', 'plugin.test.mjs', 'pr1-attribution-setting.test.mjs', 'pr1-codex-scan-stop.test.mjs',
    'pr1-codex-switch-lock.test.mjs', 'pr1-draft-pr-evidence.test.mjs', 'pr1-edit-tool-only.test.mjs',
    'pr1-meant-to-fail.test.mjs', 'pr1-r2-record-guard.test.mjs', 'pr1-sanad-off-guards.test.mjs',
    'pr1-sanad-off.test.mjs', 'pr1-session-start-lines.test.mjs', 'pr2-review-ask.test.mjs',
    'pr3-bot-session.test.mjs', 'pr3-codex-bot-session.test.mjs', 'pr3-welcome-codex-optional.test.mjs',
    'process.test.mjs', 'proof-refused.test.mjs', 'publishing.test.mjs', 'r163-ready-means-ready.test.mjs',
    'r165-compact-rails.test.mjs', 'r165-fix-hidden-help.test.mjs', 'r165-fix-scanner.test.mjs',
    'r165-read2-sync-exit.test.mjs', 'r165-read3-hook-timer.test.mjs', 'r165-read3-long-command.test.mjs',
    'r165-read3-scanner.test.mjs', 'r165-read3-state-folder.test.mjs', 'r165-readonly-commit-word.test.mjs',
    'r168-guard-says-all.test.mjs',
    'remote-preflight.test.mjs', 'remote-web.test.mjs', 'replay.test.mjs', 'review-entries-same-launch.test.mjs',
    'review-notes-closure.test.mjs', 'review-notes-refutation-lines.test.mjs', 'review-notes.test.mjs',
    'review-reuse-repair.test.mjs', 'review-score-seats.test.mjs', 'review-store-lock-start-together.test.mjs',
    'sanad-off.test.mjs', 'session-start-behind.test.mjs', 'setup.test.mjs', 'shell-edit-real-commands.test.mjs',
    'stop-gate-bot-quiet.test.mjs', 'stop-gate-environment.test.mjs', 'stop-gate-promise.test.mjs',
    'stop-gate-quiet.test.mjs', 'stop-gate-switch-other-folder.test.mjs', 'stop-gate-wait-jobs.test.mjs',
    'task-folder.test.mjs', 'time-limit-list.test.mjs', 'timer-first-request.test.mjs', 'timer-orca-session.test.mjs',
    'v15-fix-ci-clock.test.mjs', 'v15-fix-commit-identity.test.mjs', 'v15-fix-push-cd-case.test.mjs',
    'v15-fix-refusal-run-text.test.mjs', 'v15-python-push-record.test.mjs', 'v15-retired-once.test.mjs',
    'v15-run-not-started.test.mjs', 'v16-second-pc-bot-routes.test.mjs', 'v16-second-pc-bot.test.mjs',
    'v162-edit-elsewhere.test.mjs', 'v162-filtered-receipt.test.mjs', 'v162-push-destination.test.mjs',
    'welcome.test.mjs', 'workflow.test.js',
  ] },
  { name: 'hooks-2', folder: HOOKS, files: [
    'check-lock-guard.test.mjs', 'code-paths.test.mjs', 'engines.test.mjs', 'grade-first-text.test.mjs',
    'guard-nested.test.mjs', 'last2-commit-guard-vars.test.mjs', 'last4-script-fix.test.mjs', 'none-notes.test.mjs',
    'note-cap.test.mjs', 'notes-go-on-hygiene.test.mjs', 'pr1-codex-policy.test.mjs', 'pr1-codex-setup-sync.test.mjs',
    'pr1-lock-guard-off.test.mjs', 'pr1-quiet-stop.test.mjs', 'pr1-r3-notes-record.test.mjs',
    'pr1-second-pc-scripts.test.mjs', 'pr1-stale-tasks.test.mjs', 'pr2-ask-stop.test.mjs',
    'pr2-codex-retired-notice.test.mjs', 'pr2-codex-sg-ask.test.mjs', 'pr2-r2-stop-questions.test.mjs',
    'pr2-retired-settings.test.mjs', 'pr2-review-state.test.mjs', 'pr3-language.test.mjs',
    'push-guard-promise.test.mjs', 'push-lock.test.mjs', 'r164-copy-base.test.mjs', 'r165-command-gaps.test.mjs',
    'r165-config-secrets.test.mjs', 'r165-fix-job-report.test.mjs', 'r165-proof-counts-fixed.test.mjs',
    'r165-read2-case-pointer.test.mjs', 'r165-read2-comments-inside.test.mjs', 'r165-read2-commit-folder.test.mjs',
    'r165-read2-config-speed.test.mjs', 'r165-read2-guard-commands.test.mjs', 'r165-read2-job-report.test.mjs',
    'r165-read2-registry-login.test.mjs', 'r165-read2-scanner.test.mjs', 'r165-read2-sent-record.test.mjs',
    'r165-read3-guard-reading.test.mjs', 'r165-read3-job-report.test.mjs', 'r165-read3-web-log.test.mjs',
    'r165-read4-guards.test.mjs', 'r165-read4-scan.test.mjs', 'r4-guards-looser.test.mjs',
    'remote-busy-start.test.mjs', 'remote-busy.test.mjs', 'remote-sync.test.mjs', 'review-notes-questions.test.mjs',
    'review-notes-refutation-binding.test.mjs', 'review-notes-refutation-stale.test.mjs',
    'review-reuse-equivalence.test.mjs', 'review-reuse-record.test.mjs', 'review-store-lock.test.mjs',
    'scan-incremental.test.mjs', 'session-start-notices.test.mjs', 'session-start-switches.test.mjs',
    'shell-command.test.mjs', 'skills.test.js', 'stop-gate-git-judge.test.mjs', 'stop-gate-lines-alone.test.mjs',
    'stop-gate-no-task-code.test.mjs', 'stop-gate-once.test.mjs', 'stop-gate-red-proof.test.mjs',
    'stop-gate-remote-tip.test.mjs', 'tool-answers.test.mjs', 'transcript-scan-ids.test.mjs',
    'v15-fix-push-record-main.test.mjs', 'v15-fix-stop-git-moves.test.mjs', 'v15-guard-messages.test.mjs',
    'v15-r4-snapshot-boundary.test.mjs', 'v15-snapshot-identity.test.mjs', 'verification-target.test.mjs',
  ] },
  { name: 'gate-1', folder: GATE, files: [
    'breaks-put-from.test.mjs', 'browser-check.test.mjs', 'gate-round-runs.test.mjs', 'light-d-worker.test.mjs',
    'note-check-red.test.mjs', 'notes.test.mjs', 'places-data.test.mjs', 'places-type.test.mjs',
    'pre-review-lock-start.test.mjs', 'proof-select.test.mjs', 'red-proof-check-plan.test.mjs',
    'red-proof-named-tests.test.mjs', 'red-proof-one-run.test.mjs', 'red-proof-stuck-db.test.mjs', 'red-proof-v1.test.mjs',
    'review-brief-code.test.mjs', 'right-first-time.test.mjs', 'stack.test.mjs', 'test-machine-lock.test.mjs',
    'pr2-proof-machine-lock.test.mjs', 'pr2-proof-heavy-jobs.test.mjs', 'pr2-proof-helper-tests.test.mjs',
    'pr2-review-lock.test.mjs', 'pr3-browser-accounts.test.mjs', 'pr3-browser-handoff.test.mjs',
    'pr3-browser-install.test.mjs', 'pr3-codex-browser-check.test.mjs', 'pr2-codex-lock-round-timer.test.mjs',
    'pr2-r3-ci-coverage.test.mjs', 'pr2-r4-ci-receipts.test.mjs',
    'pr2-r6-ci-answer.test.mjs', 'pr2-r7-ci-answer-fixes.test.mjs',
    'v15-before-now-walk.test.mjs', 'v15-before-now.test.mjs', 'v15-early-review.test.mjs', 'v15-handover.test.mjs',
    'v15-identity-check.test.mjs', 'v15-node-tap-windows-path.test.mjs',
    'v15-fix-proof-hold-minutes.test.mjs', 'v15-fix-proof-in-copy.test.mjs', 'v15-fix-proof-round.test.mjs', 'v15-fix-proof-scope-lang.test.mjs',
    'v15-fix-proof-stop-redproof.test.mjs', 'v15-fix-proof-workers-redproof.test.mjs', 'v15-fix-red-green-reading.test.mjs',
    'r163-open-points.test.mjs', 'r164-pc2-default.test.mjs', 'r164-second-read.test.mjs', 'r164-short-ticket.test.mjs',  ] },
  { name: 'gate-2', folder: GATE, files: [
    'evidence-line-guards-round3.test.mjs', 'evidence-remote.test.mjs', 'last2-plan-places.test.mjs',
    'last2-pr-findings.test.mjs', 'last2-start-round.test.mjs', 'note-cap-tools.test.mjs', 'note-check-siblings.test.mjs',
    'orca-launch-effort.test.mjs', 'owner-questions.test.mjs', 'pre-review-stream.test.mjs',
    'pr-link.test.mjs', 'proof-record-same-command.test.mjs', 'red-proof-ambiguous.test.mjs',
    'remote-no-timeout.test.mjs', 'review-brief-recheck.test.mjs', 'round-plan.test.mjs', 'run-steps.test.mjs', 'sanad-old-entries.test.mjs',
    'sanad-size.test.mjs', 'pr2-steps-together.test.mjs', 'pr2-steps-plan.test.mjs', 'pr2-steps-rounds.test.mjs',
    'pr3-browser-login.test.mjs', 'pr3-end-explain.test.mjs', 'pr3-engine-no-codex.test.mjs',
    'pr2-r2-go-words.test.mjs', 'pr2-r2-learnings.test.mjs',
    'v15-notes-findings.test.mjs', 'v15-old-failure.test.mjs', 'v15-one-pc-limits.test.mjs', 'v15-one-push-commit.test.mjs', 'v15-one-push-question.test.mjs',
    'v15-plan-and-pages.test.mjs',
    'v15-fix-asked-after-ready.test.mjs', 'v15-fix-note-identity.test.mjs', 'v15-fix-notes-split-pins.test.mjs', 'v15-fix-old-failure-credit.test.mjs',
    'v15-fix-one-commit.test.mjs', 'v15-fix-owed-import.test.mjs', 'v15-fix-owner-yes.test.mjs', 'v15-fix-suite-record.test.mjs',
    'v15-fix-yes-reset.test.mjs', 'pr3-r6-evidence-path.test.mjs',
    'r168-plan-faults-together.test.mjs', 'r168-second-pc-copy.test.mjs',
  ] },
  { name: 'gate-3', folder: GATE, files: [
    'browser-start.test.mjs', 'check-test-asserts.test.mjs', 'check-ticket-lines.test.mjs', 'guard-score.test.mjs',
    'last2-places-wide.test.mjs', 'last2-receipt-pipe.test.mjs', 'note-check-red-names.test.mjs',
    'notes-end-list-once.test.mjs', 'notes-owner-words.test.mjs', 'places.test.mjs', 'pr3-recheck-fixes.test.mjs',
    'pre-review-full-record.test.mjs', 'project.test.mjs', 'proof-attack-fixes.test.mjs', 'red-proof-added-file.test.mjs',
    'red-proof-scripts.test.mjs', 'red-proof-z3.test.mjs', 'size-check-callers.test.mjs',
    'speed-part3-places.test.mjs', 'pr1-second-pc.test.mjs', 'pr1-red-proof-node-test.test.mjs',
    'pr2-notes-ci-every-size.test.mjs', 'pr2-notes-round-count.test.mjs', 'pr2-notes-short-reply.test.mjs',
    'pr3-first-task.test.mjs', 'pr3-models.test.mjs', 'pr3-orca-fallback.test.mjs', 'pr3-codex-models.test.mjs',
    'pr3-newest-model.test.mjs', 'pr1-codex-second-pc.test.mjs',
    'pr1-r4-bot-remote.test.mjs',
    'pr2-r2-win-command.test.mjs', 'pr2-r3-win-wrappers.test.mjs', 'pr2-r3-proof-launch.test.mjs', 'pr2-r4-win-launch.test.mjs',
    'pr2-r6-win-literal.test.mjs',
    'v15-project-facts-walk.test.mjs', 'v15-project-facts.test.mjs', 'v15-recheck-diff.test.mjs',
    'v15-red-proof-python.test.mjs', 'v15-remote-services.test.mjs',
    'v15-fix-remote-hold.test.mjs', 'v15-fix-remote-services-answer.test.mjs', 'v15-fix-contain-dotdot.test.mjs',
    'v15-fix-py-tests-reader.test.mjs', 'v15-fix-rerun-guess.test.mjs', 'v15-fix-record-read.test.mjs',
    'v15-fix-fred-red-proof.test.mjs', 'v15-fix-rerun-record.test.mjs',
    'v16-r4-services.test.mjs',
    'r164-side-by-side.test.mjs', 'r164-small-outputs.test.mjs',
  ] },
  { name: 'gate-4', folder: GATE, files: [
    'check-commits.test.mjs', 'design-before-code.test.mjs', 'evidence-remote-dirty.test.mjs', 'git-bash.test.mjs',
    'is-main.test.mjs', 'kept-results.test.mjs', 'last2-caller-places.test.mjs', 'last2-timer-stages.test.mjs',
    'note-check.test.mjs', 'notes-refusals.test.mjs', 'places-moved-lines.test.mjs', 'proof-record-old-entries.test.mjs',
    'red-proof-run-record.test.mjs', 'red-proof-warm-join.test.mjs', 'review-brief.test.mjs', 'sanad-timer.test.mjs',
    'small-faults.test.mjs', 'worktree-clean.test.mjs', 'pr1-ticket-from-task.test.mjs',
    'pr1-integration-branch.test.mjs', 'pr2-notes-task-report.test.mjs', 'pr2-notes-backlog.test.mjs', 'pr2-sanad-fast.test.mjs',
    'pr3-proof-sums.test.mjs', 'pr3-ready-records.test.mjs', 'pr3-ready-second.test.mjs',
    'pr2-codex-suite-ci.test.mjs', 'pr2-codex-tickets-store.test.mjs', 'pr2-codex-notes.test.mjs', 'pr1-codex-integration.test.mjs',
    'pr1-codex-prereview.test.mjs',
    'pr3-r2-browser.test.mjs', 'pr3-r2-records.test.mjs', 'pr3-r5-browser.test.mjs', 'pr3-r6-browser-marker.test.mjs',
    'v15-plan-stop.test.mjs', 'v15-promises.test.mjs', 'v15-rerun-scope.test.mjs', 'v15-rests-on.test.mjs', 'v15-review-scope.test.mjs', 'v15-run-steps-bookkeeping.test.mjs', 'v15-series.test.mjs',
    'v15-shell-paths.test.mjs',
    'v15-fix-breaker-bind.test.mjs', 'v15-fix-plan-stop-gate.test.mjs', 'v15-fix-series-close.test.mjs', 'v15-fix-ship-steps-pin.test.mjs',
    'v15-fix-report-figures.test.mjs', 'v15-fix-recheck-callers.test.mjs',
    'r4-worker-own-log.test.mjs', 'v16-fix-review-level-r4.test.mjs', 'v16-fix-verdict-r4.test.mjs', 'r4-merge-close-twice.test.mjs',
    'r163-ticket-cover.test.mjs', 'r164-known-failures.test.mjs',
  ] },
  { name: 'gate-5', folder: GATE, files: [
    'change-set.test.mjs', 'check-pr-body.test.mjs', 'evidence-line-guards.test.mjs', 'evidence.test.mjs',
    'honest-runs.test.mjs', 'last2-notes.test.mjs', 'last2-suite-ci.test.mjs', 'notes-dir.test.mjs', 'one-job.test.mjs',
    'pr-release-questions.test.mjs', 'pre-review-cache.test.mjs', 'project-checks-other-pc.test.mjs',
    'proof-record-breaks.test.mjs','red-proof-nothing.test.mjs',
    'review-score.test.mjs', 'scope-rules.test.mjs', 'wait-job.test.mjs',
    'pr1-lock-heartbeat.test.mjs', 'pr1-pr108-open-items.test.mjs', 'pr2-learn-store.test.mjs', 'pr2-questions-mid-task.test.mjs',
    'pr2-review-gate.test.mjs', 'pr3-second-reviewer.test.mjs', 'pr3-stack-guides.test.mjs',
    'pr3-r2-models.test.mjs', 'pr3-r2-f21.test.mjs', 'pr3-r3-models-evidence.test.mjs', 'pr3-r4-evidence-launch.test.mjs',
    'pr3-r5-evidence-places.test.mjs',
    'v15-split-task.test.mjs', 'v15-stage-workers.test.mjs', 'v15-stale-run.test.mjs', 'v15-task-report.test.mjs',
    'v15-team-burden-pages.test.mjs',
    'v15-fix-split-pins.test.mjs', 'v15-fix-split-pr-records.test.mjs', 'v15-fix-split-reader.test.mjs', 'v15-fix-split-strict.test.mjs',
    'v15-fix-stale-signal.test.mjs', 'v15-fix-process-stop.test.mjs', 'v15-fix-handover-done.test.mjs',
    'v15-fix-run-placement.test.mjs', 'v15-fix-round-old-failures.test.mjs', 'v15-fix-proof-placement.test.mjs',
    'r4-red-proof-fixes.test.mjs', 'r4-runs.test.mjs', 'r4-try-it.test.mjs', 'v15-fix-r4-started-waits.test.mjs',
    'v161-win-job.test.mjs', 'v161-place-clock.test.mjs',
    'r163-suite-choice.test.mjs', 'r163-size-recheck.test.mjs', 'r163-last-review-first.test.mjs',
    'r164-raised.test.mjs', 'r164-named-files.test.mjs',  ] },
  { name: 'gate-6', folder: GATE, files: [
    'breaks-small-refused.test.mjs', 'breaks.test.mjs', 'check-specs.test.mjs', 'ci-windows-paths.test.mjs',
    'last2-steps-text.test.mjs', 'last3-recheck-notes.test.mjs', 'pr3-r3-note-places.test.mjs', 'pr3-r6-note-places.test.mjs', 'last4-bench12.test.mjs', 'light-d-folders.test.mjs',
    'lines.test.mjs', 'mechanical-checks.test.mjs', 'medium-seats.test.mjs', 'no-time-targets.test.mjs',
    'note-check-numbers.test.mjs', 'pre-review-wait.test.mjs', 'proof-record-newest-wins.test.mjs',
    'red-proof-changed-since.test.mjs', 'red-proof-old-red-facts.test.mjs',
    'red-proof-u2.test.mjs', 'review-brief-proof.test.mjs', 'review-copy-links.test.mjs', 'reviewer-test.test.mjs',
    'run-summary.test.mjs', 'sanad-contract.test.mjs', 'siblings.test.mjs',
    'small-both-engines.test.mjs', 'start-side-by-side.test.mjs', 'steps.test.mjs', 'test-brief-shapes.test.mjs',
    'ts-parser.test.mjs', 'pr1-ticket-steps.test.mjs', 'pr3-steps-browser.test.mjs',
    'pr3-steps-worker.test.mjs', 'pr3-codex-rest.test.mjs',
    'pr2-r2-backlog.test.mjs', 'pr2-r2-notes.test.mjs', 'pr2-r3-words-notes-backlog.test.mjs',
    'pr2-r4-words-order.test.mjs', 'pr2-r5-go-list.test.mjs', 'pr2-r6-go-words.test.mjs',
    'v15-team-burden-walk.test.mjs', 'v15-try-it.test.mjs', 'v15-two-workers.test.mjs', 'v15-wait-status.test.mjs',
    'v15-yes-no-answer.test.mjs',
    'v15-fix-aside-helpers.test.mjs', 'v15-fix-brief-aside.test.mjs', 'v15-fix-check-asserts-aside.test.mjs', 'v15-fix-check-numbers.test.mjs', 'v15-fix-mark-parse.test.mjs',
    'v15-fix-try-it-proof.test.mjs', 'v15-fix-worker-counts.test.mjs',
    'v15-fix-r2-aside-places.test.mjs', 'v15-fix-r2-breaker.test.mjs', 'v15-fix-r2-handover.test.mjs', 'v15-fix-r2-history.test.mjs',
    'v15-fix-r2-note-identity.test.mjs', 'v15-fix-r2-one-commit.test.mjs', 'v15-fix-r2-owner-yes.test.mjs', 'v15-fix-r2-plan-stop.test.mjs',
    'v15-fix-r2-pr-records.test.mjs', 'v15-fix-r2-put-back.test.mjs', 'v15-fix-r2-split-records.test.mjs',
    'v15-fix-r2-split.test.mjs', 'v15-fix-safe-env.test.mjs', 'v15-fix-services-list-missing.test.mjs',
    'v15-fix-r2-recheck-ready.test.mjs', 'v15-fix-r3-short-ok.test.mjs', 'v15-fix-r3-split-records.test.mjs',
    'v16-findings-reply.test.mjs', 'v16-review-level.test.mjs', 'v16-review-services-place.test.mjs', 'v16-review-walk.test.mjs',
    'v16-fix-fixture-git.test.mjs', 'v16-fix-remote-check.test.mjs', 'v16-fix-service-cleanup.test.mjs', 'v16-fix-service-start.test.mjs',
    'v16-fix-review-folder.test.mjs', 'v16-fix-review-risk.test.mjs', 'v16-fix-review-tests.test.mjs', 'v16-fix-review-ci.test.mjs',
    'v16-fix-review-record.test.mjs', 'v16-fix-record-reply.test.mjs', 'v16-fix-severity-floor.test.mjs', 'v16-fix-dismiss.test.mjs',
    'v16-fix-merge-order.test.mjs', 'v16-fix-reply-text.test.mjs', 'v16-fix-services-s114.test.mjs', 'v16-fix-services-folder.test.mjs',
    'v15-fix-old-failure-r4.test.mjs', 'v15-fix-r4-flow.test.mjs', 'v15-fix-r4-records.test.mjs',
    'v162-open-items.test.mjs', 'v162-git-bash.test.mjs',
  ] },
  { name: 'gate-7', folder: GATE, files: [
    'pr1-codex-redproof-project.test.mjs', 'pr2-join.test.mjs', 'r165-arabic-yes.test.mjs',
    'r165-final-checks-together.test.mjs', 'r165-fix-commit.test.mjs', 'r165-fix-forms.test.mjs',
    'r165-proof-width.test.mjs', 'r165-read2-missing-there.test.mjs', 'r165-read2-no-task.test.mjs',
    'r165-read2-note-credit.test.mjs', 'r165-read2-size-record.test.mjs', 'r165-read2-whose-clone.test.mjs',
    'r165-read3-own-folder.test.mjs', 'r165-read3-owner-yes.test.mjs', 'r165-read3-sync-copy.test.mjs',
    'r165-read4-there.test.mjs', 'r165-sent-new-lines.test.mjs', 'r165-table-names.test.mjs',
    'r165-timer-marks.test.mjs', 'r165-yes-dialog.test.mjs', 'red-proof-resume.test.mjs',
  ] },
  { name: 'gate-8', folder: GATE, files: [
    'r165-browser-waits.test.mjs', 'r165-fix-retry.test.mjs', 'r165-narrow-node-test.test.mjs',
    'r165-notes-one-red-run.test.mjs', 'r165-plan-readable.test.mjs', 'r165-read2-bound-run.test.mjs',
    'r165-read2-database-seat.test.mjs', 'r165-read2-history-yes.test.mjs', 'r165-read2-review-stages.test.mjs',
    'r165-read2-tools-fault.test.mjs', 'r165-read3-database-seat.test.mjs', 'r165-read3-history-yes.test.mjs',
    'r165-read3-no-real-ssh.test.mjs', 'r165-read3-round-record.test.mjs', 'r165-read3-saved-files.test.mjs',
    'r165-read3-size-record.test.mjs', 'r165-read3-timer-owner.test.mjs', 'r165-read3-tool-fails.test.mjs',
    'r165-read3-two-shells.test.mjs', 'r165-read4-proof.test.mjs', 'r165-round-one-commit.test.mjs',
    'r165-task-timer.test.mjs', 'r165-ticket-headings.test.mjs', 'r165-tool-start.test.mjs', 'round-limit.test.mjs',
  ] },
  { name: 'gate-9', folder: GATE, files: [
    'proof-record-identity.test.mjs', 'r163-red-check.test.mjs', 'r165-database-seat.test.mjs',
    'r165-fix-names.test.mjs', 'r165-fix-old-failures.test.mjs', 'r165-fix-size-look.test.mjs', 'r165-forms.test.mjs',
    'r165-full-commands.test.mjs', 'r165-model-families.test.mjs', 'r165-money-on-pages.test.mjs',
    'r165-one-commit.test.mjs', 'r165-read2-help-quote.test.mjs', 'r165-read2-old-failures.test.mjs',
    'r165-read2-what-is-sent.test.mjs', 'r165-read3-early-proof.test.mjs', 'r165-read3-missing-there.test.mjs',
    'r165-read3-names-base.test.mjs', 'r165-read3-note-credit.test.mjs', 'r165-read3-one-code.test.mjs',
    'r165-read3-one-side.test.mjs', 'r165-review-level-words.test.mjs', 'r165-size-look.test.mjs',
  ] },
  { name: 'gate-10', folder: GATE, files: [
    'r165-early-proof.test.mjs', 'r165-fewer-connections.test.mjs', 'r165-help.test.mjs',
    'r165-home-leftovers.test.mjs', 'r165-old-failures-there.test.mjs', 'r165-owed-seats.test.mjs',
    'r165-read2-arabic-yes.test.mjs', 'r165-read2-browser.test.mjs', 'r165-read2-headings.test.mjs',
    'r165-read2-home-mark.test.mjs', 'r165-read2-page-money.test.mjs', 'r165-read2-review-level.test.mjs',
    'r165-read2-right-folder.test.mjs', 'r165-read2-task-start.test.mjs', 'r165-read2-writer.test.mjs',
    'r165-read3-address.test.mjs', 'r165-read3-damaged-task.test.mjs', 'r165-read3-last-review.test.mjs',
    'r165-read3-named-alone.test.mjs', 'r165-read3-old-failures.test.mjs', 'r165-read3-page-money.test.mjs',
    'r165-read3-pair-turns.test.mjs', 'r165-read3-past-writer.test.mjs', 'r165-read3-review-level.test.mjs',
    'r165-read3-title.test.mjs', 'r165-read3-what-is-sent.test.mjs', 'r165-read4-notes.test.mjs',
    'r165-read4-oldcode.test.mjs', 'r165-read4-pages.test.mjs', 'r165-read4-sent.test.mjs',
    'r165-run-analyzers.test.mjs', 'r165-second-pc-default.test.mjs', 'r165-select-names.test.mjs',
    'r165-stage-ran-again.test.mjs', 'v15-fix-r2-split-marks.test.mjs', 'v15-fix-remote-services.test.mjs',
  ] },
  // 2026-12-23: GitHub's Windows machines differ by half in speed, and gate-1 was stopped at 15 minutes, gate-4 took 14.4. The
  // longest files of gate-1, 2, 4 and 5 (5 to 10 minutes each in runs 51318183269 and 51378211264) run in two parts of their own.
  { name: 'gate-11', folder: GATE, files: ['ready-trusted.test.mjs', 'sanad.test.mjs', 'size-check.test.mjs'] },
  { name: 'gate-12', folder: GATE, files: ['pr-watch.test.mjs', 'pre-review.test.mjs', 'red-proof.test.mjs'] },
  // It builds real .NET projects, one after another.
  { name: 'one-build', folder: GATE, files: ['r165-one-build.test.mjs'] },
  // 2026-12-16 (1.5.0, CI round 2): the walks took 13.5 to 15 minutes on Windows, so a job hit the 15-minute budget and was
  // stopped. A walk file runs its tests one after another, so no part is faster than its longest file: 2026-12-23, three parts,
  // with the fast-path walk (664 s alone) in two files.
  { name: 'walk', folder: GATE, files: ['real-walk.test.mjs', 'light-path-walk.test.mjs', 'v15-walk-medium.test.mjs'] },
  { name: 'walk-2', folder: GATE, files: ['pr2-walk.test.mjs'] },
  { name: 'walk-3', folder: GATE, files: ['pr2-walk-again.test.mjs', 'v15-walk-split.test.mjs'] },
];

export const MACOS_JOBS = 3;
export const MACOS_GROUPS = [
  ['gate-1', 'gate-2', 'gate-3', 'gate-7', 'hooks-2'],
  ['hooks', 'gate-5', 'gate-8', 'gate-9', 'one-build', 'walk-2'],
  ['gate-4', 'gate-6', 'gate-10', 'gate-11', 'gate-12', 'walk', 'walk-3'],
];

/** The problems of the macOS groups: [] when there are at most MACOS_JOBS groups and every part is in exactly one. */
export function macosProblems(parts = PARTS, groups = MACOS_GROUPS, max = MACOS_JOBS) {
  const out = [];
  if (groups.length > max) out.push(`macOS: ${groups.length} groups, more than ${max} jobs`);
  const names = parts.map((p) => p.name);
  for (const n of names) if (n.includes('+')) out.push(`part ${n}: a "+" in the name — it joins the parts of a macOS group`);
  groups.forEach((g, i) => { if (!g.length) out.push(`macOS group ${i + 1} has no part`); });
  const flat = groups.flat();
  for (const n of names) {
    const k = flat.filter((x) => x === n).length;
    if (!k) out.push(`part ${n}: in no macOS group — add it to one group in MACOS_GROUPS`);
    if (k > 1) out.push(`part ${n}: in ${k} macOS groups`);
  }
  for (const n of new Set(flat)) if (!names.includes(n)) out.push(`macOS group part ${n}: no such part`);
  return out;
}

/** The suite of a part, as run-suite.mjs and time-limits.mjs name it. */
export const suiteOf = (part) => (part.folder === 'hooks/tests' ? 'hooks' : 'gate');

// The files `node --test` runs in a folder when it is given no file: the same glob pattern its runner uses (Node.js 22,
// lib/internal/test_runner/utils.js: test, test/**/*, test-*, *[._-]test; .js .mjs .cjs, and .ts .mts .cts while type
// stripping is on), through the same glob code, with node_modules left out as the runner does. Review 2026-12-11 (Codex
// note 1): a hand-made copy of the pattern missed "test-.mjs", which node runs.
export const NODE_TEST_PATTERN = '**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs,ts,mts,cts}';
export function testFiles(folder) {
  const skip = (e) => path.basename(typeof e === 'string' ? e : e.name) === 'node_modules';
  return fs.globSync(NODE_TEST_PATTERN, { cwd: folder, exclude: skip }).map((f) => f.replace(/\\/g, '/')).sort();
}

// The folders of both suites are always searched, so a suite left out of every part is a file in no part (Codex note 4).
export const SUITES = ['hooks/tests', 'skills/gate/tests'];
// `node --test` reads each file it is given as a glob pattern: "case[12].test.mjs" runs case1.test.mjs (Codex note 3). A
// test file name with a glob character is refused, so a name given to node is always the one file of that name.
export const GLOB_CHAR = /[*?[\]{}()!+@\\]/;

/** The problems of the parts against the test files in the repository: [] when every file is in exactly one part. */
export function problems(repo, parts = PARTS, suites = SUITES) {
  const out = [];
  const names = parts.map((p) => p.name);
  for (const n of new Set(names)) if (names.filter((x) => x === n).length > 1) out.push(`part ${n} is named twice`);
  const where = new Map();   // "folder/file" → the parts that run it
  const add = (key, name) => { if (!where.has(key)) where.set(key, []); where.get(key).push(name); };
  const folders = [...new Set([...suites, ...parts.map((p) => p.folder)])];
  const found = new Map();
  for (const f of folders) {
    const abs = path.join(repo, f);
    if (!fs.existsSync(abs)) { out.push(`${f}: the folder does not exist`); found.set(f, []); continue; }
    found.set(f, testFiles(abs));
    for (const file of found.get(f)) if (GLOB_CHAR.test(file)) out.push(`${f}/${file}: a glob character in the name — node --test reads it as a pattern; rename the file`);
  }
  for (const p of parts) {
    if (!p.files) { for (const f of found.get(p.folder)) add(`${p.folder}/${f}`, p.name); continue; }
    if (!p.files.length) out.push(`part ${p.name} has no file`);
    for (const f of p.files) {
      if (!found.get(p.folder).includes(f)) out.push(`${p.folder}/${f}: in part ${p.name}, but no such test file`);
      add(`${p.folder}/${f}`, p.name);
    }
  }
  for (const f of folders) {
    for (const file of found.get(f)) {
      const in_ = where.get(`${f}/${file}`) || [];
      if (!in_.length) out.push(`${f}/${file}: in no part — add it to one part in .github/scripts/parts.mjs`);
    }
  }
  for (const [key, in_] of where) if (in_.length > 1) out.push(`${key}: in ${in_.length} parts (${in_.join(', ')})`);
  return out;
}

/** The command: prints its lines and returns the exit code. */
function cli([cmd, repoArg]) {
  if (cmd !== 'check' && cmd !== 'matrix') {
    process.stderr.write('usage: node parts.mjs <check|matrix> [<repo>]\n');
    return 2;
  }
  const repo = path.resolve(repoArg || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
  const bad = [...problems(repo), ...macosProblems()];
  if (bad.length) {
    for (const b of bad) console.log(`PARTS: ${b}`);
    console.log(`PARTS: FAILED — ${bad.length} problem(s)`);
    return 1;
  }
  const files = PARTS.reduce((n, p) => n + (p.files ? p.files.length : testFiles(path.join(repo, p.folder)).length), 0);
  console.log(`PARTS: every test file is in exactly one part (${files} files, ${PARTS.length} parts)`);
  if (cmd === 'matrix') {
    console.log(`matrix=${JSON.stringify({ part: PARTS.map((p) => p.name) })}`);
    console.log(`macos=${JSON.stringify({ group: MACOS_GROUPS.map((g) => g.join('+')) })}`);
  }
  return 0;
}

// 2026-12-14 (PR #112, Linux CI): process.exit() dropped the end of a long problem list. On Linux and macOS a write to
// a pipe finishes later (Node.js docs, "A note on process I/O"), and process.exit() does not wait for it. The exit code
// is set instead, so the process ends once every line is written.
const main = path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url);
if (main) process.exitCode = cli(process.argv.slice(2));
