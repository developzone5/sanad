import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5): "Copy no login, token, credential or env file." The second read of 1.6.5 found five ways round it:
// the check read file names and never a file's text; a clone the owner made by hand was not asked about at all; a file made
// while the sync waited for its services went too; the setup checked one commit and sent the one that was there later; and a
// command with a literal token went word for word. Every value here is made up and put together, so no secret-shaped text
// stands in this file; the second PC is a stand-in (read2-stand-in.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import { HOST, REMOTE, SCRIPTS, everyText, gitIn, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';

const load = async (file) => { try { return await import(pathToFileURL(file).href); } catch { return {}; } };
const setup = await load(path.join(REMOTE, 'second-pc-setup.mjs')), pc = await load(path.join(REMOTE, 'second-pc.mjs'));
const runs = await load(path.join(REMOTE, 'second-pc-run.mjs')), sanad = await load(path.join(SCRIPTS, 'sanad.mjs'));
const root = newRoot('r165-read2-sent-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });

const NPM = 'npm' + '_' + 'a1B2'.repeat(9), PLAIN = 'made' + 'Up' + 'Value4Tests';
const NPMRC = `registry=https://registry.example.com/\n//registry.example.com/:_authToken=${NPM}\n`;
const why = (w) => String(setup.notSent(w.repo));

test('[1.6.5 read 2] a tracked file with a registry login, a key or a password keeps the repository here, by its text and not only its name; the value is never named', () => {
  assert.match(why(repository(root, { files: { 'a.js': '1\n', '.npmrc': NPMRC } })), /^\.npmrc holds an npm token/);
  assert.match(why(repository(root, { files: { 'a.js': '1\n', 'web/.npmrc': `//npm.example.com/:_authToken=${PLAIN}\n` } })), /^web\/\.npmrc holds a package registry login/);
  assert.match(why(repository(root, { files: { 'k.txt': `-----BEGIN ${'PRIVATE'} KEY-----\nx\n` } })), /^k\.txt holds a private key block/);
  const said = why(repository(root, { files: { 'appsettings.json': JSON.stringify({ Mail: { Password: PLAIN } }, null, 2) } }));
  assert.match(said, /^appsettings\.json gives a real value to `[^`]*Password`/);
  assert.ok(!said.includes(PLAIN));
  // Names of a login with no value in the file, a binary file and a template are no login.
  assert.equal(why(repository(root, { files: { '.npmrc': '//registry.example.com/:_authToken=${NPM_TOKEN}\n', '.env.example': 'DB_PASSWORD=\n', 'a.bin': `\0${NPM}` } })), '');
});

test('[1.6.5 read 2] the whole history that goes is read: a file that is gone, a second name of the same text, and the messages', () => {
  const gone = repository(root, { files: { 'a.js': '1\n', '.npmrc': NPMRC } });
  gone.git('rm', '-q', '.npmrc'); gone.git('commit', '-qm', 'gone');
  assert.match(why(gone), /^\.npmrc holds an npm token in the history/);
  // git lists a text once, under one of its names: the other name is the env file's.
  const twin = repository(root, { files: { 'a.txt': 'A=1\n', 'b/.env': 'A=1\n' } });
  twin.git('rm', '-q', 'b/.env'); twin.git('commit', '-qm', 'gone');
  assert.match(why(twin), /^b\/\.env is a credential or env file in the history/);
  const told = repository(root);
  told.git('commit', '-q', '--allow-empty', '-m', `use ${NPM}`);
  assert.match(why(told), /^a commit message holds an npm token/);
  // Only the branch that is sent counts, and a merge's own text does.
  const side = repository(root);
  side.git('checkout', '-qb', 'side'); write(side.repo, { '.npmrc': NPMRC }); side.git('add', '-A'); side.git('commit', '-qm', 'side');
  side.git('checkout', '-q', 'work');
  assert.equal(why(side), '');
  side.git('merge', '-q', '--no-ff', '--no-commit', 'side'); write(side.repo, { '.npmrc': 'a=1\n' }); side.git('add', '-A'); side.git('commit', '-qm', 'merge');
  assert.match(why(side), /^\.npmrc holds an npm token in the history/);
});

test('[1.6.5 read 2] a history that passed is not read again, a new commit is, and a changed list reads everything once more', () => {
  const w = repository(root);
  assert.equal(why(w), '');
  const dir = path.join(process.env.SANAD_STATE_DIR, 'second-pc-setup');
  const kept = () => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('-sent.json')).map((f) => path.join(dir, f)).find((f) => fs.readFileSync(f, 'utf8').includes(w.git('rev-parse', 'work')));
  const file = kept();
  assert.ok(file, 'the commit that passed is kept');
  write(w.repo, { '.npmrc': NPMRC }); w.git('add', '-A'); w.git('commit', '-qm', 'two');
  assert.match(why(w), /^\.npmrc holds an npm token/);
  assert.equal(kept(), undefined, 'one that did not pass is never kept');
  const head = w.git('rev-parse', 'HEAD'), saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...saved, commits: [head] }));
  assert.equal(why(w), '', 'control: a kept commit is not read again');
  fs.writeFileSync(file, JSON.stringify({ ...saved, rules: 'older', commits: [head] }));
  assert.match(why(w), /^\.npmrc holds an npm token/);
});

test('[1.6.5 read 2] a clone the owner made by hand: a new env file keeps the work here, and the files git tracked before go as they did', () => {
  const w = repository(root, { clone: 'C:/r/App', files: { 'a.js': '1\n', '.env': 'A=1\n', '.npmrc': NPMRC } });
  assert.equal(pc.secondPc(w.repo).on, true, 'control: tracked files are his own rule');
  write(w.repo, { 'a.js': '2\n' });
  assert.equal(pc.secondPc(w.repo).on, true, 'control: a changed file with no secret');
  // 2026-12-22 (review of 1.6.5): a changed one went with its new password; what is new there is asked about, tracked or not.
  write(w.repo, { '.env': 'A=2\n' });
  assert.equal(pc.secondPc(w.repo).on, false, 'a changed env file');
  write(w.repo, { '.env': 'A=1\n' });
  assert.equal(pc.secondPc(w.repo).on, true, 'control: as it was');
  write(w.repo, { 'api/.env.local': 'A=1\n' });
  const off = pc.secondPc(w.repo);
  assert.deepEqual([off.on, off.why], [false, 'not-sent']);
  assert.match(pc.noRemoteLine(off), /^NO-REMOTE: .*api\/\.env\.local is a credential or env file .*; run on this PC\.$/);
  w.git('add', '-A');
  assert.equal(pc.secondPc(w.repo).on, false, 'added and not committed is still new');
});

const cloneByHand = (p, w) => {
  const clone = path.join(p.home, 'mine').replace(/\\/g, '/');
  w.git('clone', '-q', w.repo, clone);
  w.git('config', 'sanad.remoteRepo', clone);
  return clone;
};

test('[1.6.5 read 2] the very commit that is sent is checked: an env file or a login made while the sync works never leaves this PC', windowsOnly, async () => {
  const cases = [
    ['a clone Sanad made', 'late/.env', 'SHOP_KEY=made-up-late-value\n', /late\/\.env is a credential or env file/],
    ['a clone Sanad made', 'late.npmrc', `//npm.example.com/:_authToken=${PLAIN}\n`, /late\.npmrc holds a package registry login/],
    ['a clone made by hand', 'late/.env', 'SHOP_KEY=made-up-late-value\n', /late\/\.env is a credential or env file/],
  ];
  for (const [kind, file, text, reason] of cases) {
    const p = standIn(root), w = repository(root);
    if (kind === 'a clone Sanad made') assert.equal((await p.setup(w.repo)).code, 0, kind); else cloneByHand(p, w);
    write(w.repo, { 'app.js': 'two\n' });
    const at = path.join(w.repo, file);
    p.once(`import fs from 'node:fs'; fs.mkdirSync(${JSON.stringify(path.dirname(at))}, { recursive: true }); fs.writeFileSync(${JSON.stringify(at)}, ${JSON.stringify(text)});`);
    const r = await p.sync(w.repo);
    assert.ok(fs.existsSync(at), 'control: the file was made after the sync began');
    assert.doesNotMatch(r.out, /^SYNCED /m, `${kind}: ${r.all}`);
    assert.equal(r.code, 3, `${kind}: ${r.all}`);
    assert.match(r.out, /^NO-REMOTE: this repository is not sent to .*; run on this PC\.$/m);
    assert.match(r.out, reason);
    assert.ok(!r.all.includes('made-up-late-value') && !r.all.includes(PLAIN));
    fs.rmSync(at);
    const again = await p.sync(w.repo);
    assert.match(again.out, /^SYNCED /m, `${kind}, control: the same code without the file goes: ${again.all}`);
  }
});

