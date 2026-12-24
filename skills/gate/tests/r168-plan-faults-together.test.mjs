// 2026-12-24 (owner, 1.6.8 item 3): a break plan with four kinds of fault needed five starts, for the proof ended at the
// first kind. One pass now reads every break and every rule and prints all the faults, each with its correction; what is a
// fault, the exit code and the refusal line stay as they were.
import './safe-env.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixLines } from '../scripts/pre-review.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const roots = [fs.mkdtempSync(path.join(os.tmpdir(), 'plan-faults-git-'))];
// An empty file: Git for Windows cannot read the null device as its settings.
const emptyConfig = path.join(roots[0], 'config');
fs.writeFileSync(emptyConfig, '');
const gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig,GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

const RULE = 'module.exports = { saves: true, cleans: true, closes: true };\n';
const CHECK = 'require("node:fs").appendFileSync(process.env.RAN_MARKER, "ran\\n");\n';
const OLD = "it('[C1] keeps the old rule', () => { expect(1).toBe(1); });\n";
const NEW = OLD + ["it('[C1] cleans the new way', () => {", '  expect(2).toBe(2);', '});', "it('closes the form', () => {", '  expect(3).toBe(3);', '});',
  // In two pieces, so that this fixture's line is not read as a check of this file.
  "it('never saves twice', () => {", '  expect(api.save).toHaveBeen' + 'CalledTimes(0);', '});', ''].join('\n');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-faults-'));
  roots.push(root);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...gitEnv } });
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  const tests = path.join(repo, 'src', 'form.test.cjs');
  fs.writeFileSync(path.join(repo, 'rule.cjs'), RULE); fs.writeFileSync(path.join(repo, 'check.cjs'), CHECK); fs.writeFileSync(tests, OLD);
  git('add', '-A'); git('commit', '-qm', 'base');
  fs.writeFileSync(tests, NEW);
  const marker = path.join(root, 'ran.txt'), breaks = path.join(root, 'breaks.json');
  const proof = (list, extra) => {
    fs.writeFileSync(breaks, JSON.stringify(list));
    const r = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'HEAD', '--breaks', breaks, ...extra, '--', process.execPath, 'check.cjs'],
      { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, ...gitEnv, RAN_MARKER: marker, SANAD_STATE_DIR: path.join(root, 'state') } });
    assert.ok(!fs.existsSync(marker), 'no test ran');
    assert.equal(fs.readFileSync(path.join(repo, 'rule.cjs'), 'utf8'), RULE, 'the file is untouched');
    return r;
  };
  return { repo, git, proof };
}
const closes = { name: 'closes off', file: 'rule.cjs', find: 'closes: true', put: 'closes: false', mustFail: ['closes the form'] };
// One break for each kind of fault.
const FAULTY = [closes,
  { name: 'not filled in', file: '', find: '', put: '', mustFail: ['closes the form'] },
  { name: 'no titles', file: 'rule.cjs', find: 'closes: true', put: 'closes: false' },
  { name: 'same text', file: 'rule.cjs', find: 'saves: true', put: 'saves: true', mustFail: ['closes the form'] },
  { name: 'gone text', file: 'rule.cjs', find: 'saves: maybe', put: 'saves: false', mustFail: ['closes the form'] },
  { name: 'twice', file: 'rule.cjs', find: 'true', put: 'false', mustFail: ['closes the form'] },
  { name: 'no file', file: 'src/gone.cjs', find: 'a', put: 'b', mustFail: ['closes the form'] },
  { name: 'shared tag', file: 'rule.cjs', find: 'cleans: true', put: 'cleans: false', mustFail: ['[C1]'] },
  { name: 'not code', file: 'rule.cjs', find: 'cleans: true', put: 'cleans: (false', mustFail: ['closes the form'] },
  { name: 'no such test', file: 'rule.cjs', find: 'cleans: true', put: 'cleans: false', mustFail: ['words no title here holds'] }];
const LINES = [
  /BREAK EMPTY ✗ not filled in: its file, find, put are empty; write the file, the exact text to find and the text to put/,
  /BREAK INCOMPLETE ✗ no titles: it has no mustFail; write the list of test titles that must fail/,
  /BREAK INVALID ✗ same text: the break changes nothing .*write a break that changes one rule/,
  /break "gone text" matches 0 time\(s\) in rule\.cjs; it must match exactly once\. Nothing changed\. Take the text to find from the file as it is now\./,
  /break "twice" matches 3 time\(s\) in rule\.cjs; it must match exactly once\. Nothing changed\. Add the lines around it/,
  /break "no file" matches 0 time\(s\) in src\/gone\.cjs; it must match exactly once\. Nothing changed\. That file cannot be read here: correct its path\./,
  /BREAK AMBIGUOUS ✗ shared tag: mustFail part "\[C1\]"/,
  /name each test by words of its own title/,
  /UNPROVEN ✗ src\/form\.test\.cjs: 1 new "nothing happens" check/,
  /Add a break of each such test's rule whose mustFail names that test/,
  /BREAK INVALID ✗ not code: with the break put in, rule\.cjs does not parse .*write a break that keeps the file valid code/,
  /BREAK UNNAMED ✗ no such test: mustFail part "words no title here holds" names no test/,
];

