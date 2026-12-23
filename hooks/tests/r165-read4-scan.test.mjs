// 2026-12-23 (last read of 1.6.5): three results counted that proved nothing. A step before a check ended the shell with exit
// code 0, so no test ran; a passing proof round of another repository passed this one's edits; and `head -n 0 <report>` read a
// job's report without showing a line of it. The session logs, records and repositories here are this test's own; nothing runs.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read4-scan-'))));
const state = root + '/state', tasks = root + '/tasks', notes = root + '/notes/shop-1';
const shop = root + '/shop', other = root + '/other';   // two repositories
process.env.SANAD_STATE_DIR = state;
for (const d of [state + '/proof/runs', tasks, notes, shop + '/.git', shop + '/src', other + '/.git', other + '/src']) fs.mkdirSync(d, { recursive: true });
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gate = slash(path.resolve(hooks, '..', 'skills', 'gate', 'scripts'));

let hour = 0, k = 0, T0 = 0;
const nextHour = () => { T0 = Date.now() - 900 * 3600 * 1000 + (++hour) * 3600 * 1000; };   // no two sessions share a time
const at = (n) => new Date(T0 + n * 1000).toISOString();
function call(name, input, text, from, to, extra = {}, isError = false) {
  const id = 'c' + (++k);
  return [{ type: 'assistant', cwd: shop, timestamp: at(from), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: shop, timestamp: at(to), toolUseResult: { stdout: text, stderr: '', interrupted: false, ...extra }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] } }];
}
function scanOf(...entries) {
  const f = root + '/t' + (++k) + '.jsonl';
  fs.writeFileSync(f, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
}
const edit = (file, n = 10) => call('Edit', { file_path: file, old_string: 'a', new_string: 'b' }, 'The file has been updated successfully.', n, n);
const passed = (r) => r.lastVerify > r.lastEdit;

test('[read4] a check behind a step that may end the shell with exit code 0 counts only by its own output', () => {
  const ran = (command, shown = '', tool = 'Bash') => passed(scanOf(edit(shop + '/src/a.ts'), call(tool, { command }, shown, 20, 40)));
  for (const command of ['test -f package.json || exit 0 && npm test', '[ -f package.json ] || exit 0; npm test', '[ -f package.json ] || { echo none; exit 0; }\nnpm test', 'if [ ! -f package.json ]; then exit 0; fi; npm test',
    'test -f package.json || exec true; npm test', "trap 'exit 0' EXIT; cd src && npm test", '[ -f package.json ] || exit 256; npm test', 'E=exit; [ -f package.json ] || $E 0; npm test', 'eval "exit 0"; npm test'])
    assert.equal(ran(command), false, command);
  assert.equal(ran('if (-not (Test-Path package.json)) { exit 0 }; npm test', '', 'PowerShell'), false, 'PowerShell');
  assert.equal(ran('test -f package.json || exit 0 && node --test a.test.js', '# tests 4\n# pass 4\n# fail 0'), true, 'the run\'s own totals show it ran');
  for (const command of ['cd src && npm test', '[ -f package.json ] && npm test', 'cd src || exit 1; npm test', '[ -f package.json ] || { echo none; exit 2; }; npm test', 'echo "exit 0"; npm test', 'docker exec app true && npm test', 'exec 2>&1; npm test', 'grep -c exit a.sh; npm test'])
    assert.equal(ran(command), true, command);
});

const TREE = 'a'.repeat(40), GREEN = '  GREEN ✓ the tests pass on the fixed tree';
const ROUND_PASSED = 'RED-PROOF: ROUND ✓ — all 2 proof(s) passed (exit 0), one after another in this one command.';
const PROVED = 'RED-PROOF: PROVED ✓ — red on the old code, green on the fix; files restored.';
const roundOf = (repo) => ['--round', notes + '/round.json', '--repo', repo, '--then-green'];
const proofOf = (repo) => ['--repo', repo, '--old', 'main', '--files', 'src/a.ts', '--then-green', '--', 'node', '--test', 'a.test.js'];
function proof(argv, tail, shown, file = shop + '/src/a.ts', more = []) {
  nextHour();
  fs.writeFileSync(`${state}/proof/runs/${T0 + 21000}-${1000 + (++k)}.json`, JSON.stringify({ v: 1, argv, cwd: shop, startedAt: at(21), endedAt: at(39), exit: 0, green: 'passed', treeStart: TREE, treeEnd: TREE, verdict: argv[0] === '--round' ? ROUND_PASSED : PROVED }));
  return scanOf(edit(file), more, call('Bash', { command: `node ${gate}/red-proof.mjs ${argv.join(' ')} ${tail}`.trim() }, shown, 20, 40));
}

test('[read4] a passing round or proof of another repository never passes this repository\'s edits', () => {
  assert.equal(passed(proof(roundOf(other), '2>&1 | tail -n 0', '')), false, 'a round, read from its record');
  assert.equal(passed(proof(roundOf(other), '', ROUND_PASSED)), false, 'a round, its line shown');
  assert.equal(passed(proof(proofOf(other), '2>&1 | tail -n 0', '')), false, 'one proof, read from its record');
  assert.equal(passed(proof(proofOf(other), '', `${GREEN}\n${PROVED}`)), false, 'one proof, its lines shown');
  assert.equal(passed(proof(roundOf(root + '/gone'), '', ROUND_PASSED)), false, 'a repository that is not there');
  for (const repo of ['.', shop]) for (const argv of [roundOf(repo), proofOf(repo)]) {
    assert.equal(passed(proof(argv, '2>&1 | tail -n 0', '')), true, 'the same repository, from the record: ' + argv.join(' '));
    assert.equal(passed(proof(argv, '', argv[0] === '--round' ? ROUND_PASSED : `${GREEN}\n${PROVED}`)), true, 'the same repository, shown: ' + argv.join(' '));
  }
  assert.equal(passed(proof(roundOf(other), '', ROUND_PASSED, other + '/src/a.ts')), true, 'the edits are in the other repository too');
});

test('[read4] a proof that failed and then passed in another repository leaves no failed check behind', () => {
  const failed = call('Bash', { command: `node ${gate}/red-proof.mjs ${proofOf(other).join(' ')}` }, 'Exit code 1\n  GREEN ✗ the tests fail on the fixed tree', 12, 14, { exitCode: 1 }, true);
  const r = proof(proofOf(other), '', `${GREEN}\n${PROVED}`, shop + '/src/a.ts', failed);
  assert.equal(r.lastFailedVerify, -1, 'the newest run of the same proof passed');
  assert.equal(passed(r), false, 'and it still passes no edit of the shop');
});

const REPORT = notes + '/promise-breaker.md', OUT = tasks + '/job1.output';
const WORDS = '# Promise breaker\n\n---\n\nPROMISE 3: BROKEN — the total ignores the discount\n';
function unread(name, input, shown) {
  nextHour();
  fs.writeFileSync(REPORT, WORDS);
  fs.utimesSync(REPORT, (T0 + 90000) / 1000, (T0 + 90000) / 1000);
  const command = `node "${gate}/promises.mjs" run --notes "${notes}" --repo "${shop}" --base "origin/main" --engine claude`;
  return scanOf(call('Bash', { command, description: 'The job', run_in_background: true }, `Command running in background with ID: job1. Output is being written to: ${OUT}. You will be notified when it completes.`, 10, 11, { backgroundTaskId: 'job1' }),
    [{ type: 'user', cwd: shop, timestamp: at(100), message: { role: 'user', content: `<task-notification>\n<task-id>job1</task-id>\n<output-file>${OUT}</output-file>\n<status>completed</status>\n<summary>Background command "The job" completed</summary>\n</task-notification>` } }],
    call(name, input, shown, 200, 201)).openJobs.length === 1;
}

test('[read4] a report counts as read only when a line of it was shown', () => {
  const first = 'the first file\n---\n', all = 'the first file\n' + WORDS;
  const shell = (command, shown, tool = 'Bash') => unread(tool, { command }, shown);
  assert.equal(shell(`cat first.txt && head -n 0 ${REPORT}`, first), true, 'head -n 0');
  for (const how of ['head -0', 'head -n0', 'head --lines=0', 'head -c 0', 'tail -n 0', 'tail -n +0', 'N=0; head -n $N']) assert.equal(shell(`cat old.md; ${how} ${REPORT}`.replace('cat old.md; N=0;', 'N=0; cat old.md;'), all), true, how + ', beside an older copy that shows the same lines');
  assert.equal(shell(`cat first.txt; tail -n +999 ${REPORT}`, first), true, 'past its end');
  assert.equal(shell(`Get-Content first.txt; Get-Content ${REPORT} -TotalCount 0`, first, 'PowerShell'), true, 'PowerShell');
  assert.equal(unread('Read', { file_path: REPORT, offset: 999 }, 'The file is shorter than the offset.'), true, 'the Read tool, past its end');
  assert.equal(shell(`cat first.txt; head -n 0 ${OUT}`, first), true, 'the job\'s own output');
  for (const how of ['cat', 'cat -n', 'head -40', 'head -n 40', 'tail -n +2', 'tail -5']) assert.equal(shell(`cat first.txt && ${how} ${REPORT}`, all), false, how);
  assert.equal(shell(`Get-Content ${REPORT} -Encoding utf8 -Tail 20`, WORDS, 'PowerShell'), false, 'PowerShell, shown');
  assert.equal(unread('Read', { file_path: REPORT }, WORDS.split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n')), false, 'the Read tool');
  assert.equal(shell(`tail -n 20 ${OUT}`, 'PROMISE BREAKER: broken'), false, 'the job\'s own output, shown');
});
