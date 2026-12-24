import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-21 (Codex review of 1.6.5, A1-A4): a command of several red-proof runs counts as a passing run only in the plain
// certain case: each proof typed once, each record of that proof's own folder and words as typed, every record on one
// tree, a worker's too (2026-12-22; before, a worker's command of several proofs was no check at all). These tests rebuild each
// break of that rule in a fake session log, with fake run records in this test's own state folder (no real proof runs).
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-fix-scanner-'))));
const stateDir = root + '/state';
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir + '/proof/runs', { recursive: true });
fs.writeFileSync(stateDir + '/review-notes-since', '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const repo = root + '/shop', other = root + '/shop-other', scripts = root + '/plugin/scripts', notesDir = root + '/notes';
// 2026-12-22 (Codex second read of 1.6.5): real work trees, and the edit below is in one: the proofs count only on the work
// tree the edits are in (editsAreIn). Before, the edit named a folder that is nowhere.
for (const d of [repo + '/web/src', other + '/web/src', repo + '/.git', other + '/.git', notesDir]) fs.mkdirSync(d, { recursive: true });
const TREE = 'a'.repeat(40), OTHER_TREE = 'b'.repeat(40);

let hour = 0, k = 0;
function newCase() {
  const T0 = Date.UTC(2026, 11, 22, 0, 0, 0) + (++hour) * 3600 * 1000;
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
function edit(c, n) {
  const id = 'e' + (++k);
  return [c.call(id, 'Edit', { file_path: repo + '/web/src/cards.ts', old_string: 'a', new_string: 'b' }, n), c.result(id, 'The file has been updated successfully.', n)];
}
const say = (c, text, n) => c.msg('assistant', [{ type: 'text', text }], n);
const FIXED = 'NOTE 1: fixed — a shared section counts once per teacher; test cards [C3] two teachers, one count each';

const PAGE = ['--repo', '.', '--old', 'ba77d151', '--files', 'web/src/cards.ts', '--breaks', notesDir + '/breaks-page.json', '--then-green',
  '--parallel', '3', '--cwd', 'web', '--log', notesDir + '/red-page.log', '--', 'node', 'node_modules/vitest/vitest.mjs', 'run', 'src/cards.test.ts'];
const SERVER = ['--repo', '.', '--breaks', notesDir + '/breaks-server.json', '--then-green', '--parallel', '4', '--cwd', 'Api', '--log', notesDir + '/red-server.log',
  '--', 'dotnet', 'test', 'Api.Tests', '-c', 'Release', '--filter', 'FullyQualifiedName~PendingTasks|FullyQualifiedName~MyClassesHttpTests'];
const shellWords = (args) => args.map((a) => (/[|\s]/.test(a) ? '"' + a + '"' : a.replace(notesDir, '$N'))).join(' ');
const proofPart = (args) => `node $G/red-proof.mjs ${shellWords(args)} 2>&1 | grep "RED-PROOF\\|✗"`;
const commandIn = (dir, parts) => `cd ${dir}; G=${scripts}; N=${notesDir}; ` + parts.join('; ');
const PROVED_PAGE = 'RED-PROOF: PROVED ✓ — red on the old code, 14 break(s) caught, green on the fix; files restored.';
const PROVED_SERVER = 'RED-PROOF: PROVED ✓ — 19 break(s) caught, green on the fix; files restored.';

function record(c, args, from, to, fields = {}) {
  const pid = 1000 + (++k);
  const r = { v: 1, argv: args, cwd: repo, startedAt: c.at(from), endedAt: c.at(to), exit: 0, green: 'passed', treeStart: TREE, treeEnd: TREE, verdict: PROVED_PAGE, ...fields };
  fs.writeFileSync(`${stateDir}/proof/runs/${c.T0 + from * 1000}-${pid}.json`, JSON.stringify(r, null, 2) + '\n');
}
function background(c, command, n, done, shown = [PROVED_PAGE, PROVED_SERVER]) {
  const id = 'b' + (++k), task = 'task' + k, out = root + '/' + task + '.output';
  fs.writeFileSync(out, shown.join('\n') + '\n');
  return [c.call(id, 'Bash', { command, run_in_background: true, description: 'Run the page proof, then the server proof' }, n),
    c.result(id, `Command running in background with ID: ${task}. Output is being written to: ${out}`, n, { backgroundTaskId: task }),
    c.msg('user', `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>${out}</output-file>\n<status>completed</status>\n<summary>Background command "Run the page proof, then the server proof" completed (exit code 0)</summary>\n</task-notification>`, done)];
}
function bothProofs(c, n, page = {}, server = {}, dir = repo) {
  record(c, PAGE, n + 1, n + 60, page);
  record(c, SERVER, n + 61, n + 110, { verdict: PROVED_SERVER, ...server });
  return background(c, commandIn(dir, [proofPart(PAGE), proofPart(SERVER)]), n, n + 111);
}
const scanOf = (entries) => {
  const f = root + '/t' + (++k) + '.jsonl';
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
};
const outcomes = (entries) => scanOf(entries).reviewNotes.map((x) => x.outcome);

test('the plain case still counts: two proofs, each its own record of this folder, one tree', () => {
  const c = newCase();
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20), say(c, FIXED, 200)]), ['fixed']);
});

