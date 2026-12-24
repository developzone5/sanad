import './safe-env.mjs';
// 2026-12-24 (owner, 1.6.8 items 1 and 2):
//   "The copy to the second PC does not depend on its origin. … look for the base commit there first and fetch only when it is
//    missing; a failed fetch is no stop. When something looks like a secret, the owner is asked once, by the same command and rules,
//    in a clone he made and in a clone Sanad made."
//   "What is sent is checked as it is packed. … a proof against an old commit can pack a token that was added and removed again, and a
//    `.git/info/grafts` file can make git send commits nobody checked. … after the pack is made and before it is sent, check every
//    file and commit the pack itself holds. What cannot be read is not sent."
// The second PC is a folder of this test: the stand-in ssh and scp below play the lines remote-sync.sh sends with the real git in
// a real clone there, on every system, so a copy that says SYNCED did arrive. Every token is made up and put together.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REMOTE, gitIn, newRoot, write } from './read2-stand-in.mjs';
import { NPM, PLAIN, shopIn, tick } from './history-shop.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const check = await import(pathToFileURL(path.join(REMOTE, 'send-check.mjs')).href);
const root = newRoot('r168-copy-'), WIN = process.platform === 'win32', slash = (p) => p.replace(/\\/g, '/');
const packed = (...a) => { assert.equal(typeof check.whyPacked, 'function', 'the pack itself is checked'); return check.whyPacked(...a); };
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });

const SSH = `const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const line = process.argv.at(-1), home = process.env.R168_PC;
fs.appendFileSync(home + '/calls', line + '\\n');
if (line === 'echo ok') { console.log('ok'); process.exit(0); }
const folder = /^if not exist "([^"]+)" mkdir /.exec(line);
if (folder) { fs.mkdirSync(folder[1].replace(/\\\\/g, '/'), { recursive: true }); process.exit(0); }
const m = /^cd \\/d "([^"]+)" && ([^]*)$/.exec(line);
if (!m) process.exit(1);
const run = (exe, args, input) => { const r = spawnSync(exe, args, { cwd: m[1], input, windowsHide: true }); fs.writeSync(1, r.stdout); if (r.status !== 0) process.exit(r.status || 1); };
const git = (...a) => run('git', a);
let rest = m[2], a;
if ((a = /--input-type=module - (\\S+)$/.exec(rest))) { if (process.env.R168_LOOK === 'no') process.exit(1); run(process.execPath, ['--input-type=module', '-', a[1]], fs.readFileSync(0)); process.exit(0); }
if (/^git cat-file -t \\w+$/.test(rest) || rest === 'git fetch -q origin') { git(...rest.split(' ').slice(1)); process.exit(0); }
if (/^git rev-parse --is-shallow-repository && /.test(rest)) { git('rev-parse', '--is-shallow-repository'); git('for-each-ref', '--format=%(objectname)'); git('rev-list', '--all', '--max-count=5000'); process.exit(0); }
if ((a = /^git (fetch -q -f \\.git\\/sanad-run\\.bundle \\S+) && del \\S+/.exec(rest))) { git(...a[1].split(' ')); fs.rmSync(m[1] + '/.git/sanad-run.bundle'); rest = rest.slice(a[0].length).replace(/^ && /, ''); }
if (rest.startsWith('echo SANAD-FETCHED && ')) { fs.writeSync(1, 'SANAD-FETCHED\\n'); rest = rest.slice(22); }
if ((a = / prepare .*--commit (\\w+) /.exec(rest))) { fs.writeSync(1, 'TREE '); git('rev-parse', a[1] + '^{tree}'); }
`;
const SCP = `const fs = require('node:fs'), path = require('node:path');
const words = process.argv.slice(2).filter((w, i, all) => !/^-/.test(w) && all[i - 1] !== '-o'), to = words.pop().replace(/^[^:]+:/, '');
for (const f of words) {
  if (/run\\.bundle$/.test(f)) fs.copyFileSync(f, process.env.R168_PC + '/sent.bundle');
  fs.cpSync(f, fs.statSync(to, { throwIfNoEntry: false })?.isDirectory() ? path.join(to, path.basename(f)) : to, { recursive: true });
}
`;
const bash = WIN ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'usr', 'bin', 'bash.exe') : 'bash';
const shop = shopIn(root);
let n = 0;
/**
 * A repository of the owner's own session and the clone he made of it on the second PC. `first`: commits (files or null to remove one)
 * on the integration branch that the clone there has; `later`: more of that branch that only its origin has; `work`: the branch's own.
 */
