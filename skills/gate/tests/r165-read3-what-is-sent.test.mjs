import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): what may go to the second PC. A shallow clone's record counted for the whole history later; two
// folders that differ in letter case shared their records; a changed file and a new commit with a password went to a clone the
// owner made; a settings file saved as UTF-16 was never read; and a proof packed old file versions that nothing had read. Every
// value here is made up and put together; no second PC is asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import { REMOTE, SCRIPTS, gitIn, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';

const check = await import(pathToFileURL(path.join(REMOTE, 'send-check.mjs')).href), pc = await import(pathToFileURL(path.join(REMOTE, 'second-pc.mjs')).href);
const root = newRoot('r165-read3-sent-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const NPM = 'npm' + '_' + 'e5F6'.repeat(9), PLAIN = 'made' + 'Up' + 'Value6Tests', HAND = 'C:/r/App';
const settings = (value) => JSON.stringify({ Mail: { Password: value } }, null, 2);
const head = (w, at = 'HEAD') => w.git('rev-parse', at);
const commit = (w, files, message = 'more') => { write(w.repo, files); w.git('add', '-A'); w.git('commit', '-qm', message); };
const whole = (w) => check.whyCommit(w.repo, { commit: head(w), whole: true });
const recordOf = (w) => check.stateFile(check.commonDir(w.repo), process.env, '-sent.json');

test('[1.6.5 read 3] a shallow clone is refused before anything is recorded, so its older commits are read once it is whole', () => {
  const full = repository(root, { files: { 'a.js': '1\n', '.env': `A=${PLAIN}\n` } });
  full.git('rm', '-q', '.env'); full.git('commit', '-qm', 'gone');
  const dir = path.join(root, 'cut'), cut = { repo: dir };
  full.git('clone', '-q', '--depth', '1', pathToFileURL(full.repo).href, dir);
  cut.git = gitIn(dir);
  assert.match(whole(cut), /a shallow clone/);
  assert.equal(fs.existsSync(recordOf(cut)), false, 'nothing is recorded');
  cut.git('fetch', '-q', '--unshallow');
  assert.match(whole(cut), /^\.env is a credential or env file in the history/);
});

test('[1.6.5 read 3] a record made before that rule counts for nothing', () => {
  const w = repository(root, { files: { 'a.js': '1\n', '.env': `A=${PLAIN}\n` } });
  w.git('rm', '-q', '.env'); w.git('commit', '-qm', 'gone');
  const lib = (f) => fs.readFileSync(fileURLToPath(new URL(`../../../hooks/lib/${f}`, import.meta.url)), 'utf8');
  const rules = crypto.createHash('sha1').update(['secret-patterns.cjs', 'config-secrets.cjs'].map(lib).join('\0')).digest('hex');
  check.writeJson(recordOf(w), { version: 1, rules, commits: [head(w)] });
  assert.match(whole(w), /^\.env is a credential or env file in the history/);
});

// 2026-12-23 (GitHub's Windows): two sessions checked one repository together, and one of them was refused its record.
test('[1.6.5] a record another session holds for a moment is read and written all the same; one that stays refused still stops the check', (t) => {
  const w = repository(root, { files: { 'a.js': '1\n' } }), real = { renameSync: fs.renameSync, readFileSync: fs.readFileSync }, left = { renameSync: 0, readFileSync: 0 };
  t.after(() => Object.assign(fs, real));
  for (const name of Object.keys(real)) fs[name] = (...a) => {
    if (a.some((x) => String(x).endsWith('-sent.json')) && left[name]-- > 0) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return real[name](...a);
  };
  left.renameSync = 3;
  assert.equal(whole(w), '');
  left.readFileSync = 3;
  assert.deepEqual(check.readJson(recordOf(w)).commits, [head(w)]);
  commit(w, { 'a.js': '2\n' });
  left.renameSync = Infinity;
  assert.match(whole(w), /could not be read for certain/);
});

test('[1.6.5 read 3] two folders whose names differ in letter case share no record, except where they are one folder', () => {
  const file = (at) => check.stateFile(at, {}, '.json');
  assert.notEqual(file('/work-nowhere/App'), file('/work-nowhere/app'));
  const at = path.join(root, 'Case'), other = path.join(root, 'case');
  fs.mkdirSync(at);
  if (fs.existsSync(other)) assert.equal(file(at), file(other), 'one folder on this disk');
  else { fs.mkdirSync(other); assert.notEqual(file(at), file(other), 'two folders on this disk'); }
});

test('[1.6.5 read 3] a clone the owner made: a changed file and a commit that is not on origin are read, and what origin holds goes as before', async () => {
  const w = repository(root, { clone: HAND, files: { 'a.js': '1\n', 'old.npmrc': `//r.example.com/:_authToken=${NPM}\n`, 'appsettings.json': settings('') } });
  w.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  const why = (at, from) => check.whyCommit(w.repo, { commit: at, head: from, project: HAND });
  assert.equal(why(head(w), head(w)), '', 'control: what is on origin keeps his rules');
  // The commit of the uncommitted work: a file git tracks, changed.
  commit(w, { 'appsettings.json': settings(PLAIN) });
  const said = why(head(w), head(w, 'HEAD~1'));
  assert.match(said, /^appsettings\.json gives a real value to `[^`]*Password`/);
  assert.ok(!said.includes(PLAIN));
  // The same commit as the work folder's own, not on origin yet.
  assert.match(why(head(w), head(w)), /^appsettings\.json gives a real value to `[^`]*Password` in a commit that is new to the clone there/);
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 'read3' };
  assert.equal(pc.secondPc(w.repo, { env }).on, true, 'control: the files\' names stop nothing');
  const ready = await pc.readySecondPc(w.repo, { env });
  assert.deepEqual([ready.on, ready.why], [false, 'not-sent']);
  assert.match(pc.noRemoteLine(ready), /^NO-REMOTE: .*appsettings\.json gives a real value.*; run on this PC\.$/);
  w.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  assert.equal(why(head(w), head(w)), '', 'control: on origin it is his own rule');
  assert.equal((await pc.readySecondPc(w.repo, { env })).on, true);
});

