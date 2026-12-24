import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-22 (Codex second read of 1.6.5): the scanner credited a command of several proofs by counting its GREEN lines, and
// a proof whose output was hidden by guessing its folder. Now each proof of such a command is a plain, certain step with its
// own run record, all on the work tree the session's edits are in; anything else gives no credit, and a failure that shows
// always counts. The session logs, run records and repositories here are this test's own; no proof runs.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-scanner-'))));
const state = root + '/state', gate = root + '/plugin/scripts', notes = root + '/notes';
const shop = root + '/shop', other = root + '/other';   // two repositories
process.env.SANAD_STATE_DIR = state;
for (const d of [state + '/proof/runs', notes, shop + '/.git', shop + '/web/src', other + '/.git', other + '/web/src']) fs.mkdirSync(d, { recursive: true });
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const TREE = 'a'.repeat(40), OTHER_TREE = 'b'.repeat(40);
const PROVED = 'RED-PROOF: PROVED ✓ — red on the old code, green on the fix; files restored.';
const GREEN = '  GREEN ✓ the tests pass on the fixed tree';
const RED_CHECK_FAILED = 'RED-PROOF: RED CHECK ✗ — see the lines above; files restored.';

let hour = 0, k = 0, T0 = 0;
test.beforeEach(() => { T0 = Date.UTC(2026, 11, 22) + (++hour) * 3600 * 1000; });
const at = (n) => new Date(T0 + n * 1000).toISOString();
const row = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), cwd: shop, ...rest });
const call = (id, name, input, n) => row('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, rest = {}) => row('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, { toolUseResult: { stdout: content, stderr: '', interrupted: false, ...rest } });
function edit(file, n) {
  const id = 'e' + (++k);
  return [call(id, 'Edit', { file_path: file, old_string: 'a', new_string: 'b' }, n), result(id, 'The file has been updated successfully.', n)];
}
// One shell command from second 20 to 140, and what its result shows.
function shell(command, shown, tool = 'Bash') {
  const id = 's' + (++k);
  return [call(id, tool, { command }, 20), result(id, shown, 140)];
}
const scanOf = (entries) => {
  const f = root + '/t' + (++k) + '.jsonl';
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
};
// After an edit of the shop at second 10: is the command a passing run, and is it a failed one?
const passed = (r) => r.lastVerify > r.lastEdit;
const failed = (r) => r.lastFailedVerify > r.lastEdit;
const after = (command, shown = '', tool = 'Bash') => scanOf([...edit(shop + '/web/src/cards.ts', 10), ...shell(command, shown, tool)]);

const PAGE = ['--repo', '.', '--old', 'main', '--files', 'web/src/cards.ts', '--then-green', '--', 'node', '--test', 'page.test.js'];
const SERVER = ['--repo', '.', '--old', 'main', '--files', 'api/cards.cs', '--then-green', '--', 'dotnet', 'test', 'Api.Tests'];
const proof = (args, tail = '2>&1 | tail -2') => `node ${gate}/red-proof.mjs ${args.join(' ')} ${tail}`;
function record(argv, from = 21, fields = {}) {
  fs.writeFileSync(`${state}/proof/runs/${T0 + from * 1000}-${1000 + (++k)}.json`, JSON.stringify({ v: 1, argv, cwd: shop, startedAt: at(from), endedAt: at(from + 30), exit: 0,
    green: 'passed', treeStart: TREE, treeEnd: TREE, verdict: PROVED, ...fields }));
}
const both = (page = {}, server = {}) => { record(PAGE, 21, page); record(SERVER, 60, server); };
const TWO_GREEN = [GREEN, PROVED, GREEN, PROVED].join('\n');

test('[read2] two proofs on two trees never pass by their two GREEN lines', () => {
  both({}, { treeStart: OTHER_TREE, treeEnd: OTHER_TREE });
  assert.equal(passed(after(`${proof(PAGE)}; ${proof(SERVER)}`, TWO_GREEN)), false, 'behind a tail');
  assert.equal(passed(after(`${proof(PAGE, '')} && ${proof(SERVER, '')}`, TWO_GREEN)), false, 'with the exit code in view');
});

