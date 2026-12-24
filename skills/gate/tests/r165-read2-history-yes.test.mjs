import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5): "When Sanad will not set up a repository on the second PC because its history holds something like a
// secret, it shows the file names (never a value) and asks me once. My plain typed yes allows it for that repository and is
// saved. No answer means the work runs here. A bot session can never give that yes. An untracked or ignored secrets file is
// still never sent, whatever I answer." Every value here is made up and put together; the second PC is a stand-in
// (read2-stand-in.mjs); every session log is a file of this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REMOTE, everyText, gitIn, newRoot, windowsOnly, write } from './read2-stand-in.mjs';
import { NPM, NPMRC, PLAIN, due, iso, shopIn, tick } from './history-shop.mjs';

const root = newRoot('r165-read2-yes-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'hooks', 'check-lock-guard.js');
const shop = shopIn(root);
const noValue = (t, r) => {
  for (const [where, text] of [['the output', r.all], ['the notes folder', everyText(t.notes)], ['the state folder', everyText(t.p.state)]]) for (const v of [NPM, PLAIN]) assert.ok(!text.includes(v), `${where} holds a value`);
};

test('[1.6.5 read 2] a secret in the history: the task\'s start names a question for the owner, once; the question names each file and its kind, and no value stands anywhere', windowsOnly, async () => {
  const t = shop(), start = await t.start();
  assert.equal(due(start), 1, start.all);
  assert.deepEqual(t.p.folders(), [], 'nothing is copied before the answer');
  const asked = await t.ask();
  assert.equal(asked.code, 0, asked.all);
  for (const line of [/old\/\.env is a credential or env file/, /old\/login\.txt holds an npm token/, /the message of commit [0-9a-f]{10} holds an npm token/, /^Yes: .*second PC/m, /^No, or no answer: .*this PC/m]) assert.match(asked.out, line);
  assert.match(t.question(), /old\/\.env.*old\/login\.txt.*\?$/);
  for (const r of [start, asked]) noValue(t, r);
  const next = await t.next();
  assert.equal(due(next), 0, 'not asked again in this task');
  assert.match(next.out, /^SECOND PC: .*this PC.*not asked again in this task/m);
  const again = await t.ask();
  assert.notEqual(again.code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.notes, 'yes-no.json'), 'utf8')).asked.length, 1, again.all);
  assert.equal(t.record(), '', 'no answer: nothing is saved');
  const sync = await t.p.setup(t.repo);
  assert.equal(sync.code, 1, sync.all);
  assert.deepEqual(t.p.folders(), []);
});

// 2026-12-22 (review of 1.6.5): the message showed 20 of the 40 files and named a file with the rest, and his yes covered all 40. The
// message shows every one of them now, so the file with the list is gone; the question still fits its line and gives the count.
test('[1.6.5 read 2] a long list: the message shows every file, and the question the first ones and the count', windowsOnly, async () => {
  const before = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`very/long/folder/name/number-${i}/of-the-old-shop/.env`, `A=${PLAIN}${i}\n`]));
  const t = shop({ before, message: 'gone' });
  await t.start();
  const asked = await t.ask();
  assert.ok(t.question().length > 0 && t.question().length <= 400, asked.all);
  assert.match(t.question(), /and \d+ more/);
  assert.equal(asked.out.match(/^- very\/long\/folder\/name\/number-\d+\/of-the-old-shop\/\.env is /gm).length, 40);
  noValue(t, asked);
});

