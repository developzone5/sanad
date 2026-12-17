// 2026-12-08 (owner, last fix part 2, C9; test 11): "The timer books the loop's work under its own stages, not under
// 'code'." The real `sanad-timer.mjs report` reads a timer folder and the loop's own timed records in a temp state folder.
// The minutes asserted come from fixed fake timestamps (data), not from a measured wait.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sanad-timer.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'last2-timer-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const T = (hm) => `2026-12-08T${hm}:00.000Z`;
function world(name) {
  const state = path.join(root, name, 'state');
  const timer = path.join(state, 'timers', '2026-12-08T0900-myrepo');
  fs.mkdirSync(timer, { recursive: true });
  // read and plan 5 min, code 30 min (09:05 to 09:35), then the end.
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [
    `${T('09:00')}\tstep\tstart: the user's request — myrepo`,
    `${T('09:05')}\tstep\tcode`,
    `${T('09:35')}\tstep\tend`,
  ].join('\n') + '\n');
  const put = (dir, file, obj) => { fs.mkdirSync(path.join(state, dir), { recursive: true }); fs.writeFileSync(path.join(state, dir, file), JSON.stringify(obj)); };
  const repo = path.join(root, 'work', 'myrepo');
  put('pre-review-runs', '1-1.json', { v: 1, top: repo, startedAt: T('09:10'), endedAt: T('09:14'), ok: false });
  put('proof/runs', '2-1.json', { v: 1, argv: ['--repo', repo], cwd: path.join(repo, 'web'), startedAt: T('09:15'), endedAt: T('09:20') });
  const receipt = { runId: 'r1', status: 'passed', startedAt: T('09:24'), completedAt: T('09:26') };
  put('proof/rounds', '3-1.json', { v: 1, kind: 'round', argv: ['round'], top: repo, startedAt: T('09:22'), endedAt: T('09:30'), exit: 0, lines: ['CHECK_COMPLETED ' + JSON.stringify(receipt)] });
  // Another repository's run at the same time is not this task's.
  put('pre-review-runs', '4-1.json', { v: 1, top: path.join(root, 'work', 'otherrepo'), startedAt: T('09:31'), endedAt: T('09:34'), ok: true });
  return { state, timer, repo };
}
const report = (state, dir) => spawnSync(process.execPath, [script, 'report', dir], { encoding: 'utf8', env: { ...process.env, SANAD_STATE_DIR: state }, windowsHide: true });
const stages = (out) => {
  const line = /^by stage \(min\): (.*)$/m.exec(out);
  assert.ok(line, 'the by-stage line\n' + out);
  return Object.fromEntries(line[1].split(' · ').map((p) => { const m = /^(.*) (\d+(?:\.\d+)?)$/.exec(p); return m ? [m[1], Number(m[2])] : [p, NaN]; }));
};

test('[C9] the code stretch gives checks, proof, tests and the round job their own minutes; the rest stays code', async () => {
  const { state, timer } = world('split');
  const r = report(state, timer);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = stages(r.stdout);
  assert.equal(s['checks before review'], 4.0, r.stdout);
  assert.equal(s.proof, 5.0, r.stdout);
  assert.equal(s.tests, 2.0, r.stdout);
  assert.equal(s['round job'], 6.0, r.stdout);
  assert.equal(s.code, 13, r.stdout);
  assert.equal(s['read and plan'], 5.0, r.stdout);
  // The total and the work minutes stay the same: only the code minutes are split.
  assert.match(r.stdout, /^\s*35 min {2}total \(work 35, waiting 0\.0\)$/m, r.stdout);
  assert.match(r.stdout, /^workflow minutes 17 \(work 35 minus read and plan 5\.0 and code 13\)$/m, r.stdout);
  // The budget reads workMinutes: the same 35 minutes.
  process.env.SANAD_STATE_DIR = state;
  const { workMinutes } = await import('../scripts/sanad-timer.mjs');
  assert.equal(workMinutes(timer), 35);
});

test('[C9] a notes folder is read through its timer pointer: its task repo and its receipts count', () => {
  const { state } = world('notes');
  // The timer is named after another folder (test 11: the session's folder), the task ran in "taskrepo".
  const timer = path.join(state, 'timers', '2026-12-08T0900-sessionfolder');
  fs.mkdirSync(timer, { recursive: true });
  fs.writeFileSync(path.join(timer, 'timer.tsv'), `${T('09:00')}\tstep\tcode\n${T('09:30')}\tstep\tend\n`);
  const taskRepo = path.join(root, 'work', 'taskrepo');
  fs.mkdirSync(path.join(state, 'pre-review-runs'), { recursive: true });
  fs.writeFileSync(path.join(state, 'pre-review-runs', '9-1.json'), JSON.stringify({ v: 1, top: taskRepo, startedAt: T('09:01'), endedAt: T('09:04'), ok: true }));
  const notes = path.join(root, 'notes');
  fs.mkdirSync(path.join(notes, 'evidence', 'check-a'), { recursive: true });
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer);
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo: taskRepo }));
  fs.writeFileSync(path.join(notes, 'evidence', 'check-a', 'metadata.json'), JSON.stringify({ startedAt: T('09:10'), completedAt: T('09:12') }));
  const alone = report(state, timer).stdout;
  assert.doesNotMatch(alone, /checks before review|tests/, 'the timer alone does not know the task repository\n' + alone);
  const r = report(state, notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = stages(r.stdout);
  assert.equal(s['checks before review'], 3.0, r.stdout);
  assert.equal(s.tests, 2.0, r.stdout);
  assert.equal(s.code, 25, r.stdout);
});