test('[1.6.5 read 3] a sync to a clone the owner made keeps a changed settings file with a password on this PC', windowsOnly, async () => {
  const p = standIn(root), w = repository(root, { files: { 'a.js': '1\n', 'appsettings.json': settings('') } });
  const clone = path.join(p.home, 'mine').replace(/\\/g, '/');
  w.git('clone', '-q', w.repo, clone); w.git('config', 'sanad.remoteRepo', clone);
  write(w.repo, { 'appsettings.json': settings(PLAIN) });
  const r = await p.sync(w.repo);
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /^NO-REMOTE: this repository is not sent to .*appsettings\.json gives a real value/m);
  assert.ok(!r.all.includes(PLAIN));
  write(w.repo, { 'appsettings.json': settings(''), 'a.js': '2\n' });
  assert.match((await p.sync(w.repo)).out, /^SYNCED /m, 'control: other changes go');
});

test('[1.6.5 read 3] a settings file is read in UTF-16 and with a mark, and one that is no text stays here', () => {
  const le = (s) => Buffer.from(s, 'utf16le'), be = (s) => le(s).swap16(), mark = (...b) => Buffer.from(b);
  const of = (files) => { const w = repository(root); commit(w, files); const said = whole(w); assert.ok(!said.includes(PLAIN) && !said.includes(NPM)); return said; };
  const password = /^appsettings\.json gives a real value to `[^`]*Password`/, unread = /^appsettings\.json is a settings file that could not be read as text$/;
  assert.match(of({ 'appsettings.json': Buffer.concat([mark(0xff, 0xfe), le(settings(PLAIN))]) }), password);
  assert.match(of({ 'appsettings.json': Buffer.concat([mark(0xfe, 0xff), be(settings(PLAIN))]) }), password);
  assert.match(of({ 'notes.txt': Buffer.concat([mark(0xff, 0xfe), le(`use ${NPM}`)]) }), /^notes\.txt holds an npm token/);
  assert.match(of({ '.npmrc': Buffer.concat([mark(0xef, 0xbb, 0xbf), Buffer.from(`//r.example.com/:_authToken=${PLAIN}\n`)]) }), /^\.npmrc holds a package registry login/);
  assert.match(of({ 'appsettings.json': le(settings(PLAIN)) }), unread, 'no mark: not certain');
  assert.match(of({ 'appsettings.json': Buffer.concat([Buffer.from(settings(PLAIN)), mark(0)]) }), unread, 'a zero byte in it');
  // Ordinary files go as before.
  assert.equal(of({ 'appsettings.json': Buffer.concat([mark(0xff, 0xfe), le(settings(''))]), 'logo.bin': mark(0, 1, 2, 3, 0, 255), 'b.json': Buffer.concat([mark(0xef, 0xbb, 0xbf), Buffer.from('{"a":1}')]) }), '');
});

test('[1.6.5 read 3] the old file versions of a proof go through the same check: with a login in one, the proof runs on this PC and nothing is sent', () => {
  const at = path.join(root, 'proof'), w = repository(at, { clone: HAND, files: { 'app.cjs': 'module.exports = 1;\n', 'check.cjs': 'process.exit(0);\n' } });
  const base = head(w), state = path.join(at, 'state'), dir = path.join(at, 'remote'), called = path.join(at, 'called');
  // The old version stands on another branch, which no other check reads.
  w.git('checkout', '-qb', 'aside'); commit(w, { 'app.cjs': `module.exports = '${NPM}';\n` }); const old = head(w);
  w.git('checkout', '-q', 'work');
  commit(w, { 'app.cjs': 'module.exports = 2;\n', 'src/a.test.cjs': "describe('app', () => {\n  it('is two', () => {});\n});\n" });
  askSecondPc(w.repo, { state, notes: path.join(at, 'notes') });
  write(dir, { 'remote-sync.sh': '#!/usr/bin/env bash\necho x > "$SYNC_CALLED"\necho "NO-REMOTE: a stand-in; run on this PC."\nexit 3\n' });
  const run = (from) => spawnSync(process.execPath, [path.join(SCRIPTS, 'red-proof.mjs'), '--repo', w.repo, '--base', base, '--old', from, '--files', 'app.cjs', '--then-green', '--strict-tests', '--', process.execPath, 'check.cjs'],
    { cwd: w.repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: state, SANAD_REMOTE_DIR: dir, SYNC_CALLED: called, SANAD_TEST_LOAD_THERE: '20' } });
  const kept = run(old), out = kept.stdout + kept.stderr;
  assert.equal(fs.existsSync(called), false, `the copy was never started: ${out}`);
  assert.match(out, /^RED-PROOF: HERE — this proof is not sent to .*: app\.cjs holds an npm token in the old version this proof needs, so it is not copied; run on this PC\.$/m);
  assert.ok(!out.includes(NPM));
  const clean = run(base);
  assert.equal(fs.existsSync(called), true, `control: a clean old version goes there: ${clean.stdout}${clean.stderr}`);
});
