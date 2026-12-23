import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): his yes to a secret in the history covered files he was never shown (only 20 of the list stood in
// the message, and long names were cut), it counted from a session that was not his, and the question never came for a saved clone
// that was gone. Every value is made up, the second PC is a stand-in and every log is a file of the test (history-shop.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { newRoot, windowsOnly, write } from './read2-stand-in.mjs';
import { NPM, PLAIN, SESSION_ID, due, iso, shopIn, tick } from './history-shop.mjs';

const root = newRoot('r165-read3-yes-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const shop = shopIn(root);
const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`shop/part-${i + 1}/.env`, `A=${PLAIN}${i}\n`]));
const goes = async (t) => (await t.p.setup(t.repo)).code === 0;

test('[1.6.5 read 3] a yes counts only when every file of the list stood in the message he answered', windowsOnly, async () => {
  const t = shop({ before: many(21), message: 'gone' });
  await t.start();
  // One line of the list is left out, as the message did after its 20th line.
  const short = await t.reply('yes', { shown: (out) => out.replace(/^- shop\/part-21\/\.env .*\n/m, '') });
  assert.equal(short.code, 2, short.all);
  assert.match(short.out, /^HISTORY: not saved — .*every line of the list/m);
  assert.equal(t.record(), '');
  assert.equal(await goes(t), false);
  const whole = shop({ before: many(21), message: 'gone' });
  await whole.start();
  const yes = await whole.reply('yes');
  for (let i = 1; i <= 21; i++) assert.ok(yes.asked.out.includes(`\n- shop/part-${i}/.env is a credential or env file\n`), `file ${i} is in the message`);
  assert.equal(yes.code, 0, yes.all);
  // The log is read again at each use: without that line in it, the yes is none.
  const log = fs.readFileSync(whole.log, 'utf8');
  fs.writeFileSync(whole.log, log.replace(/- shop\/part-21\/\.env [^\\]*\\n/, ''));
  assert.notEqual(fs.readFileSync(whole.log, 'utf8'), log, 'control: the line was there');
  assert.equal(await goes(whole), false, 'the message in the log no longer shows it');
  fs.writeFileSync(whole.log, log);
  assert.equal(await goes(whole), true, 'control');
});

test('[1.6.5 read 3] each name is shown whole, and two names never look the same', windowsOnly, async () => {
  const long = `${'a'.repeat(120)}/${'b'.repeat(120)}/${'c'.repeat(70)}`, twins = [`${long}/one.txt`, `${long}/two.txt`];
  const t = shop({ before: {}, names: [...twins, 'old/log\u200bin.txt', 'old/login.txt', 'old/a; b`c.txt', 'قديم/سر.txt'] });
  const start = await t.start();
  assert.equal(due(start), 1, start.all);
  const yes = await t.reply('yes');
  for (const row of [...twins, 'old/login.txt', '`"old/log\\u{200b}in.txt"`', '`"old/a\\u{3b} b\\u{60}c.txt"`', '`"قديم/سر.txt"`']) assert.ok(yes.asked.out.includes(`\n- ${row} holds an npm token`), `${row}\n${yes.asked.out}`);
  assert.equal(yes.code, 0, yes.all);
  assert.equal(await goes(t), true, 'and his yes lets them go');
});

test('[1.6.5 read 3] a list that cannot be shown whole and safely is not asked about: one line says so and the work runs here', windowsOnly, async () => {
  const cases = { 'a name over 400 letters': { before: {}, names: [`${'a'.repeat(200)}/${'b'.repeat(200)}/login.txt`] }, 'more than 40 files': { before: many(41), message: 'gone' } };
  for (const [kind, o] of Object.entries(cases)) {
    const t = shop(o), start = await t.start();
    assert.equal(due(start), 0, `${kind}: ${start.all}`);
    assert.match(start.out, /^SECOND PC: .*cannot be shown whole.*not asked.*this PC$/m, kind);
    const asked = await t.ask();
    assert.notEqual(asked.code, 0, kind);
    assert.equal(t.question(), '', kind);
    assert.equal(await goes(t), false, kind);
    for (const v of [NPM, PLAIN]) assert.ok(!start.all.includes(v) && !asked.all.includes(v), kind);
  }
});