test('[read2] the records pass two proofs on one tree, never the GREEN lines alone', () => {
  const command = `cd ${shop}; G=${gate}; N="${notes}"\nnode $G/red-proof.mjs ${PAGE.join(' ')} 2>&1 | tail -2; echo "exit $?"\nnode $G/red-proof.mjs ${SERVER.join(' ')} > $N/server.log 2>&1`;
  const chain = `cd ${shop}/web && cd .. && ${proof(PAGE, '')} && ${proof(SERVER, '')}`;
  assert.equal(passed(after(`${proof(PAGE)}; ${proof(SERVER)}`, TWO_GREEN)), false, 'no record');
  both();
  // A helper script written outside every repository after the edit is no code under review.
  assert.equal(passed(scanOf([...edit(shop + '/web/src/cards.ts', 9), ...edit(notes + '/helper.mjs', 10), ...shell(command, 'exit 0')])), true, 'the plain case');
  assert.equal(passed(after(chain, TWO_GREEN)), true, 'two folder changes');
});

test('[read2] one proof typed twice, its line printed twice and the second never run, is no passing run', () => {
  record(PAGE);
  assert.equal(passed(after(`${proof(PAGE, "2>&1 | sed -n 'p;p'")} || ${proof(PAGE)}`, `${GREEN}\n${GREEN}`)), false);
});

test('[read2] two proofs of another repository are no passing run for an edit in this one', () => {
  const there = (args) => args.map((w) => (w === '.' ? '../other' : w));
  record(there(PAGE), 21); record(there(SERVER), 60);
  const command = `${proof(there(PAGE))}; ${proof(there(SERVER))}`;
  assert.equal(passed(after(command)), false, 'an edit in the shop');
  assert.equal(passed(scanOf([...edit(shop + '/web/src/cards.ts', 9), ...edit(other + '/web/src/cards.ts', 10), ...shell(command, '')])), false, 'an edit in each');
});

test('[read2] a folder change the shell skipped never picks the records of that folder', () => {
  const up = (args) => args.map((w) => (w === '.' ? '..' : w));
  record(up(PAGE), 21, { cwd: shop + '/web' }); record(up(SERVER), 60, { cwd: shop + '/web' });
  const run = (step) => passed(after(`${step}${proof(up(PAGE))}; ${proof(up(SERVER))}`));
  assert.equal(run(`true || cd ${shop}/web; `), false, 'after ||');
  assert.equal(run(`if false; then\ncd ${shop}/web\nfi\n`), false, 'inside an if');
  assert.equal(run(`cd ${root}/gone && cd ${shop}/web; `), false, 'after a cd that failed');
});

test('[read2] on Windows a /c/ path is C:/ in Git Bash only, never in PowerShell', { skip: process.platform !== 'win32' && 'Windows paths' }, () => {
  const drive = shop.replace(/^([A-Za-z]):/, (all, d) => '/' + d.toLowerCase());
  const named = (args, repo) => args.map((w) => (w === '.' ? repo : w));
  record(named(PAGE, shop), 21); record(named(SERVER, shop), 60);
  const command = (tail) => `${proof(named(PAGE, drive), tail)}; ${proof(named(SERVER, drive), tail)}`;
  assert.equal(passed(after(command('> $null'), '', 'PowerShell')), false, 'two proofs, PowerShell');
  assert.equal(passed(after(`${proof(named(PAGE, drive), '| Out-Null')}; echo done`, 'done', 'PowerShell')), false, 'one proof, PowerShell');
  assert.equal(passed(after(command('> /dev/null'))), true, 'Git Bash');
});

