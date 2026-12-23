import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-22 (Codex third read of 1.6.5): a passing run counts only when it is certain that this very step ran, on this code,
// in this folder. A worker's late result, a /c/ path of PowerShell, a link into another repository, a remote variable and a
// print that failed before `&&` each gave credit to a run that never saw the code; a passed round beside another proof and a
// check after `a || b &&` gave none. The session logs, run records and repositories here are this test's own; no proof runs.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-scanner-'))));
const state = root + '/state', gate = root + '/plugin/scripts', notes = root + '/notes';
const shop = root + '/shop', other = root + '/other';   // two repositories
process.env.SANAD_STATE_DIR = state;
for (const d of [state + '/proof/runs', notes, shop + '/.git', shop + '/web/src', other + '/.git', other + '/web/src']) fs.mkdirSync(d, { recursive: true });
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const TREE = 'a'.repeat(40);
const PROVED = 'RED-PROOF: PROVED ✓ — red on the old code, green on the fix; files restored.';
const ROUND_PASSED = 'RED-PROOF: ROUND ✓ — all 2 proof(s) passed (exit 0), one after another in this one command.';
const GREEN = '  GREEN ✓ the tests pass on the fixed tree';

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
function shell(command, shown = '', tool = 'Bash', from = 20, to = 140) {
  const id = 's' + (++k);
  return [call(id, tool, { command }, from), result(id, shown, to)];
}
const lines = (list) => list.map((e) => JSON.stringify(e) + '\n').join('');
const scanOf = (entries) => {
  const f = root + '/t' + (++k) + '.jsonl';
  fs.writeFileSync(f, lines(entries));
  return scan.scanTranscript(f);
};
const passed = (r) => r.lastVerify > r.lastEdit;
const CARDS = '/web/src/cards.ts';
const after = (command, shown = '') => scanOf([...edit(shop + CARDS, 10), ...shell(command, shown)]);

const PAGE = ['--repo', '.', '--old', 'main', '--files', 'web/src/cards.ts', '--then-green', '--', 'node', '--test', 'page.test.js'];
const SERVER = ['--repo', '.', '--old', 'main', '--files', 'api/cards.cs', '--then-green', '--', 'dotnet', 'test', 'Api.Tests'];
const ROUND = ['--round', notes + '/round.json', '--repo', '.', '--then-green'];
const proof = (args, tail = '2>&1 | tail -2') => `node ${gate}/red-proof.mjs ${args.join(' ')} ${tail}`;
function record(argv, from = 21, fields = {}) {
  fs.writeFileSync(`${state}/proof/runs/${T0 + from * 1000}-${1000 + (++k)}.json`, JSON.stringify({ v: 1, argv, cwd: shop, startedAt: at(from), endedAt: at(from + 30), exit: 0,
    green: 'passed', treeStart: TREE, treeEnd: TREE, verdict: PROVED, ...fields }));
}
const both = (fields = {}) => { record(PAGE, 21, fields); record(SERVER, 60, fields); };
const TWO = `${proof(PAGE)}; ${proof(SERVER)}`;

// A worker's checks, in its log beside the session's: launched at second 20, their result at 140. The session's own edits
// come in between, at the seconds given.
function workerRan(command, shown, edits) {
  const id = 'wk' + (++k), main = root + '/w' + k + '.jsonl', sub = main.replace(/\.jsonl$/, '') + '/subagents';
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(main, lines([call(id, 'Agent', { subagent_type: 'sanad:sonnet-worker', prompt: 'Run the proofs.', run_in_background: true }, 5),
    row('user', [{ type: 'tool_result', tool_use_id: id, content: 'agentId: ' + id }], 6, { toolUseResult: { agentId: id, status: 'async_launched' } }),
    ...edits.flatMap((n) => edit(shop + CARDS, n)), row('assistant', [{ type: 'text', text: 'Waiting.' }], 150)]));
  fs.writeFileSync(sub + '/agent-' + id + '.meta.json', JSON.stringify({ agentType: 'sanad:sonnet-worker' }));
  fs.writeFileSync(sub + '/agent-' + id + '.jsonl', lines(shell(command, shown).map((e) => ({ ...e, isSidechain: true }))));
  return scan.scanTranscript(main);
}

