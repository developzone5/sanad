// 2026-11-29 (owner, task 1: "Sanad asks me only what is mine to decide"). Test 5 stopped for the owner 6 times with 13
// questions, and the owner took the recommended answer all 13 times. The promises tested here:
//  - the engine comes from the owner's setting sanad.engine; it is asked only when none is set;
//  - after the go, a choice with the builder's pick is saved as `DECIDED: <choice> — <reason>` (decide --kind mine),
//    never as the owner's words, and it closes no note;
//  - the PR text lists every DECIDED line, and a reviewer's brief does not show it as the owner's;
//  - the notes that need the owner's words are named while the work goes on and asked once, at the end.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Namespace imports: on an older copy a missing function fails its own test, not the whole file.
import * as sanad from '../scripts/sanad.mjs';
import * as brief from '../scripts/review-brief.mjs';
import * as steps from '../scripts/steps.mjs';
const { evidenceBlock } = sanad;
const { decisionLines } = brief;
const { due, render } = steps;
const mineLines = (...a) => sanad.mineLines(...a);
const waitsForOwner = (...a) => steps.waitsForOwner(...a);

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-owner-q-'));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') };
delete env.CLAUDE_CODE_SESSION_ID;
const run = (tool, args, cwd) => {
  const r = spawnSync(process.execPath, [path.join(scripts, tool), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
};
const git = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
let n = 0;
function repo() {
  const dir = path.join(root, 'case-' + (++n));
  const top = path.join(dir, 'repo');
  fs.mkdirSync(top, { recursive: true });
  git(top, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(top, 'a.js'), 'export const a = 1;\n');
  git(top, 'add', 'a.js');
  git(top, 'commit', '-q', '-m', 'base');
  return { top, notes: path.join(dir, 'notes') };
}
const start = (fx, ...extra) => run('sanad.mjs', ['start', '--repo', fx.top, '--notes', fx.notes, ...extra], fx.top);
const taskOf = (fx) => JSON.parse(fs.readFileSync(path.join(fx.notes, 'task.json'), 'utf8'));

test('[T1.2] the engine comes from the owner setting sanad.engine and is not asked', () => {
  const fx = repo();
  git(fx.top, 'config', 'sanad.engine', 'codex');
  const r = start(fx);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /^ENGINE: codex — from the owner's setting sanad\.engine; not asked$/m);
  assert.doesNotMatch(r.out, /Which engine/);
  assert.equal(taskOf(fx).engine, 'codex');
  assert.equal(fs.readFileSync(path.join(fx.notes, 'engine.txt'), 'utf8').trim(), 'codex');
});

test('[T1.2] with no setting the engine is asked; a value that is not claude or codex counts as not set', (t) => {
  // 2026-12-12 (PR 3 item 1, D3): the engine is asked only where Codex is on the machine (`codex` on PATH and its home);
  // without it the engine is Claude, not asked (pr3-engine-no-codex.test.mjs). A fake Codex makes this machine one with it.
  const fake = path.join(root, 'codex-bin');
  fs.mkdirSync(path.join(fake, 'home'), { recursive: true });
  fs.writeFileSync(path.join(fake, process.platform === 'win32' ? 'codex.cmd' : 'codex'), process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const was = [env[key], env.SANAD_CODEX_HOME];
  env[key] = [fake, env[key] || ''].join(path.delimiter);
  env.SANAD_CODEX_HOME = path.join(fake, 'home');
  t.after(() => { env[key] = was[0]; if (was[1] === undefined) delete env.SANAD_CODEX_HOME; else env.SANAD_CODEX_HOME = was[1]; });
  const none = repo();
  const a = start(none);
  assert.equal(a.status, 0, a.out + a.err);
  assert.match(a.out, /^ENGINE: not set — ask the owner "Which engine for this task\?"/m);
  assert.equal(taskOf(none).engine, undefined);
  const bad = repo();
  git(bad.top, 'config', 'sanad.engine', 'gpt');
  const b = start(bad);
  assert.match(b.out, /^ENGINE: not set — sanad\.engine is "gpt", not claude or codex/m);
  assert.equal(taskOf(bad).engine, undefined);
  // An explicit --engine wins over the setting.
  const given = repo();
  git(given.top, 'config', 'sanad.engine', 'codex');
  const c = start(given, '--engine', 'claude');
  assert.match(c.out, /^ENGINE: claude — given to start$/m);
  assert.equal(taskOf(given).engine, 'claude');
});

test('[T1.3] decide --kind mine prints the DECIDED line, saves it as the builder\'s, and needs a reason', () => {
  const fx = repo();
  fs.mkdirSync(fx.notes, { recursive: true });
  const r = run('notes.mjs', ['decide', '--kind', 'mine', '--words', 'one shared role helper', '--why', 'one list keeps every screen the same', '--notes', fx.notes], fx.top);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /^DECIDED: one shared role helper — one list keeps every screen the same$/m);
  const saved = JSON.parse(fs.readFileSync(path.join(fx.notes, 'decisions.json'), 'utf8')).decisions;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].kind, 'mine');
  assert.equal(saved[0].source, 'the builder (not the owner)');
  assert.deepEqual(saved[0].notes, []);
  // The same choice twice is one record.
  const again = run('notes.mjs', ['decide', '--kind', 'mine', '--words', 'one shared role helper', '--why', 'again', '--notes', fx.notes], fx.top);
  assert.match(again.out, /^ALREADY DECIDED: D1/m);
  // No reason, no choice, or note numbers: refused, nothing written.
  for (const args of [['--words', 'x'], ['--why', 'y'], ['--words', 'x', '--why', 'y', '--for', 'N1']]) {
    const bad = run('notes.mjs', ['decide', '--kind', 'mine', ...args, '--notes', fx.notes], fx.top);
    assert.equal(bad.status, 2, args.join(' ') + bad.out + bad.err);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx.notes, 'decisions.json'), 'utf8')).decisions.length, 1);
  // --why belongs to kind mine only.
  const why = run('notes.mjs', ['decide', '--kind', 'outside', '--words', 'separate PR please', '--why', 'x', '--notes', fx.notes], fx.top);
  assert.equal(why.status, 2);
  assert.match(why.err, /--why is for --kind mine only/);
});