test('[1.6.5 read 2] the owner\'s plain yes is saved with his words and the list, and lets exactly that history go', windowsOnly, async () => {
  const t = shop();
  await t.start();
  const yes = await t.reply('Yes.');
  assert.equal(yes.code, 0, yes.all);
  const saved = JSON.parse(fs.readFileSync(t.record(), 'utf8')).answers;
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].answer, saved[0].words], ['yes', 'Yes.']);
  assert.ok(Number.isFinite(Date.parse(saved[0].at)));
  const blob = t.git('rev-parse', 'HEAD~1:old/.env');
  assert.ok(saved[0].finds.some((f) => f.name === 'old/.env' && f.id === blob), 'the file name and its git object');
  noValue(t, yes);
  const setup = await t.p.setup(t.repo);
  assert.equal(setup.code, 0, setup.all);
  assert.equal(t.p.folders().length, 1);
  assert.equal(gitIn(t.config('sanad.remoteRepo'))('rev-parse', 'HEAD'), t.git('rev-parse', 'HEAD'));
  write(t.repo, { 'app.js': 'two\n' });
  const sync = await t.sync();
  assert.match(sync.out, /^SYNCED /m, sync.all);
  assert.equal(due(await t.next()), 0);
  // A yes with more words, his Arabic short yes and a yes to another repository are no yes here.
  for (const words of ['Yes, but wait', 'Yes to all, with one change: skip the env file', 'ايوا']) {
    const other = shop();
    await other.start();
    const r = await other.reply(words);
    assert.notEqual(r.code, 0, words);
    assert.equal(other.record(), '', words);
    assert.equal((await other.p.setup(other.repo)).code, 1, words);
  }
});

test('[1.6.5 read 2] his no is saved, the work runs here, and no later task asks again', windowsOnly, async () => {
  const t = shop();
  await t.start();
  const no = await t.reply('no');
  assert.equal(no.code, 0, no.all);
  assert.equal(JSON.parse(fs.readFileSync(t.record(), 'utf8')).answers[0].answer, 'no');
  assert.equal((await t.p.setup(t.repo)).code, 1);
  const later = path.join(t.notes, '..', 'later');
  fs.mkdirSync(later);
  const start = await t.p.sanad(t.repo, ['start', '--repo', t.repo, '--notes', later]);
  assert.equal(due(start), 0, start.all);
  assert.match(start.out, /^SECOND PC: the owner said no .*this PC/m);
  assert.deepEqual(t.p.folders(), []);
});

test('[1.6.5 read 2] a bot\'s session and an unknown one can neither ask nor save the yes, also with the owner\'s own words', windowsOnly, async () => {
  const bot = { ORCA_BOT_TOOLS_TOKEN: 'made-up' };
  const unknown = { ORCA_AGENT_SESSION_ID: 's1', ORCA_TERMINAL_HANDLE: 'structworker_a1', ORCA_USER_DATA_PATH: path.join(root, 'no-such-folder') };
  for (const [kind, env] of [['bot', bot], ['unknown', unknown]]) {
    const t = shop();
    await t.start();
    const asked = await t.ask(env);
    assert.equal(t.question(), '', `${kind}: ${asked.all}`);
    await t.ask();
    assert.ok(t.question(), 'control: the owner\'s session asks');
    await tick(); t.says(t.question()); await tick(); t.typed('yes');
    const r = await t.answer('yes', env);
    assert.equal(r.code, 2, `${kind}: ${r.all}`);
    assert.match(r.out, /^HISTORY: not saved — .*only the owner's own session/m);
    assert.equal(r.out.trim().split('\n').length, 1);
    assert.equal(t.record(), '', kind);
    assert.equal((await t.answer('yes')).code, 0, `${kind}, control: the owner's session saves the same words`);
  }
});

test('[1.6.5 read 2] a yes in a tool result, in a file, or typed before the question is no yes', windowsOnly, async () => {
  const cases = {
    'a tool result': (t) => { t.says(t.question()); t.add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: 'yes', is_error: false }] }, timestamp: iso(Date.now() + 5) }); },
    'a file': (t) => { t.says(t.question()); write(t.notes, { 'answer.txt': 'yes\n' }); write(t.repo, { 'answer.txt': 'yes\n' }); },
    'an older message': (t) => { t.typed('yes', Date.now() - 30000); t.says(t.question()); },
    'an answer to another question': (t) => { t.says('Shall I rename the helper?'); t.typed('yes', Date.now() + 5); },
  };
  for (const [kind, act] of Object.entries(cases)) {
    const t = shop();
    await t.start(); await t.ask();
    assert.ok(t.question(), kind);
    await tick(); act(t); await tick();
    const r = await t.answer('yes');
    assert.equal(r.code, 2, `${kind}: ${r.all}`);
    assert.equal(t.record(), '', kind);
    assert.equal((await t.p.setup(t.repo)).code, 1, kind);
  }
});

