// PR 3 item 1 (D1, D2): on a Claude task with no Codex on the machine, the other engine's seat is the second reviewer, a
// fresh `claude -p` process of its own agent, reading its own brief (<out>-second.md: the ticket, the full diff and the
// report shape only). With Codex on PATH and its home there, the plan is today's. Nothing here calls a model: the plans
// are written and read, never run.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dropCopy } from '../scripts/review-copy.mjs';
import { readPins } from '../scripts/notes-dir.mjs';
import * as reviewBrief from '../scripts/review-brief.mjs';

// A namespace import, so the old review-brief.mjs (no second brief) loads and each test fails on its assertion.
const needs = (name) => (...a) => { assert.equal(typeof reviewBrief[name], 'function', `review-brief.mjs has no ${name}`); return reviewBrief[name](...a); };
const buildSecondBrief = needs('buildSecondBrief');
const secondBriefPath = needs('secondBriefPath');

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'review-brief.mjs');
const roots = [];
test.after(() => { for (const r of roots) { try { dropCopy(r); } catch { /* a temp folder */ } } });
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';

// The machine as the test sets it: `codex: true` puts a stub codex (never run) on PATH with a Codex home; otherwise the
// Codex home is a folder that does not exist, so no codex the machine may have counts.
function machine({ codex = false, account } = {}) {
  const env = { ...process.env, SANAD_STATE_DIR: temp('pr3-second-state-') };
  delete env.SANAD_ACCOUNT_MODELS;
  if (account !== undefined) env.SANAD_ACCOUNT_MODELS = account;
  if (codex) {
    const bin = temp('pr3-second-bin-');
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
    env[PATH_KEY] = bin + path.delimiter + (env[PATH_KEY] || '');
    env.SANAD_CODEX_HOME = temp('pr3-second-codex-home-');
  } else env.SANAD_CODEX_HOME = path.join(temp('pr3-second-nocodex-'), 'missing');
  return env;
}

