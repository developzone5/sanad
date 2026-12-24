// 2026-12-22 (second read of 1.6.5): the database expert's report of a Medium task with a changed query. (1) A file with the
// printed hashes and an empty "DB SWEEP:" let the code start: each field the launch line asks for needs an answer. (2) The
// old report counted after the planned query changed: the report now names the plan it read. (3) Code that was committed
// before the report started the first review, and its pin ended the wait. (4) A damaged size record dropped the seat.
// The reports are made from the launch line `sanad.mjs next` prints, as the expert makes them. Temp folders only.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { databaseSeat } from '../scripts/database-seat.mjs';
import * as steps from '../scripts/steps.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-seat-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const DESIGN = 'listOrders filters by status, newest first.\nIt keeps the page size.\nNo new file.\nNOT: filter in the page — it reads every order\n';
const ANSWERS = { POSITION: 'the filter needs an index', RECOMMENDATIONS: 'add it in the same migration', RISK: 'a slow list', TRAPS: 'none', DISSENT: 'none', CONFIDENCE: 'high', 'DB SWEEP': 'index on (status, id) → finding, src/orders.mjs:2' };
/** The whole answer to a launch line: its exact first line, then each field. */
const answer = (launch, fields = ANSWERS, line = (k, v) => `${k}: ${v}`) => [`PLAN LINES: ${/PLAN LINES: (.*?) — then/.exec(launch)[1]}`, ...Object.entries(fields).map(([k, v]) => line(k, v)), ''].join('\n');
let cases = 0;

/** A notes folder with its ticket line and design, read by databaseSeat itself. */
function seat() {
  const notes = path.join(root, 'notes' + ++cases);
  fs.mkdirSync(notes);
  const write = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  write('lines.md', 'T1. The orders page shows the open orders only.\n');
  write('design.md', DESIGN);
  const rec = { saved: 'medium', risk: ['query'], dbSeat: true, files: ['src/orders.mjs'], names: ['listOrders'] };
  const ask = (over = {}, more = {}) => databaseSeat({ notes, repo: root, lane: 'medium', sizeRec: { ...rec, ...over }, begun: false, quick: false, ...more });
  const report = (...a) => write('database-seat.md', answer(ask().launch, ...a));
  return { notes, write, ask, report, launch: ask().launch };
}

test('a report counts only when every field its launch line asks for has an answer', () => {
  const s = seat();
  for (const field of Object.keys(ANSWERS)) {
    s.write('database-seat.md', answer(s.launch, { ...ANSWERS, [field]: '' }));
    assert.equal(s.ask().ok, false, `${field} is empty`);
    assert.match(s.ask().why, new RegExp(`has no answer for ${field}:`));
    const { [field]: gone, ...rest } = ANSWERS;
    s.write('database-seat.md', answer(s.launch, rest));
    assert.equal(s.ask().ok, false, `${field} is left out`);
  }
  s.write('database-seat.md', `${answer(s.launch, {})}DB SWEEP:\n`);
  assert.equal(s.ask().ok, false, 'the printed line and an empty DB SWEEP');
  s.write('database-seat.md', s.launch);
  assert.equal(s.ask().ok, false, 'the launch line itself is no answer');
  // An expert's own markdown: a bold label, a heading with its answer under it, a list item.
  for (const line of [(k, v) => `${k}: ${v}`, (k, v) => `**${k}:** ${v}`, (k, v) => `**${k}**: ${v}`, (k, v) => `## ${k}\n\n${v}`, (k, v) => `- ${k}:\n  - ${v}`]) {
    s.write('database-seat.md', answer(s.launch, ANSWERS, line));
    assert.equal(s.ask().why, '', line('K', 'v'));
  }
});

test('a changed plan asks for a new read: the design, the planned files, the names or the split PR', () => {
  const s = seat();
  s.report();
  assert.equal(s.ask().ok, true);
  assert.equal(s.ask({ files: ['src/orders.mjs', 'src/export.mjs'] }).ok, false, 'another planned file');
  assert.equal(s.ask({ names: ['listInvoices'] }).ok, false, 'another planned function');
  assert.equal(s.ask({ pr: 2 }).ok, false, 'the second PR of a split task');
  assert.equal(s.ask({ pr: 1 }).ok, true, 'a plan made before the split is the first PR\'s');
  s.write('design.md', DESIGN.replace('filters by status', 'joins the customers and filters by city'));
  assert.equal(s.ask().ok, false, 'another query');
  assert.match(s.ask().why, /it read another plan/);
  s.report();
  assert.equal(s.ask().ok, true, 'read again');
});

test('a fix of the report\'s own findings, under its heading in design.md, asks no new read; Windows line ends change nothing', () => {
  const s = seat();
  s.report();
  s.write('design.md', DESIGN.replace(/\n/g, '\r\n') + '\r\n## After the database report\r\nThe index is (status, id), in the same migration.\r\n');
  assert.equal(s.ask().why, '');
  s.write('design.md', '## After the database report\nAll of it.\n');
  assert.deepEqual([s.ask().ok, s.ask().launch], [false, ''], 'a design with nothing above that heading is none');
});

