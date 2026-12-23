// run-suite.test.mjs — the CI suite runner: a failure only in a listed wall-clock test (time-limits.mjs) runs its file
// again alone and must pass there; any other failure fails the step.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(here, 'run-suite.mjs');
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
  const r = spawnSync(process.execPath, [RUNNER, kind, dir], { encoding: 'utf8', env: env0 });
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

// A plugin folder with the given files (path → text), for the `part` form.
function plugin(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-suite-part-'));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}
const named = (title, pass = true) => head + `test(${JSON.stringify(title)}, () => { assert.equal(${pass ? 1 : 2}, 1); });\n`;
// 2026-12-15 (owner, 1.5.0): the walk part also holds the medium walk and the split walk.
const V15_WALKS = {
  'skills/gate/tests/v15-walk-medium.test.mjs': named('the medium walk ran'),
  'skills/gate/tests/v15-walk-split.test.mjs': named('the split walk ran'),
};
const runPart = (name, dir) => {
  const r = spawnSync(process.execPath, [RUNNER, 'part', name, dir], { encoding: 'utf8', env: env0 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};

test('part: a gate part runs only its own files from the plugin folder given', () => {
  const dir = plugin({
    'skills/gate/tests/real-walk.test.mjs': named('the walk ran'),
    'skills/gate/tests/light-path-walk.test.mjs': named('the light walk ran'),
    'skills/gate/tests/pr2-walk.test.mjs': named('the fast-path walk ran'),
    'skills/gate/tests/pr2-walk-again.test.mjs': named('the other fast-path walk ran'),
    ...V15_WALKS,
    'skills/gate/tests/sanad.test.mjs': named('a file of another part ran', false),
    'hooks/tests/h.test.mjs': named('a hook test ran', false),
  });
  const r = runPart('walk', dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^✔ the walk ran \(/m);
  assert.match(r.out, /^✔ the light walk ran \(/m);
  assert.match(r.out, /^✔ the medium walk ran \(/m);
  assert.doesNotMatch(r.out, /a file of another part ran|a hook test ran|the fast-path walk ran|the split walk ran/);
  // 2026-12-23: the walks are three parts; the last runs the second half of the fast-path walk and the split walk.
  const r2 = runPart('walk-3', dir);
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /^✔ the other fast-path walk ran \(/m);
  assert.match(r2.out, /^✔ the split walk ran \(/m);
  assert.doesNotMatch(r2.out, /a file of another part ran|a hook test ran|the walk ran|the fast-path walk ran|the light walk ran|the medium walk ran/);
});

// Every hook test file of this checkout, each a passing test named after it: a hooks part wants all of its own installed.
const { PARTS, testFiles } = await import('./parts.mjs');
const HOOK_FILES = testFiles(path.join(here, '..', '..', 'hooks', 'tests'));
const allHooks = (over = {}) => ({ ...Object.fromEntries(HOOK_FILES.map((f) => [`hooks/tests/${f}`, named(`hook ${f} ran`)])), ...over });

test('part: the two hooks parts run the whole hook folder, each file once, and only it', () => {
  const dir = plugin(allHooks({ 'skills/gate/tests/real-walk.test.mjs': named('a gate test ran', false) }));
  const ran = ['hooks', 'hooks-2'].map((name) => {
    const r = runPart(name, dir);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /a gate test ran/);
    const files = HOOK_FILES.filter((f) => r.out.includes(`✔ hook ${f} ran (`));
    assert.deepEqual(files, [...PARTS.find((p) => p.name === name).files].sort(), name);
    return files;
  });
  assert.deepEqual(ran.flat().sort(), [...HOOK_FILES].sort());
});

test('part: a test file of the part missing from the installed plugin fails the step before any test runs', () => {
  const walk = plugin({ 'skills/gate/tests/real-walk.test.mjs': named('the walk ran'), 'skills/gate/tests/pr2-walk.test.mjs': named('the fast-path walk ran'), ...V15_WALKS });
  const r = runPart('walk', walk);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^SUITE walk: FAILED — not in the installed plugin: light-path-walk\.test\.mjs$/m);
  assert.doesNotMatch(r.out, /the walk ran/);
  const files = allHooks();
  delete files['hooks/tests/plugin.test.mjs'];
  const h = runPart('hooks', plugin(files));
  assert.equal(h.code, 1, h.out);
  assert.match(h.out, /^SUITE hooks: FAILED — not in the installed plugin: plugin\.test\.mjs$/m);
});

test('part: a failing test of the part fails the step and names the part', () => {
  const dir = plugin({
    'skills/gate/tests/real-walk.test.mjs': named('the walk ran', false),
    'skills/gate/tests/light-path-walk.test.mjs': named('the light walk ran'),
    'skills/gate/tests/pr2-walk.test.mjs': named('the fast-path walk ran'),
    ...V15_WALKS,
  });
  const r = runPart('walk', dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^SUITE walk: FAILED \(exit 1\) — a failing test has no wall-clock limit, or the failures could not be read$/m);
});

test('part: a listed wall-clock test of a part that fails only under load runs again alone, and the step passes', () => {
  const dir = plugin(allHooks({ [`hooks/tests/${TIMED_FILE}`]: timed('first') }));
  const r = runPart('hooks', dir);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(alone(r.out), [`== ${TIMED_FILE}, run again alone`]);
});

test('part: an unknown part, a missing plugin folder or no folder is exit 2 with the usage', () => {
  for (const args of [['part', 'gate-99', os.tmpdir()], ['part', 'walk', path.join(os.tmpdir(), 'no-such-folder-run-suite')], ['part', 'walk']]) {
    const r = spawnSync(process.execPath, [RUNNER, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^ {7}node run-suite\.mjs part <name> <plugin folder>$/m);
  }
});

// 2026-12-15 (owner, 1.5.0 item 27): on Linux and macOS a write to a pipe finishes later, and process.exit() right after
// the last line dropped it. Here stdout and stderr write later on every system, as a pipe does on Linux.
test('[1.5.0 27] the verdict line and the usage still print when stdout and stderr write later, as a pipe on Linux does', () => {
  const late = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'run-suite-late-')), 'late-out.cjs');
  made.push(path.dirname(late));
  fs.writeFileSync(late, 'for (const s of [process.stdout, process.stderr]) { const w = s.write.bind(s);\n'
    + '  s.write = (chunk, enc, cb) => { setImmediate(() => w(chunk, enc, cb)); return true; }; }\n');
  const later = (...a) => {
    const r = spawnSync(process.execPath, ['--require', late, RUNNER, ...a], { encoding: 'utf8', env: env0 });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  // Positive control: a passing suite is exit 0.
  assert.equal(later('hooks', suite({ 'a.test.mjs': passing })).code, 0);
  // A failing suite: the last line, the verdict, is printed.
  let r = later('hooks', suite({ 'a.test.mjs': head + "test('a plain test', () => { assert.equal(1, 2); });\n" }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^SUITE hooks: FAILED \(exit 1\) — a failing test has no wall-clock limit, or the failures could not be read$/m);
  // A part missing a file: the line before any test runs is printed.
  r = later('part', 'walk', plugin({ 'skills/gate/tests/real-walk.test.mjs': named('the walk ran') }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^SUITE walk: FAILED — not in the installed plugin: /m);
  // A wrong call: the usage is printed, exit 2.
  r = later('both', '.');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^usage: node run-suite\.mjs <hooks\|gate> <tests folder>$/m);
});

test('a wrong call is exit 2 with the usage', () => {
  for (const args of [['both', '.'], ['hooks'], ['hooks', path.join(os.tmpdir(), 'no-such-folder-run-suite')]]) {
    const r = spawnSync(process.execPath, [RUNNER, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^usage: node run-suite\.mjs <hooks\|gate> <tests folder>$/m);
  }
});
