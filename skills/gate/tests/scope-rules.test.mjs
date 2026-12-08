// 2026-12-08 (owner, install-scope part 2: two rules, text only, in the review checklist, the reviewer brief text and
// the printed plan step).
// RULE 1: "a reviewer note about a fault that was there before the change and that the ticket does not ask to fix is
// not fixed in the task; the reviewer marks it "outside the ticket", the builder puts it in the end list with "separate
// PR" recommended and writes no code for it. A note about the ticket's own fault, or a bug the change itself made, is
// still fixed in the task."
// RULE 2: "the plan names every change beyond the ticket in one list, and the builder adds nothing to that list after
// my "go" without asking me."
// The brief and the plan step are read from the real scripts' output, never from their source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'scope-rules-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
// No machine setting reaches the scripts: an empty git config, a state folder and a Codex home of this test's own.
const codexHome = path.join(root, 'codex-home');
fs.mkdirSync(codexHome);
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_CODEX_HOME: codexHome };
delete env.CLAUDE_CODE_SESSION_ID;
const git = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
const run = (tool, args, cwd) => {
  const r = spawnSync(process.execPath, [path.join(scripts, tool), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
let n = 0;
// A repository with a base branch and a task branch; the notes folder outside it.
function fixture(file, before, after) {
  const dir = path.join(root, 'case-' + (++n)), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(notes, { recursive: true });
  git(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, file), before);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'feat');
  if (after !== undefined) fs.writeFileSync(path.join(repo, file), after);
  return { repo, notes };
}

const RULE1_CHECKLIST = [
  /a fault that is also in the old code \(the pinned base gives the same wrong result for the same input\) and that the ticket does not ask to fix is no note and is not fixed in the task\./,
  /Write it as an `OUTSIDE PR:` line marked outside the ticket: `OUTSIDE PR: outside the ticket — <file:line> — <what>`\./,
  /The main session puts it on the user's end list with "separate PR" recommended and writes no code for it\./,
  /Two kinds stay notes in item 2 and are fixed in the task: the ticket's own fault \(the fault the ticket or `Done means` asks to fix, also where it sits on a place of the places list or a sibling path of the changed rule\), and a bug the change made \(it copies the old fault into new code, widens it or lets a new input reach it\)\./,
];

test('[rule 1] the review checklist: an old fault the ticket does not ask to fix is marked outside the ticket, for a separate PR, with no code; the ticket\'s own fault and a bug the change made are fixed in the task', () => {
  const list = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'review-checklist.md'), 'utf8');
  const item = list.split(/\r?\n/).find((l) => l.startsWith('5. `NOT VERIFIED:`')) || '';
  assert.ok(item, 'Report item 5 is in the checklist');
  for (const words of RULE1_CHECKLIST) assert.match(item, words);
});

const RULE1_BRIEF = [
  /A fault the code before this change already has \(the same wrong result for the same input\) and that the ticket does not ask to fix is no note: write it as `OUTSIDE PR: outside the ticket — <file:line> — <what>`; the author puts it on the end list as a separate PR and writes no code for it\./,
  /The ticket's own fault, and a bug this change made \(it copies, widens or newly reaches an old fault\), stay notes and are fixed in this task\./,
];

test('[rule 1] the printed review brief and the fresh-eyes brief both carry the rule in their Rules section', () => {
  const fx = fixture('README.md', 'x\n', 'y\n');
  const file = (name) => path.join(fx.notes, name);
  fs.writeFileSync(file('ticket.md'), 'say y\n');
  fs.writeFileSync(file('lines.md'), '- say y\n');
  fs.writeFileSync(file('check.md'), '- [T1] the readme says y\n');
  fs.writeFileSync(file('none.md'), '');
  const r = run('review-brief.mjs', ['--out', file('brief.md'), '--ticket', file('ticket.md'), '--lines', file('lines.md'), '--check', file('check.md'), '--repo', fx.repo, '--base', 'base', '--outside', file('none.md')], fx.repo);
  assert.equal(r.status, 0, r.out);
  for (const name of ['brief.md', 'brief-fresh.md']) {
    const text = fs.readFileSync(file(name), 'utf8');
    // The Rules section only, up to the next heading (the code copy below it has lines that start with "- " too).
    const rules = (text.split('## Rules')[1] || '').split(/^## /m)[0].split(/\r?\n/).filter((l) => l.startsWith('- '));
    assert.equal(rules.length, 5, name + ': still five standing rules');
    const rule = rules.find((l) => l.startsWith('- A defect on a path the change neither touches')) || '';
    for (const words of RULE1_BRIEF) assert.match(rule, words, name);
  }
});

test('[rule 2] the printed plan step names every change beyond the ticket in one list, and nothing is added to it after the go without asking', () => {
  const fx = fixture('a.js', 'export const a = 1;\n');
  const start = run('sanad.mjs', ['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], fx.repo);
  assert.equal(start.status, 0, start.out);
  // The lists of a task that reached the size line (sanad.test.mjs upToSize, with no size saved yet).
  for (const [name, text] of [['lines.md', 'T1 the list shows the due date\n'], ['places.md', 'P1 · a.js · lines 1 → C1\n'], ['siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n'], ['check.md', '[T1] the due date is shown\n']]) {
    fs.writeFileSync(path.join(fx.notes, name), text);
  }
  const next = run('sanad.mjs', ['next', '--repo', fx.repo, '--notes', fx.notes], fx.repo);
  assert.equal(next.status, 0, next.out);
  const step = (next.out.split(/^STEP size\b/m)[1] || '').split(/^STEP /m)[0];
  assert.ok(step, next.out);
  const plan = step.split(/\r?\n/).find((l) => l.includes('the one stop before code')) || '';
  assert.match(plan, /the plan with the PR plan and any design choice in it: the one stop before code; wait for the go\./);
  assert.match(plan, /The plan names every change beyond the ticket in one list \(BEYOND THE TICKET: <each change, or none>\); after the go, add nothing to that list without asking the owner\./);
  assert.match(plan, /After the go: DECIDED: <choice> — <reason> \(notes\.mjs decide --kind mine\) for a choice with your pick that can be undone$/);
});
