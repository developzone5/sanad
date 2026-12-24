import './safe-env.mjs';
// 2026-12-23 (last read of 1.6.5): what goes to the second PC, and what a proof takes as the old code.
//   - every branch this PC knew of `origin` counted as "there already", so the commits of another branch, and the old files a proof
//     took from one, went to a clone the owner made with nobody having read them;
//   - an old file that git could not hand over counted as a file that was not there, and the failure that made was a proof;
//   - a reason printed the name of a changed file also when the name itself looked like a secret;
//   - one row of a file in the list stood for another version of it with another secret.
// Every value is made up and put together; the second PC is a stand-in (read2-stand-in.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REMOTE, SCRIPTS, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';
import { NPM, PLAIN, shopIn } from './history-shop.mjs';

const check = await import(pathToFileURL(path.join(REMOTE, 'send-check.mjs')).href);
const root = newRoot('r165-read4-sent-'), HAND = 'C:/r/App';
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const head = (w, at = 'HEAD') => w.git('rev-parse', at);
const commit = (w, files, message = 'more') => { write(w.repo, files); w.git('add', '-A'); w.git('commit', '-qm', message); return head(w); };

test('[1.6.5 read 4] a commit that only another branch of origin holds is read before it goes to a clone the owner made', () => {
  const w = repository(root, { clone: HAND, files: { 'a.js': '1\n', 'early.txt': `use ${NPM}\n` } });
  w.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  const why = () => check.whyCommit(w.repo, { commit: head(w), project: HAND });
  assert.equal(why(), '', 'control: what the integration branch holds keeps his rules');
  commit(w, { 'login.txt': `use ${NPM}\n` });
  w.git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
  commit(w, { 'a.js': '2\n' });
  assert.match(why(), /^login\.txt holds an npm token in a commit that is new to the clone there/);
  assert.match(check.whyOwnCommits(w.repo), /^login\.txt holds an npm token/, 'the early look says the same');
  w.git('config', 'sanad.integration', 'feature');
  assert.equal(why(), '', 'control: with that branch as the integration branch it is his own rule');
});

test('[1.6.5 read 4] a sync sends no such commit to a clone that never had that branch', windowsOnly, async () => {
  const p = standIn(root), w = repository(root, { files: { 'a.js': '1\n' } });
  const clone = path.join(p.home, 'mine').replace(/\\/g, '/');
  w.git('clone', '-q', w.repo, clone); w.git('config', 'sanad.remoteRepo', clone);
  w.git('remote', 'add', 'origin', w.repo); w.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  const secret = commit(w, { 'login.txt': `use ${NPM}\n` });
  w.git('rm', '-q', 'login.txt'); w.git('commit', '-qm', 'gone');
  w.git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
  commit(w, { 'a.js': '2\n' });
  const r = await p.sync(w.repo);
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /^NO-REMOTE: .*login\.txt holds an npm token.*; run on this PC\.$/m, r.all);
  assert.equal(p.calls().filter((c) => c[0] === 'scp').length, 0, 'nothing was copied');
  assert.ok(!r.all.includes(NPM) && secret);
});

test('[1.6.5 read 4] the old files a proof takes from another branch of origin are read; those of the integration branch keep the owner\'s rules', () => {
  const w = repository(root, { clone: HAND, files: { 'app.cjs': `module.exports = '${NPM}';\n` } }), base = head(w);
  w.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  w.git('checkout', '-qb', 'aside');
  const other = commit(w, { 'app.cjs': `module.exports = ['${NPM}'];\n` });
  w.git('update-ref', 'refs/remotes/origin/aside', 'HEAD');
  w.git('checkout', '-q', 'work');
  const why = (at) => check.whyOldFiles(w.repo, { commit: at, project: HAND, files: [{ file: 'app.cjs', body: Buffer.from(w.git('show', `${at}:app.cjs`) + '\n') }] });
  assert.match(why(other), /^app\.cjs holds an npm token in the old version this proof needs/);
  assert.equal(why(base), '', 'control');
});