// A worker's own command, in its log beside the session's.
function workerRan(command, shown) {
  const id = 'wk' + (++k), main = root + '/w' + k + '.jsonl', sub = main.replace(/\.jsonl$/, '') + '/subagents';
  fs.mkdirSync(sub, { recursive: true });
  const lines = (list) => list.map((e) => JSON.stringify(e) + '\n').join('');
  fs.writeFileSync(main, lines([...edit(shop + '/web/src/cards.ts', 10), call(id, 'Agent', { subagent_type: 'sanad:sonnet-worker', prompt: 'Run the two proofs.' }, 15),
    row('user', [{ type: 'tool_result', tool_use_id: id, content: 'agentId: ' + id }], 150, { toolUseResult: { agentId: id, status: 'completed' } })]));
  fs.writeFileSync(sub + '/agent-' + id + '.meta.json', JSON.stringify({ agentType: 'sanad:sonnet-worker' }));
  fs.writeFileSync(sub + '/agent-' + id + '.jsonl', lines(shell(command, shown).map((e) => ({ ...e, isSidechain: true }))));
  return scan.scanTranscript(main);
}

test('[read2] a worker\'s command of two proofs: a failure it shows counts, and only both records pass it', () => {
  const command = `${proof(PAGE)}; ${proof(SERVER)}`;
  assert.equal(failed(workerRan(command, `  GREEN ✗ the tests fail on the fixed tree\n${GREEN}`)), true, 'a shown failure');
  record(PAGE);
  assert.equal(passed(workerRan(command, TWO_GREEN)), false, 'one record');
  record(SERVER, 60);
  assert.equal(passed(workerRan(command, TWO_GREEN)), true, 'both records');
});

test('[read2] a failed red check or a failed round is a failed run, also after a GREEN line', () => {
  const two = after(`${proof(PAGE)}; ${proof(SERVER)}`, [GREEN, PROVED, GREEN, RED_CHECK_FAILED].join('\n'));
  assert.deepEqual([passed(two), failed(two)], [false, true], 'two red checks');
  const one = after(proof(PAGE), `${GREEN}\n${RED_CHECK_FAILED}`);
  assert.deepEqual([passed(one), failed(one)], [false, true], 'one red check');
  const round = (tail, shown) => after(`node ${gate}/red-proof.mjs --round ${notes}/round.json --repo . --then-green ${tail}`, shown);
  const bad = round('2>&1 | tail -2', `${GREEN}\nRED-PROOF: ROUND ✗ — 1 of 2 proof(s) did not pass: proof 2 (exit 1); each proof's own lines are above.`);
  assert.deepEqual([passed(bad), failed(bad)], [false, true], 'a round');
  assert.equal(passed(round('2>&1 | grep "GREEN ✓"', GREEN)), false, 'one proof\'s GREEN line for a whole round');
  assert.equal(passed(round('2>&1 | tail -1', 'RED-PROOF: ROUND ✓ — all 2 proof(s) passed (exit 0), one after another in this one command.')), true, 'its own last line');
});

test('[read2] a proof over ssh that may be a hidden --help is no passing run', () => {
  const far = (words, tail) => `ssh pc 'node /tools/red-proof.mjs ${words} ${tail}'`;
  assert.equal(passed(after(far('$h', '>/dev/null # --then-green'))), false, 'a bare variable');
  assert.equal(passed(after(far('"$h"', '>/dev/null # --then-green'))), false, 'a quoted variable');
  assert.equal(passed(after(`${far('$h', '>/dev/null # --then-green')} && ${proof(PAGE, '')}`, GREEN)), false, 'another proof\'s GREEN line');
  assert.equal(passed(after(far(PAGE.join(' '), '>/dev/null'))), true, 'a plain first option');
  assert.equal(passed(after(`ssh pc 'cd /work/shop; G=/tools; node $G/red-proof.mjs ${PAGE.join(' ')} > proof.log'`)), true, 'a name the remote command sets itself');
});

test('[read2] two proofs over ssh behind a tail never pass by one GREEN line', () => {
  assert.equal(passed(after(`ssh pc '${proof(PAGE)}; ${proof(SERVER)}'`, GREEN)), false);
});

