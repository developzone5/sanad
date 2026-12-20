// 2026-12-08 (owner, install-scope part 2: two rules, text only, in the review checklist, the reviewer brief text and
// the printed plan step).
// RULE 1: "a reviewer note about a fault that was there before the change and that the ticket does not ask to fix is
// not fixed in the task; the reviewer marks it "outside the ticket", the builder puts it in the end list with "separate
// PR" recommended and writes no code for it. A note about the ticket's own fault, or a bug the change itself made, is
// still fixed in the task."
// RULE 2: "the plan names every change beyond the ticket in one list, and the builder adds nothing to that list after
// my "go" without asking me."
// The brief and the plan step are read from the real scripts' output, never from their source.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTE_CAP_TEXT } from '../scripts/review-brief.mjs';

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

// 2026-12-10 (owner, plugin PR, Part 4: a test of the exact wording becomes a test of the behaviour): the checklist
// page test went (page wording, no tool reads it). The two tests below check what the tools print: the line the
// reviewer acts on carries its machine markers (the `OUTSIDE PR:` form, the note kind, the end list), not one sentence.
// review-rules-last-1.test.mjs went with it; its one tool check (the ticket's own fault is a Blocker the note cap never
// cuts) is the second half of the rule 1 test here.
const RULE1_BRIEF = [
  /`OUTSIDE PR: outside the ticket — <file:line> — <what>`/,   // the form an old fault outside the ticket takes
  /\bend list\b/,                                              // where the author puts it
  /\bticket's own fault\b/,                                    // what stays a note and is fixed in this task
  /`Blocker`/,                                                 // the ticket's own fault left unfixed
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
    const rule = rules.find((l) => l.includes('`OUTSIDE PR: outside the ticket')) || '';
    for (const words of RULE1_BRIEF) assert.match(rule, words, name);
  }
  // A Blocker keeps its own line past the note cap: that is what keeps the ticket's own fault in the task.
  assert.match(NOTE_CAP_TEXT, /\bBlocker\b.*\bpast five\b/);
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
  // The plan line: the one list form, the stop for the go, and the record of a choice made after it.
  // 2026-12-15 (owner, 1.5.0 item 1): the one list is ADDED BY ME, in the plan's fixed shape, each line with what breaks.
  const plan = step.split(/\r?\n/).find((l) => l.includes('its ADDED BY ME list')) || '';
  assert.match(plan, /its ADDED BY ME list is every change the owner did not ask for/);
  assert.match(step, /3\. ADDED BY ME: each change the owner did not ask for, one line each with what breaks if it is left out/);
  assert.match(plan, /\bwait for the go\b/);
  // 2026-12-12 (owner, PR 2 item 5, D5): after the go nothing is asked; a choice takes the safe default, recorded, and
  // only the exceptions stop for the owner.
  assert.match(plan, /\bAfter the go no question is asked\b/);
  // 2026-12-19 (owner, 1.6.3 item 1): and a failing point that would stay open is put to the owner (open-points.mjs show).
  assert.match(plan, /Only these stop for the owner after the go: a one-way door .*, the push and PR approval, the browser check, a blocker with no safe default, and a review note or broken promise you would leave unfixed \(open-points\.mjs show\)/);
  assert.match(plan, /DECIDED: <choice> — <reason> \(notes\.mjs decide --kind mine\)/);
});
