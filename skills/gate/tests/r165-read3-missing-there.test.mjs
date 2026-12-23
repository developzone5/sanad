import './safe-env.mjs';
// 2026-12-22 (third review of 1.6.5): when may a run on this PC take the place of one that failed on the second PC?
//   - the same command of another repository counted as the same check;
//   - a warning that an optional setting is missing stood beside another error, and the run here replaced that failure;
//   - a whole path to a file of the folder itself became a package's name for `--require`.
// No machine is asked: every answer of the second PC is this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { specFor } from '../scripts/specs.mjs';
import { missingThere, sameCheck, wordsThere } from '../../../scripts/remote/second-pc-run.mjs';

const HOST = 'pc2', THERE = 'C:/r/App-sanad-x';
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-missing-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
function repository(files = { 'a.js': '1\n', '.gitignore': '.env\n' }) {
  const repo = path.join(root, `repo${++n}`);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  fs.mkdirSync(repo);
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  git('add', '-A'); git('commit', '-qm', 'base');
  return repo;
}
const specOf = (cwd, top = cwd) => ({ ...specFor({ words: ['node', 'a.js'], cwd, top, outputRoot: root, machine: { host: HOST, repo: THERE } }), here: { executable: 'node', args: ['a.js'], cwd } });
const only = repository();
fs.writeFileSync(path.join(only, '.env'), 'SHOP_DB_URL=x\nSHOP_MAIL=y\n');
/** What missingThere says to this output: the env file is not there, nothing listens there, port 5432 answers here. */
async function asked(log, errors = '') {
  const stdout = path.join(root, `out${++n}.log`), stderr = path.join(root, `err${n}.log`), said = [];
  fs.writeFileSync(stdout, log); fs.writeFileSync(stderr, errors);
  const answer = await missingThere(specOf(only), { status: 'failed', nativeExitCode: 1, reason: null, remote: { host: HOST, repo: THERE }, stdout, stderr }, {
    asks: (s, line) => ({ code: 0, out: line.startsWith('netstat') ? '  TCP    0.0.0.0:135    0.0.0.0:0    LISTENING    4\r\n' : 'NOT-THERE\r\n' }),
    listens: async (port) => port === 5432, say: (l) => said.push(l),
  });
  return { answer, said };
}
const ENV = `.env is not on ${HOST} (an env file is never copied)`, PORT = `the service on port 5432 answers on this PC and is not running on ${HOST}`;

test('[1.6.5 read 3] the same command of another repository is not the same check', () => {
  const remote = { host: HOST, repo: THERE }, a = repository(), b = repository();
  assert.equal(sameCheck(specOf(a), remote), true, 'control: one work folder');
  assert.equal(sameCheck({ ...specOf(a), here: { executable: 'node', args: ['a.js'], cwd: b } }, remote), false);
  // Another folder of the same repository was refused before, and still is.
  const c = repository({ 'a.js': '1\n', 'web/a.js': '2\n' });
  assert.equal(sameCheck({ ...specOf(c), here: { executable: 'node', args: ['a.js'], cwd: path.join(c, 'web') } }, remote), false);
  assert.equal(sameCheck(specOf(path.join(c, 'web'), c), remote), true, 'control: both in that folder');
});

const FAILING = (name, error) => `✖ ${name} (1.2ms)\n  ${error}\n      at TestContext.<anonymous> (file:///C:/r/x.test.mjs:3:9)\n`;
const SPEC = (...tests) => `${tests.map(([name]) => `✖ ${name} (1.2ms)`).join('\n')}\n✔ shows an error for a wrong date (0.1ms)\nℹ tests ${tests.length + 1}\nℹ pass 1\nℹ fail ${tests.length}\n\n✖ failing tests:\n\n${tests.map(([name, error]) => `test at x.test.mjs:3:1\n${FAILING(name, error)}`).join('\n')}`;
const NOT_SET = 'Error: SHOP_DB_URL is not set';

test('[1.6.5 read 3] a missing thing that does not explain the whole failure leaves the failure as it is, and one line says so', async () => {
  for (const [why, log] of Object.entries({
    'a warning beside another error': 'warning: SHOP_DB_URL is not set (optional)\nTypeError: cart.total is not a function\n    at a.js:3:1\n',
    'a warning with no such word beside another error': 'SHOP_DB_URL is not set\nTypeError: cart.total is not a function\n    at a.js:3:1\n',
    'one test needs it, another one fails by itself': SPEC(['reads the shop', NOT_SET], ['adds the cart', 'TypeError: cart.total is not a function']),
    'one test needs it, another one failed and does not say why': SPEC(['reads the shop', NOT_SET], ['adds the cart', "'test failed'"]),
    'a failed test only named after it': `✖ says that SHOP_DB_URL is missing (1ms)\nsettings: SHOP_MAIL is not set\n✖ failing tests:\n✖ says that SHOP_DB_URL is missing (1ms)\n  'test failed'\n`,
    'a service there is none of here either': 'Error: connect ECONNREFUSED 127.0.0.1:5432\nError: connect ECONNREFUSED 127.0.0.1:6379\n',
    'a port and an error of the code': 'Error: connect ECONNREFUSED 127.0.0.1:5432\nRangeError: Invalid array length\n',
  })) {
    const r = await asked(log);
    assert.equal(r.answer, '', why);
    assert.equal(r.said.length, 1, `${why}: ${r.said.join('\n')}`);
    assert.match(r.said[0], /^SECOND PC: the failure on pc2 stays the result\. /, why);
  }
  // The other output of the run is not the reason of the last test in the first one.
  const other = await asked(`✖ adds the cart (1ms)\n✖ failing tests:\ntest at x.test.mjs:3:1\n✖ adds the cart (1ms)\n  'no such cart'\n`, 'SHOP_DB_URL is not set\n');
  assert.deepEqual([other.answer, other.said.length], ['', 1], other.said.join('\n'));
});

