import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-21 (owner, 1.6.5 item 6): "a proof record PROVED on this exact tree, or a red check passed on it, counts as the
// passing run of that side's changed tests". One background command ran the page proof and then the server proof, each
// `node $G/red-proof.mjs … 2>&1 | grep …`; both run records said PROVED, green, on one unchanged tree, and
// `notes.mjs answer … fixed` was still refused twice: the scanner read a proof only when it was the single check of its
// command, so neither proof's record was looked up and no passing run after the fix was seen. These tests rebuild that
// shape in a fake session log, with fake run records in this test's own state folder (no real proof runs).
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-proof-fixed-'))));
const stateDir = root + '/state';
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir + '/proof/runs', { recursive: true });
fs.writeFileSync(stateDir + '/review-notes-since', '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const repo = root + '/shop', scripts = root + '/plugin/scripts', notesDir = root + '/notes';
fs.mkdirSync(repo + '/web/src', { recursive: true });
fs.mkdirSync(repo + '/.git');   // 2026-12-22: the proofs count only on the work tree the edits are in (editsAreIn)
fs.mkdirSync(notesDir, { recursive: true });
const TREE = 'a'.repeat(40), OTHER_TREE = 'b'.repeat(40);

// Each case gets its own hour, so the run records of one case never fall inside another case's launch window.
let hour = 0, k = 0;
function newCase() {
  const T0 = Date.UTC(2026, 11, 21, 0, 0, 0) + (++hour) * 3600 * 1000;
  const at = (n) => new Date(T0 + n * 1000).toISOString();
  const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), cwd: repo, ...rest });
  const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
  const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
  return { T0, at, msg, call, result };
}
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:';
const REVIEWER = { subagent_type: 'independent-reviewer', prompt: 'You are the independent reviewer (read-only). Review the diff.' };
const BUG = 'RECOMMEND: FAIL\n\nNOTES:\nBug | web/src/cards.ts:4 | a section shared by two teachers | counted twice\nEND NOTES';
function reviewed(c, n) {
  const id = 'rv' + (++k);
  return [c.call(id + '-call', 'Agent', { description: 'x', run_in_background: true, ...REVIEWER }, n),
    c.result(id + '-call', 'Async agent launched successfully.', n, { isAsync: true, status: 'async_launched', agentId: id }),
    { type: 'attachment', timestamp: c.at(n + 1), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
      origin: { kind: 'peer', from: id, senderTaskId: id, name: 'x' },
      prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + BUG.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } }];
}
// The fix: an Edit of a code file of the repository. 2026-12-22 (Codex second read of 1.6.5): it named a folder that is
// nowhere, and proofs of another repository closed the note; now the scanner looks for the edited file's own work tree.
function edit(c, n) {
  const id = 'e' + (++k);
  return [c.call(id, 'Edit', { file_path: repo + '/web/src/cards.ts', old_string: 'a', new_string: 'b' }, n), c.result(id, 'The file has been updated successfully.', n)];
}
const say = (c, text, n) => c.msg('assistant', [{ type: 'text', text }], n);
const FIXED = 'NOTE 1: fixed — a shared section counts once per teacher; test cards [C3] two teachers, one count each';

// The two proofs of the trial's command: the page side (old code and breaks) and the server side (breaks, a filter whose
// quoted value holds a `|`). Their arguments as the run records keep them (red-proof's process.argv.slice(2)).
const PAGE = ['--repo', '.', '--old', 'ba77d151', '--files', 'web/src/cards.ts', '--breaks', notesDir + '/breaks-page.json', '--then-green',
  '--parallel', '3', '--cwd', 'web', '--log', notesDir + '/red-page.log', '--', 'node', 'node_modules/vitest/vitest.mjs', 'run', 'src/cards.test.ts'];
const SERVER = ['--repo', '.', '--breaks', notesDir + '/breaks-server.json', '--then-green', '--parallel', '4', '--cwd', 'Api', '--log', notesDir + '/red-server.log',
  '--', 'dotnet', 'test', 'Api.Tests', '-c', 'Release', '--filter', 'FullyQualifiedName~PendingTasks|FullyQualifiedName~MyClassesHttpTests'];