test('[read2] a single proof is never passed by the same words run in another folder', () => {
  const one = (before = '') => after(`${before}${proof(PAGE, '> proof.log 2>&1')}; echo done`, 'done');
  record(PAGE, 21, { cwd: other });
  assert.equal(passed(one()), false, 'a run of another repository in the same minutes');
  assert.equal(passed(one(`true || cd ${other}; `)), false, 'after a skipped folder change');
  assert.equal(passed(one(`cd ${root}/gone && cd ${other}; `)), false, 'after a cd that failed');
  // 2026-12-23: a single proof counts only for edits in the repository it ran in, so these two follow an edit of that one;
  // after an edit of the shop alone they passed, and no longer do.
  const own = (before, file = other) => passed(scanOf([...edit(file + '/web/src/cards.ts', 10), ...shell(`${before}${proof(PAGE, '> proof.log 2>&1')}; echo done`, 'done')]));
  const program = `mkdir -p ${notes}/x && cd ${other} && `, name = `export PATH="/tools:$PATH"; cd ${other}; mkdir -p ${notes}/x; `;
  assert.equal(own(program), true, 'its own folder, after another program');
  assert.equal(own(name), true, 'its own folder, after a name and a program');
  assert.equal(own(program, shop), false, 'an edit of the shop');
});

test('[read2] a single proof whose folder is not known: its failure counts, its pass does not', () => {
  const one = () => after(`true || cd ${other}; ${proof(PAGE, '> proof.log 2>&1')}; echo done`, 'done');
  record(PAGE, 21);
  assert.equal(passed(one()), false, 'proved');
  T0 += 1800 * 1000;
  record(PAGE, 21, { exit: 1, green: 'failed', verdict: 'RED-PROOF: NOT PROVED' });
  assert.equal(failed(one()), true, 'failed');
});

test('[read2] a check after || is no passing run by the exit code of the step before it', () => {
  assert.equal(passed(after('true || npx vitest run')), false, 'skipped');
  assert.equal(passed(after('true || (cd web && npx tsc --noEmit && npx vitest run)')), false, 'a skipped group');
  assert.equal(passed(after('test -f gone || npx vitest run', '      Tests  4 passed (4)')), true, 'its own pass line shows');
  assert.equal(passed(after('cd web || exit 1; npx vitest run')), true, 'a check in a later list');
});

test('[read2] a folder change after || is not the folder the check ran in', () => {
  const ran = (step) => after(`${step}; npx vitest run`).lastVerifyDir;
  assert.notEqual(ran(`true || cd ${other}`), other);
  assert.equal(ran(`cd ${other}`), other);
});

test('[read2] two test runs behind a tail need two pass lines', () => {
  const line = '      Tests  4 passed (4)';
  const two = 'npx vitest run a.test.ts 2>&1 | tail -3; npx vitest run b.test.ts 2>&1 | tail -3';
  assert.equal(passed(after(two, line)), false, 'one line');
  assert.equal(passed(after('npx vitest run a.test.ts 2>&1 | grep Errors; npx vitest run b.test.ts', line)), false, 'the line of the run in view');
  assert.equal(passed(after(two, `${line}\n${line}`)), true, 'two lines');
  const same = (between) => `npx vitest run a.test.ts 2>&1 | grep Errors | head -5;${between} npx vitest run a.test.ts 2>&1 | tail -3`;
  assert.equal(passed(after(same(''), line)), true, 'the same check twice in a row is one check');
  assert.equal(passed(after(same(' cd web;'), line)), false, 'the same words in another folder are not');
});

test('[read2] a script path in quotes with a variable in it, then a plain option, is no hidden --help', () => {
  const round = (script) => passed(after(`node ${script} --round ${notes}/round.json --repo . --then-green > ${notes}/round.log 2>&1`));
  assert.equal(round('"$CLAUDE_PLUGIN_ROOT/skills/gate/scripts/red-proof.mjs"'), true);
  assert.equal(round('$TOOL/red-proof.mjs'), false, 'without quotes the variable may hold more words');
});