test('[1.6.5 read 2] a record written by hand gives nothing, and a tool may not write one', windowsOnly, async () => {
  const t = shop();
  await t.start();
  assert.equal((await t.reply('yes')).code, 0);
  const file = t.record(), good = JSON.parse(fs.readFileSync(file, 'utf8')), entry = good.answers[0];
  const elsewhere = path.join(t.notes, 'made.jsonl');
  fs.copyFileSync(t.log, elsewhere);
  const forged = {
    'words he never typed': { ...entry, words: 'go' },
    'another time': { ...entry, repliedAt: iso(Date.parse(entry.repliedAt) - 40000) },
    'a log that is gone': { ...entry, log: path.join(path.dirname(entry.log), 'gone.jsonl') },
    'a log outside the session folders': { ...entry, log: elsewhere },
    'a longer list': { ...entry, finds: [...entry.finds, { name: 'new/.env', id: '1'.repeat(40) }] },
  };
  for (const [kind, one] of Object.entries(forged)) {
    fs.writeFileSync(file, JSON.stringify({ ...good, answers: [one] }));
    assert.equal((await t.p.setup(t.repo)).code, 1, kind);
  }
  assert.deepEqual(t.p.folders(), []);
  fs.writeFileSync(file, JSON.stringify(good));
  assert.equal((await t.p.setup(t.repo)).code, 0, 'control: the record as Sanad wrote it');
  const guard = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: file, content: '{}' }, cwd: t.repo }), encoding: 'utf8', windowsHide: true, env: t.p.forNode });
  assert.match(guard.stdout + guard.stderr, /second-pc\.json/);
});

test('[1.6.5 read 2] a secret that came into the history after his yes is a new question and stays here until he answers; changed lists alone ask nothing', windowsOnly, async () => {
  const t = shop();
  await t.start();
  assert.equal((await t.reply('yes')).code, 0);
  assert.equal((await t.p.setup(t.repo)).code, 0);
  const cache = path.join(t.p.state, 'second-pc-setup');
  for (const f of fs.readdirSync(cache).filter((n) => /-(?:sent|finds)\.json$/.test(n))) { const at = path.join(cache, f); fs.writeFileSync(at, JSON.stringify({ ...JSON.parse(fs.readFileSync(at, 'utf8')), rules: 'older' })); }
  assert.match((await t.sync()).out, /^SYNCED /m, 'the files he saw go on under other lists');
  write(t.repo, { 'more/.env': 'B=2\n' }); t.git('add', '-A'); t.git('commit', '-qm', 'more');
  const held = await t.sync();
  assert.equal(held.code, 3, held.all);
  assert.match(held.out, /^NO-REMOTE: .*more\/\.env is a credential or env file in the history/m);
  assert.equal(due(await t.next()), 1);
  assert.equal((await t.reply('yes')).code, 0);
  assert.match(t.question(), /more\/\.env/);
  assert.doesNotMatch(t.question(), /old\/\.env/, 'only the new one is asked about');
  assert.match((await t.sync()).out, /^SYNCED /m);
  // The same text under another name was not shown either.
  write(t.repo, { 'copy/.env': 'B=2\n' }); t.git('add', '-A'); t.git('commit', '-qm', 'copy');
  assert.equal((await t.sync()).code, 3);
});