function pair({ first = [{ 'app.js': 'one\n' }], later = [], work = [{ 'app.js': 'mine\n' }] } = {}) {
  const pc = path.join(root, 'pc168-' + (++n)), clone = slash(path.join(pc, 'mine')), bin = path.join(pc, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const [name, code] of Object.entries({ ssh: SSH, scp: SCP })) {
    fs.writeFileSync(path.join(bin, `${name}.cjs`), code);
    fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\nexec "${slash(process.execPath)}" "${slash(bin)}/${name}.cjs" "$@"\n`, { mode: 0o755 });
  }
  const t = shop({ files: { 'read.me': 'a\n' }, before: {}, clone: () => clone });
  const commit = (files) => {
    for (const [f, text] of Object.entries(files)) { if (text === null) t.git('rm', '-q', f); else write(t.repo, { [f]: text }); }
    t.git('add', '-A'); t.git('commit', '-qm', `step ${++n}`);
    return t.git('rev-parse', 'HEAD');
  };
  first.forEach(commit);
  t.git('branch', '-f', 'staging'); t.git('clone', '-q', '--bare', t.repo, `${pc}/origin.git`); t.git('clone', '-q', '--no-hardlinks', `${pc}/origin.git`, clone);
  later.forEach(commit);
  t.git('push', '-q', `${pc}/origin.git`, 'HEAD:refs/heads/staging'); t.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  const base = t.git('rev-parse', 'HEAD');
  work.forEach(commit);
  // On Windows the stand-in of shopIn has its own PATH; elsewhere this one's.
  const PATH = [bin, ...(WIN ? [path.dirname(bash), path.dirname(process.execPath)] : []), process.env.PATH].join(path.delimiter);
  for (const k of Object.keys(t.p.forNode)) if (k.toUpperCase() === 'PATH') delete t.p.forNode[k];
  Object.assign(t.p.forNode, { PATH, R168_PC: slash(pc) });
  askSecondPc(t.repo, { state: t.p.state, notes: t.notes, asked: false });   // the task's start
  const there = gitIn(fs.realpathSync.native(clone));
  const sync = (more = {}) => new Promise((resolve) => {
    fs.rmSync(`${pc}/calls`, { force: true }); fs.rmSync(`${pc}/sent.bundle`, { force: true });
    const child = spawn(bash, [slash(path.join(REMOTE, 'remote-sync.sh'))], { cwd: t.repo, env: { ...t.p.forNode, ...more }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
  const has = (id, git = there) => { try { git('cat-file', '-e', id); return true; } catch { return false; } };
  return { ...t, pc, clone, base, there, commit, has, sync, broken: () => there('remote', 'set-url', 'origin', slash(path.join(pc, 'no-such-place'))),
    calls: () => fs.readFileSync(`${pc}/calls`, 'utf8').split('\n'), sent: () => fs.existsSync(`${pc}/sent.bundle`), secret: (r) => assert.ok(![NPM, PLAIN].some((v) => r.includes(v)), 'a value is never shown') };
}

test('[1.6.8 item 1] a clone there whose origin cannot be reached, and that has the base: the copy goes, and its origin is not asked', async () => {
  for (const R168_LOOK of ['yes', 'no']) {
    const t = pair();
    t.broken();
    const r = await t.sync({ R168_LOOK });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`^SYNCED \\S+ ${t.git('rev-parse', 'HEAD')} tree ${t.git('rev-parse', 'HEAD^{tree}')}$`, 'm'));
    assert.doesNotMatch(r.out, /RETRY|BASE:|FAILED/);
    assert.ok(!t.calls().some((l) => l.endsWith('git fetch -q origin')), 'no fetch was asked for');
    assert.ok(!fs.existsSync(path.join(t.clone, '.git', 'FETCH_HEAD')) || !/no-such-place/.test(fs.readFileSync(path.join(t.clone, '.git', 'FETCH_HEAD'), 'utf8')), 'nor inside the look');
  }
});

test('[1.6.8 item 1] the base is missing there: its origin is asked, and when that fails the copy brings what is missing', async () => {
  for (const R168_LOOK of ['yes', 'no']) {
    const t = pair({ later: [{ 'app.js': 'two\n' }, { 'b.js': 'b\n' }] });
    t.broken();
    const r = await t.sync({ R168_LOOK });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^BASE: .* the copy sends what comes after the newest commit it has$/m);
    assert.match(r.out, /^SYNCED /m);
    assert.ok(t.has(t.base), 'the base came with the copy');
    // Control: an origin that answers brings the base, and only the branch's own commits are sent.
    const w = pair({ later: [{ 'app.js': 'two\n' }] }), ok = await w.sync({ R168_LOOK });
    assert.equal(ok.code, 0, ok.out);
    assert.doesNotMatch(ok.out, /BASE:|RETRY/);
  }
});

test('[1.6.8 item 2] a grafts file joins a commit nobody checked: it is not packed, and a pack that holds it is not sent', async () => {
  const t = pair();
  t.git('checkout', '-q', '--orphan', 'aside'); const hidden = t.commit({ 'login.txt': `use ${NPM}\n` });
  t.git('checkout', '-q', '-f', 'work');
  const head = t.git('rev-parse', 'HEAD');
  fs.mkdirSync(path.join(t.repo, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, '.git', 'info', 'grafts'), `${head} ${t.base} ${hidden}\n`);
  const file = path.join(t.pc, 'by-hand.bundle');
  t.git('bundle', 'create', '-q', file, `${t.base}..work`);
  const r = await t.sync();
  assert.equal(r.code, 0, r.out);
  assert.equal(t.has(hidden), false, 'the commit is not on the second PC');
  const why = packed(t.repo, { file, commit: head, project: t.clone, after: t.base });
  assert.match(why, /^login\.txt holds an npm token in a commit that is new to the clone there/);
  t.secret(why + r.out);
});

test('[1.6.8 item 2] every file of the pack is read: also one no commit in it brings; what was there already is not', () => {
  // The token goes before the branch starts, and stands in the tree of a commit the grafts file cut off.
  const t = pair({ first: [{ 'login.txt': `use ${NPM}\n`, 'app.js': 'one\n' }], work: [{ 'b.js': 'b\n' }] }), first = t.git('rev-parse', 'HEAD');
  t.git('checkout', '-q', 'staging'); t.commit({ 'login.txt': null }); const base = t.git('rev-parse', 'HEAD');
  t.git('checkout', '-q', 'work'); t.git('merge', '-q', '-m', 'joined', 'staging');
  const head = t.git('rev-parse', 'HEAD'), file = path.join(t.pc, 'cut.bundle'), ask = () => packed(t.repo, { file, commit: head, project: t.clone, after: base });
  t.git('bundle', 'create', '-q', file, `${base}..work`);
  assert.equal(ask(), '', 'control: without it the token is not in the pack');
  fs.mkdirSync(path.join(t.repo, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(t.repo, '.git', 'info', 'grafts'), `${first}\n`);
  t.git('bundle', 'create', '-q', file, `${base}..work`);
  assert.match(ask(), /^login\.txt holds an npm token/);
  t.secret(ask());
  // A pack is built on files the clone there has: those are not sent, so a made-up token in one is no reason.
  const long = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n'), old = pair({ first: [{ 'test.js': `${long}\n// ${NPM}\n` }], work: [{ 'test.js': `${long}\nmore\n` }] });
  old.git('bundle', 'create', '-q', file, `${old.base}..work`);
  assert.equal(packed(old.repo, { file, commit: old.git('rev-parse', 'HEAD'), project: old.clone, after: old.base }), '');
});