test('[read3] a worker\'s pass that began before an edit never counts for the edited code', () => {
  both();
  const shown = [GREEN, PROVED, GREEN, PROVED].join('\n');
  assert.equal(passed(workerRan(TWO, shown, [100])), false, 'two proofs, an edit after them, a late result');
  assert.equal(passed(workerRan(proof(PAGE, ''), `${GREEN}\n${PROVED}`, [100])), false, 'one proof');
  assert.equal(passed(workerRan(TWO, shown, [10])), true, 'an edit before the launch');
  const formatted = `sed -i 's/a/b/' ${shop + CARDS} && ${proof(PAGE, '')}`;
  assert.equal(passed(workerRan(formatted, `${GREEN}\n${PROVED}`, [10])), true, 'its own write before its own check');
  assert.equal(passed(workerRan(formatted, `${GREEN}\n${PROVED}`, [100])), false, 'the same, with an edit while it ran');
});

test('[read3] on Windows an edit PowerShell made at /c/… is not an edit in C:/…', { skip: process.platform !== 'win32' && 'Windows paths' }, () => {
  const drive = shop.replace(/^([A-Za-z]):/, (all, d) => '/' + d.toLowerCase()) + CARDS;
  both();
  const edited = (command, tool) => passed(scanOf([...shell(command, '', tool, 10, 11), ...shell(TWO)]));
  assert.equal(edited(`Set-Content -Path "${drive}" -Value "x"`, 'PowerShell'), false, 'PowerShell');
  assert.equal(edited(`sed -i 's/a/b/' ${drive}`, 'Bash'), true, 'Git Bash');
});

test('[read3] an edit through a folder link belongs to the repository the link leads to', () => {
  const link = (from, to) => fs.symlinkSync(path.resolve(to), path.resolve(from), process.platform === 'win32' ? 'junction' : 'dir');
  link(shop + '/linked', other + '/web/src');
  link(other + '/linked', shop + '/web/src');
  both();
  const edited = (file) => passed(scanOf([...edit(file, 10), ...shell(TWO)]));
  assert.equal(edited(shop + '/linked/cards.ts'), false, 'out of the shop');
  assert.equal(edited(other + '/linked/cards.ts'), true, 'into the shop');
});

test('[read3] a variable of this shell never fills in the same name inside a remote command', () => {
  const far = (here, there, word) => passed(after(`h=${here}; ssh pc 'h=${there}; node /tools/red-proof.mjs ${word} . --old main --files a.ts --then-green -- node --test a.test.js > proof.log'`));
  assert.equal(far('--repo', '--help', '$h'), false, 'the remote name is --help');
  assert.equal(far('--help', '--help', '--repo'), true, 'a plain option as typed');
});

test('[read3] a folder change after a print that may fail is not the folder of a proof', () => {
  const ran = (step) => { both({ cwd: other }); return passed(scanOf([...edit(other + CARDS, 10), ...shell(`${step}${TWO}`)])); };
  assert.equal(ran(`printf x > ${root}/gone/f && cd ${other}; `), false, 'printf into a folder that is gone');
  T0 += 600 * 1000;
  assert.equal(ran(`echo x > ${root}/gone/f && cd ${other}; `), false, 'echo into a folder that is gone');
  T0 += 600 * 1000;
  assert.equal(ran(`echo "both proofs:" && cd ${other}; `), true, 'a plain print');
});

test('[read3] a passed round beside another proof counts by its own record', () => {
  const command = `${proof(ROUND)}; ${proof(PAGE)}`;
  record(PAGE, 60);
  assert.equal(passed(after(command)), false, 'the round has no record');
  record(ROUND, 21, { verdict: 'RED-PROOF: ROUND ✗ — 1 of 2 proof(s) did not pass: proof 2 (exit 1)', exit: 1, green: 'none' });
  assert.equal(passed(after(command)), false, 'the round failed');
  T0 += 600 * 1000;
  record(ROUND, 21, { verdict: ROUND_PASSED });
  record(PAGE, 60);
  assert.equal(passed(after(command)), true, 'both passed');
});

test('[read3] a check that `&&` joins to an `a || b` list counts by the exit code', () => {
  assert.equal(passed(after('true || echo skipped && npx vitest run')), true, 'the check ran: the exit code is its own');
  assert.equal(passed(after('true || npx tsc --noEmit && npx vitest run')), false, 'the check right after || may be skipped');
  assert.equal(passed(after('true || (echo skipped && npx vitest run)')), false, 'a group after ||');
});
