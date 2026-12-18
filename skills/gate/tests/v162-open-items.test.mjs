import './safe-env.mjs';
// 2026-12-17 (owner, item 3 after 1.6.0): "The 'known, safe side' lists in the texts of PR #113 and #114: close every item
// that can be closed without adding a wait, a second run or a question to a normal task run." And D3: "state the
// Edit-tool-only rule in the build step's own text that `next` prints, so no shell edit is attempted. No new check, no
// wait added." Each test below fails on main's code. Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import * as timer from '../scripts/sanad-timer.mjs';
import { STEPS, waitStatusText } from '../scripts/steps.mjs';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';
import { openPlan, ran } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const MIN = 60000;
const B = 'b'.repeat(40);
let n = 0;
const notesDir = () => path.join(tempRoot('v162-open-items'), `notes-${++n}`);
const add = (file, ...a) => findings.main(['add', '--file', file, ...a]);

// 114-7: "Verdict: an unknown reviewer name in `--by` can only raise a severity, never lower it."
test('[114-7] a --by name that is no reviewer stage of the review is refused at add and leaves the verdict not sure', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none' });
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  const base = ['--where', 'src/a.js:3', '--text', 'A nit.', '--verified', 'code-only'];
  assert.throws(() => add(rec.file, ...base, '--severity', 'P2', '--by', 'claude:P2,ghost:none'), /REFUSED: --by names "ghost", which is no reviewer stage of this review/);
  assert.equal(findings.readFindings(rec.file).findings.length, 0, 'nothing recorded');
  // Every name a stage: recorded, as before.
  assert.match(add(rec.file, ...base, '--severity', 'P2', '--by', 'claude:P2'), /^RECORDED: F1 · severity P2/);
  // A record written by hand with a name no stage bears: the verdict is not sure.
  const data = JSON.parse(fs.readFileSync(rec.file, 'utf8'));
  data.findings[0].by.push({ by: 'ghost', severity: 'P2' });
  fs.writeFileSync(rec.file, JSON.stringify(data));
  const v = findings.verdictOf(findings.readFindings(rec.file));
  assert.equal(v.verdict, 'NOT COMPLETE');
  assert.match(v.unsure.join('; '), /F1 --by names "ghost", no reviewer stage of this review/);
});

// 114-9: "pr-findings: a flag named `--__proto__` given twice is not caught as a duplicate."
test('[114-9] a flag given twice is refused whatever its name, --__proto__ too', () => {
  const file = path.join(notesDir(), 'findings.json');
  for (const flag of ['--__proto__', '--severity']) {
    assert.throws(() => findings.main(['add', '--file', file, '--severity', 'P2', '--where', 'a.js:1', '--text', 'x', '--verified', 'code-only', '--by', 'claude:P2', flag, 'a', flag, 'b']),
      new RegExp(`REFUSED: ${flag} is given twice`), flag);
  }
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
});

// 114-10: "Timer: a session log that also holds another session's entries can count that session's reviewers in the
// task's time."
test('[114-10] the timer counts only this session\'s reviewers in a log that also holds another session\'s', () => {
  const file = path.join(notesDir(), 'session.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const T = (hm) => `2026-12-17T${hm}:00.000Z`;
  const launch = (sessionId, hm, id) => JSON.stringify({ type: 'assistant', sessionId, timestamp: T(hm), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { prompt: 'You are the independent reviewer of this change.' } }] } });
  const done = (sessionId, hm, id) => JSON.stringify({ type: 'user', sessionId, timestamp: T(hm), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'report' }] }, toolUseResult: { status: 'completed' } });
  fs.writeFileSync(file, [launch('mine', '10:00', 'a1'), done('mine', '10:05', 'a1'), launch('other', '10:01', 'o1'), done('other', '10:09', 'o1')].join('\n') + '\n');
  assert.deepEqual(timer.workerLaunches([file], 'mine').launches.map((l) => l.id), ['a1']);
  const lines = timer.workerLines([file], { lo: Date.parse(T('09:00')), hi: Date.parse(T('11:00')), session: 'mine' });
  assert.deepEqual(lines, ['TASK REPORT: stage workers — reviewers: 1 worker, alone, 5.0 min wall']);
  // No session id known: every entry is read, as before.
  assert.equal(timer.workerLaunches([file]).launches.length, 2);
});

