import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5): "Bot sessions and unknown sessions keep today's rules. ... Never reuse or overwrite an existing
// folder. ... Write the machine's address nowhere. ... The owner can still turn it off with his own words. No test may touch the
// real second PC." The second read of 1.6.5 found a way round each: a bot that went on with an approved task made a clone; a
// folder another repository had taken over was written to; the saved address stood in the sync's lines and the records; a
// restarted task that had been turned off was copied first; a file that could not be asked about counted as there; and a test
// repository with a clone in its settings asked the real ssh. The second PC is a stand-in (read2-stand-in.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import { ADDRESS, HOST, REMOTE, SCRIPTS, everyText, gitIn, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';

const load = async (file) => { try { return await import(pathToFileURL(file).href); } catch { return {}; } };
const pc = await load(path.join(REMOTE, 'second-pc.mjs')), runs = await load(path.join(REMOTE, 'second-pc-run.mjs'));
const evidence = await load(path.join(SCRIPTS, 'evidence.mjs')), saved = await load(path.join(SCRIPTS, 'saved-address.mjs'));
const root = newRoot('r165-read2-clone-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const listing = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

// ---- who may set it up ----

test('[1.6.5 read 2] a bot that goes on with a task the owner approved makes no clone, asked through the tools or started directly', windowsOnly, async () => {
  for (const by of ['host', 'setup']) {
    const p = standIn(root), w = repository(root);
    askSecondPc(w.repo, { state: p.state, notes: path.join(root, `notes-bot-${by}`) });
    const r = await p[by](w.repo, { ORCA_BOT_TOOLS_TOKEN: 'x' });
    assert.deepEqual([p.folders(), w.config('sanad.remoteRepo')], [[], ''], `${by}: ${r.all}`);
    if (by === 'setup') assert.match(r.all, /only the owner's own session/);
    // Control: the owner's own session, same task.
    const own = await p[by](w.repo);
    assert.deepEqual([own.code, p.folders().length], [0, 1], own.all);
  }
});

test('[1.6.5 read 2] a start of a task whose owner said "not on the second PC" copies nothing, whatever task the folder named before; a start that is refused copies nothing either', windowsOnly, async () => {
  const p = standIn(root), w = repository(root), notes = path.join(root, 'notes-off');
  askSecondPc(w.repo, { state: p.state, notes, asked: false, off: true });
  // The folder names another task by now.
  askSecondPc(w.repo, { state: p.state, notes: path.join(root, 'notes-other'), asked: false });
  const r = await p.sanad(w.repo, ['start', '--repo', w.repo, '--notes', notes, '--engine', 'claude']);
  assert.match(r.out, /^START: /m, r.all);
  assert.deepEqual([p.calls(), p.folders(), w.config('sanad.remoteRepo')], [[], [], '']);
  assert.match(r.out, /^MODE: one PC — the owner said not on /m);
  // Notes inside the work tree that git does not ignore: the start is refused.
  const v = repository(root), bad = await p.sanad(v.repo, ['start', '--repo', v.repo, '--notes', path.join(v.repo, 'notes'), '--engine', 'claude']);
  assert.match(bad.all, /start refused/);
  assert.deepEqual([p.calls(), v.config('sanad.remoteRepo')], [[], '']);
  // Control: a task he said nothing about gets its clone, and its mode line says two PCs.
  const own = await p.sanad(v.repo, ['start', '--repo', v.repo, '--notes', path.join(root, 'notes-on'), '--engine', 'claude']);
  assert.match(v.config('sanad.remoteRepo'), /\/sanad-clones\/repo-[0-9a-f]{6}$/, own.all);
  assert.match(own.out, /^MODE: two PCs/m);
});

// ---- whose clone it is ----

test('[1.6.5 read 2] a folder there that another repository took over is never written to: the run stays here, and the next one gets a new folder', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const clone = w.config('sanad.remoteRepo');
  assert.match((await p.sync(w.repo)).out, /^SYNCED /m, 'control: its own clone');
  // Another repository in the same folder.
  fs.renameSync(clone, `${clone}-moved`);
  fs.mkdirSync(clone);
  const other = gitIn(clone);
  other('init', '-q'); write(clone, { 'theirs.txt': 'x\n' }); other('add', '-A'); other('commit', '-qm', 'theirs'); other('remote', 'add', 'origin', '.');
  const before = [listing(clone), other('for-each-ref')];
  write(w.repo, { 'app.js': 'two\n' });
  for (const env of [{}, { SANAD_STATE_DIR: path.join(p.state, 'x') }]) {
    const r = await p.sync(w.repo, env);
    assert.deepEqual([listing(clone), other('for-each-ref')], before, `nothing is written there: ${r.all}`);
    assert.equal(r.code, 3, r.all);
    assert.match(r.out, /^NO-REMOTE: the folder .* is not the one Sanad made for this repository any more.*; run on this PC\.$/m);
  }
  const next = await p.host(w.repo);
  assert.deepEqual([next.code, next.out.trim()], [0, HOST], next.all);
  assert.notEqual(w.config('sanad.remoteRepo'), clone);
  assert.deepEqual([listing(clone), other('for-each-ref')], before);
  assert.match((await p.sync(w.repo)).out, /^SYNCED /m, 'and it is used');
});

test('[1.6.5 read 2] a clone whose saved id cannot be read is not used, and a clone the owner made is used as before', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const clone = w.config('sanad.remoteRepo');
  w.git('config', 'sanad.remoteMade', clone);
  const r = await p.sync(w.repo);
  assert.deepEqual([r.code, /^NO-REMOTE: /m.test(r.out)], [3, true], r.all);
  w.git('config', '--unset', 'sanad.remoteMade');
  const hand = await p.sync(w.repo);
  assert.match(hand.out, /^SYNCED /m, hand.all);
  assert.ok(p.calls().slice(-3).every((c) => !c.at(-1).includes('findstr')));
});

