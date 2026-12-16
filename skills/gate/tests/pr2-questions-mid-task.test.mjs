// 2026-12-12 (owner, PR 2 item 5: "Never end a turn with a step left to do. Accept the owner's short reply. No question in
// the middle of a task: questions come at the plan stop only."; D5): each place that told the author to ask the owner in
// the middle of a task now takes the safe default and records it as a decision for the end list. The questions that
// belong to the plan stop say so.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-questions-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts').replace(/\\/g, '/');
const slash = (p) => String(p).replace(/\\/g, '/');

const pre = await import('../scripts/pre-review.mjs');
const plan = await import('../scripts/plan-places.mjs');
const check = await import('../scripts/note-check.mjs');
const project = await import('../scripts/project.mjs');

function repoWithChange() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'README.md'), 'one\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  fs.writeFileSync(path.join(repo, 'README.md'), 'two\n');
  return repo;
}
const OVER = 'ONE JOB: 512 logic lines in 31 code files, over about 400 lines or 30 files. Ask the user: "Split it, or keep it as one job?" Keep → node one-job.mjs --keep "<the user\'s exact words>"; split → show the PR plan.';
// A fake check run: every check passes but one job, which is over the line and not kept.
const fake = (c) => Promise.resolve({ ...c, code: c.name === 'one job' ? 1 : 0, out: c.name === 'one job' ? OVER : c.name === 'size' ? 'SIZE: tiny (diff) — docs, tests, texts or styles only' : '', ms: 1 });

test('[D5] one job over the line mid-task is not asked: pre-review keeps it as one job, saves the decision once, and passes', async () => {
  const repo = repoWithChange();
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const printed = [];
  const r = await pre.preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, notes, run: fake, print: (t) => printed.push(t) });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /✓ one job/);
  assert.match(r.text, /ONE JOB DECIDED: 512 logic lines in 31 code files — over the one-job line, not asked in the middle of the task: kept as one job \(the safe default\); saved as decision D1/);
  assert.doesNotMatch(r.text, /ask the owner|Ask the user/i);
  const saved = JSON.parse(fs.readFileSync(path.join(notes, 'decisions.json'), 'utf8')).decisions;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].kind, 'mine');
  assert.match(saved[0].words, /^kept as one job: over the one-job line/);
  assert.equal(saved[0].source, 'the builder (not the owner)');
  // A second run saves no second record.
  const again = await pre.preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, notes, run: fake, print: () => {} });
  assert.equal(again.ok, true);
  assert.match(again.text, /saved as decision D1/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'decisions.json'), 'utf8')).decisions.length, 1);
});

test('[D5] one job with no notes folder: passes and prints the one record command; a one-job usage error still fails', async () => {
  const repo = repoWithChange();
  const r = await pre.preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run: fake, print: () => {} });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /record it for the end list: node \S+notes\.mjs decide --kind mine --words "kept as one job: over the one-job line/);
  const broken = (c) => Promise.resolve({ ...c, code: c.name === 'one job' ? 2 : 0, out: c.name === 'one job' ? 'ONE JOB: not on a branch: a keep is saved per branch' : '', ms: 1 });
  const bad = await pre.preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run: broken, print: () => {} });
  assert.equal(bad.ok, false, 'only the over-the-line answer is decided; a broken check is not');
});

test('[D5] a size that grew is sized up, the safe default, and recorded: no owner\'s words asked for', () => {
  const [line] = pre.fixLines([{ name: 'size', code: 1, out: 'SIZE: medium (diff)\nSIZE GREW: small → medium. Add before review: a' }], { repo: '/r', base: 'origin/staging', notes: '/n' });
  assert.match(line, /^FIX size: do not stop to ask: size up, the safe default: node \S+sanad\.mjs size --repo \/r --notes \/n --files <the planned files> --up medium --fact /);
  assert.match(line, /decide --kind mine --words "sized up small → medium"/);
  assert.doesNotMatch(line, /owner/);
  const [job] = pre.fixLines([{ name: 'one job', code: 2, out: 'x' }], { repo: '/r', base: 'b', notes: '/n' });
  assert.doesNotMatch(job, /ask the owner/i);
});