test('[1.6.5 read 2] after his yes an untracked file, a new file and a changed one with a secret still never go; an ignored one is not sent', windowsOnly, async () => {
  const t = shop({ files: { 'app.js': 'one\n', '.gitignore': 'secret/\n', 'kept/.env': 'A=1\n' } });
  await t.start();
  assert.equal((await t.reply('yes')).code, 0);
  assert.equal((await t.p.setup(t.repo)).code, 0);
  write(t.repo, { 'secret/.env': `IGNORED=${PLAIN}ignored\n`, 'app.js': 'two\n' });
  assert.match((await t.sync()).out, /^SYNCED /m, 'control: an ignored file stops nothing');
  assert.ok(!everyText(t.p.home).includes(`${PLAIN}ignored`), 'and is never there');
  const refused = async (kind, files, reason) => {
    write(t.repo, files);
    const r = await t.sync();
    assert.equal(r.code, 3, `${kind}: ${r.all}`);
    assert.match(r.out, reason, kind);
    assert.ok(!r.all.includes(NPM) && !r.all.includes(PLAIN), kind);
  };
  await refused('untracked, by name', { 'new/.env': 'A=1\n' }, /new\/\.env is a credential or env file/);
  t.git('add', 'new/.env');
  await refused('added', {}, /new\/\.env is a credential or env file/);
  t.git('rm', '-q', '-f', 'new/.env');
  await refused('untracked, by text', { 'new.txt': NPMRC }, /new\.txt holds an npm token/);
  // Its text is one he allowed, under a name he saw: it is new work all the same.
  fs.rmSync(path.join(t.repo, 'new.txt'));
  await refused('an old one put back', { 'old/login.txt': NPMRC }, /old\/login\.txt holds an npm token/);
  fs.rmSync(path.join(t.repo, 'old', 'login.txt'));
  await refused('a tracked one changed', { 'kept/.env': 'A=2\n' }, /kept\/\.env is a credential or env file/);
  write(t.repo, { 'kept/.env': 'A=1\n' });
  assert.match((await t.sync()).out, /^SYNCED /m, 'control: without them it goes');
});

test('[1.6.5 read 2] the question comes only when the history is the one reason, and never for another repository\'s yes or a clone made by hand', windowsOnly, async () => {
  const plain = shop();
  assert.equal(due(await plain.start()), 1, 'control');
  for (const [kind, files] of Object.entries({ 'an untracked env file': { 'new/.env': 'A=1\n' }, 'an untracked login': { 'new.txt': NPMRC } })) {
    const t = shop();
    write(t.repo, files);
    const r = await t.start();
    assert.equal(due(r), 0, `${kind}: ${r.all}`);
  }
  const packages = shop({ files: { 'app.js': 'one\n', 'package.json': JSON.stringify({ dependencies: { a: '1.0.0' } }) } });
  assert.equal(due(await packages.start()), 0, 'packages with no lock file');
  // 2026-12-22 (review of 1.6.5): the clone was only named here and never there; one that is gone is a question of its own now
  // (r165-read3-history-yes.test.mjs), so this one is there.
  const hand = shop({ clone: (p) => { fs.mkdirSync(path.join(p.home, 'mine', '.git'), { recursive: true }); return path.join(p.home, 'mine').replace(/\\/g, '/'); } });
  // 2026-12-24 (1.6.8 item 1): what the integration branch holds keeps his rules there; what a copy would bring new is asked about
  // in his clone too (r168-one-question.test.mjs).
  hand.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  assert.equal(due(await hand.start()), 0, 'a clone the owner made');
  // The same history in another repository, with the first one's record beside it: not covered.
  await plain.ask(); await tick(); plain.says(plain.question()); await tick(); plain.typed('yes');
  assert.equal((await plain.answer('yes')).code, 0);
  const twin = path.join(path.dirname(plain.repo), 'twin');
  plain.git('clone', '-q', plain.repo, twin);
  gitIn(twin)('config', 'sanad.remoteHost', plain.config('sanad.remoteHost'));
  assert.equal((await plain.p.setup(twin)).code, 1, 'another repository');
  const other = fs.readdirSync(path.join(plain.p.state, 'second-pc-setup')).map((f) => f.slice(0, 16)).find((h) => !plain.record().includes(h));
  assert.ok(other, 'control: the other repository has its own files');
  write(path.join(plain.p.state, 'second-pc'), { [`repo-${other}/second-pc.json`]: fs.readFileSync(plain.record(), 'utf8') });
  assert.equal((await plain.p.setup(twin)).code, 1, 'a copy of the record');
  assert.equal((await plain.p.setup(plain.repo)).code, 0, 'control: its own repository');
});

