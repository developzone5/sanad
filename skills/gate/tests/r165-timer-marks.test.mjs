// 2026-12-21 (owner, 1.6.5 item 9): "The timer keeps its marks. Evidence: the TASK REPORT said 'the timer saved no marks'
// and was rebuilt from the session log. Marks survive a compact and a run on the second PC; the report prints real minutes
// per stage." The marks were saved; the session typed `task-report --notes <dir>`, and the tool read `--notes` as the folder.
// Every timer, notes folder, run record and session log here is a fake one in this test's own temp folder; the state folder
// is a temp one (safe-env.mjs), so the real ~/.claude folder is never read. The minutes come from fixed timestamps.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sanad-timer.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-timer-marks-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
const T = (hhmm) => `2026-12-21T${hhmm}:00.000Z`;

// One task: its repository, its notes folder (task.json, size.txt, the pointer to its timer) and its timer folder in the
// state folder. The marks run across a compact (10:20, the session log below; the same session id before and after) and a
// proof the second PC ran (its side mark and its run record, placed there).
const repo = path.join(root, 'app');
fs.mkdirSync(repo, { recursive: true });
const timer = path.join(state, 'timers', '2026-12-21T1000-app');
fs.mkdirSync(timer, { recursive: true });
fs.writeFileSync(path.join(timer, 'timer.tsv'), [
  `${T('10:00')}\tstep\tstart: the user's request — app`,
  `${T('10:10')}\tstep\tcode`,
  `${T('10:30')}\tside\trun proof 2f36f7f5`,
  `${T('10:30')}\tstep\tproof`,
  `${T('10:50')}\tstep\tcode`,
  `${T('11:00')}\tstep\tend`,
].join('\n') + '\n');
const notes = path.join(root, 'notes');
fs.mkdirSync(notes, { recursive: true });
fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
fs.writeFileSync(path.join(notes, 'size.txt'), 'medium\n');
fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.replace(/\\/g, '/').toLowerCase(), startedAt: T('10:00'), sides: [] }));
// A proof run of 10:12 to 10:22 inside the code stretch, placed on the second PC (red-proof.mjs keeps such a record).
fs.mkdirSync(path.join(state, 'proof', 'runs'), { recursive: true });
fs.writeFileSync(path.join(state, 'proof', 'runs', 'r1.json'), JSON.stringify({ cwd: repo, argv: ['--repo', repo], startedAt: T('10:12'), endedAt: T('10:22'), placed: 'the second PC — it is not busy' }));
const SID = 'sess-r165';
const log = path.join(root, SID + '.jsonl');
fs.writeFileSync(log, [
  JSON.stringify({ type: 'assistant', sessionId: SID, timestamp: T('10:05'), requestId: 'q1', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 } } }),
  JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: SID, timestamp: T('10:20'), content: 'Conversation compacted' }),
  JSON.stringify({ type: 'assistant', sessionId: SID, timestamp: T('10:40'), requestId: 'q2', message: { id: 'm2', role: 'assistant', usage: { input_tokens: 20, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000 } } }),
].join('\n') + '\n');

const env = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: SID, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env, windowsHide: true });
// The time line of the task: 60 min wall; code 20 + 10 = 30 less the proof run's 10 = 20; the proof stage 20 + 10 = 30.
const TIME = /^TASK REPORT: time — 60 min wall \(Sanad working 60[^)]*\) · by stage \(min\): proof 30 · code 20 · read and plan 10 · /m;

test('task-report --notes <dir> reads the marks the timer saved, with real minutes per stage', () => {
  const r = run('task-report', '--notes', notes, '--transcript', log);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /no timer marks/);
  assert.match(r.stdout, TIME, r.stdout);
  assert.match(r.stdout, /^TASK REPORT: usage — input 30 · output 10 · /m, r.stdout);
});

test('the marks across a compact and a proof placed on the second PC count, read by either way of naming the folder', () => {
  for (const args of [['task-report', '--notes', notes], ['task-report', notes], ['task-report', '--transcript', log, '--notes', notes]]) {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, TIME, args.join(' ') + '\n' + r.stdout);
    assert.match(r.stdout, /^TASK REPORT: where runs went — 1 × proof on the second PC — it is not busy$/m, r.stdout);
  }
});

test('report --notes <dir> reads the same timer', () => {
  const r = run('report', '--notes', notes);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /no marks yet/);
  assert.match(r.stdout, /proof/);
});

test('a call task-report cannot read is refused, never read as a task with no marks', () => {
  for (const [args, why] of [
    [['task-report', '--folder', notes], /unknown option --folder/],
    [['task-report', '--notes'], /--notes needs a value/],
    [['task-report', notes, notes + '-other'], /two folders are given/],
    [['task-report', path.join(root, 'no-such-notes')], /does not exist/],
    [['task-report'], /no notes folder is given/],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' ') + '\n' + r.stdout + r.stderr);
    assert.match(r.stderr, why);
    assert.match(r.stderr, /Usage: sanad-timer\.mjs task-report \[--notes\] <notes-dir>/);
    assert.doesNotMatch(r.stdout, /no timer marks/);
  }
});

