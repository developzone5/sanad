// 2026-12-07 (test 10 problems 4 and 7).
//  - Problem 4: a test title may hold any character, " — " too. The red run (`note-check.mjs --red`) reads each failing
//    test's name whole from the proof tool's lines, so a title with an em dash, quotes, brackets or Arabic is matched.
//  - Problem 7: when the note's test passes on the reviewed code, the refusal's first line is the one thing to do.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'note-check.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'note-check-red-names-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, env });

// The title of the note's test: an em dash, quotes, brackets and Arabic inside one describe name.
const TITLE = 'top bar — role «مدير» "manager" [ar] > keeps the total';
const FULL = 'app.test.cjs > ' + TITLE;

let n = 0;
// A task repository: the reviewed commit (the pin) gives 1, the fix gives 2. check.cjs is a runner that names its
// failures as vitest does; `failures(value)` returns the FAIL lines it prints for the value app.cjs gives.
function fixture({ reviewed = 1, failures }) {
  const dir = path.join(root, 'case' + (++n));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), `module.exports = ${reviewed};\n`);
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {});\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    `const lines = (${failures.toString()})(require('./app.cjs'));`,
    'if (lines.length) { console.log(lines.join("\\n")); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', 'app.cjs', 'app.test.cjs', 'check.cjs'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n  it(${JSON.stringify(TITLE)}, () => {});\n});\n`);
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2; // the fix\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: [{ name: 'node', cwd: repo, testCommand: [process.execPath, 'check.cjs'], server: false, fixFiles: [] }], base: pin, branch: 'main' }));
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString(), round: 1 }] }));
  return { repo, notes, pin };
}
const ACTION = 'NOTE 1: NOT RED — its test passes on the reviewed code; make the test fail there: assert the exact result the fix changes (or fold the case into a test that fails on the reviewed code), then run --red again.';
// The lines note-check itself writes after the proof tool's lines (the refusal).
const refusal = (stdout) => {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  let last = -1;
  lines.forEach((l, i) => { if (/^(?:RED RUN|RED-PROOF|\s+GREEN|\s+✓ assert|\s+✗|\s+\?)/.test(l)) last = i; });
  return lines.slice(last + 1);
};

test('problem 4: a test title with " — ", quotes, brackets and Arabic is read whole and matched', () => {
  // The runner prints the whole title; the reason the proof tool adds holds " — " too.
  const f = fixture({ failures: (v) => (v !== 2 ? [` FAIL  ${'app.test.cjs > top bar — role «مدير» "manager" [ar] > keeps the total'}`, 'AssertionError: expected 1 to be 2'] : []) });
  for (const title of [TITLE, FULL]) {
    const r = run(['--red', 'N1', '--test', title, '--notes', f.notes]);
    assert.equal(r.status, 0, title + '\n' + r.stdout + r.stderr);
    assert.ok(r.stdout.includes(`CONFIRMED BY A TEST: NOTE 1 — its test (${FULL}) failed on the reviewed code`), r.stdout);
  }
  // 2026-12-23 (third read of 1.6.5): " > " stands inside this one title, so its last words alone name no test for certain.
  // They were taken before; now the run says why and asks for the whole name.
  const short = run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]);
  assert.equal(short.status, 1, short.stdout + short.stderr);
  assert.ok(short.stdout.includes(`"keeps the total" is not for certain the test that failed (${FULL})`), short.stdout);
  // What counts as failed is unchanged: another title is not matched.
  const other = run(['--red', 'N1', '--test', 'shows the role', '--notes', f.notes]);
  assert.equal(other.status, 1, other.stdout + other.stderr);
  assert.ok(other.stdout.includes(`no test named "shows the role" failed on the reviewed code (failed: ${FULL})`), other.stdout);
});

test('problem 7: the note\'s test passes on the reviewed code: the refusal\'s first line is the action', () => {
  // No test fails on the reviewed code (it had no catch at all: the case is not reached).
  const f = fixture({ reviewed: 2, failures: () => [] });
  const r = run(['--red', 'N1', '--test', TITLE, '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = refusal(r.stdout);
  assert.equal(lines[0], ACTION, r.stdout);
  assert.match(lines[1], /^NOT RED: NOTE 1 — no test failed on the reviewed code \(log: .*\); the note stays in the note check$/, 'the rest stays after it');
  assert.equal(fs.existsSync(path.join(f.notes, 'note-red.json')), false);
});

test('problem 7: another test fails on the reviewed code but the note\'s own test passes there: the action comes first', () => {
  const f = fixture({ failures: (v) => (v !== 2 ? [' FAIL  app.test.cjs > app — older > keeps the old total', 'AssertionError: expected 1 to be 2'] : []) });
  const r = run(['--red', 'N1', '--test', TITLE, '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = refusal(r.stdout);
  assert.equal(lines[0], ACTION, r.stdout);
  assert.match(lines[1], /^NOT RED: NOTE 1 — no test named .* failed on the reviewed code \(failed: app\.test\.cjs > app — older > keeps the old total\)/);
});

test('review of task 4: a title inside another test\'s failure reason is no match', () => {
  // The test named `Save` passes on the reviewed code; another test fails with `Save` in its reason, " — " too.
  const f = fixture({ failures: (v) => (v !== 2 ? [' FAIL  app.test.cjs > app > keeps the old total', 'AssertionError: expected Save — to equal Save!'] : []) });
  const r = run(['--red', 'N1', '--test', 'Save', '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes('CONFIRMED BY A TEST'), r.stdout);
  assert.equal(fs.existsSync(path.join(f.notes, 'note-red.json')), false);
  const lines = refusal(r.stdout);
  assert.equal(lines[0], ACTION, r.stdout);
  assert.match(lines[1], /^NOT RED: NOTE 1 — no test named "Save" failed on the reviewed code \(failed: app\.test\.cjs > app > keeps the old total — AssertionError: expected Save\)/, r.stdout);
});

test('review of task 4: the note\'s test is past the failures the proof prints: no "passes" action line', () => {
  // Twelve other tests fail by an assertion first; the note's own test is the thirteenth, not shown by the proof.
  const f = fixture({ failures: (v) => (v !== 2 ? [
    ...Array.from({ length: 12 }, (_, i) => [` FAIL  app.test.cjs > app > other ${i + 1}`, `AssertionError: expected ${i} to be 2`]).flat(),
    ` FAIL  ${'app.test.cjs > top bar — role «مدير» "manager" [ar] > keeps the total'}`, 'AssertionError: expected 1 to be 2'] : []) });
  const r = run(['--red', 'N1', '--test', TITLE, '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes('its test passes on the reviewed code'), r.stdout);
  assert.match(r.stdout, /^NOT RED: NOTE 1 — no test named .* failed on the reviewed code \(failed: .*; the proof names only 12 of 13 failing tests\)/m, r.stdout);
});

test('problem 7: the note\'s test fails there by a crash, not an assertion: no "passes" action line', () => {
  const f = fixture({ failures: (v) => (v !== 2 ? [` FAIL  ${'app.test.cjs > top bar — role «مدير» "manager" [ar] > keeps the total'}`, 'TypeError: x is not a function'] : []) });
  const r = run(['--red', 'N1', '--test', TITLE, '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes('its test passes on the reviewed code'), r.stdout);
  assert.match(r.stdout, /^NOT RED: NOTE 1 — /m);
});