test('[1.6.5 read 2] the setup sends the commit it checked, not the one that is there by then', windowsOnly, async () => {
  const p = standIn(root), w = repository(root), checked = w.git('rev-parse', 'HEAD');
  p.once(`import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const git = (...a) => execFileSync('git', ['-C', ${JSON.stringify(w.repo)}, ...a], { windowsHide: true });
fs.writeFileSync(${JSON.stringify(path.join(w.repo, '.env'))}, 'SHOP_KEY=made-up-late-value\\n');
git('add', '-A'); git('commit', '-qm', 'late');`);
  const r = await p.setup(w.repo);
  assert.notEqual(w.git('rev-parse', 'HEAD'), checked, 'control: a commit came in between');
  assert.equal(r.code, 0, r.all);
  const clone = w.config('sanad.remoteRepo'), there = gitIn(clone);
  assert.equal(there('rev-parse', 'HEAD'), checked);
  assert.throws(() => there('cat-file', '-e', w.git('rev-parse', 'HEAD:.env')), 'the late file never went');
  assert.ok(!everyText(p.home).includes('made-up-late-value'));
});

test('[1.6.5 read 2] a check whose command holds a login, token or password stays on this PC, with a line that does not name it', async () => {
  const w = repository(root, { clone: 'C:/r/App' });
  const words = (...args) => runs.wordsThere({ executable: 'node', args }, w.repo, w.repo);
  for (const args of [
    ['app.js', '--token', PLAIN], ['app.js', `--token=${PLAIN}`], ['app.js', '--api-key', PLAIN], ['app.js', '--db-password', 'abc'],
    ['app.js', `-p:ApiKey=${PLAIN}`], ['app.js', `--url=https://me:${PLAIN}@db.example.com/x`], ['app.js', `Server=db;Password=${PLAIN}`], ['app.js', NPM],
  ]) {
    const got = words(...args);
    assert.match(String(got.why), /^the command holds a login, token or password, which is never sent$/, args.slice(1).join(' ').replaceAll(PLAIN, '*'));
  }
  // Ordinary words go as before.
  for (const args of [['--test', 'auth-token.test.mjs'], ['--test', '--test-name-pattern', 'a wrong password is refused'], ['app.js', '--max-tokens=100'], ['app.js', '--url=https://db.example.com:8080/x']]) assert.equal(words(...args).why, undefined, args.join(' '));
  const lines = [], sent = [], spec = { executable: process.execPath, args: ['app.js', '--token', PLAIN], cwd: w.repo, outputRoot: path.join(root, 'out') };
  const got = await runs.placeFirst(spec, { say: (l) => lines.push(l), place: async (s) => ({ spec: s, placed: 'x', fellBack: false }), ready: async () => pc.secondPc(w.repo), send: async (t) => { sent.push(t); return { code: 0, out: 'SYNCED x\n' }; } });
  assert.deepEqual([got.spec.executable, sent.length, lines.length], [process.execPath, 0, 1]);
  assert.ok(!lines.join().includes(PLAIN));
});

