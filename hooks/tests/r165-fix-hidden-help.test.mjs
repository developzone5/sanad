import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-22 (1.6.5): every gate tool answers `--help` as its first word with exit 0 and runs nothing. The scanner never
// counts a command that shows `--help`; hidden in a variable, with the output sent to /dev/null, such a call read as a
// passed proof. These tests rebuild it in a fake session log, with fake run records in this test's own state folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-hidden-help-'))));
const state = root + '/state', repo = root + '/shop', gate = root + '/plugin/scripts';
process.env.SANAD_STATE_DIR = state;
// 2026-12-23: a proof counts only for edits inside the repository it names, so the edited file lies in the shop, a repository.
for (const d of [state + '/proof/runs', repo + '/.git', repo + '/src']) fs.mkdirSync(d, { recursive: true });
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

let hour = 0, k = 0, T0 = 0;
const at = (n) => new Date(T0 + n * 1000).toISOString();
// The scan of a session that edits a code file, then runs `command` from second 20 to 40 (exit 0) and sees `shown`.
function scanOf(command, shown = '', tool = 'Bash') {
  const id = 'c' + (++k), f = root + '/t' + k + '.jsonl';
  const row = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), cwd: repo, ...rest });
  fs.writeFileSync(f, [
    row('assistant', [{ type: 'tool_use', id: id + 'e', name: 'Edit', input: { file_path: repo + '/src/cards.ts', old_string: 'a', new_string: 'b' } }], 10),
    row('user', [{ type: 'tool_result', tool_use_id: id + 'e', content: 'The file has been updated successfully.' }], 10),
    row('assistant', [{ type: 'tool_use', id, name: tool, input: { command } }], 20),
    row('user', [{ type: 'tool_result', tool_use_id: id, content: shown, is_error: false }], 40, { toolUseResult: { stdout: shown, stderr: '', interrupted: false } }),
  ].map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
}
const counted = (...a) => { const r = scanOf(...a); return r.lastVerify > r.lastEdit; };
test.beforeEach(() => { T0 = Date.UTC(2026, 11, 22) + (++hour) * 3600 * 1000; });

const PROOF = ['--repo', '.', '--old', 'main', '--files', 'src/cards.ts', '--then-green', '--', 'node', '--test', 'a.test.js'];
const NOTE = '--notes /work/notes --red N3 --test "[C3] one count"';
const QUIET = '> /dev/null 2>&1';
const HELP = 'red-proof.mjs - one red-green proof.\nUsage: node red-proof.mjs --repo <path>\nHelp only: no test ran.';
const GREEN = '  GREEN ✓ the tests pass on the fixed tree';
function record(argv) {
  fs.writeFileSync(`${state}/proof/runs/${T0 + 21000}-${1000 + (++k)}.json`, JSON.stringify({ v: 1, argv, cwd: repo, startedAt: at(21), endedAt: at(39), exit: 0,
    green: 'passed', treeStart: 'a'.repeat(40), treeEnd: 'a'.repeat(40), verdict: 'RED-PROOF: PROVED ✓ — red on the old code, green on the fix; files restored.' }));
}

test('[help] a proof whose first word may be a hidden --help, its output thrown away, is no passing run', () => {
  const rest = PROOF.join(' ');
  assert.equal(counted(`H=--help; node ${gate}/red-proof.mjs $H ${rest} ${QUIET}`), false, 'a variable of the command');
  assert.equal(counted(`node ${gate}/red-proof.mjs $H ${rest} ${QUIET}`), false, 'a variable set elsewhere');
  assert.equal(counted(`node ${gate}/red-proof.mjs $(cat h.txt) ${rest} ${QUIET}`), false, 'a substitution');
  assert.equal(counted(`node ${gate}/red-proof.mjs {--help,} ${rest} ${QUIET}`), false, 'a brace');
  assert.equal(counted(`$H = '--help'; node ${gate}/red-proof.mjs $H ${rest} > $null`, '', 'PowerShell'), false, 'PowerShell');
  assert.equal(counted(`H=--help; node ${gate}/red-proof.mjs $H ${rest}`, HELP), false, 'its help text shows');
});

test('[help] two proofs in one command, one with a hidden --help, are no passing run', () => {
  const rest = PROOF.join(' ');
  assert.equal(counted(`H=--help; node ${gate}/red-proof.mjs $H ${rest} ${QUIET} && node ${gate}/red-proof.mjs ${rest} --test-name-pattern x ${QUIET}`), false);
});

test('[help] a note\'s red run whose first word may be a hidden --help, its output thrown away, is no passing run', () => {
  assert.equal(counted(`H=--help; node ${gate}/note-check.mjs $H ${NOTE} ${QUIET}`), false, 'a variable of the command');
  assert.equal(counted(`node ${gate}/note-check.mjs $H ${NOTE} ${QUIET}`), false, 'a variable set elsewhere');
  assert.equal(counted(`H=--help; node ${gate}/note-check.mjs $H ${NOTE}`, HELP), false, 'its help text shows');
});

test('[help] a real run still counts: a plain first option, its GREEN line, or its own record', () => {
  const rest = PROOF.join(' ');
  assert.equal(counted(`cd ${repo}; G=${gate}; node $G/red-proof.mjs ${rest} ${QUIET}`), true, 'a plain first option');
  assert.equal(counted(`cd ${repo}; node ${gate}/red-proof.mjs --repo . --files $(cat f.txt) --then-green -- node --test ${QUIET}`), true, 'a substitution further on');
  assert.equal(counted(`node ${gate}/note-check.mjs ${NOTE} ${QUIET}`), true, 'a note\'s red run');
  assert.equal(counted(`node ${gate}/red-proof.mjs $R --repo . --old main --then-green -- node --test a.test.js`, GREEN), true, 'the GREEN line shows');   // --repo plain: 2026-12-23, above
  record(PROOF);
  assert.equal(counted(`R="--repo ."; node ${gate}/red-proof.mjs $R ${PROOF.slice(2).join(' ')} ${QUIET}`), true, 'its own record');
});