test('[T1.8] the builder\'s own choice never closes a note as the owner\'s words', () => {
  const fx = repo();
  fs.mkdirSync(fx.notes, { recursive: true });
  run('notes.mjs', ['decide', '--kind', 'mine', '--words', 'keep the old export list', '--why', 'smaller change', '--notes', fx.notes], fx.top);
  const transcript = path.join(root, 'empty-session.jsonl');
  fs.writeFileSync(transcript, '');
  const r = run('notes.mjs', ['answer', '--user', 'N1', '--decision', 'D1', '--notes', fx.notes, '--transcript', transcript], fx.top);
  assert.equal(r.status, 2, r.out + r.err);
  assert.match(r.err, /D1 is the builder's own choice, not the owner's words: it closes no note/);
});

test('[T1.7] the PR text lists every DECIDED line; a reviewer brief does not call it the owner\'s', () => {
  const decisions = [
    { id: 'D1', kind: 'mine', words: 'one shared role helper', why: 'one list keeps every screen the same', notes: [] },
    { id: 'D2', kind: 'note', words: 'Known limit (Recommended)', question: 'Note 15', notes: ['N15'] },
  ];
  assert.deepEqual(mineLines(decisions), ['DECIDED: one shared role helper — one list keeps every screen the same (my choice; yours to overturn)']);
  const block = evidenceBlock({
    pins: [], notes: { known: true, all: [], open: [] }, decisions, git: { headTree: 't' }, testsOnly: false, switches: {}, switchHits: [],
    lane: 'small', proof: { done: false }, suite: {}, round: 0, pinAtHead: false,
  }).join('\n');
  assert.match(block, /^- DECIDED: one shared role helper — one list keeps every screen the same \(my choice; yours to overturn\)$/m);
  assert.match(block, /^- Decided by the user: Note 15 — the user said "Known limit \(Recommended\)"/m);
  const brief = decisionLines(decisions);
  assert.equal(brief.length, 1);
  assert.doesNotMatch(brief.join('\n'), /shared role helper/);
});

