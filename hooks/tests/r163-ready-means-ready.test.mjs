import '../../skills/gate/tests/safe-env.mjs';
import '../../skills/gate/tests/neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-19 (owner, 1.6.3 item 1): "Sanad says 'ready' only when every reviewer and the promise check pass on the final
// code. If any still fails, it says 'not ready', lists each open point in one line, and asks me whether to fix or accept
// each." The trial: the builder typed "The change is ready for you to try" by hand while the promise check had 8 breaks.
// Real stop-gate.js in a child process, in a temp git repository with a Sanad task; every record is in a temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r163-ready-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work', state = root + '/state', repo = root + '/repo', notes = root + '/notes';
for (const d of [logs, state + '/sanad-task', repo, notes]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
delete env.SANAD_STOP_NOTES;
for (const k of Object.keys(env)) if (/^ORCA_/.test(k)) delete env[k];
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', windowsHide: true }).trim();
execFileSync('git', ['init', '-q', '-b', 'fix', repo], { windowsHide: true });
fs.writeFileSync(repo + '/a.js', 'export const a = 1;\n');
git('add', 'a.js'); git('commit', '-q', '-m', 'feat: a');
const TREE = git('rev-parse', 'HEAD^{tree}');
fs.writeFileSync(notes + '/task.json', JSON.stringify({ version: 1, repo }));
const top = path.resolve(fs.realpathSync.native(repo)).replace(/\\/g, '/').toLowerCase();
fs.writeFileSync(`${state}/sanad-task/${crypto.createHash('sha1').update(top).digest('hex').slice(0, 16)}.json`, JSON.stringify({ version: 1, top, notes }));

let n = 0;
const at = (ms = 0) => new Date(Date.now() + ms).toISOString();
const POINTS = [{ type: 'promise', text: 'x', line: 'Promise 1 is broken (a.js:1): a former teacher still counts exams' }, { type: 'note', n: 7, text: 'y', line: 'Review note 7 (Bug): the list is empty after a delete' }];
const check = (over = {}) => fs.writeFileSync(notes + '/ready-check.json', JSON.stringify({ version: 1, tree: TREE, ok: true, id: 'ab12cd34', points: [], run: [], accepted: [], at: at(), ...over }));
const noCheck = () => fs.rmSync(notes + '/ready-check.json', { force: true });
// What a passing check read: the promise check's record and the review's pin.
const PROOF = { 'promise-breaker-receipt.json': { tree: TREE, state: 'held', at: at(-120000) }, 'review-pin.json': { version: 1, pins: [{ tree: TREE, at: at(-120000) }] } };
const evidence = () => { for (const [name, j] of Object.entries(PROOF)) fs.writeFileSync(notes + '/' + name, JSON.stringify(j)); };
evidence();
function stop(last, { stages = ['places', 'code'], task = true, sid = 's' + ++n, active = false } = {}) {
  const typedAt = at(-5000); // the owner typed before the task's last step
  if (task) {
    const dir = state + '/timers/' + sid;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + '/timer.tsv', [`${at()}\tstep\tstart: the user's request — work`, ...stages.map((s) => `${at()}\tstep\t${s}`)].join('\n') + '\n');
    fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
  }
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd: repo, timestamp: typedAt, message: { role: 'user', content: 'Add the export button.' } }) + '\n');
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: repo, input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: repo, stop_hook_active: active, last_assistant_message: last }) });
  return JSON.parse(out.stdout || '{}');
}
const held = (o) => o.decision === 'block' && /\(SG-READY\)$/.test(o.reason);
const LIST = `Not ready: 2 open points (list ab12cd34)\n1. ${POINTS[0].line}\n2. ${POINTS[1].line}\nFor each point: do I fix it, or do you accept it as a known limit?`;

test('"ready" is held while a point fails on the final code, and the points are named', () => {
  check({ ok: false, points: POINTS });
  const o = stop('🟢 The change is ready for you to try.\n\nKnown limits: a former teacher still counts exams.');
  assert.ok(held(o), JSON.stringify(o));
  assert.ok(o.reason.includes('1. ' + POINTS[0].line) && o.reason.includes('2. ' + POINTS[1].line), o.reason);
  assert.match(o.reason, /open-points\.mjs show/);
});