test('the plain case still counts from the session\'s own folder, with no cd in the command', () => {
  const c = newCase();
  record(c, PAGE, 21, 80);
  record(c, SERVER, 81, 130, { verdict: PROVED_SERVER });
  const entries = background(c, `G=${scripts}; N=${notesDir}; ${proofPart(PAGE)}; ${proofPart(SERVER)}`, 20, 131);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), ['fixed']);
});

test('the plain case still counts when the typed folder is a link and the records hold the real folder', () => {
  const c = newCase(), link = root + '/shop-link';
  fs.symlinkSync(repo, link, 'junction');   // on macOS and Linux a tool's own folder is the real one, never the link typed
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, {}, {}, link), say(c, FIXED, 200)]), ['fixed']);
});

test('[A1] two proofs each proved on its own unchanged tree, but on two trees, never close a fixed note', () => {
  const c = newCase();
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, {}, { treeStart: OTHER_TREE, treeEnd: OTHER_TREE }), say(c, FIXED, 200)]), [null]);
});

test('[A2] the same proof typed twice, with one run record, never counts twice', () => {
  const c = newCase();
  record(c, PAGE, 21, 60);
  const entries = background(c, commandIn(repo, [proofPart(PAGE), proofPart(PAGE)]), 20, 131, [PROVED_PAGE]);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});

test('[A3] records of the same words run in another work tree never count for this one', () => {
  const c = newCase();
  // The other work tree ran the same `--repo .` proofs in the same minutes; this command's own proofs left no record.
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...bothProofs(c, 20, { cwd: other }, { cwd: other }), say(c, FIXED, 200)]), [null], 'another folder');
  const d = newCase();
  assert.deepEqual(outcomes([...reviewed(d, 1), ...edit(d, 10), ...bothProofs(d, 20, { cwd: undefined }, {}), say(d, FIXED, 200)]), [null], 'a record with no folder');
});

test('[A3] a record whose words differ in case from the typed proof is another run', () => {
  const c = newCase();
  const upper = PAGE.map((w) => (w === 'web/src/cards.ts' ? 'web/src/Cards.ts' : w));
  record(c, upper, 21, 80);
  record(c, SERVER, 81, 130, { verdict: PROVED_SERVER });
  const entries = background(c, commandIn(repo, [proofPart(PAGE), proofPart(SERVER)]), 20, 131);
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});

test('[A3] a command whose folder cannot be followed never counts', () => {
  const c = newCase();
  // `cd -` cannot be followed: the folder the proofs ran in is not known.
  const entries = bothProofs(c, 20, {}, {}, '-');
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...entries, say(c, FIXED, 200)]), [null]);
});

