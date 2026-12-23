// 2026-12-15 (owner, 1.5.0 item 41): "The owner cannot tell waiting from stuck. Rule: whenever the session waits on a
// background job for more than one minute, one status line says what it waits for, since when, and how long that job
// took last time. It updates in place, not as new lines. A job that passes twice its last time is named as "slow" with
// the one command to look at it. Nothing is stopped by this rule." Tests he asked for: "one walk per item that shows the
// rule in the printed steps; ... page tests for 41".
// The walk: the printed steps of a task (the round started in the background, the full suite) name the wait command and
// the in-place line; the builder runs the printed commands on a fake background job, twice: the first run has no earlier
// run, its time is kept; the second shows it, and past twice that time says SLOW with the one command to look at it,
// while a real process beside it keeps running. No test waits on a clock: the minute is an injected clock.
// Temp folders only: a state folder, a home and an empty git config of this test's own; no real session folder is read.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { due, render } from '../scripts/steps.mjs';
import { waitJob } from '../scripts/wait-job.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const pages = path.join(here, '..', '..', 'sanad');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-wait-status-'))));
for (const d of ['home', 'state', 'tasks']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
const children = [];
test.after(() => {
  for (const c of children) { try { c.kill(); } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true });
});
// This process (the waits run here, on an injected clock) and every spawned tool get the test's own folders.
for (const k of Object.keys(process.env)) if (/^SANAD_/.test(k)) delete process.env[k];
Object.assign(process.env, { SANAD_STATE_DIR: `${root}/state`, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1' });
const env = { ...process.env, HOME: `${root}/home`, USERPROFILE: `${root}/home` };

const repo = `${root}/shop`;
fs.mkdirSync(repo, { recursive: true });
execFileSync('git', ['init', '-q'], { cwd: repo, env, windowsHide: true });

// The words of one printed command line: plain words, '…' (with '\'' for a quote) and "…".
function words(line) {
  const out = [];
  let cur = null, i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    cur ??= '';
    if (ch === "'") { const end = line.indexOf("'", i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '"') { const end = line.indexOf('"', i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '\\' && line[i + 1] === "'") { cur += "'"; i += 2; } else { cur += ch; i++; }
  }
  if (cur !== null) out.push(cur);
  return out;
}
// Runs a printed `node <script> …` line as printed, with the job's output file put in for "<its output file>".
function runPrinted(line, file) {
  const w = words(line).map((x) => (x === '<its output file>' ? file : x));
  assert.equal(w[0], 'node', line);
  const r = spawnSync(process.execPath, w.slice(1), { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

function facts(over = {}) {
  const base = {
    lane: 'medium', size: 'medium', testsOnly: false, last: false, round: 0, stop: 3, base: 'origin/staging',
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, reviewEarly: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { code: undefined, all: undefined, beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { repo, notes: `${root}/notes`, base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', sides: [{ name: 'server', cwd: repo, test: 'npm test' }] };
const printed = (f, c = ctx) => render(due(f), c, f).join('\n');

// A clock the waits read; each 2-second look moves it on, so a "minute" passes at once.
function clockAt(start) {
  const c = { t: start };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.t += ms; };
  return c;
}
const statusOf = async (file) => {
  const ws = await import('../scripts/wait-status.mjs');
  return JSON.parse(fs.readFileSync(ws.statusFile(file), 'utf8'));
};
const jobWaitFiles = () => (fs.existsSync(`${root}/state/job-wait`) ? fs.readdirSync(`${root}/state/job-wait`).filter((n) => n.endsWith('.json')) : []);
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);

test('[item 41] the printed steps name the wait command and its one status line, updated in place, that stops nothing', () => {
  const round = printed(facts({ checks: { beforeProof: false } })).split(/\r?\n/).find((l) => l.startsWith('ROUND: '));
  assert.ok(round, 'a ROUND line is printed');
  assert.match(round, /note its start once: node \S*wait-job\.mjs "<its output file>" --job round --repo \S+ --started;/);
  assert.match(round, /each time you wait, run node \S*wait-job\.mjs "<its output file>" --job round --repo \S+ \(Bash timeout 600000/);
  assert.match(round, /Past one minute of waiting each call prints one WAITING line \(what it waits for, since when, how long it took last time\)/);
  assert.match(round, /a SLOW line with the one command to look at it once it has run twice its last time/);
  assert.match(round, /update it in place each minute, never as a new line\. Nothing is stopped by it/);
  // The full suite starts in the background too: its step names the same wait, for the job named suite.
  const pin = { round: 1, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  // 2026-12-22 (third read of 1.6.5): every round before that re-check is in too (roundsIn), which a passed re-check no longer
  // skips. While one still reads, no suite is printed, so no wait for it either.
  const ended = { pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, proof: { done: true }, checks: { beforeProof: true, full: false } };
  assert.doesNotMatch(printed(facts({ ...ended, roundsIn: false })), /the full suite, once, through the evidence helper|--job suite/);
  const last = printed(facts({ ...ended, roundsIn: true }));
  assert.match(last, /the full suite, once, through the evidence helper/);
  assert.match(last, /^ {2}waiting on it: each time you wait, run node \S*wait-job\.mjs "<its output file>" --job suite --repo \S+ \(Bash timeout 600000;[^\n]*update it in place each minute, never as a new line\. Nothing is stopped by it$/m);
  // Codex runs the round once in the foreground: it is no background job, so no wait line.
  const codex = printed(facts({ checks: { beforeProof: false } }), { ...ctx, engine: 'codex' });
  assert.doesNotMatch(codex.split(/\r?\n/).find((l) => l.startsWith('ROUND: ')), /wait-job\.mjs/);
});

test('[item 41] walk: two runs of the round; the line shows past one minute, keeps its place, gives the last time, then SLOW; nothing is stopped', async () => {
  const round = printed(facts({ checks: { beforeProof: false } })).split(/\r?\n/).find((l) => l.startsWith('ROUND: '));
  const markAt = /note its start once: (node .*? --started);/.exec(round || '');
  const waitAt = /each time you wait, run (node .*?) \(Bash timeout/.exec(round || '');
  assert.ok(markAt && waitAt, `the ROUND line names the wait command and the start mark: ${round}`);
  const [mark, wait] = [markAt[1], waitAt[1]];

  // Run 1: the builder starts the round in the background and notes its start at once.
  const out1 = `${root}/tasks/bfirst1.output`;
  fs.writeFileSync(out1, 'ROUND: started\n');
  const m1 = runPrinted(mark, out1);
  assert.equal(m1.code, 3, m1.out);
  assert.equal(m1.out.trim(), 'JOB STILL RUNS: bfirst1 after 0 s — run this command again', 'noting the start looks once and prints no line');
  const s1 = Date.parse((await statusOf(out1)).startedAt);
  assert.ok(Number.isFinite(s1), 'the start is saved in the job\'s status file');

  // Under a minute of waiting: no line (a call that looks for 30 s).
  const c1 = clockAt(s1 + 5000);
  const early = await waitJob(out1, 30, { status: true, job: 'round', repo, now: c1.now, sleep: c1.sleep });
  assert.deepEqual(early.lines, ['JOB STILL RUNS: bfirst1 after 30 s — run this command again']);
  // The session goes on waiting: at one minute of waiting the call ends with the line, first.
  c1.t += 3000;
  const a = await waitJob(out1, 540, { status: true, job: 'round', repo, now: c1.now, sleep: c1.sleep });
  assert.equal(a.code, 3);
  assert.equal(a.lines[0], `WAITING: round (job bfirst1) since ${hhmm(s1)} UTC, 1 min so far; no earlier run of this job`);
  assert.equal(a.lines.at(-1), 'JOB STILL RUNS: bfirst1 after 60 s — run this command again', 'one call waits at most a minute, so the line is new each minute');
  assert.equal(a.lines.length, 2);
  c1.t += 3000;
  const b = await waitJob(out1, 540, { status: true, job: 'round', repo, now: c1.now, sleep: c1.sleep });
  assert.equal(b.lines[0], `WAITING: round (job bfirst1) since ${hhmm(s1)} UTC, 2 min so far; no earlier run of this job`);
  // In place: one status file for the job, holding the newest line only.
  assert.equal(jobWaitFiles().length, 1, jobWaitFiles().join(','));
  const st = await statusOf(out1);
  assert.deepEqual([st.line, st.slow], [b.lines[0], '']);

  // The round ends after 3 minutes (the host's last write of its output); the builder's printed wait reads its end.
  fs.appendFileSync(out1, 'done\n\n[exited with code 0]\n');
  fs.utimesSync(out1, new Date(s1 + 180000), new Date(s1 + 180000));
  const end1 = runPrinted(wait, out1);
  assert.equal(end1.code, 0, end1.out);
  assert.match(end1.out, /^JOB ENDED: bfirst1 exit 0 — /);
  const timesDir = `${root}/state/job-times`;
  const kept = fs.readdirSync(timesDir).map((n) => JSON.parse(fs.readFileSync(`${timesDir}/${n}`, 'utf8')));
  assert.equal(kept.length, 1, 'one file for the repository');
  assert.equal(kept[0].jobs.round.ms, 180000, 'the round took 3 minutes, from its noted start to its end');

  // Run 2, with a real process running beside it: the line names the last time; past twice it, SLOW.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  children.push(child);
  const out2 = `${root}/tasks/bsecond2.output`;
  fs.writeFileSync(out2, `ROUND: started\nchild ${child.pid}\n`);
  assert.equal(runPrinted(mark, out2).code, 3);
  const s2 = Date.parse((await statusOf(out2)).startedAt);
  const c2 = clockAt(s2 + 5000);
  const seen = [];
  for (let i = 0; i < 6; i++) {
    const r = await waitJob(out2, 540, { status: true, job: 'round', repo, now: c2.now, sleep: c2.sleep });
    assert.equal(r.code, 3, 'the job still runs: the wait never ends it');
    seen.push(r.lines);
    c2.t += 3000;
  }
  assert.equal(seen[0][0], `WAITING: round (job bsecond2) since ${hhmm(s2)} UTC, 1 min so far; last time it took 3 min`);
  assert.equal(seen[0].length, 2, 'no SLOW before twice the last time');
  assert.ok(seen.slice(0, 5).every((l) => !l.some((x) => x.startsWith('SLOW:'))), 'no SLOW under 6 minutes');
  const lastLines = seen[5];
  assert.equal(lastLines[0], `WAITING: round (job bsecond2) since ${hhmm(s2)} UTC, 6 min so far; last time it took 3 min`);
  const shown = /^[\w@%+=:,./-]+$/.test(out2) ? out2 : `'${out2}'`;
  assert.equal(lastLines[1], `SLOW: round (job bsecond2) has run 6 min, twice its last 3 min — look at it with: tail -n 40 ${shown}`);
  assert.match(lastLines[2], /^JOB STILL RUNS: bsecond2 /);
  const st2 = await statusOf(out2);
  assert.deepEqual([st2.line, st2.slow], [lastLines[0], lastLines[1]], 'the status file holds the newest line, replaced');
  assert.equal(jobWaitFiles().length, 2, 'one status file per job, never one per minute');
  // Nothing is stopped: the process beside it still runs, and the job's output is as it was.
  assert.doesNotThrow(() => process.kill(child.pid, 0), 'the process beside the job still runs');
  assert.equal(child.exitCode, null);
  assert.equal(fs.readFileSync(out2, 'utf8'), `ROUND: started\nchild ${child.pid}\n`);
});

test('[item 41] the full suite: since comes from its own record, its time is kept from that record, and a failed run is not kept', async () => {
  // 2026-12-16 (Codex review PR 113, family 13): the suite's record is the task's own <notes>/suite-wait.json, read through
  // the task (--repo) for the job named suite (--job suite, as the suite step prints it); no printed `SUITE WAIT:` line.
  const { writeTask, setTaskDir } = await import('../scripts/notes-dir.mjs');
  const notes = `${root}/notes-suite`;
  fs.mkdirSync(notes, { recursive: true });
  writeTask(notes, { repo, sides: [], suite: 'npm test' });
  setTaskDir(repo, notes);
  // Round 3: the record is in Sanad's state folder (wait-job.mjs waitFileOf), never in the notes folder.
  const { waitFileOf } = await import('../scripts/wait-job.mjs');
  const record = waitFileOf(notes);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const t0 = Date.parse('2026-12-15T10:00:00.000Z');
  const iso = (ms) => new Date(t0 + ms).toISOString();
  const out = `${root}/tasks/bsuite1.output`;
  fs.writeFileSync(out, 'RUN STEP 3 (suite): started\n');
  // Round 4 (r4 f8): the record names its job by the job's output file (`out`); only then is its time saved.
  const idOf = (f) => { const s = fs.statSync(f, { bigint: true }); return `${s.dev}:${s.ino}`; };
  fs.writeFileSync(record, JSON.stringify({ kind: 'sanad-suite-wait', out: idOf(out), spec: 'x', startedAt: iso(0), heldAt: iso(1000), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] }));
  // The session first waits 4 minutes in: "since" is the suite's own start, not the first look.
  const c = clockAt(t0 + 240000);
  const r = await waitJob(out, 540, { status: true, job: 'suite', repo, now: c.now, sleep: c.sleep });
  assert.equal(r.lines[0], 'WAITING: suite (job bsuite1) since 10:00 UTC, 5 min so far; no earlier run of this job');
  // It ends at 7 minutes by its record; that is its kept time.
  fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, 'utf8')), doneAt: iso(420000), ok: true, exit: 0 }));
  fs.appendFileSync(out, '\n[exited with code 0]\n');
  assert.equal((await waitJob(out, 540, { status: true, job: 'suite', repo, now: c.now, sleep: c.sleep })).code, 0);
  const ws = await import('../scripts/wait-status.mjs');
  const key = await ws.repoKeyOf(repo);
  assert.equal(ws.lastRun(key, 'suite').ms, 420000);
  // A failed suite run is not kept: it may have stopped early (a new task of the same repository, its record failed).
  const out2 = `${root}/tasks/bsuite2.output`;
  const notes2 = `${root}/notes-suite2`;
  fs.mkdirSync(notes2, { recursive: true });
  const record2 = waitFileOf(notes2);
  writeTask(notes2, { repo, sides: [], suite: 'npm test' });
  setTaskDir(repo, notes2);
  fs.writeFileSync(out2, 'boom\n\n[exited with code 1]\n');
  fs.writeFileSync(record2, JSON.stringify({ kind: 'sanad-suite-wait', out: idOf(out2), spec: 'x', startedAt: iso(1000000), heldAt: iso(1000000), doneAt: iso(1010000), ok: false, exit: 1, waitedFrom: null, waits: [] }));
  assert.equal((await waitJob(out2, 540, { status: true, job: 'suite', repo, now: c.now, sleep: c.sleep })).code, 0);
  assert.equal(ws.lastRun(key, 'suite').ms, 420000, 'the last passing run stays the last time');
  // A job named nowhere has no last time to give, and a path with a space is quoted in the look command.
  assert.equal(ws.lookCommand('C:\\Users\\x y\\tasks\\b1.output'), "tail -n 40 'C:/Users/x y/tasks/b1.output'");
});

test('[item 41] page: the reporting contract and the loop page say the rule', () => {
  // The loop page keeps a pointer; the rule is in its rare cases (the loop page stays under its size).
  assert.match(fs.readFileSync(path.join(pages, 'reference/loop.md'), 'utf8'), /A wait over one minute shows a `WAITING:` line \(rare cases\)\./);
  for (const file of ['SKILL.md', 'reference/loop-rare-cases.md']) {
    const text = fs.readFileSync(path.join(pages, file), 'utf8').replace(/\s+/g, ' ');
    const rule = /\*\*Waiting or stuck\.\*\*([^\n]*?)Nothing is stopped by this rule\./.exec(text);
    assert.ok(rule, `${file} has the waiting rule`);
    const r = rule[1];
    assert.match(r, /Whenever the session waits on a background job for more than one minute, one status line says what it waits for, since when, and how long that job took last time/, file);
    assert.match(r, /`WAITING:`/, file);
    assert.match(r, /It updates in place each minute, not as new lines\./, file);
    assert.match(r, /A job that has run twice its last time is named as slow \(`SLOW:`\) with the one command to look at it\./, file);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(pages, 'reference/loop.md'), 'utf8'), /2026-12-15/, 'no dates on the loop page');
});