test('[1.6.8 item 2] a pack that cannot be read is not sent, and the uncommitted work in it is never covered', () => {
  const t = pair(), head = t.git('rev-parse', 'HEAD'), file = path.join(t.pc, 'one.bundle');
  const ask = (more = {}) => packed(t.repo, { file, commit: head, project: t.clone, after: t.base, ...more });
  t.git('bundle', 'create', '-q', file, `${t.base}..work`);
  assert.equal(ask(), '', 'control');
  const bytes = fs.readFileSync(file);
  for (const [about, body] of [['cut short', bytes.subarray(0, bytes.length - 30)], ['no pack', Buffer.from('# v2 git bundle\n')], ['one letter changed', Buffer.concat([bytes.subarray(0, -25), Buffer.from([bytes.at(-25) ^ 1]), bytes.subarray(-24)])]]) {
    fs.writeFileSync(file, body);
    assert.equal(ask(), check.UNREAD, about);
  }
  write(t.repo, { 'new.txt': `use ${NPM}\n` });
  t.git('add', '-A'); const work = t.git('commit-tree', t.git('write-tree'), '-p', head, '-m', 'work'); t.git('branch', 'snap', work);
  t.git('bundle', 'create', '-q', file, `${t.base}..snap`);
  assert.match(ask({ commit: work, head }), /^new\.txt holds an npm token, and none is ever copied$/);
});