// 2026-12-21 (Codex review of 1.6.5, C2): "After normal task startup, `end --notes N` can make the report show zero
// minutes." start saves the timer in N/timer-dir.txt; mark, wait, pause, resume and end wrote a new N/timer.tsv, which the
// report then read alone. Each command now marks the timer the pointer names, and N holds no timer.tsv of its own.
test('every timer command given a notes folder marks the timer its pointer names, and the report keeps the real minutes', () => {
  const box = path.join(root, 'c2');
  const t2 = path.join(state, 'timers', '2026-12-21T1200-app');
  const n2 = path.join(box, 'notes');
  fs.mkdirSync(t2, { recursive: true });
  fs.mkdirSync(n2, { recursive: true });
  const start = new Date(Date.now() - 30 * 60000).toISOString();
  fs.writeFileSync(path.join(t2, 'timer.tsv'), `${start}\tstep\tstart: the user's request — app\n`);
  fs.writeFileSync(path.join(n2, 'timer-dir.txt'), t2 + '\n');
  const own = { ...env, CLAUDE_CODE_SESSION_ID: 'sess-r165-c2' };
  for (const args of [['mark', '--notes', n2, 'code'], ['wait', n2, 'the owner'], ['mark', n2, 'code'], ['pause', '--notes', n2, 'side work'],
    ['resume', '--notes', n2], ['end', '--notes', n2]]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: own, windowsHide: true });
    assert.equal(r.status, 0, args.join(' ') + '\n' + r.stdout + r.stderr);
    assert.ok(!fs.existsSync(path.join(n2, 'timer.tsv')), `${args.join(' ')} wrote a second timer in the notes folder`);
  }
  const kinds = fs.readFileSync(path.join(t2, 'timer.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t').slice(1).join(' '));
  assert.deepEqual(kinds, ["step start: the user's request — app", 'step code', 'wait the owner', 'step code', 'wait paused: side work', 'step resumed: code', 'step end']);
  const r = run('report', '--notes', n2);
  assert.equal(r.status, 0, r.stderr);
  const total = /^\s*([\d.]+) min {2}total/m.exec(r.stdout);
  assert.ok(total && Number(total[1]) >= 29, r.stdout);
});

// A task's notes folder with its pointer to a timer in the state folder; `marks` are that timer's lines (null: no file).
const taskFolder = (name, marks) => {
  const saved = path.join(state, 'timers', `2026-12-21T1300-${name}`), n = path.join(root, 'c2', name);
  fs.mkdirSync(n, { recursive: true });
  if (marks) { fs.mkdirSync(saved, { recursive: true }); fs.writeFileSync(path.join(saved, 'timer.tsv'), marks.join('\n') + '\n'); }
  fs.writeFileSync(path.join(n, 'timer-dir.txt'), saved + '\n');
  return { n, saved: path.join(saved, 'timer.tsv'), own: path.join(n, 'timer.tsv') };
};
const linesIn = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => l.split('\t').slice(1).join(' ')) : []);

test('a stray timer.tsv an older run left in the notes folder hides nothing: marks and reports use the saved timer', () => {
  const f = taskFolder('stray', [`${T('10:00')}\tstep\tcode`, `${T('10:40')}\tstep\tproof`]);
  fs.writeFileSync(f.own, `${T('10:41')}\tstep\tend\n`);
  assert.equal(run('end', '--notes', f.n).status, 0);
  assert.deepEqual(linesIn(f.saved), ['step code', 'step proof', 'step end']);
  assert.deepEqual(linesIn(f.own), ['step end'], 'the stray file is left as it was');
  assert.match(run('report', '--notes', f.n).stdout, /^\s*40 min {2}code$/m);
  assert.match(run('task-report', '--notes', f.n, '--transcript', log).stdout, /by stage \(min\): .*code 40/);
});

test('a saved timer whose file is gone goes on in its own folder; marks only the notes folder holds go on there', () => {
  const gone = taskFolder('gone', null);
  assert.equal(run('mark', '--notes', gone.n, 'code').status, 0);
  assert.deepEqual([linesIn(gone.saved), linesIn(gone.own)], [['step code'], []]);
  const kept = taskFolder('kept', null);
  fs.writeFileSync(kept.own, `${T('10:00')}\tstep\tcode\n`);
  assert.equal(run('mark', '--notes', kept.n, 'proof').status, 0);
  assert.deepEqual([linesIn(kept.saved), linesIn(kept.own)], [[], ['step code', 'step proof']]);
});

test('--notes after the step words is refused and makes no timer in a folder named by a word', () => {
  const f = taskFolder('order', [`${T('10:00')}\tstep\tcode`]);
  const cwd = path.join(root, 'c2', 'cwd');
  fs.mkdirSync(cwd);
  for (const args of [['mark', 'proof', '--notes', f.n], ['wait', 'owner', '--notes', f.n], ['mark', '--folder', f.n, 'proof']]) {
    const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env, windowsHide: true });
    assert.deepEqual(fs.readdirSync(cwd), [], `${args.join(' ')} made a timer in ${fs.readdirSync(cwd)}`);
    assert.equal(r.status, 2, args.join(' ') + '\n' + r.stdout + r.stderr);
    assert.match(r.stderr, /--notes comes right after (?:mark|wait): .*nothing was written/);
  }
  assert.deepEqual(linesIn(f.saved), ['step code']);
});
