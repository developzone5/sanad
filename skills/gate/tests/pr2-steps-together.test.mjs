// 2026-12-12 (owner, PR 2 item 1, D1: "All checks start together right after the first commit"): the checks before the
// proof, the proof and the tests start together beside the reviews, and the round runs them at once; the old rule "the
// proof waits until the checks before the proof pass" is gone. Heavy jobs still take this PC's lock inside their own tool.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { roundPlan, due, render } from '../scripts/steps.mjs';
import { runCommand } from '../scripts/run-steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-steps-together-'))).replace(/\\/g, '/');
process.env.SANAD_STATE_DIR = root + '/state';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function facts(over = {}) {
  const base = {
    lane: 'small', size: 'small', testsOnly: false, last: false, round: 0, stop: 3, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    // No places list: its quick check would run first, on its own (it is a real tool, not part of these tests).
    has: { lines: true, places: false, siblings: true, check: true, size: true, breaks: false },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false, reviewReported: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { beforeProof: false },
    suite: { done: true, receipt: null, ci: "the PR's own checks", mark: '', focused: null, focusedRuns: ['node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json'] },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
    // 2026-12-16 (Codex review PR 113, family 22): the rests-on and promises stops are done only by their own ok record
    // (read from the notes as they are now), never because a commit exists: a task past its plan stop has both.
    restsOn: { ok: true }, promises: { ok: true },
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'b0', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const pinned = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
const kind = (l) => (/--before-proof/.test(l.text) ? 'before' : /red-proof/.test(l.text) ? 'proof' : /evidence\.mjs/.test(l.text) ? 'tests' : /review-brief/.test(l.text) ? 'brief' : l.text);

test('[D1] once the reviews read the commit, the checks before the proof, the proof and the tests are in separate chains of one batch', () => {
  const p = roundPlan(ctx, facts({ pins: [pinned], lastPin: pinned, pinAtHead: true }));
  assert.deepEqual(p.lines.map(kind), ['before', 'proof', 'tests']);
  const chains = p.lines.map((l) => l.chain);
  assert.ok(chains.every(Boolean), 'each line names its chain');
  assert.equal(new Set(chains).size, 3, 'three chains, so the three start together');
  assert.equal(p.pause, '');
  assert.deepEqual(p.waits, []);
});

test('[D1] the checks before the proof no longer hold the review brief: it comes first, then the pause', () => {
  const p = roundPlan(ctx, facts());
  assert.deepEqual(p.lines.map(kind).filter((k) => k !== 'places' && !/places\.mjs/.test(k)), ['brief']);
  assert.match(p.pause, /launch every line of \/n\/launch\.md in one message/);
});

test('[D1] next prints the checks before the proof, the proof and the review together, with no wait on the checks', () => {
  const f = facts({ checks: { beforeProof: false }, has: { places: true } });
  assert.deepEqual(due(f).map((s) => s.id), ['checks-before-proof', 'proof', 'review']);
  const out = render(due(f), ctx, f).join('\n');
  assert.doesNotMatch(out, /the proof waits until it passes|have not passed on this code/);
  // A fix commit after a review: the proof and the re-check are printed beside the checks.
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const g = facts({ pins: [pin], lastPin: pin, has: { places: true } });
  const fix = render(due(g), ctx, g).join('\n');
  assert.match(fix, /pre-review\.mjs --before-proof/);
  assert.match(fix, /red-proof\.mjs/);
  assert.match(fix, /review-brief\.mjs --recheck/);
});

// The round runner: a real one-commit repository, a fake sanad module that hands in the facts, and fake tools that each
// print two lines with a pause between them and log when they start and end.
function setup(name, { failProof = false } = {}) {
  const dir = `${root}/${name}`, repo = `${dir}/repo`, gate = `${dir}/gate`, notes = `${dir}/notes`, log = `${dir}/times.log`;
  for (const d of [repo, gate, notes]) fs.mkdirSync(d, { recursive: true });
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(repo + '/a.txt', '1\n'); git('add', 'a.txt'); git('commit', '-qm', 'base');
  const b0 = git('rev-parse', 'HEAD');
  fs.writeFileSync(repo + '/a.txt', '2\n'); git('commit', '-qam', 'fix: a');
  const fake = (who, code) => `import fs from 'node:fs';\nconst t = () => Date.now();\nfs.appendFileSync(${JSON.stringify(log)}, '${who} start ' + t() + '\\n');\nconsole.log('one ${who}');\nsetTimeout(() => { console.log('two ${who}'); fs.appendFileSync(${JSON.stringify(log)}, '${who} end ' + t() + '\\n'); process.exit(${code}); }, 700);\n`;
  for (const [file, who, code] of [['red-proof.mjs', 'proof', failProof ? 3 : 0], ['pre-review.mjs', 'before', 0], ['tests.mjs', 'tests', 0]]) fs.writeFileSync(`${gate}/${file}`, fake(who, code));
  const f = facts({ top: repo, base: b0, notesDir: notes, pins: [pinned], lastPin: pinned, pinAtHead: true,
    suite: { focusedRuns: [`node ${gate}/tests.mjs`] } });
  const c = { ...ctx, gate, repo, notes, base: b0, sides: [{ name: 'page', cwd: '', test: 'true', fixFiles: ['a.txt'] }] };
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => c, followFixFiles: () => [] };
  return { repo, notes, log, sanad };
}
const times = (log) => {
  const t = {};
  for (const l of fs.readFileSync(log, 'utf8').trim().split('\n')) { const [who, what, at] = l.split(' '); (t[who] ||= {})[what] = Number(at); }
  return t;
};

test('[D1] the round starts the checks, the proof and the tests at once, and prints each step whole', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const { repo, notes, log, sanad } = setup('together');
  const out = [];
  const code = await runCommand('round', { repo, notes, sanad }, (l) => out.push(l));
  assert.equal(code, 0, out.join('\n'));
  const t = times(log);
  assert.deepEqual(Object.keys(t).sort(), ['before', 'proof', 'tests']);
  const lastStart = Math.max(...Object.values(t).map((x) => x.start));
  const firstEnd = Math.min(...Object.values(t).map((x) => x.end));
  assert.ok(lastStart < firstEnd, `all three run at the same time: ${JSON.stringify(t)}`);
  assert.match(out.join('\n'), /^ROUND TOGETHER: 3 steps start at once: 1 \(checks before the proof\), 2 \(proof\), 3 \(tests\)/m);
  // Each step's lines stay together: its head, its two lines and its exit line, with no other step's line between.
  for (const who of ['before', 'proof', 'tests']) {
    const i = out.findIndex((l) => l === `  | one ${who}`);
    assert.ok(i > 0, out.join('\n'));
    assert.match(out[i - 1], /^RUN STEP \d+ \(/);
    assert.equal(out[i + 1], `  | two ${who}`);
    assert.match(out[i + 2], /^RUN STEP \d+ \([^)]*\): exit 0 in \d+ s$/);
  }
  assert.match(out.at(-1), /^ROUND DONE: 3 step\(s\) ran/);
});

test('[D1] a failed step among those started together stops the round once the others end, and names the step', async () => {
  const { repo, notes, log, sanad } = setup('one-fails', { failProof: true });
  const out = [];
  const code = await runCommand('round', { repo, notes, sanad }, (l) => out.push(l));
  assert.equal(code, 1, out.join('\n'));
  const t = times(log);
  for (const who of ['before', 'tests']) assert.ok(t[who] && t[who].end, `${who} still ran to its end`);
  const text = out.join('\n');
  assert.match(text, /^ROUND STOPPED at step 2 \(proof\): exit 3\./m);
  assert.doesNotMatch(text, /^ROUND STOPPED at step [13]/m);
  assert.doesNotMatch(text, /^ROUND DONE/m);
});