test('[1.6.5 read 2] his yes in a Codex session counts too, and is looked up in that session again', windowsOnly, async () => {
  const t = shop();
  await t.start(); await t.ask();
  assert.ok(t.question(), 'the question is saved');
  await tick();
  const asked = Date.now(), dir = path.join(t.codex, 'sessions', '2026', '12', '22'), log = path.join(dir, 'rollout-1.jsonl');
  // 2026-12-22 (review of 1.6.5): the answer keeps the session it came from, so the log names it, and no Claude session runs here.
  const rows = [{ type: 'session_meta', payload: { id: 'codex-session', cwd: path.resolve(t.top), source: 'cli' } },
    { type: 'event_msg', timestamp: iso(asked - 60000), payload: { type: 'user_message', message: 'Fix the page.' } },
    { type: 'event_msg', timestamp: iso(asked), payload: { type: 'agent_message', message: `The list.\n${t.question()}` } },
    { type: 'event_msg', timestamp: iso(asked + 5), payload: { type: 'user_message', message: 'yes' } }];
  const save = (list) => { write(dir, { 'rollout-1.jsonl': list.map((r) => JSON.stringify(r) + '\n').join('') }); fs.utimesSync(log, new Date(), new Date(Date.now() + 5000)); };
  save(rows);
  const yes = await t.answer('yes', { CLAUDE_CODE_SESSION_ID: '' });
  assert.equal(yes.code, 0, yes.all);
  save(rows.slice(0, 3));
  assert.equal((await t.p.setup(t.repo)).code, 1, 'the session no longer shows the reply');
  // What he typed later in that session changes nothing.
  save([...rows, { type: 'event_msg', timestamp: iso(asked + 9000), payload: { type: 'user_message', message: 'Now the footer.' } }]);
  const setup = await t.p.setup(t.repo);
  assert.equal(setup.code, 0, setup.all);
});

test('[1.6.5 read 2] a file whose own name looks like a secret is never named, so it is not asked about and stays here', windowsOnly, async () => {
  assert.equal(due(await shop({ before: { 'old/login.txt': NPMRC }, message: 'gone' }).start()), 1, 'control');
  const t = shop({ before: { [`old/${NPM}.txt`]: NPMRC }, message: 'gone' }), start = await t.start();
  assert.equal(due(start), 0, start.all);
  const setup = await t.p.setup(t.repo);
  assert.equal(setup.code, 1);
  assert.match(setup.out, /a file has a name that looks like a secret itself/);
  for (const r of [start, setup]) noValue(t, r);
});

test('[1.6.5 read 2] the last check on the commit that is sent reads the yes itself',windowsOnly, async () => {
  const t = shop();
  await t.start();
  assert.equal((await t.reply('yes')).code, 0);
  assert.equal((await t.p.setup(t.repo)).code, 0);
  write(t.repo, { 'app.js': 'two\n' });
  const check = (env = t.p.forNode) => { const head = t.git('rev-parse', 'HEAD'); return spawnSync(process.execPath, [path.join(REMOTE, 'send-check.mjs'), t.repo, head, head], { encoding: 'utf8', windowsHide: true, env }).stdout.trim(); };
  assert.equal(check(), 'OK');
  // The yes is gone while the sync works: after its early look, before the copy.
  t.p.once(`import fs from 'node:fs'; fs.renameSync(${JSON.stringify(t.record())}, ${JSON.stringify(t.record() + '.away')});`);
  const r = await t.sync();
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /^NO-REMOTE: .* in the history/m);
  assert.match(check(), / in the history/);
});
