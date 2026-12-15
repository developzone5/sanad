import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-11 (owner, PR 1 item 5): runs meant to fail. At the stop, a failed run counts as a failed check (SG-FAILED) only
// when it failed for real:
//  - a proof that is red on purpose (NOT PROVED before any green run) is not; its green run failing (GREEN ✗), or a proof
//    that stopped (ENVIRONMENT, TIMEOUT …), still is;
//  - a stash bundle (`git stash push; <test>; git stash pop`) whose test failed is not, when the pop surely put the code
//    back; with a conflict or a failed cleanup it still is;
//  - a failure that a later pass of the same check (same folder, same command words) answers is not, even when the two
//    commands were written differently (`cd <repo> && npm test`, then `npm test` in the repo); a pass in another folder
//    answers nothing;
//  - while a helper of this work still runs, the stop passes quietly (its finish brings the gate back);
//  - a declared probe was meant to fail, so a pass claim after it is no claim lock (SG-CLAIM).
// The push guard's whole-command identity is unchanged: its field (lastFailedVerify) still holds each of these failures.
// The real stop-gate.js in a child process; real git repositories; state in a temp folder.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const redProof = path.resolve(hooks, '..', 'skills', 'gate', 'scripts', 'red-proof.mjs').replace(/\\/g, '/');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr1-fail-'))).replace(/\\/g, '/');
const repo = root + '/repo', other = root + '/other', state = root + '/state';
for (const d of [repo + '/src', other, state]) fs.mkdirSync(d, { recursive: true });
for (const d of [repo, other]) {
  execFileSync('git', ['init', '-q', d], { windowsHide: true });
  execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '--allow-empty', '-m', 'x'], { windowsHide: true });
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];
process.env.SANAD_STATE_DIR = state;   // the in-process scans below