// The session's own command, in the foreground: both proofs behind a filter that keeps only the last lines.
const GREEN = '  GREEN ✓ the tests pass on the fixed tree';
function foreground(c, n, shown) {
  const id = 'f' + (++k);
  const command = commandIn(repo, [`node $G/red-proof.mjs ${shellWords(PAGE)} 2>&1 | tail -1`, `node $G/red-proof.mjs ${shellWords(SERVER)} 2>&1 | tail -3`]);
  return [c.call(id, 'Bash', { command }, n), c.result(id, shown, n + 111, { stdout: shown, stderr: '', interrupted: false })];
}

test('[A4] the session\'s own command: one proof\'s GREEN line never passes the other proof, whose failure a filter cut', () => {
  const c = newCase();
  record(c, PAGE, 21, 60, { exit: 1, green: 'failed', treeEnd: '', verdict: 'RED-PROOF: NOT PROVED ✗ — green failed' });
  record(c, SERVER, 61, 110, { verdict: PROVED_SERVER });
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...foreground(c, 20, `files restored.\n${GREEN}\n${PROVED_SERVER}`), say(c, FIXED, 200)]), [null]);
});

// 2026-12-22 (Codex second read of 1.6.5): two GREEN lines alone counted here. They can be one proof's line printed twice, or
// two proofs on two trees, so now only the records pass the command.
test('the session\'s own command counts when every record says proved, never by its GREEN lines alone', () => {
  const c = newCase();
  assert.deepEqual(outcomes([...reviewed(c, 1), ...edit(c, 10), ...foreground(c, 20, `${GREEN}\n${PROVED_PAGE}\n${GREEN}\n${PROVED_SERVER}`), say(c, FIXED, 200)]), [null], 'both lines show, no record');
  const d = newCase();
  record(d, PAGE, 21, 60);
  record(d, SERVER, 61, 110, { verdict: PROVED_SERVER });
  assert.deepEqual(outcomes([...reviewed(d, 1), ...edit(d, 10), ...foreground(d, 20, `files restored.\n${GREEN}\n${PROVED_SERVER}`), say(d, FIXED, 200)]), ['fixed'], 'both records');
});

test('[A4] a worker\'s command of several proofs is no passing run, even with a GREEN line in its result', () => {
  const c = newCase();
  record(c, PAGE, 21, 60, { exit: 1, green: 'failed', treeEnd: '', verdict: 'RED-PROOF: NOT PROVED ✗ — green failed' });
  record(c, SERVER, 61, 110, { verdict: PROVED_SERVER });
  const main = root + '/w' + (++k) + '.jsonl';
  const line = (o) => JSON.stringify(o);
  const worker = [
    c.call('w1', 'Agent', { subagent_type: 'sanad:sonnet-worker', prompt: 'Run the two proofs.' }, 15),
    c.result('w1', 'agentId: wk' + k, 120, { agentId: 'wk' + k, status: 'completed' }),
  ];
  fs.writeFileSync(main, [...reviewed(c, 1), ...edit(c, 10), ...worker, say(c, FIXED, 200)].map(line).join('\n') + '\n');
  const sub = main.replace(/\.jsonl$/, '') + '/subagents';
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(sub + '/agent-wk' + k + '.meta.json', JSON.stringify({ agentType: 'sanad:sonnet-worker' }));
  // The first proof's failure is cut by its tail; the second proof's GREEN line shows.
  const command = commandIn(repo, [`node $G/red-proof.mjs ${shellWords(PAGE)} 2>&1 | tail -1`, `node $G/red-proof.mjs ${shellWords(SERVER)} 2>&1 | tail -3`]);
  fs.writeFileSync(sub + '/agent-wk' + k + '.jsonl', [
    { ...c.call('h1', 'Bash', { command }, 20), isSidechain: true },
    { ...c.result('h1', 'files restored.\n  GREEN ✓ the changed tests pass on the fix\n' + PROVED_SERVER, 111, { exitCode: 0 }), isSidechain: true },
  ].map(line).join('\n') + '\n');
  assert.deepEqual(scan.scanTranscript(main).reviewNotes.map((x) => x.outcome), [null]);
});