test('[1.6.8 item 3] every kind of fault of a break plan is printed in one start, each with its correction', () => {
  const f = fixture();
  const r = f.proof(FAULTY, ['--check-plan']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  for (const line of LINES) assert.match(r.stdout, line);
  // A good break is in no line, and no fault is made of what another fault left out.
  assert.doesNotMatch(r.stdout, /closes off|PLAN OK|REFUSED — nothing ran/);
  assert.equal((r.stdout.match(/not filled in:/g) || []).length, 1, 'the entry that is not filled in is named once');
  assert.match(r.stdout.trimEnd().split(/\r?\n/).pop(), /every fault of this break plan is above, each with its correction/);
});

test('[1.6.8 item 3] a real proof says the same faults, and starts nothing', () => {
  const f = fixture();
  // An empty put is a break that deletes text: no fault of a real run, as before.
  const r = f.proof(FAULTY, ['--then-green', '--parallel', '1']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /BREAK EMPTY ✗ not filled in: its file, find are empty/);
  for (const line of LINES.slice(1)) assert.match(r.stdout, line);
});

test('[1.6.8 item 3] one kind of fault reads and ends as before: its own exit code, no added line', () => {
  const f = fixture();
  const proven = { name: 'saves off', file: 'rule.cjs', find: 'saves: true', put: 'saves: false', mustFail: ['never saves twice'] };
  assert.equal(f.proof([closes, proven], ['--check-plan']).stdout.trimEnd().split(/\r?\n/).pop(), 'PLAN OK', 'control');
  const same = f.proof([{ ...closes, put: closes.find }, proven], ['--check-plan']);
  assert.equal(same.status, 1, 'a break that changes nothing keeps its exit code');
  assert.match(same.stdout.trimEnd().split(/\r?\n/).pop(), /a break changes nothing, so nothing ran\.$/);
  // Two breaks of the same kind: both are named (only the first was).
  const two = f.proof([{ ...closes, find: 'one' }, { ...proven, find: 'two' }], ['--check-plan']);
  assert.equal(two.status, 2);
  assert.match(two.stdout, /break "closes off" matches 0/);
  assert.match(two.stdout, /break "saves off" matches 0/);
  assert.doesNotMatch(two.stdout, /every fault of this break plan/);
});

test('[1.6.8 item 3] a break behind a link is named beside the other faults; first, it still ends as a refusal', { skip: process.platform === 'win32' && 'a link needs rights on Windows' }, () => {
  const f = fixture();
  const away = path.join(path.dirname(f.repo), 'away');
  fs.mkdirSync(away); fs.writeFileSync(path.join(away, 'config.cjs'), 'module.exports = 1;\n'); fs.writeFileSync(path.join(away, 'other.cjs'), 'module.exports = 1;\n');
  fs.symlinkSync(away, path.join(f.repo, 'shared'));
  const at = (file) => ({ name: file, file, find: 'exports = 1', put: 'exports = 2', mustFail: ['closes the form'] });
  const r = f.proof([at('shared/config.cjs'), at('shared/other.cjs'), { ...closes, find: 'gone' }], ['--check-plan']);
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, /shared\/config\.cjs stands behind shared, which is a link now/);
  assert.match(r.stdout, /shared\/other\.cjs stands behind shared, which is a link now/);
  assert.match(r.stdout, /break "closes off" matches 0 time\(s\)/);
  assert.equal(r.stdout.trimEnd().split(/\r?\n/).pop(), 'RED-PROOF: REFUSED — nothing ran');
  assert.equal(fs.readFileSync(path.join(away, 'config.cjs'), 'utf8'), 'module.exports = 1;\n');
});

test('[1.6.8 item 3] the fix line of the review check sends the reader to the other faults too', () => {
  const stale = 'RED-PROOF: break "a" matches 0 time(s) in rule.cjs; it must match exactly once. Nothing changed.';
  const fix = (out) => fixLines([{ name: 'break plan', code: 2, out }], { repo: '/r', base: 'main', notes: '/n' }).join('\n');
  assert.match(fix(`${stale}\n  BREAK UNNAMED ✗ b: mustFail part "x" names no test`), /breaks\.mjs.* replace .*; and correct each other break named above as its own line says/);
  assert.doesNotMatch(fix(stale), /each other break/, 'control: nothing else is wrong');
});
