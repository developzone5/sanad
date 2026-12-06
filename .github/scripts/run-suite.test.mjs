// run-suite.test.mjs — the CI suite runner judges a suite as the installer does: a failure only in a listed wall-clock test
// runs its file again alone and must pass there; any other failure fails the step.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(here, 'run-suite.mjs');
const LISTS = path.join(here, '..', '..', 'scripts', 'install-lists.mjs');
// A hook test on TIME_LIMIT_TESTS, with the words of its clock check.
const TIMED_FILE = 'note-block.test.mjs';
const TIMED_TITLE = 'the reader never hangs: a line of 10,000 spaces and other long lines are read in under 100 ms';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
/** A tests folder with the given files (name → text). */
function suite(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-suite-'));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}
const head = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\n";
const passing = head + "test('a plain test', () => { assert.equal(1, 1); });\n";
const timed = (failWhen) => head + `const marker = new URL('./first-run-done', import.meta.url);\n`
  + `test(${JSON.stringify(TIMED_TITLE)}, () => {\n  const first = !fs.existsSync(marker); fs.writeFileSync(marker, '');\n`
  + `  if (${failWhen}) assert.ok(false, 'a line of 10,000 spaces: 101.9 ms');\n});\n`;
// The runner's own `node --test` must not report into this test's runner.
const env0 = { ...process.env }; delete env0.NODE_TEST_CONTEXT;
const run = (dir, kind = 'hooks') => {
  const r = spawnSync(process.execPath, [RUNNER, kind, dir, LISTS], { encoding: 'utf8', env: env0 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const alone = (out) => (out.match(/^== .*, run again alone$/gm) || []);

test('a suite that passes is exit 0, and nothing runs again', () => {
  const r = run(suite({ 'a.test.mjs': passing, [TIMED_FILE]: timed('false') }));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(alone(r.out), []);
});

test('a listed wall-clock test that fails only under load runs again alone, passes there, and the step passes', () => {
  const r = run(suite({ 'a.test.mjs': passing, [TIMED_FILE]: timed('first') }));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(alone(r.out), [`== ${TIMED_FILE}, run again alone`]);
  assert.match(r.out, new RegExp(`^SUITE hooks: only test files with a wall-clock limit failed under load, and they passed alone: ${TIMED_FILE.replace(/\./g, '\\.')}$`, 'm'));
});

test('a listed wall-clock test that fails again alone fails the step', () => {
  const r = run(suite({ 'a.test.mjs': passing, [TIMED_FILE]: timed('true') }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`^SUITE hooks: FAILED — ${TIMED_FILE.replace(/\./g, '\\.')} did not pass alone$`, 'm'));
});

test('a failing test with no wall-clock limit fails the step, and nothing runs again', () => {
  const r = run(suite({ 'a.test.mjs': head + "test('a plain test', () => { assert.equal(1, 2); });\n", [TIMED_FILE]: timed('false') }));
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(alone(r.out), []);
  assert.match(r.out, /^SUITE hooks: FAILED \(exit 1\) — a failing test has no wall-clock limit, or the failures could not be read$/m);
});

test('a listed test that fails on something other than its clock check fails the step, and nothing runs again', () => {
  const body = head + `test(${JSON.stringify(TIMED_TITLE)}, () => { assert.equal('the line', 'another line'); });\n`;
  const r = run(suite({ 'a.test.mjs': passing, [TIMED_FILE]: body }));
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(alone(r.out), []);
});

test('the same test in the other suite is not the listed one: the step fails', () => {
  const r = run(suite({ 'a.test.mjs': passing, [TIMED_FILE]: timed('first') }), 'gate');
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(alone(r.out), []);
});

test('a wrong call is exit 2 with the usage', () => {
  const r = spawnSync(process.execPath, [RUNNER, 'both', '.', LISTS], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^usage: node run-suite\.mjs <hooks\|gate> <tests folder> <install-lists\.mjs>$/m);
});