const CTX = { gate: '/g', repo: '/r', notes: '/n', base: 'main', engine: 'claude', size: 'medium', lane: 'medium', sides: [{ name: 'app', cwd: '/r', test: 'node --test a.test.mjs', fixFiles: ['a.mjs'] }] };
/** Medium query code in one clean commit, its own read recorded and its focused tests passed; the first review is not pinned. */
const committed = (dbSeat) => ({
  lane: 'medium', size: 'medium', testsOnly: false, round: 0, base: 'main', installs: [], riskSignals: ['query'], dbSeat,
  switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' }, has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 }, siblingAdds: [],
  git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false }, pins: [], lastPin: null, pinAtHead: false, reviewReported: false,
  proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] }, checks: { beforeProof: true },
  suite: { done: true, receipt: null, ci: "the PR's own checks", mark: '', focused: { id: 'r1' }, focusedEach: [true], focusedRun: 'node /g/evidence.mjs --spec /n/s.json', focusedRuns: ['node /g/evidence.mjs --spec /n/s.json'], sync: '' },
  notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2', restsOn: { ok: true }, promises: { ok: true },
});

test('committed code with passing tests starts no review, early or in the round, before the database report', () => {
  const wait = committed({ ok: false, why: 'no report is saved yet', launch: 'LAUNCH: Agent x', first: '' });
  assert.deepEqual(steps.due(wait).map((s) => s.id), ['database-seat']);
  assert.equal(steps.earlyStart(wait), false);
  const held = steps.roundPlan(CTX, wait);
  assert.deepEqual([held.lines.some((l) => l.step === 'review'), held.pause], [false, '']);
  assert.match(held.waits.join('\n'), /the first review comes after the database report \(no report is saved yet\)/);
  // With the report, and on a task that has no seat, the review starts as before.
  for (const dbSeat of [{ ok: true, why: '', launch: '', first: '' }, null]) {
    const go = committed(dbSeat);
    assert.equal(steps.earlyStart(go), true);
    assert.ok(steps.due(go).some((s) => s.id === 'review'));
    const plan = steps.roundPlan(CTX, go);
    assert.deepEqual(plan.lines.map((l) => l.step).filter((x) => x === 'review'), ['review']);
    assert.match(plan.lines.at(-1).text, /review-brief\.mjs .*--pin --early/);
  }
});

test('next: the seat of a real task holds the code for an empty report and a changed query, and a damaged size record does not end it', () => {
  const dir = path.join(root, 'task'), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(notes);
  const env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_PROJECTS_DIR: path.join(dir, 'projects'), CLAUDE_CODE_SESSION_ID: '', CODEX_HOME: path.join(dir, 'codex') };
  const run = (program, args) => { const r = spawnSync(program, args, { env, cwd: dir, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  const git = (...a) => run('git', ['-C', repo, ...a]);
  const sanad = (cmd, ...a) => run(process.execPath, [path.join(scripts, 'sanad.mjs'), cmd, '--repo', repo, '--notes', notes, ...a]);
  const write = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  const next = () => { const out = sanad('next'); return { out, ids: [...out.matchAll(/^STEP (\S+) /gm)].map((m) => m[1]) }; };
  run('git', ['init', '-q', '-b', 'main', repo]);
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.engine', 'claude'); git('config', 'sanad.suiteInCi', 'yes');
  fs.writeFileSync(path.join(repo, 'src', 'orders.mjs'), 'export async function listOrders(prisma) {\n  return prisma.order.findMany({ take: 20 });\n}\n');
  git('add', 'src'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  sanad('start', '--base', 'main', '--engine', 'claude', '--side', 'app', '--fix-files', 'src/orders.mjs', '--', 'node', '--test', 'src/orders.test.mjs');
  write('lines.md', '# Lines\n\nT1. The orders page shows the open orders only.\n');
  write('check.md', '- [T1] only open orders are listed\n');
  write('places.md', 'P1 · src/orders.mjs · lines 1 → C1\n');
  write('siblings.md', 'S1 · src/orders.mjs:1 the same rule → none: not the same rule\n');
  write('design.md', DESIGN);
  write('rests-on.md', '# What this change rests on\n- [rests on it] the orders are read in one place, listOrders | checked: src/orders.mjs line 1, the only reader\n');
  write('promises.md', '# What this change promises\n- a closed order is not listed | test: src/orders.test.mjs, open orders\n');
  sanad('size', '--files', 'src/orders.mjs', '--names', 'listOrders');
  const asked = next();
  assert.deepEqual(asked.ids, ['database-seat']);
  write('database-seat.md', answer(asked.out, {}) + 'DB SWEEP:\n');
  assert.deepEqual(next().ids, ['database-seat'], 'an empty report');
  write('database-seat.md', answer(asked.out));
  assert.deepEqual(next().ids, ['tests-fix'], 'the whole report');
  write('design.md', DESIGN.replace('by status', 'by city'));
  assert.deepEqual(next().ids, ['database-seat'], 'another query');
  write('design.md', DESIGN);
  assert.deepEqual(next().ids, ['tests-fix']);
  write('size.json', '{"saved": "med');
  const damaged = next();
  assert.deepEqual(damaged.ids, ['size', 'database-seat']);
  assert.match(damaged.out, /the saved size record cannot be read, so it is not known whether the plan changes a database query/);
  sanad('size', '--files', 'src/orders.mjs', '--names', 'listOrders');
  assert.deepEqual(next().ids, ['tests-fix'], 'sized again: the same plan, so its report still counts');
});
