// 2026-12-15 (owner, 1.5.0): the plan's fixed shape and the printed steps and pages of items 1, 2, 5, 6, 7, 10, 15, 16,
// 23, 28, 29 and 38. The printed steps are read from the real scripts' output (sanad.mjs next, steps.mjs STEPS), never
// from their source. A rule that lives only on a page gets a test that the page says it.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as steps from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const plugin = path.resolve(here, '..', '..', '..');
const page = (...p) => fs.readFileSync(path.join(plugin, ...p), 'utf8');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-plan-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const codexHome = path.join(root, 'codex-home');
fs.mkdirSync(codexHome);
// No machine setting reaches the scripts: an empty git config (so no git identity), a state folder and a Codex home of
// this test's own.
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_CODEX_HOME: codexHome };
delete env.CLAUDE_CODE_SESSION_ID;
delete env.GIT_AUTHOR_NAME; delete env.GIT_AUTHOR_EMAIL; delete env.GIT_COMMITTER_NAME; delete env.GIT_COMMITTER_EMAIL;
delete env.EMAIL;
const git = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
const run = (tool, args, cwd) => {
  const r = spawnSync(process.execPath, [path.join(scripts, tool), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
let n = 0;
function fixture(file, before) {
  const dir = path.join(root, 'case-' + (++n)), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(notes, { recursive: true });
  git(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, file), before);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'feat');
  return { repo, notes };
}
// A task that reached the size line (as scope-rules.test.mjs builds it), and what `next` prints for it.
function atSizeStep() {
  const fx = fixture('a.js', 'export const a = 1;\n');
  const start = run('sanad.mjs', ['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], fx.repo);
  assert.equal(start.status, 0, start.out);
  for (const [name, text] of [['lines.md', 'T1 the list shows the due date\n'], ['places.md', 'P1 · a.js · lines 1 → C1\n'], ['siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n'], ['check.md', '[T1] the due date is shown\n']]) {
    fs.writeFileSync(path.join(fx.notes, name), text);
  }
  const next = run('sanad.mjs', ['next', '--repo', fx.repo, '--notes', fx.notes], fx.repo);
  assert.equal(next.status, 0, next.out);
  return { fx, start, next, step: (next.out.split(/^STEP size\b/m)[1] || '').split(/^STEP /m)[0] };
}
const C = { repo: 'C:\\work\\repo', notes: '/notes', gate: '/gate' };
// A task whose proof, review and re-check are done, with no open note (the end list is due).
const DONE = { git: {}, lane: 'text', textProof: false, pins: [{}], pinAtHead: true, reviewReported: true, notes: { known: true, open: [], all: [] }, checks: { full: true }, proof: {}, suite: {} };
const linesOf = (id, f = DONE) => steps.STEPS.find((s) => s.id === id).lines(C, f).map((l) => l.text);

test('[1.5.0 1, 5, 38] the plan step prints the fixed shape, in order: the task, does and serves per PR, ADDED BY ME, WHAT THIS CHANGE RESTS ON, one question', () => {
  const { step, next } = atSizeStep();
  assert.ok(step, next.out);
  const at = (re) => { const i = step.search(re); assert.ok(i >= 0, `${re} in:\n${step}`); return i; };
  const order = [
    at(/1\. TASK: the owner's task in his own words, quoted as he wrote it, never retold/),
    at(/2\. per PR, two lines: "PR k — does: <one line>" and "PR k — serves: <which part of the task, in his words>"/),
    at(/3\. ADDED BY ME: each change the owner did not ask for, one line each with what breaks if it is left out/),
    at(/4\. WHAT THIS CHANGE RESTS ON: one line for each thing the change depends on and does not itself create: what a real outside system sends, stores or accepts .*; what the existing code or data really does today, where the design relies on it; what must happen outside the repository for the change to work .*, with who does it; what the owner said or implied about how the team works/),
    // 2026-12-15 (owner, 1.5.0 item 48): WHAT THIS CHANGE PROMISES is item 5, so the questions are item 7.
    at(/5\. WHAT THIS CHANGE PROMISES: each promise as a plain line/),
    at(/7\. QUESTIONS: each one with the answer I recommend, saying what happens on yes and what happens on no, so the owner can reply "yes to all"/),
  ];
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'the shape is printed in its order');
  // Item 1: built only on his yes, shown before any expert starts.
  assert.match(step, /A line is built only after his yes to it\. The owner sees this list before any expert starts: on a Big task, put it to him before \/braintrust runs/);
  // Item 38: each line marked, what already exists named first, and no code on a not-checked line the change rests on;
  // the plan stop prints where the section is written and the check that reads it.
  assert.match(step, /Each line is "checked", with the real sample or file it was checked on, or "not checked", with what breaks if it is wrong\. Before proposing anything new outside the repository, say what already exists that could serve\. No code is written on a "not checked" line that the whole change rests on: check it first, or ask in this plan/);
  assert.match(step, /write the section in \S*rests-on\.md"?: first line "# What this change rests on"/);
  assert.match(step, /rests-on\.mjs"? check --notes \S+ --plan/);
  // Item 8: a task of more than one PR saves that fact at the plan stop.
  assert.match(step, /split\.mjs"? --notes .* --prs <N> --current 1 --lines "1=T1,T2;2=T3"/);
});

test('[1.5.0 7] a design choice is asked at the plan stop, with no estimate in human hours in any question', () => {
  assert.ok(steps.PLAN_SHAPE.some((l) => /a design choice, when there is one, is asked here, never later: .*no estimate in human hours in any question/.test(l)));
  const ask = linesOf('design-choice').join('\n');
  assert.match(ask, /ASK, inside the plan before the go \(one stop\)/);
  assert.match(ask, /no estimate in human hours/);
  assert.doesNotMatch(ask.replace(/no estimate in human hours/g, ''), /hours/);
  assert.doesNotMatch(page('skills', 'sanad', 'reference', 'loop-rare-cases.md'), /rough hours/);
});

test('[1.5.0 28, 29] the ready step runs every push check before the one question, and saves that yes/no question first', () => {
  // 2026-12-16 (Codex review PR 113, family 21): the push-check line passes the task's own base (--base): the one-commit
  // step counts the commits from it and has no other base to fall back on.
  const ready = steps.STEPS.find((s) => s.id === 'ready').lines({ ...C, base: 'origin/staging' }, DONE).map((l) => l.text);
  const gate = ready.findIndex((t) => /notes\.mjs"? verdict --gate/.test(t));
  const check = ready.findIndex((t) => /sanad\.mjs"? push-check --repo C:\/work\/repo --base origin\/staging$/.test(t));
  const yn = ready.findIndex((t) => /notes\.mjs"? ask-yn --question "<the push question, ending with \?>" --for push-now --notes \/notes$/.test(t));
  assert.ok(gate >= 0 && check > gate && yn > check, ready.join('\n'));
  assert.match(ready[check + 1], /until it prints "PUSH CHECK: ready — ask the owner once"; only then the ship brief and the one question/);
  assert.match(ready[yn + 1], /notes\.mjs yes-no --words "<his whole reply>"/);
  // Item 22: a Windows path reaches the printed command with forward slashes only.
  for (const t of ready) assert.doesNotMatch(t, /C:\\/, t);
});

test('[1.5.0 11] the ready step gives the owner a way to try the change before the push question', () => {
  const ready = linesOf('ready');
  const find = ready.findIndex((t) => /try-it\.mjs"? find --repo C:\/work\/repo$/.test(t));
  const plan = ready.findIndex((t) => /try-it\.mjs"? plan --repo .* --steps-file /.test(t));
  const check = ready.findIndex((t) => /push-check/.test(t));
  assert.ok(find >= 0 && plan > find && check > plan, ready.join('\n'));
  assert.match(ready[plan + 1], /"userStep": "<the action a real user takes, printed last>"/);
});

test('[1.5.0 2] a reviewer\'s OUTSIDE PR line is never asked: it goes on the end list at once, as one line of information', () => {
  const v = linesOf('verdict');
  const ask = v.find((t) => t.startsWith('ASK THE END LIST')) || '';
  assert.ok(ask, v.join('\n'));
  assert.doesNotMatch(ask, /OUTSIDE PR/);
  assert.ok(v.includes("each reviewer's OUTSIDE PR line: one line on the end list as information, never asked: add it with backlog.mjs add at once"), v.join('\n'));
  assert.ok(v.some((t) => t === "at once, without asking: each reviewer's OUTSIDE PR line, one --item each, into the repository's backlog file"), v.join('\n'));
  assert.doesNotMatch(v.join('\n'), /after the owner's answer, each reviewer's OUTSIDE PR line/);
});

test('[1.5.0 14, 4] the end list asks each note in four plain lines, and one scope rule of the owner covers several notes', () => {
  const ask = linesOf('verdict').find((t) => t.startsWith('ASK THE END LIST')) || '';
  assert.match(ask, /notes\.mjs scope --for N1,N2 --words "<his words>"/);
  assert.match(page('skills', 'sanad', 'reference', 'loop.md'), /each note in four plain lines: rare cases, End list/);
  assert.match(page('skills', 'sanad', 'reference', 'loop-rare-cases.md'), /in four plain lines: what happens, who is affected, my recommendation with its reason and any risk it leaves, and the yes or no wanted with what follows each/);
});

test('[1.5.0 15] after a review the chat shows the review summary unasked', () => {
  const lines = linesOf('notes', { ...DONE, notes: { known: true, open: [], all: [] } });
  assert.ok(lines.includes('show the owner the REVIEW SUMMARY lines that list printed, unasked, in plain words, one line each: the findings, the distinct problems, what is fixed now and what moved to the end list'), lines.join('\n'));
});

test('[1.5.0 23] next says the missing git identity while it is missing, and sets nothing', () => {
  const { fx, next } = atSizeStep();
  assert.match(next.out, /^IDENTITY: no git user\.name\/user\.email is set for this repository — ask the owner to set it now/m);
  const local = spawnSync('git', ['config', '--local', '--list'], { cwd: fx.repo, encoding: 'utf8', env }).stdout;
  assert.doesNotMatch(local, /user\.(name|email)/);
  git(fx.repo, 'config', 'user.name', 'Owner');
  git(fx.repo, 'config', 'user.email', 'owner@example.com');
  const again = run('sanad.mjs', ['next', '--repo', fx.repo, '--notes', fx.notes], fx.repo);
  assert.doesNotMatch(again.out, /^IDENTITY:/m);
});

test('[1.5.0 10] the size step keeps the risk signals, so a medium task in a risky area shows its own aim', () => {
  const fx = fixture('Dockerfile', 'FROM node:22\n');
  const start = run('sanad.mjs', ['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base'], fx.repo);
  assert.equal(start.status, 0, start.out);
  const size = run('sanad.mjs', ['size', '--repo', fx.repo, '--notes', fx.notes, '--files', 'Dockerfile'], fx.repo);
  assert.equal(size.status, 0, size.out);
  const rec = JSON.parse(fs.readFileSync(path.join(fx.notes, 'size.json'), 'utf8'));
  assert.equal(rec.saved, 'medium', size.out);
  assert.deepEqual(rec.risk, ['infra']);
});

test('[1.5.0 6] every task\'s replies: the answer first, at most five short lines, every term explained, one question with yes and no', () => {
  const rule = /the answer goes in the first line; at most five short lines; plain words, and every term gets a one-line explanation; one question at a time, saying what happens on yes and what happens on no/;
  assert.match(page('CLAUDE.md'), rule);
  assert.match(page('skills', 'sanad', 'SKILL.md'), /The answer goes in the first line; at most five short lines; plain words, and every term gets a one-line explanation; one question at a time, saying what happens on yes and what happens on no/);
  // The 1.4.0 language rule stays.
  assert.match(page('CLAUDE.md'), /Reply in the language of the developer's latest message/);
});

test('[1.5.0 16] simple and safe: the rule is in CLAUDE.md and in the review checklist that reviewers apply', () => {
  assert.match(page('CLAUDE.md'), /Simple and safe: when a fix would recognise shapes of text or input, prefer removing the channel, or refuse everything but the plain certain case\. A second finding in the same family means stop patching and choose the simple safe fix\. Reviewers apply this rule too\./);
  assert.match(page('skills', 'sanad', 'reference', 'review-checklist.md'), /- `SIMPLE AND SAFE:` a fix that recognises shapes of text or input .* A second note in the same family as an earlier one means stop patching/);
});

test('[1.5.0 38] the review checklist and the loop say the rule: a missing dependence is a finding, no code on a not-checked line the change rests on', () => {
  assert.match(page('skills', 'sanad', 'reference', 'review-checklist.md'), /- `RESTS ON:` each thing the change depends on and does not itself create .* A dependence missing from that section is a `Gap` naming it and what breaks if it is wrong; a line the whole change rests on that is still `not checked` is a `Blocker`\./);
  assert.match(page('skills', 'sanad', 'reference', 'loop.md'), /`WHAT THIS CHANGE RESTS ON:` \(no code on a "not checked" line the whole change rests on: `rests-on\.mjs check`\)/);
  assert.match(page('skills', 'sanad', 'reference', 'loop-rare-cases.md'), /`WHAT THIS CHANGE RESTS ON:` one line for each thing the change depends on and does not itself create .* no code on a "not checked" line the whole change rests on \(`rests-on\.mjs check`\)/);
});

test('[1.5.0 10, 30, 31, 32] the pages say the four aims, the worker line, the suite wait and once per plugin version', () => {
  assert.match(page('skills', 'sanad', 'reference', 'loop.md'), /aims and budget: rare cases, Task report\), printed once\. Aims and budget are never limits/);
  const loop = page('skills', 'sanad', 'reference', 'loop-rare-cases.md');
  assert.match(loop, /Small about 15 minutes of work, Medium 25 to 30, Medium in a risky area 45 to 55, Big 45 to 55 per PR/);
  assert.match(loop, /how many workers each stage started and whether they ran together \(a stage that ran one after another is named with its reason\)/);
  assert.match(loop, /how long the session waited on the background suite/);
  for (const file of [['skills', 'sanad', 'reference', 'settings.md'], ['skills', 'sanad', 'reference', 'engineering-bar.md'], ['CLAUDE.md']]) {
    assert.match(page(...file), /once per plugin version/, file.join('/'));
  }
});
