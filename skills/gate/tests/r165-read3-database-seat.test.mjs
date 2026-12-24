// 2026-12-22 (third read of 1.6.5): the database expert's report of a Medium task with a changed query. (1) An empty
// "DB SWEEP:" with "## Sources" under it let the code start: a field counts only by its own words, on its line or directly
// under it, and the database ruling must be there in words. (2) The report still counted after the list of places changed.
// (3) `review-brief.mjs --pin` typed by hand started the first review, and so ended the wait, with no report.
// The reports are made from the launch line, as the expert makes them. Temp folders only.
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
import { readPins } from '../scripts/notes-dir.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-seat-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const DESIGN = 'listOrders filters by status, newest first.\nIt keeps the page size.\nNo new file.\nNOT: filter in the page — it reads every order\n';
const ANSWERS = { POSITION: 'the filter needs an index', RECOMMENDATIONS: 'add it in the same migration', RISK: 'a slow list', TRAPS: 'none', DISSENT: 'none', CONFIDENCE: 'high', 'DB SWEEP': 'index on (status, id) → finding, src/orders.mjs:2' };
const first = (launch) => `PLAN LINES: ${/PLAN LINES: (.*?) — then/.exec(launch)[1]}`;
const answer = (launch, over = {}) => [first(launch), ...Object.entries({ ...ANSWERS, ...over }).map(([k, v]) => `${k}: ${v}`), ''].join('\n');
const P = (k, file, fn, more = '') => `P${k}${more} · Order · ${file} · ${fn} · lines ${k * 3} → C1\n`;
let cases = 0;

function seat() {
  const notes = path.join(root, 'notes' + ++cases);
  fs.mkdirSync(notes);
  const write = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  write('lines.md', 'T1. The orders page shows the open orders only.\n');
  write('design.md', DESIGN);
  write('places.md', P(1, 'src/orders.mjs', 'listOrders') + P(2, 'src/export.mjs', 'exportOrders'));
  const rec = { saved: 'medium', risk: ['query'], dbSeat: true, files: ['src/orders.mjs'], names: ['listOrders'] };
  const ask = (over = {}, more = {}) => databaseSeat({ notes, repo: root, lane: 'medium', sizeRec: { ...rec, ...over }, begun: false, quick: false, ...more });
  return { write, ask, launch: ask().launch };
}

test('a field counts only by its own words: a heading, a rule or an empty line under it ends it', () => {
  const s = seat();
  const held = (over, field, why) => {
    s.write('database-seat.md', answer(s.launch, over));
    assert.equal(s.ask().ok, false, why);
    assert.match(s.ask().why, new RegExp(`has no answer for ${field}:`), why);
  };
  for (const after of ['\n## Sources\n- src/orders.mjs → finding', '\n\n## Sources\nsrc/orders.mjs, cleared', '\n**Sources**\n- the finding of the design', '\nSources:\n- the finding of the design', '\nSOURCES: the finding of the design', '\nSources\n---\nthe finding of the design', '\n---\nthe finding of the design', '\n\nSources\n- the finding of the design']) held({ 'DB SWEEP': after }, 'DB SWEEP', after);
  held({ POSITION: '\n# Sources\nsrc/orders.mjs' }, 'POSITION', 'another field');
  // The database ruling must be there in words.
  for (const no of ['see the notes', 'src/orders.mjs', '? unchecked: every index', 'pending, none read yet']) held({ 'DB SWEEP': no }, 'DB SWEEP', no);
  for (const yes of ['none', 'None needed', 'clean', '✓ cleared: indexes', '\n- index: ✓ cleared\n- charset: → finding, src/orders.mjs:2', '\n- indexes:\n  - (status, id) → finding\n\n## Sources\nsrc/orders.mjs']) {
    s.write('database-seat.md', answer(s.launch, { 'DB SWEEP': yes }));
    assert.equal(s.ask().why, '', yes);
  }
  assert.match(s.launch, /DB SWEEP rules on each point in words: "✓ cleared", "→ finding" or "\? unchecked", or none/);
});