test('[1.6.8 item 2] an old version of a proof whose token was added and removed again before the branch started is not sent', () => {
  const t = pair({ first: [{ 'app.js': 'one\n' }, { 'app.js': `use ${NPM}\n` }, { 'app.js': 'two\n' }] }), old = t.git('rev-parse', `${t.base}~1`);
  const ask = (at) => check.whyOldFiles(t.repo, { commit: at, project: t.clone, files: [{ file: 'app.js', body: Buffer.from(t.git('show', `${at}:app.js`) + '\n') }] });
  assert.match(ask(old), /^app\.js holds an npm token in the old version this proof needs/);
  t.secret(ask(old));
  assert.equal(ask(t.base), '', 'control');
});

test('[1.6.8 item 1] a secret new to a clone the owner made: he is asked once by the same command, and his yes lets exactly that go', async () => {
  const t = pair({ work: [{ 'login.txt': `use ${NPM}\n` }, { 'login.txt': null }] }), first = await t.sync();
  assert.equal(first.code, 3, first.out);
  assert.match(first.out, /^NO-REMOTE: .*login\.txt holds an npm token.*the owner's own yes; run on this PC\.$/m);
  assert.equal(t.sent(), false, 'nothing was sent');
  await tick();
  const said = await t.reply('yes');
  assert.match(said.asked.out, /^- login\.txt holds an npm token$/m, said.asked.all);
  assert.equal(said.code, 0, said.all);
  t.secret(first.out + said.asked.all + said.all);
  assert.notEqual((await t.ask()).code, 0, 'he is not asked again');
  const r = await t.sync();
  assert.equal(r.code, 0, r.out);
  // A new one is a question of its own, and a file that is not committed is never covered.
  write(t.repo, { 'more.txt': `use ${NPM}\n` });
  assert.equal((await t.sync()).code, 3);
  assert.notEqual((await t.ask()).code, 0, 'no question while a file that is not committed keeps the work here');
});

test('[1.6.8 item 1] the question names what the copy itself was refused for: commits the clone there lacks, before the branch started', async () => {
  const t = pair({ later: [{ 'login.txt': `use ${NPM}\n` }, { 'login.txt': null }] });
  assert.notEqual((await t.ask()).code, 0, 'control: what the integration branch holds keeps his own rules');
  t.broken();
  const r = await t.sync();
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /^NO-REMOTE: the commits \S+ lacks would go .*login\.txt holds an npm token/m);
  const said = await t.reply('yes');
  assert.match(said.asked.out, /^- login\.txt holds an npm token$/m, said.asked.all);
  assert.equal(said.code, 0, said.all);
  const again = await t.sync();
  assert.equal(again.code, 0, again.out);
  assert.ok(t.has(t.base));
});
