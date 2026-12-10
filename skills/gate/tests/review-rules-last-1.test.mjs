// 2026-12-08 (owner, last fix part 1 of 2, text only): the review checklist, the reviewer brief text, full-pr-review.md
// and pr-review.md. One test per rule, each failing on the old text.
// A1: a place the places search found that has the fault the ticket fixes is part of the ticket, fixed in the task with
//     its test; "outside the ticket" means a different fault only; it wins over every "outside" or "separate PR" line,
//     and a reviewer does not ask whether such a place ships in this change.
// D1: a PR review tests the PR's head commit; with CI passed on that exact commit, only the changed files' tests and the
//     CI-skipped tests that cover the changed code (2026-12-09, sanad-last-4 item 8: was "every test CI skips");
//     otherwise the full suite; the report says what ran here and what came from CI.
// D2: every review step every time; a separate checking session per P1; how each finding was verified; a P1 with no
//     verification is "code only"; the report names each step that did not run, and why.
// D3: reviewers read only; only the main review session writes and runs proof tests, untracked, in its own review
//     worktree; never a tracked edit, commit or push; also when the caller says "read only".
// D4: no time limit or time budget; D1 skips only tests CI passed on the same commit, and CI-skipped tests that do not
//     cover the changed code (sanad-last-4 item 8).
// The brief is read from the real script's output, never from its source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTE_CAP_TEXT } from '../scripts/review-brief.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const skills = path.join(here, '..', '..');
const read = (...p) => fs.readFileSync(path.join(skills, ...p), 'utf8');
const checklist = () => read('sanad', 'reference', 'review-checklist.md');
const fullReview = () => read('sanad', 'reference', 'full-pr-review.md');
const prReview = () => read('ship', 'reference', 'pr-review.md');
const line = (text, start) => text.split(/\r?\n/).find((l) => l.startsWith(start)) || '';

