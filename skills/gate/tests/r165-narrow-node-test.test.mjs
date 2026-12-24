import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5 item N): "Break runs of `node --test` are never narrowed ... a break that names one instant test
// still waited for an unrelated 3 s test in the same file." selectCommand now picks the files that hold the named tests and
// their titles (--test-name-pattern); any doubt keeps the full command. The real node runs the narrowed commands here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selectCommand } from '../scripts/proof-select.mjs';
import { testSpans } from '../scripts/proof-record.mjs';

const redProof = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-narrow-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const envOf = () => Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: fresh('state'), SANAD_PROJECTS_DIR: path.join(root, 'projects') }).filter(([k]) => !/^NODE_(?:TEST_CONTEXT|OPTIONS|V8_COVERAGE)$/.test(k)));

const at = (file, line, title, end = line) => ({ file, line, end, titles: [title], skipped: false });
const A = 'test/a.test.mjs', B = 'test/b.test.mjs';
const declared = [at(A, 3, 'adds one'), at(A, 4, 'adds one more'), at(B, 3, 'drops one')];
const narrowed = (command, parts, tests = declared, opts = {}) => {
  const r = selectCommand(command, parts, tests, opts);
  assert.equal(r.narrowed, true, r.why);
  return r.command;
};
const stays = (command, why, parts = ['drops one'], tests = declared, opts = {}) => {
  const r = selectCommand(command, parts, tests, opts);
  assert.equal(r.narrowed, false, `${command.join(' ')} was narrowed to ${r.command.join(' ')}`);
  assert.deepEqual(r.command, command);
  assert.match(r.why, why);
};

test('[N] node --test runs only the files that hold the named tests, with their whole titles as one pattern', () => {
  assert.deepEqual(narrowed(['node', '--test', A, B], ['drops one']), ['node', '--test', '--test-name-pattern=^(?:drops one)$', B]);
  // Every test a part names is picked: "adds one" is words of both titles.
  assert.deepEqual(narrowed(['node', '--test', './' + A, B], ['adds one']), ['node', '--test', '--test-name-pattern=^(?:adds one|adds one more)$', './' + A]);
  assert.deepEqual(narrowed(['node', '--test', A, B], ['adds one more', 'drops one']), ['node', '--test', '--test-name-pattern=^(?:adds one more|drops one)$', A, B]);
  // The folder the command runs in, and Windows words.
  assert.deepEqual(narrowed(['node.exe', '--test', 'b.test.mjs'], ['drops one'], declared, { cwd: 'test' }), ['node.exe', '--test', '--test-name-pattern=^(?:drops one)$', 'b.test.mjs']);
  assert.deepEqual(narrowed(['node', '--test', 'test\\B.test.mjs'], ['drops one'], declared, { platform: 'win32' }).at(-1), 'test\\B.test.mjs');
});

test('[N] the known plain options stay where they are', () => {
  const options = ['--no-warnings', '--import', 'tsx', '--test', '--test-concurrency=2', '--test-reporter', 'spec', '--test-reporter-destination=stdout', '--test-timeout=5000', '--test-force-exit', '--require=./setup.cjs'];
  assert.deepEqual(narrowed(['node', ...options, A, B], ['drops one']), ['node', ...options, '--test-name-pattern=^(?:drops one)$', B]);
});

test('[N control] any doubt keeps the full command', () => {
  const run = ['node', '--test'];
  for (const o of ['--test-name-pattern=x', '--test-skip-pattern=x', '--test-only', '--test-shard=1/2', '--test-isolation=none', '--experimental-test-coverage', '--watch', '--some-new-option', '--']) {
    stays([...run, o, A, B], /not known to be safe/);
  }
  stays([...run, '--test-reporter', '--test-timeout=5', B], /--test-reporter has no value/);
  stays(run, /names no test file/);
  for (const word of ['test', 'test/', 'test/*.test.mjs', 'test/{a,b}.test.mjs', '../x/b.test.mjs', '/abs/b.test.mjs', 'C:/abs/b.test.mjs', '--test-reporter=spec']) stays([...run, B, word], /is not a plain test file path/);
  stays([...run, 'test\\b.test.mjs'], /is not a plain test file path/, ['drops one'], declared, { platform: 'linux' });
  stays([...run, A], /own file list does not hold test\/b\.test\.mjs/);
  stays([...run, B], /not under the folder/, ['drops one'], declared, { cwd: 'web' });
  stays([...run, B], /folder the command runs in is not known/, ['drops one'], declared, { cwd: '/copy/of/repo' });
  stays([...run, B], /names no declared test/, ['a title nobody wrote']);
  stays([...run, A], /has placeholders/, ['adds'], [at(A, 3, 'adds %i')]);
  stays([...run, A], /written inside another test/, ['inner'], [at(A, 3, 'outer', 9), at(A, 5, 'inner', 6)]);
  stays([...run, 'test/c.test.py'], /not a JavaScript test file/, ['x'], [at('test/c.test.py', 1, 'x')]);
  const many = Array.from({ length: 41 }, (_, i) => at(A, i + 1, `rule ${i} holds`));
  stays([...run, A], /41 titles, more than 40/, ['holds'], many);
  stays([...run, A], /too long for one command line/, ['holds'], [at(A, 1, 'holds ' + 'x'.repeat(9000))]);
  for (const command of [['npm', 'test'], ['npx', 'tsx', '--test', B], ['node', 'run.mjs', '--test', B]]) stays(command, /runner is not known/);
  stays(['node', '--eval', '--test', B], /not known to be safe/);
  stays(['bash', '-c', 'node --test ' + B], /shell wrapper/);
});