test('changed places ask for a new read; the search\'s own refresh and a closed place do not', () => {
  const s = seat();
  s.write('database-seat.md', answer(s.launch));
  assert.equal(s.ask().why, '');
  for (const [why, text] of [
    ['another function', P(1, 'src/orders.mjs', 'listOrders') + P(2, 'src/export.mjs', 'exportAll')],
    ['another file', P(1, 'src/orders.mjs', 'listOrders') + P(2, 'src/report.mjs', 'exportOrders')],
    ['one more', P(1, 'src/orders.mjs', 'listOrders') + P(2, 'src/export.mjs', 'exportOrders') + P(3, 'src/report.mjs', 'report')],
    ['one less', P(1, 'src/orders.mjs', 'listOrders')],
  ]) {
    s.write('places.md', text);
    assert.equal(s.ask().ok, false, why);
    assert.match(s.ask().why, /the places changed after the saved report: it read another plan/);
  }
  s.write('places.md', 'P1 (changed) · Order · src/orders.mjs · listOrders · lines 40, 52 → was: C1\r\nP2 · Order · src/export.mjs · exportOrders · lines 9 → none: it reads no closed order\r\n');
  assert.equal(s.ask().why, '', 'line numbers, marks and outcomes');
  // Once the code has begun, the places of the changed code join the end of the list: no new plan. A changed one still is.
  const grown = P(1, 'src/orders.mjs', 'listOrders', ' (gone)') + P(2, 'src/export.mjs', 'exportOrders') + P(3, 'src/orders.mjs', 'openOrders', ' (new)');
  // 2026-12-23 (last read of 1.6.5): only places the list marks as found by the changed code; one added by hand is a new plan.
  s.write('places.md', grown);
  assert.equal(s.ask({}, { begun: true }).ok, false);
  const marked = 'Found by the changed code: 3\n\n' + grown;
  s.write('places.md', marked);
  assert.equal(s.ask({}, { begun: true }).why, '');
  s.write('places.md', marked.replace('exportOrders', 'exportAll'));
  assert.equal(s.ask({}, { begun: true }).ok, false);
});

test('a size record whose risk is no list does not say whether a query changes, so the task waits for the size step', () => {
  const s = seat();
  assert.equal((s.ask({ risk: 'query' }) || {}).damaged, true);
});

test('--pin typed by hand starts no first review of a changed query before the database report, early or not', () => {
  const dir = path.join(root, 'task'), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(notes);
  const env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_PROJECTS_DIR: path.join(dir, 'projects'), CLAUDE_CODE_SESSION_ID: '', CODEX_HOME: path.join(dir, 'codex') };
  const run = (program, args) => { const r = spawnSync(program, args, { env, cwd: dir, encoding: 'utf8', windowsHide: true }); return { status: r.status, out: r.stdout + r.stderr }; };
  const ok = (r) => { assert.equal(r.status, 0, r.out); return r.out; };
  const git = (...a) => ok(run('git', ['-C', repo, ...a]));
  const tool = (name, ...a) => run(process.execPath, [path.join(scripts, name), ...a]);
  const write = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  const code = (where) => fs.writeFileSync(path.join(repo, 'src', 'orders.mjs'), `export async function listOrders(prisma) {\n  return prisma.order.findMany({ ${where}take: 20 });\n}\n`);
  ok(run('git', ['init', '-q', '-b', 'main', repo]));
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.engine', 'claude'); git('config', 'sanad.suiteInCi', 'yes');
  code(''); git('add', 'src'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  ok(tool('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--base', 'main', '--engine', 'claude', '--side', 'app', '--fix-files', 'src/orders.mjs', '--', 'node', '--test', 'src/orders.test.mjs'));
  write('ticket.md', 'The orders page shows the open orders only.\n');
  write('lines.md', '# Lines\n\nT1. The orders page shows the open orders only.\n');
  write('check.md', '- [T1] only open orders are listed\n');
  write('design.md', DESIGN);
  write('none.md', '');
  ok(tool('places.mjs', '--repo', repo, '--names', 'listOrders', '--out', path.join(notes, 'places.md')));
  write('places.md', fs.readFileSync(path.join(notes, 'places.md'), 'utf8').replace(/→ $/gm, '→ C1'));
  ok(tool('sanad.mjs', 'size', '--repo', repo, '--notes', notes, '--files', 'src/orders.mjs', '--names', 'listOrders'));
  code('where: { status: "open" }, '); git('add', 'src'); git('commit', '-q', '-m', 'fix');
  const pin = (...more) => tool('review-brief.mjs', '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), '--engine', 'claude', '--no-frozen', '--pin', ...more);
  for (const more of [[], ['--early'], ['--size', 'big']]) {
    const r = pin(...more);
    assert.equal(r.status, 2, more.join(' ') + r.out);
    assert.match(r.out, /--pin: no round was started: the first review comes after the database report \(no report is saved yet\)/);
    assert.deepEqual(readPins(notes), [], 'no round is saved');
  }
  assert.equal(fs.readFileSync(path.join(notes, 'size.txt'), 'utf8').trim(), 'medium', 'a refused run saves no size');
  const asked = pin('--early').out;
  assert.match(asked, /^LAUNCH: Agent sanad:braintrust-expert.* Seat: Database optimizer, before code\./m);
  write('database-seat.md', answer(asked));
  const done = pin('--early');
  assert.equal(done.status, 0, done.out);
  assert.deepEqual(readPins(notes).map((p) => [p.kind, p.early]), [['full', true]]);
});