// Item B (owner): "You reported the PR 1 end time as 16:59 Riyadh while the real Riyadh time was 19:59. Find where the
// three hours are lost, fix it with a test that is red on the old code first." Git Bash's `TZ=Asia/Riyadh date` printed
// UTC as local; Sanad now has a command that prints the local time with its zone and offset, and the report rules name it.
test('[item B] sanad-timer.mjs now prints the local time with its zone and UTC offset; the report rules name it', () => {
  assert.equal(typeof timer.nowLine, 'function');
  assert.equal(timer.nowLine(new Date('2026-12-17T16:59:00Z'), 'Asia/Riyadh'), '2026-12-17 19:59 Asia/Riyadh (UTC+03:00)');
  assert.equal(timer.nowLine(new Date('2026-12-17T16:59:00Z'), 'UTC'), '2026-12-17 16:59 UTC (UTC+00:00)');
  assert.equal(timer.nowLine(new Date('2026-12-17T16:59:00Z'), 'America/St_Johns'), '2026-12-17 13:29 America/St_Johns (UTC-03:30)');
  const script = fileURLToPath(new URL('../scripts/sanad-timer.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, 'now'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TZ: 'Asia/Riyadh' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.trim(), /^NOW: \d{4}-\d{2}-\d{2} \d{2}:\d{2} Asia\/Riyadh \(UTC\+03:00\)$/);
  const skills = path.resolve(path.dirname(script), '..', '..');
  for (const page of ['sanad/SKILL.md', 'ship/SKILL.md']) assert.match(fs.readFileSync(path.join(skills, page), 'utf8'), /sanad-timer\.mjs now`/, page);
});

// Item C (owner, a general rule of Sanad): "at the plan step, Sanad itself splits the work into parts by the files each
// part touches, starts every part that shares no file with a running part at once in its own work tree, and holds only the
// parts that overlap until the part they wait for has its commit. It tells the owner in one line what runs now and what
// waits, and asks nothing. No new setting."
test('[item C] parts that share no file start now, each in its own work tree; an overlapping part waits for its commit', async () => {
  const script = fileURLToPath(new URL('../scripts/run-parts.mjs', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [script, ...a], { encoding: 'utf8', windowsHide: true });
  const first = run('--parts', '1=src/a.js,src/b.js;2=src/c.js;3=src/B.js;4=src/d.js,src/c.js;5=docs/e.md');
  assert.equal(first.status, 0, first.stderr);
  const lines = first.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], '▸ parts: running now 1, 2, 5 · waiting 3 (for 1), 4 (for 2)');
  assert.deepEqual(lines.slice(1).map((l) => l.split(':')[0]), ['START PART 1', 'START PART 2', 'START PART 5']);
  assert.match(lines[1], /in its own work tree now: git worktree add /);
  // Part 1 has its commit: part 3 starts; part 4 still waits for part 2.
  assert.equal(run('--parts', '1=src/a.js,src/b.js;2=src/c.js;3=src/B.js;4=src/d.js,src/c.js;5=docs/e.md', '--done', '1').stdout.split(/\r?\n/)[0],
    '▸ parts: running now 2, 3, 5 · waiting 4 (for 2)');
  // No question and no setting: a part with no file, or a doubled part, is a usage error.
  assert.equal(run('--parts', '1=;2=a.js').status, 2);
  assert.equal(run('--parts', '1=a.js;1=b.js').status, 2);
  // The plan step names the tool, with the rule the session follows.
  const size = STEPS.find((s) => s.id === 'size').lines({ gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', ticket: '', sides: [] },
    { lane: 'medium', size: 'medium', switches: {}, has: {}, plan: null, splitTask: null, siblingAdds: [] }).map((l) => l.text).join('\n');
  assert.match(size, /run-parts\.mjs --parts "1=<files of part 1>;2=<files of part 2>"/);
  assert.match(size, /ask nothing; start each part of "running now" at once, each in its own git work tree/);
});

test('[codex r1-16, r1-17] one file named two ways is one file; a part already started is not started again', () => {
  const script = fileURLToPath(new URL('../scripts/run-parts.mjs', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [script, ...a], { encoding: 'utf8', windowsHide: true });
  assert.equal(run('--parts', '1=src/a.js;2=src/./a.js;3=src/x/../a.js').stdout.split(/\r?\n/)[0], '▸ parts: running now 1 · waiting 2 (for 1), 3 (for 1)');
  // Parts 1 and 2 started together; after part 1's commit, only part 3 (which waited for it) starts now.
  const after = run('--parts', '1=a.js;2=b.js;3=a.js', '--done', '1').stdout.trim().split(/\r?\n/);
  assert.equal(after[0], '▸ parts: running now 2, 3 · waiting none');
  assert.deepEqual(after.slice(1).map((l) => l.split(':')[0]), ['START PART 3']);
});

// 2026-12-17 (owner, a general rule of Sanad): "Sanad never waits in the foreground for a CI run, a remote check or a
// review while another part of the task is ready to move; the wait goes to the background and the next ready part starts at
// once." Every printed step that starts such a wait says it, and so do the pages the session reads.
test('[owner rule] each place that tells the session how to wait says: never in the foreground while another part is ready', () => {
  const rule = /never wait in the foreground for a CI run, a remote check or a review while another part of the task is ready to move: the wait goes to the background and the next ready part starts at once/i;
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', ticket: '', sides: [] };
  const text = (id, f) => STEPS.find((s) => s.id === id).lines(c, f).map((l) => l.text).join('\n');
  // The plan step (more than one part), the round and the suite (the wait command), and the CI wait after the push.
  assert.match(text('size', { lane: 'medium', size: 'medium', switches: {}, has: {}, plan: null, splitTask: null, siblingAdds: [] }), rule);
  for (const job of ['round', 'suite']) assert.match(waitStatusText(c, job, job === 'round'), rule, job);
  assert.match(text('after-push', { pushed: true }), rule);
  for (const page of ['sanad/SKILL.md', 'sanad/reference/remote-host.md', 'ship/SKILL.md']) {
    assert.match(fs.readFileSync(fileURLToPath(new URL(`../../${page}`, import.meta.url)), 'utf8'), rule, page);
  }
});

// D3: the build step and each fix round print the Edit-tool-only rule.
test('[D3] the build step and the fix round say: a tracked file changes only with the Edit tool, never a shell command', () => {
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', ticket: '', size: 'small', sides: [{ name: 'app', cwd: '', test: 'node --test a.test.mjs', fixFiles: ['a.mjs'] }] };
  const rule = /change a tracked file only with the Edit tool \(a new file: the Write tool\), never with a shell command \(sed, node -e, a > or >> redirect, a heredoc, tee\)/;
  const build = STEPS.find((s) => s.id === 'tests-fix').lines(c, { lane: 'small', size: 'small', switches: {} }).map((l) => l.text).join('\n');
  assert.match(build, rule);
  const f = {
    lane: 'small', size: 'small', quick: null, switches: {}, has: { breaks: false }, riskSignals: [], testsOnly: false,
    pins: [{ kind: 'full', round: 1, commit: 'p1' }], lastPin: { kind: 'full', round: 1, commit: 'p1' }, pinAtHead: false,
    reviewSeats: { need: 1, have: 1 }, git: { head: 'h2', clean: true, ahead: 2 }, selfRead: 'h2', checks: { beforeProof: true },
    proof: { done: false }, proofLogs: [], suite: {}, notes: { known: true, all: [], open: [], recheckWait: [] },
  };
  assert.match(STEPS.find((s) => s.id === 'fix-round').lines(c, f).map((l) => l.text).join('\n'), rule);
});