// The facts of a task after a review, for the printed steps.
const pin = (r) => ({ round: r, kind: 'full', commit: 'h1', ref: `refs/sanad/review/t/${r}` });
function facts(over = {}) {
  return {
    lane: 'medium', size: 'medium', testsOnly: false, round: 1, stop: 2, base: 'origin/staging',
    switches: { stopRound: '2', testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
    git: { head: 'h1', headTree: 't1', tree: 't1', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [pin(1)], lastPin: pin(1), pinAtHead: true,
    proof: { done: true, early: false, breaks: 2, entries: 1, progress: [], logs: [] },
    checks: { beforeProof: true }, suite: { done: true, receipt: {}, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h1', ...over,
  };
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const text = (f) => render(due(f), ctx, f).join('\n');

test('[T1.4][T1.5] a Question waits for the end list; the notes step asks nothing in the middle', () => {
  const open = [{ n: 6, kind: 'Question', text: 'one shared helper for all screens?' }];
  const f = facts({ notes: { known: true, all: open, open } });
  assert.deepEqual(waitsForOwner(f).map((x) => x.n), [6]);
  const out = text(f);
  assert.doesNotMatch(out, /ASK THE OWNER/);
  assert.doesNotMatch(out, /STEP notes\b/, 'a note that waits for the owner does not hold the notes step');
  const end = out.indexOf('STEP verdict');
  assert.ok(end >= 0, out);
  assert.doesNotMatch(out.slice(0, end), /notes\.mjs\S* ask\b/, 'no ask before the end');
  assert.match(out.slice(end), /notes\.mjs\S* ask --repo \/r --notes \/n/);
  assert.match(out, /ASK THE END LIST, once, in one message: the 1 note\(s\) above/);
});

// Review (2026-11-29, both reviewers): a Bug, a Blocker or a ticket line not met never waits for the owner, even when it
// asks a question or is graded a Question; it holds the notes step and the proof until it is fixed.
// 2026-12-08 (owner, last fix part 2, B4): "A Question never holds the proof or the re-check": a Question that names a
// ticket line waits for the end list too (it was fixed before); a ticket line not met is graded Bug by the reviewer.
test('[T2.1] a Bug that asks the owner is fixed, never put on the end list; a Question waits for the end list', () => {
  const open = [
    { n: 1, kind: 'Bug', text: 'the export crashes on a role named Constructor — fix now or a known limit?', asks: true },
    { n: 2, kind: 'Question', text: '[T2] the role does not follow a live switch: is that wanted?' },
    { n: 3, kind: 'Blocker', text: 'two saves at once', asks: true },
    { n: 4, kind: 'Question', text: 'one shared helper for all screens?' },
  ];
  const f = facts({ notes: { known: true, all: open, open } });
  assert.deepEqual(waitsForOwner(f).map((x) => x.n), [2, 4]);
  assert.match(text(f), /STEP notes/);
});

test('[T1.4] a fixable note holds the notes step and is never put to the owner', () => {
  const open = [{ n: 4, kind: 'Gap', text: 'the Settings odd-name case has no test' }];
  const f = facts({ round: 1, notes: { known: true, all: open, open } });
  assert.deepEqual(waitsForOwner(f), []);
  const out = text(f);
  assert.match(out, /STEP notes/);
  assert.match(out, /every note that can be fixed inside the ticket is fixed, never asked/);
  // 2026-12-12 (owner, PR 2 item 5, D5): no case goes to the owner at once any more; the safe default is recorded.
  // (Was 2026-12-08, B4: an undoable or pick-less choice was asked with ask --now.)
  assert.doesNotMatch(out, /ask --now|ask the owner at once/);
  assert.match(out, /A Question is never asked now/);
  assert.doesNotMatch(out, /END LIST|ASK THE OWNER/);
});

// 2026-12-12 (owner, PR 2 item 6): the stop round is retired: a Gap past any round is still fixed, not sent to the end list.
test('[T1.5] past any round a Gap is still fixed; no end list comes from a round count', () => {
  const open = [{ n: 15, kind: 'Gap', text: 'an empty first entry before Teacher shows the generic word (RARE)' }];
  const short = { ...pin(3), kind: 'recheck', short: true };
  const f = facts({ round: 2, pins: [pin(1), pin(2), short], lastPin: short, pinAtHead: false, git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false }, selfRead: 'h2', notes: { known: true, all: open, open } });
  const out = text(f);
  assert.doesNotMatch(out, /FOR THE END LIST/);
  assert.match(out, /still to fix and answer \(notes\.mjs answer\): NOTE 15/);
  assert.doesNotMatch(out, /ASK THE OWNER/);
});

test('[T1.1] the size step keeps the one stop before code and names the DECIDED line for later choices', () => {
  const f = facts({ has: { lines: true, places: true, siblings: true, check: true, size: false, breaks: true }, pins: [], lastPin: null, pinAtHead: false });
  const out = text(f);
  // 2026-12-12 (owner, PR 2 item 5, D5): the plan is the one stop and the only place for a question.
  assert.match(out, /the plan with the PR plan and any design choice in it: the one stop before code, and the only place for a question to the owner; wait for the go/);
  assert.match(out, /DECIDED: <choice> — <reason> \(notes\.mjs decide --kind mine\)/);
});

// 2026-11-30 (light path B task 2, review): notes past a reviewer's five are set aside for the end list from the start
// (state 'end-list', closed for the guards). With no other open note the end of the path still prints `notes.mjs ask`.
test('[light B] notes past the reviewer\'s five keep the end-list ask, also with nothing else open', () => {
  const later = [{ n: 6, kind: 'Gap', state: 'end-list', text: 'src/a6.ts:6 — input 6 — result 6' }, { n: 7, kind: 'Gap', state: 'end-list', text: 'also: a padded role' }];
  const f = facts({ notes: { known: true, all: later, open: [] } });
  const out = text(f);
  const end = out.indexOf('STEP verdict');
  assert.ok(end >= 0, out);
  assert.match(out.slice(end), /notes\.mjs\S* ask --repo \/r --notes \/n/);
  assert.match(out.slice(end), /2 note\(s\) past the reviewers' five wait for this list too/);
});