test('"ready" is held when no check read this very code: none, another commit, an older one, or work not committed', () => {
  noCheck();
  assert.ok(held(stop('The change is ready.')), 'no check at all');
  check({ tree: 'f'.repeat(40) });
  assert.match(stop('The change is ready.').reason || '', /the code changed since the last ready check/);
  check({ at: at(-60000) });
  fs.writeFileSync(notes + '/promise-breaker-receipt.json', JSON.stringify({ at: at(-1000) }));
  assert.match(stop('The change is ready.').reason || '', /promise check ran again/);
  evidence();
  fs.writeFileSync(notes + '/review-pin.json', JSON.stringify({ version: 1, pins: [{ at: at(-1000) }] }));
  assert.match(stop('The change is ready.').reason || '', /a review started/);
  evidence();
  check();
  fs.writeFileSync(repo + '/a.js', 'export const a = 2;\n');
  try { assert.match(stop('The change is ready.').reason || '', /not committed/); } finally { git('checkout', '-q', '--', 'a.js'); }
});

test('the same claim is held again: saying it twice makes it no truer; five holds in a row at most', () => {
  check({ ok: false, points: POINTS });
  const sid = 'again' + ++n;
  for (let i = 0; i < 5; i++) assert.ok(held(stop('The change is ready.', { sid, active: i > 0 })), `hold ${i + 1}`);
  assert.ok(!held(stop('The change is ready.', { sid, active: true })), 'a session is never locked');
});

test('a passing check of this very code lets "ready" through', () => {
  check();
  assert.deepEqual(stop('The change is ready for you to try.'), {});
});

test('the NOT READY list passes and its question is the owner\'s; without the list it is held', () => {
  check({ ok: false, points: POINTS });
  assert.deepEqual(stop(LIST), {});
  assert.deepEqual(stop('غير جاهز: نقطتان مفتوحتان (list ab12cd34)\n١. الوعد ١ لا يصح (a.js:1): المعلم السابق ما زال يرى الاختبارات\n٢. ملاحظة المراجعة ٧: القائمة فارغة بعد الحذف\nلكل نقطة: هل أصلحها أم تقبلها؟'), {}, 'in the owner\'s language');
  const one = stop(LIST.replace(/\n2\. .*/, ''));
  assert.equal(one.decision, 'block', 'a list that leaves a point out is not the list');
  assert.ok(held(stop('The change is not ready yet. I will go on.')), 'not ready, and no point named');
});

test('SG-ASK sends no failing point to the builder\'s own choice', () => {
  noCheck();
  const o = stop('Two points fail.\n\nShould I leave them as they are?');
  assert.match(o.reason || '', /\(SG-ASK\)$/);
  assert.match(o.reason, /never a safe default: `node [^`]*open-points\.mjs show --repo "[^`"]+" --notes "[^`"]+"`/);
  assert.ok(o.reason.includes(`--notes "${notes}"\``), 'the task\'s own folder, so the command runs as it stands: ' + o.reason);
});

test('no Sanad task, the plan stop, and texts that claim nothing are never held', () => {
  noCheck();
  assert.deepEqual(stop('The change is ready.', { task: false }), {});
  assert.deepEqual(stop('The plan is ready.', { stages: ['places'] }), {});
  for (const t of ['I will say so when it is ready.', 'The tests ran.', 'The command is `ready` here.', '> the change is ready', 'سأخبرك عندما يكون جاهزا.']) assert.deepEqual(stop(t), {}, t);
});

test('what counts as a claim, in English and Arabic', () => {
  const { claimsReady, saysNotReady } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'ready-check.cjs'));
  for (const t of ['Ready.', 'The change is **ready** to try', 'You can now try it.', 'The task is done.', 'التغيير جاهز للتجربة', 'يمكنك الآن تجربة التغيير', 'It is not slow. It is ready.']) assert.equal(claimsReady(t), true, t);
  for (const t of ['Not ready: 2 open points', "It isn't quite ready.", 'It will be ready after the review.', 'Until the suite is ready, wait.', 'التغيير غير جاهز', 'ليس جاهزا بعد', '```\nready\n```', '']) assert.equal(claimsReady(t), false, t);
  for (const t of ['Not ready: 2 open points', "It isn't ready.", 'التغيير غير جاهز']) assert.equal(saysNotReady(t), true, t);
});