let seq = 0;
const at = () => new Date(Date.now() - 600000 + (++seq) * 1000).toISOString();
const call = (id, name, input, cwd = repo) => ({ type: 'assistant', cwd, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const done = (id, content, isError = false, toolUseResult, cwd = repo) => ({ type: 'user', cwd, timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...(toolUseResult ? { toolUseResult } : {}) });
const say = (text) => ({ type: 'assistant', cwd: repo, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const edit = () => { const id = 'e' + ++seq; fs.writeFileSync(repo + '/src/App.ts', 'export const a = ' + seq + ';\n'); return [call(id, 'Edit', { file_path: repo + '/src/App.ts' }), done(id, 'File updated.')]; };
const shell = (command, output, { error = false, cwd = repo } = {}) => { const id = 'b' + ++seq; return [call(id, 'Bash', { command }, cwd), done(id, output, error, undefined, cwd)]; };
const proofCmd = `node "${redProof}" "--repo" "${repo}" "--old" "HEAD" "--files" "src/App.ts" "--then-green" "--" "npm" "test"`;
const proof = (text, exit) => shell(proofCmd, (exit ? `Exit code ${exit}\n` : '') + text, { error: exit !== 0 });
const helper = () => { const id = 'h' + ++seq; return [call(id, 'Agent', { description: 'Test designer', prompt: 'Write tests.', run_in_background: true }),
  done(id, 'Async agent launched successfully.', false, { isAsync: true, status: 'async_launched', agentId: 'helper-' + seq })]; };
const NPM_FAIL = 'Exit code 1\n# tests 4\n# pass 3\n# fail 1';
const NPM_PASS = '# tests 4\n# pass 4\n# fail 0';
const PUSH = 'GATE: PASS\n\n```\ngit push -u origin fix/probe\n```';

let runs = 0;
function write(entries) {
  const file = path.join(root, 'transcript-' + ++runs + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
}
function stop(entries, last = 'Done.') {
  const file = write(entries);
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: repo, windowsHide: true, timeout: 60000,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'mf' + runs, transcript_path: file, cwd: repo, stop_hook_active: false, last_assistant_message: last }) });
  assert.equal(r.status, 0, r.stderr);
  const o = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  return { decision: o.decision || 'allow', text: o.reason || o.systemMessage || '', raw: r.stdout };
}
const scanOf = (entries) => scan.scanTranscript(write(entries));

test('a proof red on purpose is no failed check at the stop; GREEN ✗ and a stopped proof still are', () => {
  const notProved = proof('RED-PROOF: NOT PROVED ✗ — the new test passes on the old code; files restored.', 1);
  const s = stop([...edit(), ...notProved]);
  assert.doesNotMatch(s.raw, /SG-FAILED/, s.text);
  assert.equal(s.decision, 'block', 'the code is still unverified');
  assert.match(s.text, /\(SG-UNVERIFIED\)$/);
  assert.ok(scanOf([...edit(), ...notProved]).lastFailedVerify !== -1, 'the push guard still counts the failed proof');
  // Controls: the green run failed, or the proof stopped for a reason that is not the code.
  const green = stop([...edit(), ...proof('  GREEN ✗ the tests fail on the fixed tree\nRED-PROOF: NOT PROVED ✗ — the fixed tree fails its own tests', 1)]);
  assert.match(green.text, /\(SG-FAILED\)$/);
  const stopped = stop([...edit(), ...proof('RED-PROOF: ENVIRONMENT ✗ — npm was not found; nothing ran', 6)]);
  assert.equal(stopped.decision, 'block');
  assert.match(stopped.text, /\(SG-FAILED\)$/);
});

test('a red stash bundle whose pop put the code back is no failed check at the stop; a failed restore still is', () => {
  const bundle = 'git stash push; dotnet test Backend.Tests.csproj; git stash pop';
  const restored = stop([...edit(), ...shell(bundle, 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nTEST_EXIT=1\nDropped refs/stash@{0} (0123456789abcdef0123456789abcdef01234567)\nCLEANUP_EXIT=0')]);
  assert.doesNotMatch(restored.raw, /SG-FAILED/, restored.text);
  const conflict = stop([...edit(), ...shell(bundle, 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCONFLICT (content): Merge conflict in src/App.ts', { error: true })]);
  assert.match(conflict.text, /\(SG-FAILED\)$/, 'control: the code may not be back');
  const cleanup = stop([...edit(), ...shell(bundle, 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=1')]);
  assert.match(cleanup.text, /\(SG-FAILED\)$/, 'control: the cleanup failed');
});

test('a later pass of the same check in the same folder answers a failure written another way; another folder does not', () => {
  const entries = [...edit(), ...shell(`cd ${repo} && npm test`, NPM_FAIL, { error: true }), ...shell('npm test', NPM_PASS)];
  const s = stop(entries);
  assert.equal(s.decision, 'allow', s.text);
  const r = scanOf(entries);
  // 2026-12-15 (owner, 1.5.0 item 36: "A failed run that is older than a later passing run of the same check on the
  // current final commit does not count against the push"): the pass came after every change, so the record the push
  // guard reads no longer counts the failure. The guard's own code is unchanged.
  assert.equal(r.lastFailedVerify, -1, 'a failure answered on the final code is not counted for the push');
  assert.equal(r.lastFailedVerifyStop, -1);
  // Control: a change after the pass leaves the failure counted for the push, as before.
  const changedAfter = scanOf([...entries, ...edit()]);
  assert.ok(changedAfter.lastFailedVerify !== -1, 'a pass before the last change answers nothing for the push');
  // Control: the failure was in another folder; the pass here does not answer it.
  const elsewhere = stop([...edit(), ...shell(`cd ${other} && npm test`, NPM_FAIL, { error: true }), ...shell('npm test', NPM_PASS)]);
  assert.equal(elsewhere.decision, 'block', elsewhere.text);
  assert.match(elsewhere.text, /\(SG-FAILED\)$/);
});

test('while a helper still runs, a stop after a failed check passes with no SG-FAILED message', () => {
  const s = stop([...edit(), ...shell('npm test', NPM_FAIL, { error: true }), ...helper()], 'Waiting for the test designer.');
  assert.equal(s.decision, 'allow', s.text);
  assert.doesNotMatch(s.raw, /SG-FAILED|SG-UNVERIFIED|SG-CLAIM/);
  // Control: with no helper running, the same failure holds the stop.
  assert.match(stop([...edit(), ...shell('npm test', NPM_FAIL, { error: true })], 'Waiting.').text, /\(SG-FAILED\)$/);
});

test('a declared probe that failed as expected is no claim lock on a pass claim', () => {
  const probe = say('PROBE EXPECTED: ' + JSON.stringify({ command: proofCmd, reason: 'Proves the PR under review lets a supervisor edit a class.' }));
  const s = stop([...edit(), ...proof('  GREEN ✗ the tests fail on the fixed tree\nRED-PROOF: NOT PROVED ✗', 1), probe], PUSH);
  assert.doesNotMatch(s.raw, /SG-CLAIM/, s.text);
  assert.equal(s.decision, 'allow', s.text);
  // Control: the same failure with no probe declared is a failed check.
  assert.match(stop([...edit(), ...proof('  GREEN ✗ the tests fail on the fixed tree\nRED-PROOF: NOT PROVED ✗', 1)], PUSH).text, /SG-FAILED|SG-CLAIM/);
});