test('[1.6.5 read 4] an old file of any size is the old code; one that git cannot hand over stops the proof', () => {
  const at = path.join(root, 'large'), big = `module.exports = 1; // ${'x'.repeat(1500000)}\n`;
  // The test passes on the old file too. Without that file its assertion fails, which read as a proof.
  const w = repository(at, { files: { 'app.cjs': big, 'check.cjs': "let v = 0;\ntry { v = require('./app.cjs'); } catch { /* gone */ }\nif (v !== 1) { console.log(' FAIL  src/a.test.cjs > app > is one\\nAssertionError: expected ' + v + ' to be 1'); process.exit(1); }\nconsole.log('Tests  1 passed (1)');\n" } });
  w.git('config', '--unset', 'sanad.remoteHost'); w.git('config', 'sanad.memoryFloor', '0');
  const base = head(w);
  commit(w, { 'app.cjs': 'module.exports = 1;\n', 'src/a.test.cjs': "describe('app', () => {\n  it('is one', () => {});\n});\n" });
  const run = () => {
    const env = Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: path.join(at, 'state') }).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'red-proof.mjs'), '--repo', w.repo, '--base', base, '--old', base, '--files', 'app.cjs', '--local', '--', process.execPath, 'check.cjs'], { cwd: w.repo, encoding: 'utf8', windowsHide: true, env });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const same = run();
  assert.doesNotMatch(same.out, /RED ✓/, same.out);
  assert.match(same.out, /NOT RED/, same.out);
  // The object of the old file is damaged: git names the file, and cannot give its text.
  const id = w.git('rev-parse', `${base}:app.cjs`), object = path.join(w.repo, '.git', 'objects', id.slice(0, 2), id.slice(2));
  fs.chmodSync(object, 0o666); fs.writeFileSync(object, 'no object');
  const broken = run();
  assert.equal(broken.code, 2, broken.out);
  assert.match(broken.out, /^RED-PROOF: SETUP ✗ — the old version of app\.cjs at .* could not be read/m);
  assert.doesNotMatch(broken.out, /RED ✓/);
});

test('[1.6.5 read 4] a changed file whose name looks like a secret itself is not named', () => {
  const w = repository(root, { files: { 'a.js': '1\n' } });
  write(w.repo, { [`${NPM}/.env`]: `A=${PLAIN}\n` });
  const said = check.whyChangedNames(w.repo);
  assert.match(said, /^a file has a name that looks like a secret itself/);
  assert.ok(!said.includes(NPM));
  const text = repository(root, { files: { 'a.js': '1\n' } });
  write(text.repo, { [`${NPM}.txt`]: `use ${NPM}\n` });
  const early = check.whyWorkFolder(text.repo, { history: false });
  assert.match(early, /^a file has a name that looks like a secret itself/);
  assert.ok(!early.includes(NPM));
  write(w.repo, { [`${NPM}/.env`]: '' }); fs.rmSync(path.join(w.repo, NPM), { recursive: true }); write(w.repo, { 'new/.env': `A=${PLAIN}\n` });
  assert.match(check.whyChangedNames(w.repo), /^new\/\.env is a credential or env file that is new or changed here/, 'control');
});

test('[1.6.5 read 4] two versions of one file with two secrets: his yes needs both rows in the message', windowsOnly, async () => {
  const shop = shopIn(root), many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`shop/part-${i + 1}/.env`, `A=${PLAIN}${i}\n`]));
  const made = () => {
    const t = shop({ before: { ...many, 'appsettings.json': `{ "note": "use ${NPM}" }\n` }, message: 'gone' });
    commit(t, { 'appsettings.json': JSON.stringify({ Mail: { Password: PLAIN + '9' } }) + '\n' });
    t.git('rm', '-q', 'appsettings.json'); t.git('commit', '-qm', 'gone again');
    return t;
  };
  const t = made();
  await t.start();
  let left = '';
  const short = await t.reply('yes', { shown: (out) => { left = out.split(/\r?\n/).find((l) => /^- appsettings\.json /.test(l) && !t.question().includes(l.slice(2))) || ''; return out.split(/\r?\n/).filter((l) => l !== left).join('\n'); } });
  assert.ok(left, `control: a row of that file is left out: ${short.asked.out}`);
  assert.equal((short.asked.out.match(/^- appsettings\.json /gm) || []).length, 2, 'control: the file has two rows');
  assert.equal(short.code, 2, short.all);
  assert.equal(t.record(), '');
  const whole = made();
  await whole.start();
  const yes = await whole.reply('yes');
  assert.equal(yes.code, 0, yes.all);
  assert.equal((await whole.p.setup(whole.repo)).code, 0, 'and it lets exactly that history go');
});