const shellWords = (args) => args.map((a) => (/[|\s]/.test(a) ? '"' + a + '"' : a.replace(notesDir, '$N'))).join(' ');
const proofPart = (args) => `node $G/red-proof.mjs ${shellWords(args)} 2>&1 | grep "RED-PROOF\\|✗"`;
const trialCommand = (parts) => `cd ${repo}; G=${scripts}; N=${notesDir}; ` + parts.join('; ');
const PROVED_PAGE = 'RED-PROOF: PROVED ✓ — red on the old code, 14 break(s) caught, green on the fix; files restored.';
const PROVED_SERVER = 'RED-PROOF: PROVED ✓ — 19 break(s) caught, green on the fix; files restored.';

// A run record as run-record.mjs writes it, at <state>/proof/runs/<start ms>-<pid>.json.
function record(c, args, from, to, fields = {}) {
  const pid = 1000 + (++k);
  const r = { v: 1, argv: args, cwd: repo, startedAt: c.at(from), endedAt: c.at(to), exit: 0, green: 'passed', treeStart: TREE, treeEnd: TREE, verdict: PROVED_PAGE, ...fields };
  fs.writeFileSync(`${stateDir}/proof/runs/${c.T0 + from * 1000}-${pid}.json`, JSON.stringify(r, null, 2) + '\n');
}
// The background command: its launch at n, the host's "running in background" result, and its finish notice at done,
// whose output file holds only what the grep let through (no GREEN line, so the result alone proves nothing).
function background(c, command, n, done, shown = [PROVED_PAGE, PROVED_SERVER]) {
  const id = 'b' + (++k), task = 'task' + k, out = root + '/' + task + '.output';
  fs.writeFileSync(out, shown.join('\n') + '\n');
  return [c.call(id, 'Bash', { command, run_in_background: true, description: 'Run the page proof, then the server proof' }, n),
    c.result(id, `Command running in background with ID: ${task}. Output is being written to: ${out}`, n, { backgroundTaskId: task }),
    c.msg('user', `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>${out}</output-file>\n<status>completed</status>\n<summary>Background command "Run the page proof, then the server proof" completed (exit code 0)</summary>\n</task-notification>`, done)];
}
// Both proofs of the trial, in one command launched at n: page 1..60 s after the launch, server 61..110 s, notice at 111 s.
function bothProofs(c, n, page = {}, server = {}) {
  record(c, PAGE, n + 1, n + 60, page);
  record(c, SERVER, n + 61, n + 110, { verdict: PROVED_SERVER, ...server });
  return background(c, trialCommand([proofPart(PAGE), proofPart(SERVER)]), n, n + 111);
}
const scanOf = (entries) => {
  const f = root + '/t' + (++k) + '.jsonl';
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
};
const outcomes = (entries) => scanOf(entries).reviewNotes.map((x) => x.outcome);

test('two proofs in one background command, both PROVED on one unchanged tree after the fix, close a fixed note', () => {
  const c = newCase();
  const entries = [...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20)];
  const r = scanOf([...entries, say(c, FIXED, 200)]);
  assert.deepEqual(r.reviewNotes.map((x) => x.outcome), ['fixed'], JSON.stringify(r.reviewNotes));
  // notes.mjs answer --fixed asks the same rule (openNotesAfter) before the line is written.
  assert.deepEqual(scan.openNotesAfter(scanOf(entries), FIXED), [], 'notes.mjs answer --fixed reads it as closed');
  // The stop gate sees the passing run after the last edit too (it asked for the changed tests a third time).
  const s = scanOf(entries);
  assert.ok(s.lastVerify > s.lastEdit, `lastVerify ${s.lastVerify} after lastEdit ${s.lastEdit}`);
});

test('two red checks in one command, each passed on one unchanged tree after the fix, close a fixed note', () => {
  const c = newCase();
  const red = 'RED-PROOF: RED CHECK ✓ — all 3 new tests fail on the old code, and all pass on the fix. No break ran: it runs once, on the final commit, with the last review; files restored.';
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, { verdict: red }, { verdict: red }), say(c, FIXED, 200)]), ['fixed']);
});