test('[1.6.5 read 2] a task\'s own test command with a token in it is written for this PC, and one without is written for the second PC', () => {
  const w = repository(root, { clone: 'C:/r/App' });
  const specOf = (mark, name) => {
    const notesDir = path.join(root, name);
    fs.mkdirSync(notesDir, { recursive: true });
    sanad.fillSpecs({ top: w.repo, notesDir, config: {}, task: { sides: [] }, secondPc: { on: true, host: HOST, folder: 'C:/r/App-x' }, suite: { mark, focusSides: [] } });
    return everyText(path.join(notesDir, 'evidence'));
  };
  assert.match(specOf('node --test a.test.mjs', 'notes-plain'), /second-pc-test\.invalid/, 'control');
  const here = specOf(`node --test a.test.mjs --token ${PLAIN}`, 'notes-token');
  assert.match(here, /--token/, 'control: its spec is written');
  assert.doesNotMatch(here, /second-pc-test\.invalid/);
});

test('[1.6.5 read 2] a proof whose copy is refused runs on this PC with one line; a proof whose command holds a token asks no second PC', () => {
  // Stand-in scripts of the second PC: the sync writes that it was called and answers NO-REMOTE.
  const at = path.join(root, 'proof'), w = repository(at, { clone: 'C:/r/App', files: { 'app.cjs': 'module.exports = 1;\n', 'check.cjs': 'process.exit(0);\n' } });
  const base = w.git('rev-parse', 'HEAD'), state = path.join(at, 'state'), dir = path.join(at, 'remote'), called = path.join(at, 'called');
  write(w.repo, { 'app.cjs': 'module.exports = 2;\n', 'src/a.test.cjs': "describe('app', () => {\n  it('is two', () => {});\n});\n" });
  w.git('add', '-A'); w.git('commit', '-qm', 'fix');
  askSecondPc(w.repo, { state, notes: path.join(at, 'notes') });
  write(dir, { 'remote-sync.sh': '#!/usr/bin/env bash\necho x > "$SYNC_CALLED"\necho "NO-REMOTE: this repository is not sent to pc: a reason; run on this PC."\nexit 3\n' });
  const run = (...more) => spawnSync(process.execPath, [path.join(SCRIPTS, 'red-proof.mjs'), '--repo', w.repo, '--base', base, '--old', base, '--files', 'app.cjs', '--then-green', '--strict-tests', '--', process.execPath, 'check.cjs', ...more],
    { cwd: w.repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: state, SANAD_REMOTE_DIR: dir, SYNC_CALLED: called, SANAD_TEST_LOAD_THERE: '20' } });
  const refused = run(), out = refused.stdout + refused.stderr;
  assert.ok(fs.existsSync(called), 'control: it chose the second PC first: ' + out);
  assert.match(out, /^RED-PROOF: HERE — this repository is not sent to pc: a reason; run on this PC\.$/m);
  assert.match(out, /^RED-PROOF: .*NOTHING PROVED|^RED-PROOF: NOT|passes on the old code|did not fail/mi, 'and then it ran here: ' + out);
  fs.rmSync(called);
  const secret = run('--token', PLAIN);
  assert.equal(fs.existsSync(called), false, secret.stdout);
  assert.match(secret.stdout, /this proof runs on this PC — .* is saved; the command holds a login, token or password/);
});
