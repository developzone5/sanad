import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-15 (owner, 1.5.0 item 37: "If a service fails to start, there is no run and no failed record") and item 46 ("a
// result from an older commit is never waited for and never counted"): an evidence.mjs run that never started because a
// service of the task could not start (its one line "REMOTE SERVICES: …; the run was not started", no receipt), and a run
// whose code kept changing under it ("STALE RUN: …; no result is counted", no receipt), are no failed check in the session
// record the push guard reads. A run with no receipt and any other text is still a failed check, as before. The real
// session scan reads a session log built as the host writes it, in this test's own temp folder.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-notstarted-'))).replace(/\\/g, '/');
const repo = root + '/repo', state = root + '/state';
for (const d of [repo + '/src', state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = state;
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const evidence = path.resolve(hooks, '..', 'skills', 'gate', 'scripts', 'evidence.mjs').replace(/\\/g, '/');

let seq = 0, runs = 0;
const at = () => new Date(Date.now() - 600000 + (++seq) * 1000).toISOString();
const call = (id, name, input) => ({ type: 'assistant', cwd: repo, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const done = (id, content, isError) => ({ type: 'user', cwd: repo, timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
const edit = () => { const id = 'e' + ++seq; return [call(id, 'Edit', { file_path: repo + '/src/App.ts' }), done(id, 'File updated.', false)]; };
const check = (output) => { const id = 'b' + ++seq; return [call(id, 'Bash', { command: `node "${evidence}" --spec "${root}/gate-check.json"` }), done(id, 'Exit code 1\n' + output, true)]; };
const scanOf = (entries) => {
  const file = path.join(root, 'transcript-' + ++runs + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(file);
};

// 2026-12-16 (Codex review PR 113, family 1, A7): the push record is main's again. Such a run has no receipt, so nothing
// proves it did not run: it is a failed run for the push (lastFailedVerify), as on main; its line quiets the stop gate only
// (lastFailedVerifyStop).
test('[1.5.0 37] a run the second PC never started (a service of the task could not start) is no failed check for the stop gate; the push still counts it', () => {
  const r = scanOf([...edit(), ...check('REMOTE SERVICES: db could not start — exit 1; the run was not started')]);
  assert.equal(r.lastFailedVerifyStop, -1, 'no failed check at the stop for a run that never started');
  assert.ok(r.lastFailedVerify !== -1, 'the push counts a run with no receipt, as on main');
  // Control: the same run with any other text and no receipt is a failed check, as before.
  const control = scanOf([...edit(), ...check('EVIDENCE: the test command ended with exit 1')]);
  assert.ok(control.lastFailedVerify !== -1, 'a run that ran and failed is still counted');
  assert.ok(control.lastFailedVerifyStop !== -1, 'and the stop gate counts it too');
});

test('[1.5.0 46] a stale run (the code changed under it; no result is counted) is no failed check for the stop gate; the push still counts it', () => {
  const r = scanOf([...edit(), ...check('STALE RUN: the code changed 3 times while the suite ran; no result is counted')]);
  assert.equal(r.lastFailedVerifyStop, -1, 'no failed check at the stop for a stale run');
  assert.ok(r.lastFailedVerify !== -1, 'the push counts a run with no receipt, as on main');
  // Control: the words inside a longer line do not count; only the plain whole line does.
  const control = scanOf([...edit(), ...check('note: STALE RUN: the code changed; no result is counted (quoted)')]);
  assert.ok(control.lastFailedVerifyStop !== -1, 'a line that only quotes the words is still a failed check');
});