// 2026-12-20 (Codex attack on PR 117, seat 1, and the author's own probe): claims the first rule let through, and honest
// texts it held.
test('a claim is seen behind a word that only looks like "not" or "not yet", and in its other plain forms', () => {
  const { claimsReady } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'ready-check.cjs'));
  for (const t of ['I am happy to report the change is ready.', 'When you like, it is ready.', 'Before you ask: it is ready.', 'It is not big, but ready.', 'You will see it is ready.',
    'All done.', 'You can push now.', "It's good to go.", 'The fix works and is finished.',
    'حتى آخر تعديل جاهز', 'إن التغيير جاهز', 'ما طلبته جاهز', 'إذا أردت، التغيير جاهز', 'العمل مكتمل', 'انتهى العمل ويمكنك تجربته']) assert.equal(claimsReady(t), true, t);
  for (const t of ['Is it ready? No.', 'I will say it is ready after the review.', "It'll be ready soon.", 'Two steps are left to make it ready.', 'If a point is open, the change is not ready.', 'Is the change ready: no.',
    'هل التغيير جاهز؟ لا.', 'ما زال غير جاهز', 'لم يصبح جاهزا', 'سيصبح جاهزا بعد المراجعة', 'حتى يكون جاهزا']) assert.equal(claimsReady(t), false, t);
});

test('the list itself is no claim when a point\'s own words hold "ready"; the words around it still are', () => {
  const points = [{ type: 'note', n: 2, text: 'z', line: 'Review note 2 (Bug): Ready button disappears' }];
  check({ ok: false, points });
  const list = `Not ready: 1 open point (list ab12cd34)\n1. ${points[0].line}\nFor each point: do I fix it, or do you accept it as a known limit?`;
  assert.deepEqual(stop(list), {});
  // The list's question stands only without a claim, so the ask rule holds this one first.
  assert.equal(stop(list + '\nThe change is ready.').decision, 'block', 'a claim beside the list');
  assert.ok(held(stop(`The change is ready.\n1. ${points[0].line}`)), 'a claim beside half a list');
});

test('a list whose points say something else is not the list: each line names its own place or note number', () => {
  const { showsList } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'ready-check.cjs'));
  const record = { id: 'ab12cd34', points: POINTS };
  assert.equal(showsList(LIST, record), true);
  assert.equal(showsList(LIST.replace(/^1\. .*$/m, '1. Which colour should the button have?'), record), false, 'another question under the same number');
  assert.equal(showsList(LIST.replace(/^1\. .*$/m, '1. ' + POINTS[1].line).replace(/^2\. .*$/m, '2. ' + POINTS[0].line), record), false, 'the points in another order');
  assert.equal(showsList('(list ab12cd34)\n١. الوعد ١ لا يصح (a.js:1): المعلم السابق ما زال يرى الاختبارات\n٢. ملاحظة ٧: القائمة فارغة بعد الحذف', record), true, 'in the owner\'s language');
});