test('[1.6.5 read 3] the answer is saved only by the session he typed it in; an unknown one, another one and a run with no person count as no', windowsOnly, async () => {
  const cases = {
    'a session with no id': { CLAUDE_CODE_SESSION_ID: '' },
    'a session with another id': { CLAUDE_CODE_SESSION_ID: 'other-session' },
  };
  for (const [kind, env] of Object.entries(cases)) {
    const t = shop();
    await t.start();
    const r = await t.reply('yes', { env });
    assert.equal(r.code, 2, `${kind}: ${r.all}`);
    assert.equal(t.record(), '', kind);
    assert.equal((await t.answer('yes')).code, 0, `${kind}, control: his own session saves the same words`);
    const [saved] = JSON.parse(fs.readFileSync(t.record(), 'utf8')).answers;
    assert.deepEqual([saved.session, saved.owner], [SESSION_ID, true]);
  }
  // `claude -p "yes"`, started by a script in the same folder.
  const t = shop();
  await t.start(); await t.ask(); await tick(); t.says(t.question()); await tick();
  t.add({ type: 'user', message: { role: 'user', content: 'yes' }, timestamp: iso(Date.now()), entrypoint: 'sdk-cli', userType: 'external', promptId: 'p9' });
  const r = await t.answer('yes');
  assert.equal(r.code, 2, r.all);
  assert.equal(t.record(), '');
});

test('[1.6.5 read 3] a saved answer that points at a helper\'s log, or holds no session, gives nothing', windowsOnly, async () => {
  const t = shop();
  await t.start();
  assert.equal((await t.reply('yes')).code, 0);
  const file = t.record(), good = JSON.parse(fs.readFileSync(file, 'utf8')), entry = good.answers[0], folder = path.dirname(t.log);
  const rows = fs.readFileSync(t.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const logOf = (name, more) => { write(folder, { [name]: rows.map((r) => JSON.stringify({ ...r, ...more }) + '\n').join('') }); return path.join(folder, name); };
  const helper = logOf(`${SESSION_ID}/subagents/agent-a1.jsonl`, { isSidechain: true }), loose = logOf('agent-a2.jsonl', { isSidechain: true });
  const { session: _s, owner: _o, ...older } = entry;
  const forged = {
    'a helper\'s log': { ...entry, log: helper },
    'a helper\'s log with its own id': { ...entry, log: loose, session: 'agent-a2' },
    'another session': { ...entry, session: 'other-session' },
    'no session, as before': older,
    'a session that was not his': { ...entry, owner: false },
  };
  for (const [kind, one] of Object.entries(forged)) {
    fs.writeFileSync(file, JSON.stringify({ ...good, answers: [one] }));
    assert.equal(await goes(t), false, kind);
  }
  fs.writeFileSync(file, JSON.stringify(good));
  assert.equal(await goes(t), true, 'control');
});

test('[1.6.5 read 3] a Codex answer counts only from a session a person types in', windowsOnly, async () => {
  const t = shop();
  await t.start(); await t.ask(); await tick();
  const asked = Date.now(), dir = path.join(t.codex, 'sessions', '2026', '12', '22'), log = path.join(dir, 'rollout-1.jsonl');
  const save = (source) => {
    const rows = [{ type: 'session_meta', payload: { id: 'codex-session', cwd: path.resolve(t.top), source } },
      { type: 'event_msg', timestamp: iso(asked - 60000), payload: { type: 'user_message', message: 'Fix the page.' } },
      { type: 'event_msg', timestamp: iso(asked), payload: { type: 'agent_message', message: `The list.\n${t.question()}` } },
      { type: 'event_msg', timestamp: iso(asked + 5), payload: { type: 'user_message', message: 'yes' } }];
    write(dir, { 'rollout-1.jsonl': rows.map((r) => JSON.stringify(r) + '\n').join('') });
    fs.utimesSync(log, new Date(), new Date(Date.now() + 5000));
  };
  save('cli');
  const yes = await t.answer('yes', { CLAUDE_CODE_SESSION_ID: '' });
  assert.equal(yes.code, 0, yes.all);
  for (const source of ['exec', { subagent: 'review' }, undefined]) { save(source); assert.equal(await goes(t), false, JSON.stringify(source)); }
  save('cli');
  assert.equal(await goes(t), true, 'control');
});

test('[1.6.5 read 3] a saved clone that is gone there: the history is asked about, and after his yes a new clone is made', windowsOnly, async () => {
  const t = shop({ clone: (p) => path.join(p.home, 'gone').replace(/\\/g, '/') }), start = await t.start();
  assert.equal(due(start), 1, start.all);
  const yes = await t.reply('yes');
  assert.equal(yes.code, 0, yes.all);
  const setup = await t.p.setup(t.repo);
  assert.equal(setup.code, 0, setup.all);
  assert.equal(t.p.folders().length, 1);
});