test('a proved proof never closes a fixed note when no code changed after the note', () => {
  const c = newCase();
  const r = scanOf([...edit(c, 1), ...reviewed(c, 5), ...bothProofs(c, 20), say(c, FIXED, 200)]);
  assert.deepEqual(r.reviewNotes.map((x) => x.outcome), [null]);
  assert.match(r.reviewNotes[0].problem, /^a fixed line needs a code change and a passing test after the note/);
});

test('a proof whose tree changed while it ran is no passing run for a fixed note', () => {
  const c = newCase();
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, {}, { treeEnd: OTHER_TREE }), say(c, FIXED, 200)]), [null], 'tree changed');
  const d = newCase();
  assert.deepEqual(outcomes([...reviewed(d, 1), ...edit(d, 10), ...bothProofs(d, 20, { treeStart: '', treeEnd: '' }), say(d, FIXED, 200)]), [null], 'no tree');
});

test('proofs that ran before the fix edit are no passing run after it', () => {
  const c = newCase();
  assert.deepEqual(outcomes([...reviewed(c, 1), ...bothProofs(c, 5), ...edit(c, 130), say(c, FIXED, 200)]), [null]);
});

test('a failed proof beside a proved one never counts for a fixed note', () => {
  const c = newCase();
  const notRed = { exit: 1, verdict: 'RED-PROOF: NOT RED ✗ — 1 break(s) not caught; files restored.' };
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, {}, notRed), say(c, FIXED, 200)]), [null], 'exit 1');
  const d = newCase();
  assert.deepEqual(outcomes([...reviewed(d, 1), ...edit(d, 10), ...bothProofs(d, 20, { green: 'failed', exit: 1, treeEnd: '' }), say(d, FIXED, 200)]), [null], 'green failed');
  const e = newCase();
  assert.deepEqual(outcomes([...reviewed(e, 1), ...edit(e, 10), ...bothProofs(e, 20, {}, { verdict: 'RED-PROOF: ENVIRONMENT — the database did not answer' }), say(e, FIXED, 200)]), [null], 'not proved');
  // Stopped after its PROVED line (exit 2: a stop or a restore problem): its exit code says it did not end well.
  const f = newCase();
  assert.deepEqual(outcomes([...reviewed(f, 1), ...edit(f, 10), ...bothProofs(f, 20, {}, { exit: 2 }), say(f, FIXED, 200)]), [null], 'exit 2');
});

test('a part run of a proof never counts for a fixed note', () => {
  const c = newCase();
  const part = { partial: true, verdict: 'RED-PROOF: PARTIAL ✓ — 2 of 19 break(s) caught' };
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, {}, part), say(c, FIXED, 200)]), [null], 'partial verdict');
  const d = newCase();
  assert.deepEqual(outcomes([...reviewed(d, 1), ...edit(d, 10), ...bothProofs(d, 20, {}, { partial: true }), say(d, FIXED, 200)]), [null], 'partial record');
});

test('a proof of the command with no run record of its own never counts for a fixed note', () => {
  const c = newCase();
  record(c, PAGE, 21, 80);   // only the page proof left a record
  const entries = background(c, trialCommand([proofPart(PAGE), proofPart(SERVER)]), 20, 131);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});

test('a test run beside the proofs in one command keeps the old rule: the proof records do not make it a pass', () => {
  const c = newCase();
  record(c, PAGE, 21, 80);
  // Even a stray proved record whose arguments are the test run's own words does not make that run a proof.
  record(c, ['--', '--run', 'web'], 81, 120);
  const entries = background(c, trialCommand([proofPart(PAGE), 'npm test -- --run web 2>&1 | tail -3']), 20, 131, [PROVED_PAGE]);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});

test('the same proof twice in one command, with two records of the same arguments, never counts', () => {
  const c = newCase();
  record(c, PAGE, 21, 60);
  record(c, PAGE, 61, 110);
  const entries = background(c, trialCommand([proofPart(PAGE), proofPart(PAGE)]), 20, 131, [PROVED_PAGE, PROVED_PAGE]);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});

test('a proof record from outside the command\'s launch and result never counts', () => {
  const c = newCase();
  record(c, PAGE, 21, 60);
  record(c, SERVER, 61, 150, { verdict: PROVED_SERVER });   // ended after the command's result came
  const entries = background(c, trialCommand([proofPart(PAGE), proofPart(SERVER)]), 20, 120);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});