// ---- the address ----

test('[1.6.5 read 2] the saved address is in no line of a sync, in no saved file and in no evidence record, and the run still goes by it', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  w.git('config', 'sanad.remoteAddress', ADDRESS);
  p.flag('name-down');
  assert.equal((await p.setup(w.repo)).code, 0);
  const r = await p.sync(w.repo);
  assert.match(r.out, /^SYNCED /m, r.all);
  assert.ok(p.calls().some((c) => c.includes(`HostName=${ADDRESS}`)), 'control: it went by the address');
  assert.ok(!r.all.includes(ADDRESS), r.all);
  assert.equal(saved.syncedVia(r.out, w.repo), ADDRESS, 'the tools find it in the settings again');
  assert.equal(saved.syncedVia('SYNCED x\n', w.repo), '');
  p.flag('no-copy');
  write(w.repo, { 'app.js': 'two\n' });
  const broke = await p.sync(w.repo);
  assert.match(broke.out, /^FAILED: copy to /m, broke.all);
  assert.match(broke.all, /timed out/, 'what scp says is still shown');
  assert.ok(!broke.all.includes(ADDRESS), broke.all);
  const pre = await p.script(w.repo, 'remote-preflight.sh', ['--connect']);
  assert.match(pre.out, /^NOTE: .* answered at a saved address/m, pre.all);
  assert.ok(!pre.all.includes(ADDRESS));
  assert.ok(!everyText(p.state).includes(ADDRESS));
});

test('[1.6.5 read 2] an evidence run that goes by a saved address masks it in its record, notes and logs', async () => {
  const w = repository(root, { clone: 'C:/r/App' });
  w.git('config', 'sanad.remoteAddress', ADDRESS);
  const by = async (s) => ({ spec: { ...s, args: ['-o', `HostName=${ADDRESS}`, ...s.args] }, placed: 'there', fellBack: false });
  const free = await runs.placeFirst({ executable: process.execPath, args: ['app.js'], cwd: w.repo, outputRoot: root }, { say: () => {}, place: by, ready: async () => pc.secondPc(w.repo), send: async () => ({ code: 0, out: 'SYNCED x\n' }) });
  const task = await runs.placeFirst({ executable: 'ssh', args: [HOST, 'cd /d C:\\r\\App-x && node app.js'], cwd: w.repo, outputRoot: root }, { say: () => {}, place: by });
  for (const [name, got] of Object.entries({ free, task })) {
    assert.ok(got.spec.args.includes(`HostName=${ADDRESS}`), `${name}, control: ssh gets the real one`);
    const kept = got.spec.args.map((a) => evidence.redactCommand(a, got.spec.secrets));
    assert.ok(!kept.join(' ').includes(ADDRESS), `${name}: ${kept.join(' ')}`);
    assert.ok(kept.includes(HOST), 'the host\'s name stays');
  }
});