test('[A1] the review checklist: a found place with the ticket\'s own fault is part of the ticket, the rule wins over every outside line, and no Question asks whether it ships', () => {
  const list = checklist();
  const item = line(list, '5. `NOT VERIFIED:`');
  assert.match(item, /A place the places search found \(the places list, a second-look line added to it, or your own search under `USERS FOUND BY SEARCH:`\) that has the fault the ticket fixes is part of the ticket: it is fixed in this task with its test\./);
  assert.match(item, /"Outside the ticket" means a different fault only\./);
  assert.match(item, /This rule wins over every "outside" or "separate PR" line, here and elsewhere/);
  // A Blocker, not a Bug: the note reader (transcript-scan.js reportNotes) sends every note past the five-note cap to the
  // end list except a Blocker, and the end list offers "separate PR".
  assert.match(item, /such a place left unfixed without that `keep:` line is a `Blocker` note \(the ticket is not done, and a Blocker keeps its own line past the five-note cap\), never an `OUTSIDE PR:` line, and never a `Question` whether it ships in this change\./);
  // The two checklist lines that could be read against it say which one wins.
  assert.match(line(list, '- `OLD CODE TOO:`'), /unless it is the fault the ticket fixes, at a place the search found: then it is a `Blocker` note \(Report item 5 wins\)\./);
  assert.match(line(list, '- `UNASKED CHANGE:`'), /Fixing the ticket's own fault at a place the search found \(Report item 5\) is no unasked change and gets no `Question`\./);
  // The one way out that stays: a keep: line the user approved in the plan (loop.md Step 1, item 7).
  assert.match(item, /Only a `keep:` line the user approved in the plan \(loop\.md Step 1, item 7\) leaves it unfixed\./);
});
// The two Codex reviewer roles are checked in small-both-engines.test.mjs, which finds them in the repository, a staged
// candidate or ~/.codex (an installed copy has no codex/ folder beside skills/).

// The review brief and the fresh-eyes brief, as the real script prints them for a one-line change: { name: text }.
function printedBriefs() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'review-rules-')));
  try {
    const emptyConfig = path.join(root, 'empty-gitconfig');
    fs.writeFileSync(emptyConfig, '');
    const codexHome = path.join(root, 'codex-home');
    fs.mkdirSync(codexHome);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_CODEX_HOME: codexHome };
    delete env.CLAUDE_CODE_SESSION_ID;
    const repo = path.join(root, 'repo'), notes = path.join(root, 'notes');
    fs.mkdirSync(repo);
    fs.mkdirSync(notes);
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    };
    git('init', '-q', '-b', 'base');
    fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(repo, 'README.md'), 'y\n');
    const file = (name) => path.join(notes, name);
    fs.writeFileSync(file('ticket.md'), 'say y\n');
    fs.writeFileSync(file('lines.md'), '- say y\n');
    fs.writeFileSync(file('check.md'), '- [T1] the readme says y\n');
    fs.writeFileSync(file('none.md'), '');
    const r = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'review-brief.mjs'), '--out', file('brief.md'), '--ticket', file('ticket.md'), '--lines', file('lines.md'), '--check', file('check.md'), '--repo', repo, '--base', 'base', '--outside', file('none.md')], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
    assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
    return Object.fromEntries(['brief.md', 'brief-fresh.md'].map((name) => [name, fs.readFileSync(file(name), 'utf8')]));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('[A1] the printed review brief and the fresh-eyes brief carry the rule inside the five standing rules, as a Blocker that the five-note cap never cuts', () => {
  for (const [name, text] of Object.entries(printedBriefs())) {
    const rules = (text.split('## Rules')[1] || '').split(/^## /m)[0].split(/\r?\n/).filter((l) => l.startsWith('- '));
    assert.equal(rules.length, 5, name + ': still five standing rules');
    const rule = rules.find((l) => l.startsWith('- A defect on a path the change neither touches')) || '';
    assert.match(rule, /A place the places search found that has the fault this ticket fixes is part of the ticket: left unfixed, and not kept by a `keep:` line the user approved in the plan, it is a `Blocker` note \(the ticket is not done, and a Blocker keeps its own line past any note cap\), never an `OUTSIDE PR:` line, and never a `Question` whether it ships in this change\./, name);
    assert.match(rule, /Outside the ticket means a different fault only; this rule wins over every other outside or separate-PR line, a known problem listed in this brief included\./, name);
  }
  // The cap text still keeps every Blocker past five, which is what keeps the ticket-fault note in the task.
  assert.match(NOTE_CAP_TEXT, /A Blocker always gets its own line, also past five\./);
});

test('[A1] a PR review: a place with the same fault the PR fixes, left unfixed, is a finding of the PR, never out of scope or old debt', () => {
  assert.match(line(fullReview(), '- EVERY READER:'), /A place with the same fault this PR fixes, left unfixed, is a finding of this PR, never out of scope\./);
  const page = prReview();
  assert.match(line(page, '- **Distinguish introduced-by-this-PR'), /A place with the same fault the PR fixes, left unfixed, is not debt: it is a finding of this PR\./);
  assert.match(page, /A place with the same fault the PR fixes, left unfixed, is not pre-existing: it gets a Bug comment\./);
  // The line beside it no longer reads against the checklist: a fault the PR newly exposes is a finding, not only a Question.
  assert.match(page, /unless the PR newly exposes them to more users; then they are a finding of this PR, a Bug or a Blocker by their effect, as `review-checklist\.md` Report item 5 says\./);
  assert.doesNotMatch(page, /and then only a Question/);
});

test('[D1] a PR review tests the head commit; CI passed on that exact commit means only the changed files\' tests and the CI-skipped tests that cover the changed code; the report says what ran here and what came from CI', () => {
  const page = fullReview();
  assert.match(page, /A pushed PR is reviewed and tested on its head commit, never on another commit: NEW is `gh pr view <n> --json headRefOid --jq \.headRefOid`\./);
  assert.match(page, /`git worktree add --detach <dir> <NEW>`\)\. A merged PR keeps its head commit\. Never the integration branch, the merge commit or a local branch tip\. Before the verdict, read the head again: a new head means the review starts again on it\./);
  // A merged PR's diff is taken against the integration branch as it was before the merge, never today's (an empty diff).
  assert.match(page, /For a merged PR, OLD is the merge base of NEW and the first parent of its merge commit \(`gh pr view <n> --json mergeCommit --jq \.mergeCommit\.oid`\), since today's integration branch already holds NEW\./);
  assert.match(page, /`gh api --paginate "repos\/\{owner\}\/\{repo\}\/commits\/<NEW>\/check-runs" --jq '\.check_runs\[\] \| \[\.name, \.status, \.conclusion, \.head_sha\] \| @tsv'`, with the full hash of NEW in place of `<NEW>`\./);
  // The newest status of each context (the combined status), and the list, not the overall state (`pending` with no status).
  assert.match(page, /the newest one of each context: `gh api --paginate "repos\/\{owner\}\/\{repo\}\/commits\/<NEW>\/status" --jq '\.statuses\[\] \| \[\.context, \.state\] \| @tsv'`\. Read the list, not the overall `state`: with no status at all, GitHub says `pending`\./);
  // 2026-12-10 (sanad-last-6 item 1): only jobs and contexts that run tests decide the CI-passed path.
  assert.match(page, /CI passed on NEW: every check run and every status context on NEW that runs tests has finished with `success`\. One that runs tests and is still `queued`, `in_progress` or `pending` means CI did not pass\./);
  assert.match(page, /A run of a `pull_request` workflow counts: GitHub lists it on NEW, though it tested NEW merged with its base of that time\. Then do not rerun the full suite\. Run only the tests of the changed files \(the test files the PR changes, and the test files of each changed source file\), the CI-skipped tests that cover the PR's changed code, and your proof tests\./);
  assert.match(page, /CI did not pass on NEW as item 2 says \(a job or context that runs tests failed or has not finished\), did not run, or passed only on another commit: run the full suite once at NEW, as before, with the groups CI skips turned on\. A group that cannot run here is named in `TESTS:`\./);
  assert.match(page, /1\. Decide each finding at NEW\. In a series, a finding a later PR removes is still a finding of this PR; report it with the later PR that removes it\./);
  assert.match(page, /The report has a `TESTS:` line: what ran here, with the command and its quoted result, and what was taken from CI, with the job name and the commit\./);
  assert.match(line(prReview(), '- **State what you did NOT verify**'), /which tests ran here or were taken from CI on the head commit \(the `TESTS:` line\)/);
});

test('[D2] every review step runs every time; each P0 and P1 gets a separate checking session; each finding records how it was verified; a skipped step is named with why', () => {
  const page = fullReview();
  assert.match(page, /Every step of this page runs on every review, also when the caller asks for a quick look\. This page wins over "the smallest relevant check" in `sanad\/SKILL\.md` for a PR review\. A step that did not run is named in the report, with why\./);
  assert.match(page, /Each P0 and P1 gets its own separate checking session: a new read-only session gets the finding and the code at NEW, not your view, and answers confirmed or dismissed with file:line\./);
  // Every finding goes through part 2's findings command (pr-findings.mjs, sanad-last-2/FINDINGS-COMMAND.md), with its four values.
  assert.match(page, /Record every finding with the findings command, which keeps how each one was verified and prints the report: `node ~\/\.claude\/skills\/gate\/scripts\/pr-findings\.mjs add --file <notes>\/findings-<NEW>\.json --severity P0\|P1\|P2 --where <file:line> --text "<the finding>" --verified session\|test\|repro\|code-only \[--session <its own checking session>\]/);
  // What the command refuses (pr-findings.mjs main), so a reviewer who follows the page is never refused.
  assert.match(page, /`session` needs `--session`; `test` and `repro` need `--how`; with none of them, use `code-only`\. One findings file per head: a review that starts again on a new head starts a new file\./);
  assert.match(page, /A P0 or P1 with no checking session of its own is shown as `code only`, whatever value was typed, and its missing session is listed as a step that did not run\./);
  // All three commands run through Node at the installed path, never as a bare script name.
  assert.match(page, /Record every other step that did not run: `node ~\/\.claude\/skills\/gate\/scripts\/pr-findings\.mjs skip --file <notes>\/findings-<NEW>\.json --step "<the step>" --why "<why>"`\./);
  assert.match(page, /the `TESTS:` line, and the output of `node ~\/\.claude\/skills\/gate\/scripts\/pr-findings\.mjs report --file <notes>\/findings-<NEW>\.json`: each finding with how it was verified, and every step that did not run, with why\./);
  assert.doesNotMatch(page, /`pr-findings\.mjs (?:skip|report)/);
  // An unverified P0 or P1 never lets the PR pass.
  assert.match(page, /A P0 or P1 left `code only` is not dismissed: while one is open, the review is not complete and the PR does not pass\./);
});

test('[D3] reviewers only read; only the main review session writes proof tests, untracked, in its own review worktree, also when the caller says "read only"; the review writes no fix', () => {
  const page = fullReview();
  assert.match(page, /The reviewer sessions and the checking sessions only read, as the brief says\. Only the main review session writes and runs proof tests: new untracked files inside its own review worktree\. It never edits a tracked file, commits or pushes\./);
  assert.match(page, /This holds also when the caller says "read only" or "do not change any file": such a proof file is no change to the PR, and it is deleted when the review ends\./);
  assert.match(page, /A fix is never part of the review: on the user's yes, the user's own PR gets it as a task through the loop/);
  // The old "fix each real one" step, which read against D3, is gone.
  assert.doesNotMatch(page, /Fix each real one with a test that fails first/);
  assert.match(prReview(), /Proof tests are written and run only in the review worktree at the PR's head commit/);
  // A read-only reviewer writes no report file either: its final message is the report, and the main session saves it.
  assert.match(page, /Your final message is the report; write no file\./);
  assert.match(page, /each session's final message is its report, and the main session saves it/);
  assert.doesNotMatch(page, /Write the report at the path in the prompt/);
});

test('[D4] no time limit or time budget decides what runs; only a CI pass on the same commit lets a test be skipped', () => {
  const page = fullReview();
  assert.match(page, /No time limit or time budget decides what runs\. A test is left out only when CI passed it on the same commit, or when CI skips it and it does not cover the changed code \(item 2\)\. A slow test that covers the changed code still runs\./);
  // None of the pages and neither printed brief sets a review time limit or budget.
  const pages = { 'full-pr-review.md': page, 'pr-review.md': prReview(), 'review-checklist.md': checklist(), ...printedBriefs() };
  for (const [name, text] of Object.entries(pages)) assert.doesNotMatch(text, /\b(?:at most|within|under|budget of) \d+ ?(?:min|minutes|seconds|s)\b/i, name);
});
