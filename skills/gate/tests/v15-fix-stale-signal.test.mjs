import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 2026-12-16 (Codex review PR 113, family 4: stale signal, items D6 and D7). The rule: once any look sees other code than
// the run's start tree (or cannot read the tree), the run is stale for good; the code going back to the start tree never
// clears it. A run that ended for another reason (Cancelled, Timed out, a log error) is a plain failed run and is never
// started again. Every file is in this test's own temp folder; the only process it starts is the check's own command.
delete process.env.SANAD_MACHINE_HELD;
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-stale-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const gitConfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const stale = await import('../scripts/stale-run.mjs');
const evidence = await import('../scripts/evidence.mjs');

const A = 'a'.repeat(40), B = 'b'.repeat(40);

test('D6: a run the waiter saw on other code stays stale when the code goes back to its start tree', () => {
  const wait = path.join(root, 'd6-suite-wait.json');
  const write = (r) => fs.writeFileSync(wait, JSON.stringify({ kind: 'sanad-suite-wait', runId: 'run-1', startedAt: new Date().toISOString(), doneAt: null, waits: [], ...r }));
  const read = () => JSON.parse(fs.readFileSync(wait, 'utf8'));
  write({});
  const w = stale.staleWatch(wait, () => A);   // the code is back at the run's start tree
  w.onRun({ runId: 'run-1', toplevel: root, tree: A, child: null });
  assert.equal(w.stopWhen('run-1'), '', 'no request: the run goes on');
  write({ ...read(), restart: { runId: 'run-1', tree: B, at: new Date().toISOString() } });
  assert.notEqual(w.stopWhen('run-1'), '', 'the waiter saw tree B: the run stops though the code is back at A');
  assert.equal(read().restart.runId, 'run-1', 'the request is never cleared');
  assert.equal(w.stopWhen('run-2'), '', 'a request names one run only');
});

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
  const wait = path.join(root, 'd7-suite-wait.json');
  const result = await stale.runFresh(run, { executable: process.execPath, args: ['-e', script], cwd: dir, outputRoot: out, timeoutMs: 10000, note: () => {} },
    { waitFile: wait, treeOf: evidence.sourceTree, say: () => {} });
  assert.equal(result.status, 'failed', JSON.stringify({ status: result.status, reason: result.reason }));
  assert.equal(result.reason, 'Timed out');
  assert.equal(runs, 1, 'a run that ended for another reason is never started again');
});