// A repository with one task commit on a branch off main, and a notes folder outside it with every input.
function fixture(env) {
  const root = temp('pr3-second-');
  roots.push(root);
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes');
  fs.mkdirSync(repo); fs.mkdirSync(notes);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); };
  write('a.js', 'export const valueOfA = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'task');
  write('a.js', 'export const valueOfA = 2;\n');
  git('add', '-A'); git('commit', '-qm', 'task');
  fs.writeFileSync(path.join(notes, 'ticket.md'), 'The value of A must be two.\n');
  fs.writeFileSync(path.join(notes, 'lines.md'), '- The value of A must be two.\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] the value is 2\n- [design] keep it a constant\n');
  fs.writeFileSync(path.join(notes, 'none.md'), '');
  const places = path.join(notes, 'places.md');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'valueOfA', '--out', places], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  const run = (...extra) => spawnSync(process.execPath, [script, '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), ...extra], { encoding: 'utf8', windowsHide: true, env });
  const read = (name) => fs.readFileSync(path.join(notes, name), 'utf8');
  return { repo, notes, git, write, run, read, head: () => git('rev-parse', 'HEAD') };
}

test('no Codex on the machine: the other engine is the second reviewer, a claude -p line to second-review.md, and no codex exec; with Codex, today\'s line', () => {
  const f = fixture(machine());
  const r = f.run('--pin');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const launch = f.read('launch.md');
  assert.doesNotMatch(launch, /codex exec/);
  assert.match(launch, /^Engine: Claude — the reviewers below are Claude agents; Codex is not on this machine, so the second reviewer \(a fresh claude -p process, never on Opus\) is the one other engine\.$/m);
  assert.match(launch, /^## Second reviewer \(Claude, the other engine\) — Bash, run_in_background \(claude -p\)$/m);
  const line = launch.split('\n').find((l) => l.includes('--agent sanad:second-reviewer '));
  assert.ok(line, launch);
  assert.match(line, /claude -p --plugin-dir "[^"]+" --agent sanad:second-reviewer --permission-mode plan "You are the independent reviewer — SECOND REVIEWER, a fresh process\. Read and follow only the brief at [^"]*brief-second\.md\./);
  assert.match(line, / > "[^"]+\/second-review\.md" 2> "[^"]+\/second-review\.log"$/);
  assert.match(r.stdout, /^SECOND: .*brief-second\.md · sanad:second-reviewer \(/m);
  // The seat name stays `other engine`: the review store and the push guard see nothing new.
  assert.deepEqual(readPins(f.notes).at(-1).seats, ['fresh eyes', 'other engine']);
  // Codex on PATH with its home: today's Codex line and no second reviewer (an unchanged case, asserted after the new one).
  const c = fixture(machine({ codex: true }));
  const rc = c.run('--pin');
  assert.equal(rc.status, 0, rc.stdout + rc.stderr);
  const plan = c.read('launch.md');
  assert.match(plan, /^Engine: Claude — the reviewers below are Claude agents; Codex is the one other engine\.$/m);
  assert.match(plan, /## Fresh eyes \(Codex\) — Bash, run_in_background\n\n```bash\ncd "[^"]+" && codex exec -s read-only -c model_reasoning_effort="xhigh" -C "[^"]+" -o "[^"]+codex-review\.md"/);
  assert.doesNotMatch(plan, /second-review|sanad:second-reviewer/);
  assert.equal(fs.existsSync(path.join(c.notes, 'brief-second.md')), false);
  assert.doesNotMatch(rc.stdout, /^SECOND:/m);
});

test('the second brief holds the ticket, the full diff and the report shape; no places, Check lines, design or notes path', () => {
  const f = fixture(machine());
  assert.equal(f.run('--pin').status, 0);
  const second = f.read('brief-second.md');
  assert.match(second, /^You are the second reviewer\. Read-only: no builds, no tests, no edits\. Find the bug, then try to break the work\. Report: `RECOMMEND: PASS\|FAIL` first, then the NOTES block/);
  assert.match(second, /The value of A must be two\./);
  assert.match(second, /^-export const valueOfA = 1;$/m);
  assert.match(second, /^\+export const valueOfA = 2;$/m);
  assert.ok(second.includes(`\`git diff ${f.git('merge-base', 'main', 'HEAD')} ${f.head()}\``), 'the pinned commit against the base');
  for (const gone of [/## Places/, /## Check/, /\[T1\]|C1\./, /design/i, /places\.md|check\.md|lines\.md/, /## Rules/, /Problems outside the ticket/]) assert.doesNotMatch(second, gone);
  assert.equal(second.includes(f.notes), false, 'the notes folder is never named');
  assert.equal(secondBriefPath('C:/n/brief.md'), 'C:/n/brief-second.md');
  // Built alone, it says so when the diff cannot be read, never shows an empty change as none.
  assert.match(buildSecondBrief({ repo: 'R', branch: 'b', ticket: 'T', diff: { diff: '', failed: 'ENOENT', untracked: [], range: 'x y' } }), /The diff could not be read here \(ENOENT\): read it yourself with `git diff x y`\./);
});

test('no Fable in the account: the Sonnet second reviewer; neither Fable nor Sonnet: a blocker line, never an Opus seat', () => {
  const sonnet = fixture(machine({ account: 'opus,sonnet' }));
  assert.equal(sonnet.run('--pin').status, 0);
  const launch = sonnet.read('launch.md');
  assert.match(launch, /claude -p --plugin-dir "[^"]+" --agent sanad:second-reviewer-sonnet --permission-mode plan "/);
  assert.match(launch, /^\(The second reviewer: Fable is not in the account: the second reviewer runs on Sonnet\. Codex is not on this machine\.\)$/m);
  const blocked = fixture(machine({ account: 'opus' }));
  const r = blocked.run('--pin');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^SECOND REVIEWER BLOCKED: neither Fable nor Sonnet is in this account/m);
  const plan = blocked.read('launch.md');
  assert.match(plan, /^## Second reviewer \(Claude, the other engine\) — blocked\n\nSECOND REVIEWER BLOCKED: /m);
  assert.doesNotMatch(plan, /--agent sanad:second-reviewer|codex exec/);
  assert.equal(fs.existsSync(path.join(blocked.notes, 'brief-second.md')), false);
});

test('a large fix with no Codex: the second reviewer reads the fix\'s own second brief once, into second-bigfix-<round>.md', () => {
  const f = fixture(machine());
  assert.equal(f.run('--pin').status, 0);
  const a = f.head();
  f.write('a.js', 'export const valueOfA = 2;\n' + Array.from({ length: 200 }, (_, i) => `export const n${i} = ${i};`).join('\n') + '\n');
  f.git('commit', '-qam', 'big fix');
  const b = f.head();
  const r = f.run('--recheck');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^LARGE FIX: /m);
  const launch = f.read('launch.md');
  assert.doesNotMatch(launch, /codex exec|codex-bigfix/);
  assert.equal((launch.match(/^## Large fix, the second reviewer \(Claude, the other engine\), once — Bash, run_in_background \(claude -p\)$/gm) || []).length, 1, launch);
  assert.match(launch, /--agent sanad:second-reviewer --permission-mode plan "You are the independent reviewer — SECOND REVIEWER, a fresh process\. Read and follow only the brief at [^"]*brief-recheck-2-second\.md\.[^\n]* > "[^"]+\/second-bigfix-2\.md" 2> "[^"]+\/second-bigfix-2\.log"$/m);
  const second = f.read('brief-recheck-2-second.md');
  assert.ok(second.includes(`\`git diff ${a} ${b}\``), 'only the fix');
  assert.match(second, /The value of A must be two\./);
  assert.match(second, /^\+export const n199 = 199;$/m);
  assert.ok(readPins(f.notes).at(-1).seats.includes('other engine'));
});