test('[1.6.5 read 3] a missing thing that explains the whole failure still sends the check here, in the words of each runner', async () => {
  for (const [why, answer, log] of [
    ['node, two tests in a suite', ENV, `▶ shop\n  ✖ reads (1ms)\n  ✖ writes (1ms)\n✖ shop (3ms)\nℹ tests 2\nℹ fail 2\n\n✖ failing tests:\n\ntest at x.test.mjs:4:3\n${FAILING('reads', NOT_SET)}\ntest at x.test.mjs:5:3\n${FAILING('writes', NOT_SET)}\ntest at x.test.mjs:3:1\n✖ shop (3ms)\n  '2 subtests failed'\n`],
    ['node, a file that ended on it', ENV, `file:///C:/r/x.test.mjs:3\nif (!process.env.SHOP_DB_URL) throw new Error('SHOP_DB_URL is not set');\n                              ^\n\n${NOT_SET}\n    at file:///C:/r/x.test.mjs:3:31\n\nNode.js v24.11.0\n✖ x.test.mjs (80.1ms)\nℹ tests 1\nℹ fail 1\n\n✖ failing tests:\n\ntest at x.test.mjs:1:1\n✖ x.test.mjs (80.1ms)\n  'test failed'\n`],
    ['node, a refused service with two addresses', PORT, `✖ reads (9ms)\nℹ fail 1\n✖ failing tests:\ntest at x.test.mjs:3:1\n✖ reads (9ms)\n  AggregateError [ECONNREFUSED]: \n      at internalConnectMultiple (node:net:1134:18) {\n    code: 'ECONNREFUSED',\n    [errors]: [\n      Error: connect ECONNREFUSED ::1:5432\n          at createConnectionError (node:net:1656:14) {\n        errno: -4078,\n        code: 'ECONNREFUSED',\n        port: 5432\n      },\n      Error: connect ECONNREFUSED 127.0.0.1:5432\n    ]\n  }\n`],
    ['jest', ENV, `FAIL src/shop.test.js\n  shop\n    ✕ reads (3 ms)\n    ✓ fails on a wrong date (1 ms)\n\n  ● shop › reads\n\n    SHOP_DB_URL is not set\n\n      2 | function url() {\n    > 3 |   throw new Error('SHOP_DB_URL is not set');\n        |         ^\n\n      at url (src/shop.js:3:9)\n\nTest Suites: 1 failed, 1 total\nTests:       1 failed, 1 passed, 2 total\n`],
    ['vitest', ENV, ` ❯ src/shop.test.ts (2 tests | 1 failed) 5ms\n   × shop > reads 3ms\n\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  src/shop.test.ts > shop > reads\n${NOT_SET}\n ❯ src/shop.ts:3:9\n\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed (2)\n`],
    ['dotnet with a database driver', PORT, `[xUnit.net 00:00:00.51]     Shop.Tests.Reads [FAIL]\n  Failed Shop.Tests.Reads [12 ms]\n  Error Message:\n   Npgsql.NpgsqlException : Failed to connect to 127.0.0.1:5432\n---- System.Net.Sockets.SocketException : No connection could be made because the target machine actively refused it.\n  Stack Trace:\n     at Npgsql.Internal.NpgsqlConnector.Connect() in C:\\x.cs:line 3\n\nFailed!  - Failed:     1, Passed:     0, Skipped:     0, Total:     1, Duration: 12 ms\n`],
    ['a script under npm', ENV, `\n> app@1.0.0 check\n> node a.js\n\n${NOT_SET}\n    at a.js:1:1\nnpm error Lifecycle script \`check\` failed with error:\nnpm error code 1\nnpm error path C:\\r\\App\nnpm error command failed\nnpm error command C:\\Windows\\system32\\cmd.exe /d /s /c node a.js\n`],
  ]) {
    const r = await asked(log);
    assert.equal(r.answer, answer, `${why}: ${r.said.join('\n')}`);
  }
});

test('[1.6.5 read 3] a whole path to a file of the folder keeps its ./ in front, so no option reads it as a package', () => {
  const repo = repository({ 'setup.cjs': '1\n', 'test/setup.cjs': '1\n', 'web/a.js': '1\n' });
  const words = (args, cwd = repo) => wordsThere({ executable: 'node', args }, repo, cwd).words;
  assert.deepEqual(words(['--require', path.join(repo, 'setup.cjs'), 'web/a.js']), ['node', '--require', './setup.cjs', 'web/a.js']);
  assert.deepEqual(words([`--import=${path.join(repo, 'test', 'setup.cjs')}`]), ['node', '--import=./test/setup.cjs']);
  assert.deepEqual(words(['--require', path.join(repo, 'setup.cjs')], path.join(repo, 'web')), ['node', '--require', '../setup.cjs']);
  assert.deepEqual(words([repo]), ['node', '.']);
});
