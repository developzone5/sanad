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
  fs.rmSync(notes + '/promise-breaker-receipt.json');
  fs.writeFileSync(notes + '/review-pin.json', JSON.stringify({ version: 1, pins: [{ at: at(-1000) }] }));
  assert.match(stop('The change is ready.').reason || '', /a review started/);
  fs.rmSync(notes + '/review-pin.json');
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
  assert.deepEqual(stop('غير جاهز: نقطتان مفتوحتان (list ab12cd34)\n١. المعلم السابق ما زال يرى الاختبارات\n٢. القائمة فارغة بعد الحذف\nلكل نقطة: هل أصلحها أم تقبلها؟'), {}, 'in the owner\'s language');
  const one = stop(LIST.replace(/\n2\. .*/, ''));
  assert.equal(one.decision, 'block', 'a list that leaves a point out is not the list');
  assert.ok(held(stop('The change is not ready yet. I will go on.')), 'not ready, and no point named');
});

test('SG-ASK sends no failing point to the builder\'s own choice', () => {
  noCheck();
  const o = stop('Two points fail.\n\nShould I leave them as they are?');
  assert.match(o.reason || '', /\(SG-ASK\)$/);
  assert.match(o.reason, /never a safe default: `node [^`]*open-points\.mjs show`/);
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