// ---- a file the run needs there ----

test('[1.6.5 read 2] a needed file whose place on the second PC cannot be asked about keeps the run here', async () => {
  // A path of this system, and a clone of the other one: the same path cannot be there.
  const w = repository(root, { clone: process.platform === 'win32' ? '/srv/App' : 'C:/r/App' });
  const file = path.join(root, 'test.env');
  fs.writeFileSync(file, 'A=1\n');
  assert.equal((await pc.readySecondPc(w.repo)).on, true, 'control: with no such file the run goes there');
  const lines = [], got = await pc.readySecondPc(w.repo, { file, say: (l) => lines.push(l) });
  assert.deepEqual([got.on, got.why], [false, 'no-file']);
  assert.match(lines.join('\n'), /^SECOND PC: this runs on this PC — test\.env could not be found on .* for certain/);
});

// ---- no test reaches the real one ----

test('[1.6.5 read 2] in a test run an ssh outside the temp folder is never started: not for the load, not by a sync, not for a file', windowsOnly, () => {
  // A program that writes down that it ran stands for the real ssh; the child's temp folder is another one, so it is "outside".
  const real = path.join(root, 'real-ssh'), temp = path.join(root, 'child-temp'), ran = path.join(real, 'ran');
  for (const d of [real, temp]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(real, 'ssh.cmd'), `@echo x>>"${ran}"\r\n@echo 5\r\n`);
  fs.writeFileSync(path.join(real, 'ssh'), `#!/usr/bin/env bash\necho x >> "$(dirname "$0")/ran"\necho ok\n`, { mode: 0o755 });
  const p = standIn(root), w = repository(root, { clone: 'C:/r/App' });
  w.git('config', 'sanad.remoteHost', 'a-real-name');
  const envOf = (more = {}) => ({ ...p.forNode, TEMP: temp, TMP: temp, LOCALAPPDATA: temp, NODE_TEST_CONTEXT: 'child', SANAD_TEST_SECOND_PC: '', PATH: p.forNode.PATH.replace(p.bin, real), ...more });
  const node = (code, more) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: w.repo, env: envOf(more), encoding: 'utf8', windowsHide: true });
  const url = (f) => JSON.stringify(pathToFileURL(f).href);
  const load1 = node(`const { loadThere } = await import(${url(path.join(SCRIPTS, 'place-run.mjs'))}); console.log(JSON.stringify(loadThere(['-o', 'BatchMode=yes', 'a-real-name'], { windows: true })));`);
  assert.equal(fs.existsSync(ran), false, `the load: ${load1.stdout}${load1.stderr}`);
  assert.equal(JSON.parse(load1.stdout).answered, false);
  const bash = path.resolve(gitIn(w.repo)('--exec-path'), '..', '..', '..', 'usr', 'bin');
  const sync = spawnSync(path.join(bash, 'bash.exe'), [path.join(REMOTE, 'remote-sync.sh')], { cwd: w.repo, env: envOf({ PATH: [real, bash, p.forNode.PATH].join(path.delimiter) }), encoding: 'utf8', windowsHide: true });
  assert.equal(fs.existsSync(ran), false, `the sync: ${sync.stdout}${sync.stderr}`);
  assert.deepEqual([sync.status, /^NO-REMOTE: a test run never reaches/m.test(sync.stdout)], [3, true], sync.stdout + sync.stderr);
  // Control: the same program inside the temp folder is a stand-in, and it is asked.
  const own = node(`const { loadThere } = await import(${url(path.join(SCRIPTS, 'place-run.mjs'))}); console.log(JSON.stringify(loadThere(['a-real-name'], { windows: true })));`, { TEMP: root, TMP: root });
  assert.deepEqual([JSON.parse(own.stdout), fs.existsSync(ran)], [{ answered: true, cpu: 5 }, true]);
});
