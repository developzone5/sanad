import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 2026-12-16 (Codex review PR 113, family 4: stale signal, items D6 and D7; round 3). The rule: a restart comes only from
// the run's own receipt: the task's suite (onAccepted answers true) whose command ended on its own with exit 0 while the
// tree Sanad read at its end differs from the one at its start is stale, and runs again in the same job. Anything else is
// the plain result: a failure stays failed, a tree not read at the end fails, and no other signal (no waiter, no hook)
// makes a run stale. Every file is in this test's own temp folder; the only processes it starts are the checks' commands.
delete process.env.SANAD_MACHINE_HELD;
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-stale-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const gitConfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const stale = await import('../scripts/stale-run.mjs');
const evidence = await import('../scripts/evidence.mjs');

function repo(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  return dir;
}

test('D7: a watched run that timed out while the code changed is a plain failed run, never stale, and is not run again', async () => {
  const dir = repo('d7');
  const out = path.join(root, 'd7-out');
  // The command changes the code (a new file) and then hangs until the time limit stops it.
  const script = "require('fs').writeFileSync('changed-' + Date.now() + '.txt', 'x'); setTimeout(() => {}, 60000);";
  let runs = 0;
  const run = (spec) => { runs++; return evidence.runCommand(spec); };
  const result = await stale.runFresh(run, { executable: process.execPath, args: ['-e', script], cwd: dir, outputRoot: out, timeoutMs: 10000, note: () => {}, onAccepted: () => true },
    { say: () => {} });
  assert.equal(result.status, 'failed', JSON.stringify({ status: result.status, reason: result.reason }));
  assert.equal(result.reason, 'Timed out');
  assert.equal(runs, 1, 'a run that ended for another reason is never started again');
});

// The suite's runs, through runFresh as the command line runs them; `said` keeps their lines.
async function suiteRuns(name, script, hooks = { onAccepted: () => true }) {
  const dir = repo(name), said = [];
  let runs = 0;
  const result = await stale.runFresh((spec) => { runs++; return evidence.runCommand(spec); },
    { executable: process.execPath, args: ['-e', script], cwd: dir, outputRoot: path.join(root, name + '-out'), note: (l) => said.push(l), ...hooks }, { say: (l) => said.push(l) });
  return { result, runs, said, why: JSON.stringify({ status: result.status, reason: result.reason, said }) };
}

test('round 3: a suite run that passes while it changes the code is stale and runs again in the same job, on its own receipt alone', async () => {
  // The first run adds a file (the tree Sanad reads at its end differs); the next run finds it there and changes nothing.
  const s = await suiteRuns('r3-again', "const fs = require('fs'); if (!fs.existsSync('made.txt')) fs.writeFileSync('made.txt', 'x');");
  assert.equal(s.result.status, 'passed', s.why);
  assert.equal(s.runs, 2, s.why);
  assert.ok(s.said.some((l) => /^STALE RUN: the code changed while run [0-9a-f]{8} was going \(tree \w+ → \w+\); its result is not counted; it starts again on the new code$/.test(l)), s.why);
  assert.ok(s.said.some((l) => /^LEFTOVERS: run [0-9a-f]{8} — its command ended on its own /.test(l)) && !s.said.some((l) => /\bgone\b/.test(l)), s.why);
});

test('round 3: a suite run that fails while the code changed is failed, never stale, and is not run again', async () => {
  const s = await suiteRuns('r3-fail', "require('fs').writeFileSync('made-' + Date.now() + '.txt', 'x'); process.exit(1);");
  assert.equal(s.result.status, 'failed', s.why);
  assert.equal(s.runs, 1, s.why);
});

test('round 3: a tree Sanad cannot read at the end fails the run, never stale', async () => {
  const s = await suiteRuns('r3-unread', "require('fs').rmSync('.git', { recursive: true, force: true });");
  assert.equal(s.result.status, 'failed', s.why);
  assert.equal(s.result.reason, 'Cannot capture the Git source tree after verification.', s.why);
  assert.equal(s.runs, 1, s.why);
});

test('round 3: no hook but the receipt decides: a stop request handed in is ignored, and a run on unchanged code passes', async () => {
  const s = await suiteRuns('r3-hook', 'setTimeout(() => {}, 2500);', { onAccepted: () => true, stopWhen: () => 'tree a → b', onRun: () => {} });
  assert.equal(s.result.status, 'passed', s.why);
  assert.equal(s.runs, 1, s.why);
});

test('round 3: a run that is not the task suite is never stale: changed code fails it', async () => {
  const s = await suiteRuns('r3-plain', "require('fs').writeFileSync('made.txt', 'x');", {});
  assert.equal(s.result.status, 'failed', s.why);
  assert.equal(s.result.reason, stale.SOURCE_CHANGED, s.why);
  assert.equal(s.runs, 1, s.why);
});

test('round 3: code that moves under every run ends with no result after the last restart', async () => {
  const s = await suiteRuns('r3-moving', "require('fs').writeFileSync('made-' + Date.now() + '-' + Math.random() + '.txt', 'x');");
  assert.equal(s.result.status, 'stale', s.why);
  assert.equal(s.runs, stale.MAX_RESTARTS + 1, s.why);
  assert.ok(s.said.some((l) => /^STALE RUN: .*; no result is counted$/.test(l)), s.why);
});