// The places added after the go (plan-places.mjs): a safe default each, never "ask the owner".
function planFolder() {
  const dir = fs.mkdtempSync(path.join(root, 'plan-'));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(notes);
  for (const f of ['a.ts', 'c.ts', 'd.ts']) fs.writeFileSync(path.join(repo, 'src', f), 'const v = roleLabel(1);\n'.repeat(10));
  const places = (lines) => fs.writeFileSync(path.join(notes, 'places.md'), ['# Places that use what this change touches', '', `Repo: ${slash(repo)}`, 'Names: roleLabel', 'Searched: 2026-12-12T00:00:00.000Z', '', ...lines, ''].join('\n'));
  places(['P1 · roleLabel · src/a.ts · (file) · lines 1 → C1', 'P3 · roleLabel · src/c.ts · (file) · lines 7 → keep: fixing it changes the saved export file format for other teams']);
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the role shows in Arabic\n');
  plan.savePlan(notes);
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the role shows in Arabic\nC2. the badge shows the Arabic role\n');
  places(['P1 · roleLabel · src/a.ts · (file) · lines 1 → C1', 'P3 · roleLabel · src/c.ts · (file) · lines 7 → C1', 'P4 · roleLabel · src/d.ts · (file) · lines 3 → C2']);
  return notes;
}

test('[D5] a place added after the go is not asked: a keep: place goes back to the plan, a new place keeps its fix, each recorded as the builder\'s decision', () => {
  const notes = planFolder();
  const asks = plan.planFacts(notes, { gate }).asks;
  assert.ok(!asks.some((l) => /ASK THE OWNER|owner words/.test(l)), asks.join('\n'));
  assert.deepEqual(asks.filter((l) => l.startsWith(plan.ADDED_MARK)).map((l) => l.slice(plan.ADDED_MARK.length, plan.ADDED_MARK.length + 2)), ['P3', 'P4']);
  assert.ok(asks.includes('  safe default: follow the plan the owner said go to: undo this fix and close P3 with its keep: reason again'), asks.join('\n'));
  assert.ok(asks.includes("  safe default: keep the fix (the place has the ticket's own fault; left unfixed it would be a Blocker)"), asks.join('\n'));
  const record = asks.find((l) => l.includes('"P4 roleLabel added after the go: fixed'));
  assert.ok(record, asks.join('\n'));
  // The printed record command, run as printed, closes P4; P3 stays until its own record (or the undo).
  const words = /--words "([^"]+)"/.exec(record)[1];
  const r = spawnSync(process.execPath, [`${gate}/notes.mjs`, 'decide', '--kind', 'mine', '--words', words, '--why', 'the badge shows the same English role word', '--notes', notes], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = plan.planFacts(notes, { gate }).asks.filter((l) => l.startsWith(plan.ADDED_MARK));
  assert.equal(after.length, 1);
  assert.match(after[0], /^DECIDE, DO NOT ASK: P3 /);
});

test('[D5] the note check: a refuted K note and a product choice are recorded for the end list, never asked now', () => {
  assert.doesNotMatch(check.REFUTED_RULE_K, /ask the user now/i);
  assert.match(check.REFUTED_RULE_K, /not asked now: record each one .*decide --kind mine.*end list/);
  const rows = [{ n: 1, kind: 'Gap', text: 'src/a.ts:3 — x', verdict: 'REFUTED', label: 'REFUTED', evidence: 'src/a.ts:3 guards it already' }];
  const text = check.renderCheck({ brief: '/b', report: '/r', recorded: 'now', rows });
  assert.doesNotMatch(text, /ask the user with this evidence|a product choice goes to the user/);
  assert.match(text, /REFUTED: build no fix and do not ask now; record it .* for the end list/);
  assert.match(text, /a product choice is not asked now: take the safe default and record it/);
  assert.equal(check.END_LIST_MARK, 'FOR THE END LIST: ');
});

test('[D5] the project record\'s two questions go with the plan, at the plan stop, never mid-task', () => {
  const p = { record: { learnedAt: '2026-12-12T00:00:00.000Z', base: 'staging', baseFrom: 'git config sanad.integration', sanadBase: 'staging', sides: [], installs: [], node: {}, knownTimeouts: [], accounts: '', commands: {}, sharedValues: [] }, file: path.join(root, 'r.json'), old: [], top: path.join(root, 'no-such-folder') };
  const ask = project.projectLines(p).find((l) => /test accounts/.test(l));
  assert.ok(ask.startsWith('ASK the owner once, at the plan stop, in the plan message (never in the middle of the task): where are the browser check\'s test accounts?'), ask);
  assert.equal(project.PLAN_ASK, 'ASK the owner once, at the plan stop, in the plan message (never in the middle of the task): ');
});