test('"ready" is held by a record that contradicts itself, a promise check that cannot be read, and a new file', () => {
  check({ points: POINTS });
  assert.ok(held(stop('The change is ready.')), 'ok, with points');
  check({ run: ['x'] });
  assert.ok(held(stop('The change is ready.')), 'ok, with something to run');
  check();
  fs.writeFileSync(notes + '/promise-breaker-receipt.json', '{ half');
  try { assert.match(stop('The change is ready.').reason || '', /promise check's record cannot be read/); } finally { evidence(); }
  fs.writeFileSync(repo + '/b.js', 'export const b = 1;\n');
  try {
    assert.match(stop('The change is ready.').reason || '', /not committed/);
    // Also when this repository's own git setting leaves new files out of the list.
    git('config', 'status.showUntrackedFiles', 'no');
    assert.match(stop('The change is ready.').reason || '', /not committed/);
  } finally { git('config', '--unset', 'status.showUntrackedFiles'); fs.rmSync(repo + '/b.js'); }
  assert.deepEqual(stop('The change is ready.'), {}, 'and passes again without them');
});

// 2026-12-20 (Codex, second read of PR 117).
test('a saved pass counts only beside what it read: the promise check and the review record, gone or not readable, hold it', () => {
  check();
  for (const [name, why] of [['promise-breaker-receipt.json', /promise check's record is gone/], ['review-pin.json', /review record is gone or cannot be read/]]) {
    fs.rmSync(notes + '/' + name);
    try { assert.match(stop('The change is ready.').reason || '', why); } finally { evidence(); }
  }
  fs.writeFileSync(notes + '/review-pin.json', '{ half');
  try { assert.match(stop('The change is ready.').reason || '', /review record is gone or cannot be read/); } finally { evidence(); }
  // After "go quick" no review and no promise check ran, and the saved answer says so.
  check({ quick: true });
  for (const name of Object.keys(PROOF)) fs.rmSync(notes + '/' + name);
  try { assert.deepEqual(stop('The change is ready, and no review read it.'), {}); } finally { evidence(); }
});

test('a later action or another word between never hides a claim, and honest later forms stay free', () => {
  const { claimsReady } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'ready-check.cjs'));
  for (const t of ['I will push because it is ready.', 'The changes to make payments are ready.', 'We will not wait and it is ready.', 'It never failed and is ready.']) assert.equal(claimsReady(t), true, t);
  // The live try: the check's own name is no claim, unless its result is told as good.
  assert.equal(claimsReady("I'm stopping here, because you asked me to only run the ready check and fix nothing."), false);
  for (const t of ['The ready check passed.', 'I ran the ready check and all is clean.', 'I ran the ready check, it is ready.', 'I run the ready check and the change is ready.']) assert.equal(claimsReady(t), true, t);
  for (const t of ['I will say it is ready after the review.', 'I will tell you when it is ready.', 'This is needed to make the change ready.', 'It is not yet fully ready.', 'I cannot say it is ready.', 'We will let you know once ready.']) assert.equal(claimsReady(t), false, t);
});

test('each point stands under its own number: two promises at one place cannot change places, and a claim after a point\'s words is seen', () => {
  const { showsList, claimsReady } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'ready-check.cjs'));
  const points = [2, 3].map((k) => ({ type: 'promise', text: 'p' + k, line: `Promise ${k} is broken (a.js:1): way ${k}` }));
  const record = { id: 'ab12cd34', points }, head = 'Not ready: 2 open points (list ab12cd34)\n';
  assert.equal(showsList(`${head}1. ${points[0].line}\n2. ${points[1].line}`, record), true);
  assert.equal(showsList(`${head}1. ${points[1].line}\n2. ${points[0].line}`, record), false, 'changed places');
  assert.equal(showsList(`${head}١. الوعد ٢ لا يصح (a.js:1): أ\n٢. الوعد ٣ لا يصح (a.js:1): ب`, record), true, 'in the owner\'s language');
  // A note's number in a later line of the point (the example of an answer) is no mark of it.
  const note = { id: 'ab12cd34', points: [{ type: 'note', n: 4, text: 'z', line: 'Review note 4 (Bug): the list is empty' }] };
  assert.equal(showsList('(list ab12cd34)\n1. Make the button blue?\nFor example "fix 4"', note), false);
  assert.equal(claimsReady(`${head}1. ${points[0].line}. The change is ready.\n2. ${points[1].line}`, record), true);
  assert.equal(claimsReady(`${head}1. ${points[0].line}\n2. ${points[1].line}`, record), false);
  // 2026-12-20 (last Codex read): bold in the tool's own words hides nothing; the example of an answer names no promise.
  assert.equal(claimsReady(`${head}1. **Promise 2** is broken (a.js:1): way 2. The change is ready.\n2. ${points[1].line}`, record), true);
  const one = { id: 'ab12cd34', points: [{ type: 'promise', text: 'p', line: 'Promise 1 is broken (a.js:7): way 1' }] };
  assert.equal(showsList('Not ready (list ab12cd34)\n1. Change color in a.js:7?\nFor example: "fix 1" or "accept 1".', one), false);
});