// A test file whose every test says that it ran. Titles as a source writes them: regex characters, quotes, a backslash at the
// end, Arabic; the same title in two suites; a suite that is not named; an unrelated test.
const TITLES = ['costs (a+b)* [x] ^y$ | z?', 'says "yes" & \'no\' %PATH% <ok>', 'ends with a backslash \\', '/slashes/i', 'يحفظ الصف', '-starts with a dash'];
const source = [
  "import { test, it, describe } from 'node:test';",
  "import fs from 'node:fs';",
  "const ran = (name) => fs.appendFileSync(process.env.RAN, name + '\\n');",
  ...TITLES.map((t) => `test(${JSON.stringify(t)}, () => ran(${JSON.stringify(t)}));`),
  "describe('one', () => { describe('deep', () => { it('is kept', () => ran('one kept')); it('other', () => ran('other')); }); });",
  "describe('two', () => { it('is kept', () => ran('two kept')); });",
  "test('is kept too', () => ran('too'));",
  "test('unrelated', () => ran('unrelated'));",
  "test('never runs', { skip: true }, () => ran('never'));",
  '',
].join('\n');
function runIn(dir, command) {
  const log = path.join(dir, `ran-${++n}.txt`);
  fs.writeFileSync(log, '');
  const r = spawnSync(command[0], command.slice(1), { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...envOf(), RAN: log } });
  return { status: r.status, said: r.stdout + r.stderr, ran: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const folder = fresh('real');
fs.mkdirSync(path.join(folder, 'test'));
fs.writeFileSync(path.join(folder, A), source);
fs.writeFileSync(path.join(folder, B), "import { test } from 'node:test';\nimport fs from 'node:fs';\ntest('is kept', () => fs.appendFileSync(process.env.RAN, 'b kept\\n'));\ntest('b other', () => fs.appendFileSync(process.env.RAN, 'b other\\n'));\n");
const spans = [A, B].flatMap((f) => testSpans(fs.readFileSync(path.join(folder, f), 'utf8'), f));

test('[N] the real node runs exactly the named test: regex characters, quotes, a last backslash, Arabic', () => {
  for (const title of TITLES) {
    const r = runIn(folder, narrowed([process.execPath, '--test', A, B], [title], spans));
    assert.equal(r.status, 0, r.said);
    assert.deepEqual(r.ran, [title], r.said);
  }
});

test('[N] the real node finds one title in nested suites and in two files; a longer title and the rest stay out', () => {
  const parts = ['is kept'];
  const without = spans.filter((s) => s.titles[0] !== 'is kept too');
  const r = runIn(folder, narrowed([process.execPath, '--test', A, B], parts, without));
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(r.ran.sort(), ['b kept', 'one kept', 'two kept'], r.said);
});

test('[N control] a pattern that fits no test runs nothing, fails nothing and exits 0', () => {
  const r = runIn(folder, [process.execPath, '--test', '--test-name-pattern=^(?:no such title)$', A]);
  assert.equal(r.status, 0, r.said);
  assert.deepEqual(r.ran, []);
});

// ---- Through the proof ----
// The app, a test file with an instant test and an unrelated one that notes the app it saw, and one break of the app.
function proofOf(title, mustFail) {
  const env = envOf(), repo = fresh('repo'), log = path.join(fresh('log'), 'seen.txt');
  fs.writeFileSync(log, '');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const ok = true;\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  git('add', '--all'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.test.mjs'), ["import { test, describe } from 'node:test';", "import assert from 'node:assert/strict';", "import fs from 'node:fs';", "import { ok } from './app.mjs';",
    `describe('the app', () => { test('${title}', () => assert.equal(ok, true)); });`,
    "test('an unrelated slow one', () => fs.appendFileSync(process.env.SEEN, ok ? 'fixed\\n' : 'broken\\n'));", ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'tests');
  const breaks = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'not ok', file: 'app.mjs', find: 'ok = true', put: 'ok = false', mustFail: [mustFail] }]));
  const r = spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--base', 'main', '--breaks', breaks, '--then-green', '--', process.execPath, '--test', 'app.test.mjs'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env: { ...env, SEEN: log } });
  return { out: r.stdout + r.stderr, status: r.status, seen: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}

test('[N] a break that names one test never runs the unrelated test of its file; the passing run still runs both', () => {
  const r = proofOf('is ok (now)', 'is ok (now)');
  assert.match(r.out, /BREAK ✓ not ok: all 1 named test\(s\) fail/, r.out);
  assert.match(r.out, /RED-PROOF: PROVED ✓/, r.out);
  assert.ok(r.seen.includes('fixed'), 'the passing run is the full command');
  assert.ok(!r.seen.includes('broken'), `the break run left the unrelated test out: ${r.seen}`);
});

test('[N control] a narrowed run in which nothing ran is no caught break: the full command runs once and is judged', () => {
  // The source writes a line of the title as an escape, so the reader's title is not the one node knows.
  const r = proofOf('is \\x6fk', 'is x6fk');
  assert.equal(r.seen.filter((l) => l === 'broken').length, 1, `the full command ran once on the broken app: ${r.seen}\n${r.out}`);
  assert.match(r.out, /BREAK ✗ not ok/, r.out);
  assert.notEqual(r.status, 0, r.out);
});
