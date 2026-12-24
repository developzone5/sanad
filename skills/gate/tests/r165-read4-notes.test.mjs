// 2026-12-23 (last read of 1.6.5): what still passed by mistake in the notes, the rounds and the database report.
//  1. any typed sentence that named a push or a PR was saved as a push order ("Review PR 42.");
//  2. a failing test in one of two test files of the same name credited the note whose test stands in the other;
//  3. a fix changed while the red run waited for another writer was credited by the proof of the code before;
//  4. one late reviewer of the first round counted for a fix round too, so nobody had read that fix;
//  5. the database report still counted after the author added a place, once the code had begun;
//  6. a database report cut off after its last sign counted as whole.
// Each test holds the ordinary use beside the fault. Temp folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { databaseSeat } from '../scripts/database-seat.mjs';
import { earlierRoundsIn, otherReports, readFacts } from '../scripts/sanad.mjs';
import { addPin } from '../scripts/notes-dir.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read4-notes-')));
const state = path.join(root, 'state');
fs.mkdirSync(state);
fs.writeFileSync(path.join(state, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(root, 'projects'), CLAUDE_CODE_SESSION_ID: '', CODEX_HOME: path.join(root, 'codex') };
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const run = (name, args, more = {}) => { const r = spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...env, ...more } }); return { status: r.status, out: r.stdout + r.stderr }; };
let n = 0;
/** A repository of its own and a notes folder beside it. */
function place() {
  const dir = path.join(root, 'case' + (++n)), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  return { repo, notes, git, write };
}

// ---- 1. the push order --------------------------------------------------------------------------------------------

const BASE = Date.parse('2026-12-23T08:00:00.000Z'), iso = (ms) => new Date(ms).toISOString();
const typed = (text, ms) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: iso(ms), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + ms });
/** `decide --kind push-now` with `words`, after the owner typed `message` as his answer to `question`. */
function push(words, { message = words, question = 'What is next?', forWhat = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'push-')), log = path.join(dir, 'session.jsonl');
  fs.writeFileSync(path.join(dir, 'yes-no.json'), JSON.stringify({ version: 1, asked: [{ question, ...(forWhat ? { for: forWhat } : {}), at: iso(BASE) }], answers: [] }));
  const rows = [typed('Fix the page.', BASE - 60000), { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: question }] }, timestamp: iso(BASE + 1000) }, typed(message, BASE + 2000)];
  fs.writeFileSync(log, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  const r = run('notes.mjs', ['decide', '--kind', 'push-now', '--words', words, '--notes', dir, '--transcript', log]);
  return { ...r, saved: fs.existsSync(path.join(dir, 'decisions.json')) };
}

test('a sentence that only names a push or a PR is no push order; a sentence that orders the push is', () => {
  const orders = ['push it to staging now', 'Please push the branch.', 'push it now, the proof can finish after', 'Looks good, push it.', 'The page is fine. Push the changes to origin now!', 'push and open a draft PR', 'ادفع الفرع إلى التجربة الآن', 'ارفع التعديلات لو سمحت'];
  for (const words of orders) { const r = push(words); assert.deepEqual([r.status, r.saved], [0, true], `${words}\n${r.out}`); }
  for (const [words, message] of [['push it now', 'The page is fine. Push it now.'], ['yes', 'yes']]) {
    const r = push(words, { message, question: 'Push it now?', forWhat: 'push-now' });
    assert.deepEqual([r.status, r.saved], [0, true], `${words}\n${r.out}`);
  }
  const taken = ['Review PR 42.', 'The push button is blue.', 'Push this button to the left', 'push the deadline to Monday', 'Release notes need work', 'When CI is green, push it.', 'Fix N3 first. Then push it.', 'The label must read: Push it now', 'صفحة الدفع تعرض السعر']
    .map((words) => [words, push(words)]).filter(([, r]) => r.saved || r.status !== 1).map(([words]) => words);
  // A part of his sentence is not his sentence.
  if (push('push it to staging now', { message: 'Do not push it to staging now' }).saved) taken.push('a part of a sentence');
  assert.deepEqual(taken, []);
});

// ---- 2 and 3. the red run of a note -------------------------------------------------------------------------------

const suite = (title) => `describe('app', () => {\n  it('${title}', () => {});\n});\n`;
/** The reviewed commit gives 1, the fix gives 2; the runner prints `printed` as one failing test on the reviewed code.
 *  `older`: test files of the reviewed commit; `now`: those the fix brings. */
function red({ printed, older = {}, now }) {
  const p = place(), at = `const fail = (${printed})(process.cwd().replace(/\\\\/g, '/'));`;
  for (const [f, text] of Object.entries(older)) p.write(f, text);
  p.write('app.cjs', 'module.exports = 1;\n');
  p.write('check.cjs', `${at}\nif (require('./app.cjs') === 1) { console.log(' FAIL  ' + fail + '\\nAssertionError: expected 1 to be 2'); process.exit(1); }\n`);
  p.git('add', '-A'); p.git('commit', '-qm', 'reviewed');
  const pin = p.git('rev-parse', 'HEAD'), tree = p.git('rev-parse', 'HEAD^{tree}');
  for (const [f, text] of Object.entries(now)) p.write(f, text);
  p.write('app.cjs', 'module.exports = 2;\n');
  fs.writeFileSync(path.join(p.notes, 'task.json'), JSON.stringify({ version: 1, repo: p.repo, top: p.repo.toLowerCase().replace(/\\/g, '/'), sides: [{ name: 'node', cwd: p.repo, testCommand: [process.execPath, 'check.cjs'], server: false, fixFiles: [] }], base: pin, branch: 'main', startedAt: new Date(Date.now() - 60000).toISOString() }));
  addPin(p.notes, { kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString() });
  const file = path.join(p.notes, 'note-red.json');
  return { ...p, file,
    red: (titles, more) => run('note-check.mjs', [...titles.flatMap((t, i) => ['--red', `N${i + 1}`, '--test', t]), '--notes', p.notes, '--local'], more),
    credited: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).runs.map((x) => x.notes[0]) : []) };
}

test('two test files of one name: a failure the runner names by the file name alone credits no note', () => {
  const both = { 'shop/app.test.cjs': suite('saves'), 'admin/app.test.cjs': suite('saves') };
  // Ordinary use: the path the runner prints is one file's, also as a full path beside a file of that name at the top.
  const one = red({ printed: '() => "shop/app.test.cjs > app > saves"', now: both });
  const a = one.red(['shop/app.test.cjs > app > saves', 'admin/app.test.cjs > app > saves']);
  assert.deepEqual(one.credited(), [1], a.out);
  const full = red({ printed: '(here) => here + "/shop/app.test.cjs > app > saves"', now: { ...both, 'app.test.cjs': suite('saves') } });
  const b = full.red(['saves', 'app.test.cjs > app > saves']);
  const single = red({ printed: '() => "app.test.cjs > app > saves"', now: { 'shop/app.test.cjs': suite('saves') } });
  const c = single.red(['saves']);
  assert.deepEqual(single.credited(), [1], c.out);
  // The fault: the name fits both files, or no file is printed and two files hold such a test, a new one or an older one.
  const wrong = [];
  if (full.credited().join() !== '1') wrong.push(`full path: ${full.credited()}\n${b.out}`);
  for (const [why, o] of [
    ['one file name', { printed: '() => "app.test.cjs > app > saves"', now: both }],
    ['no file printed', { printed: '() => "app > saves"', now: both }],
    ['no file printed, an older test', { printed: '() => "app > it\'s saved"', older: { 'shop/app.test.cjs': suite("it\\'s saved") }, now: { 'admin/app.test.cjs': suite("it\\'s saved") }, title: "it's saved" }],
  ]) {
    const f = red(o), title = o.title || 'saves', r = f.red([title, 'admin/app.test.cjs > app > ' + title]);
    if (f.credited().length) wrong.push(`${why}: ${f.credited()}\n${r.out}`);
  }
  assert.deepEqual(wrong, []);
});

test('a fix changed while the red run waits to write its result is not credited by the proof of the code before', () => {
  const f = red({ printed: '() => "app.test.cjs > app > saves"', now: { 'app.test.cjs': suite('saves') } }), app = path.join(f.repo, 'app.cjs');
  // Loaded into note-check.mjs: another writer's turn. The fix changes as the run asks for the lock of the results.
  const hook = path.join(root, 'while-it-waits.mjs');
  fs.writeFileSync(hook, [
    "import fs from 'node:fs';",
    "if (/note-check\\.mjs$/.test(process.argv[1] || '')) {",
    '  const make = fs.mkdirSync;',
    "  fs.mkdirSync = (dir, ...a) => { if (String(dir).endsWith('note-red.json.lock')) { fs.mkdirSync = make; fs.writeFileSync(" + JSON.stringify(app) + ", 'module.exports = 3;\\n'); } return make(dir, ...a); };",
    '}', ''].join('\n'));
  const r = f.red(['saves'], { NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` });
  assert.equal(fs.readFileSync(app, 'utf8'), 'module.exports = 3;\n', r.out);
  assert.deepEqual(f.credited(), [], r.out);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /^NOT COUNTED: NOTE 1 — app\.cjs changed while the red run was going/m);
  const again = f.red(['saves']);
  assert.deepEqual([again.status, f.credited()], [0, [1]], again.out);
});

// ---- 4. one launch, one round -------------------------------------------------------------------------------------

const at = (m) => new Date(Date.parse('2026-12-23T09:00:00.000Z') + m * 60000).toISOString();
const ran = (id, seat, from, to = from + 10) => ({ id, seat, launchAt: at(from), doneAt: at(to) });
const PINS = [{ round: 1, kind: 'full', commit: 'h1', at: at(0), seats: ['fresh eyes', 'other engine'] }, { round: 2, kind: 'recheck', commit: 'h2', at: at(60), seats: ['whole diff'] }, { round: 3, kind: 'recheck', commit: 'h3', at: at(120), seats: ['whole diff'] }];
const reportFile = (dir, name, m) => { const f = path.join(dir, name); fs.writeFileSync(f, 'RECOMMEND: PASS\n'); fs.utimesSync(f, new Date(at(m)), new Date(at(m))); };

test('a late reviewer of the first round never counts for the fix round it was launched in', () => {
  const dir = path.join(root, 'rounds'); fs.mkdirSync(dir);
  reportFile(dir, 'codex-review.md', 5);
  const inAll = (reviews, more = {}) => earlierRoundsIn(PINS, { reviews, dir, engine: 'claude', ...more });
  const first = ran('a', 'fresh eyes', 1), fixB = ran('b', 're-check', 61), late = ran('c', 'fresh eyes', 70), fixC = ran('d', 're-check', 121);
  assert.equal(inAll([first, fixB, fixC]), true, 'each round had its own reviewer');
  assert.equal(inAll([fixB, late, fixC]), true, 'the first round had its reviewer late, the fix its own');
  assert.equal(inAll([first, fixC]), false, 'nobody read the fix of round 2');
  assert.equal(inAll([late, fixC]), false, 'one late run for two rounds');
  // A notes folder named re-check gives every run that name: the launch text says what the run was for.
  const log = path.join(dir, 'log.jsonl'), said = (id, text) => JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Agent', id, input: { prompt: `You are the independent reviewer — ${text}. Read C:/notes/re-check/brief.md.` } }] } });
  fs.writeFileSync(log, [said('c', 'FRESH EYES whole-PR review'), said('b', 're-check (whole-diff pass on the fix only)')].join('\n'));
  assert.equal(inAll([{ ...late, seat: 're-check' }, fixC], { transcript: log }), false, 'named by its folder');
  assert.equal(inAll([{ ...late, seat: 're-check' }, fixB, fixC], { transcript: log }), true, 'and the fix has its own reviewer');
});

test('the review of the last fix is reported by its own reviewer and its own report only', () => {
  const p = place();
  p.write('a.mjs', 'export const a = 1;\n'); p.git('add', '-A'); p.git('commit', '-qm', 'base'); p.git('switch', '-qc', 'fix');
  p.write('a.mjs', 'export const a = 2;\n'); p.git('commit', '-qam', 'fix');
  const head = p.git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(p.notes, 'task.json'), JSON.stringify({ version: 1, repo: p.repo, sides: [], base: 'main', branch: 'fix' }));
  fs.writeFileSync(path.join(p.notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [PINS[0], { ...PINS[1], commit: head }] }));
  const reported = (...reviews) => readFacts({ repo: p.repo, notes: p.notes, save: false, sessionNotes: () => ({ known: true, all: [], reviews, transcript: '', passing: [] }) }).reviewReported;
  const first = ran('a', 'fresh eyes', 1);
  assert.equal(reported(first, ran('b', 're-check', 61)), true, 'its own reviewer');
  assert.equal(reported(first), false);
  assert.equal(reported(ran('c', 'fresh eyes', 70)), false, 'the late reviewer of the first round');
  // The other engine's first report that came late is no report of the fix; the one of that round is.
  reportFile(p.notes, 'codex-review.md', 70);
  assert.equal(otherReports(p.notes, 'claude', false, { round: 2 }).length, 0);
  reportFile(p.notes, 'codex-bigfix-2.md', 70);
  assert.equal(otherReports(p.notes, 'claude', false, { round: 2 }).length, 1);
  assert.equal(otherReports(p.notes, 'claude', false, { firstRoundOnly: true }).length, 1);
});

// ---- 5 and 6. the database report ---------------------------------------------------------------------------------

const ANSWERS = { POSITION: 'the filter needs an index', RECOMMENDATIONS: 'add it in the same migration', RISK: 'a slow list', TRAPS: 'none', DISSENT: 'none', CONFIDENCE: 'high', 'DB SWEEP': 'index on (status, id) → finding, src/orders.mjs:2' };
const answer = (launch, sweep = ANSWERS['DB SWEEP']) => [`PLAN LINES: ${/PLAN LINES: (.*?) — then/.exec(launch)[1]}`, ...Object.entries({ ...ANSWERS, 'DB SWEEP': sweep }).map(([k, v]) => `${k}: ${v}`), ''].join('\n');
/** A Medium task with a changed query: listOrders is on the list of places, made by the tool. */
function seat() {
  const p = place(), list = path.join(p.notes, 'places.md');
  p.write('src/orders.mjs', 'export async function listOrders(db) {\n  return db.order.findMany({ take: 20 });\n}\n');
  p.write('src/page.mjs', "import { listOrders } from './orders.mjs';\nexport const page = (db) => listOrders(db);\n");
  p.write('src/report.mjs', 'export async function reportOrders(db) {\n  return db.order.findMany({ take: 500 });\n}\n');
  p.git('add', '-A'); p.git('commit', '-qm', 'base'); p.git('switch', '-qc', 'fix');
  const places = (...a) => { const r = run('places.mjs', a); assert.ok([0, 1].includes(r.status), r.out); return fs.readFileSync(list, 'utf8'); };
  const note = (name, text) => fs.writeFileSync(path.join(p.notes, name), text);
  note('lines.md', 'T1. The orders page shows the open orders only.\n');
  note('design.md', 'listOrders filters by status, newest first.\nIt keeps the page size.\n');
  places('--repo', p.repo, '--names', 'listOrders', '--out', list);
  const sizeRec = { saved: 'medium', risk: ['query'], dbSeat: true, files: ['src/orders.mjs'], names: ['listOrders'] };
  return { ...p, list, places, note, ask: (begun = false) => databaseSeat({ notes: p.notes, repo: p.repo, lane: 'medium', sizeRec, begun, quick: false }) };
}

test('a place the author adds after the database report asks for a new read, also once the code has begun', () => {
  const s = seat();
  s.note('database-seat.md', answer(s.ask().launch));
  assert.equal(s.ask().why, '');
  // Ordinary use: the code begins and the search of the changed code adds its own places.
  const before = fs.readFileSync(s.list, 'utf8');
  s.write('src/orders.mjs', 'export async function openOrders(db) {\n  return db.order.findMany({ where: { status: "open" }, take: 20 });\n}\nexport async function listOrders(db) {\n  return openOrders(db);\n}\n');
  s.write('src/late.mjs', "import { listOrders } from './orders.mjs';\nexport const late = (db) => listOrders(db);\n");
  const grown = s.places('--refresh', s.list, '--repo', s.repo, '--add-changed', '--base', 'main');
  assert.ok(/openOrders · src\/orders\.mjs/.test(grown) && /src\/late\.mjs/.test(grown), grown);
  assert.equal(s.ask(true).why, '', grown);
  assert.equal(s.places('--refresh', s.list, '--repo', s.repo), fs.readFileSync(s.list, 'utf8'));
  assert.equal(s.ask(true).why, '', 'a later search keeps the mark');
  // A query that was there before, added by hand: before the code, or after places the search found.
  for (const text of [before, grown]) {
    fs.writeFileSync(s.list, text);
    s.places('--repo', s.repo, '--names', 'reportOrders', '--out', s.list);
    const now = s.ask(true);
    assert.equal(now.ok, false, fs.readFileSync(s.list, 'utf8'));
    assert.match(now.why, /the places changed after the saved report: it read another plan/);
    s.note('again.md', answer(now.launch));
  }
  fs.renameSync(path.join(s.notes, 'again.md'), path.join(s.notes, 'database-seat.md'));
  assert.equal(s.ask(true).why, '', 'read again');
});

test('a database report cut off after a sign, or that only speaks of findings, is not whole; a ruling in words is', () => {
  const s = seat(), launch = s.ask().launch;
  const why = (sweep) => { s.note('database-seat.md', answer(launch, sweep)); return s.ask().why; };
  for (const yes of ['none', 'None needed', 'none.', 'Nothing found: no query changes', 'clean', '✓ cleared: indexes', '**✓ cleared**', '\n- index: ✓ cleared\n- charset: → finding, src/orders.mjs:2', '\n- index: ✓ cleared\n- charset: ? unchecked', ANSWERS['DB SWEEP']]) assert.equal(why(yes), '', yes);
  const counted = ['✓', '→', '- ✓', '\n- index: ✓ cleared\n- charset: ✓', '\n- index: ✓ cleared\n- charset →', 'the findings follow', 'not cleared yet', 'no finding was looked for', 'nothing was read yet'].filter((no) => !/has no answer for DB SWEEP:/.test(why(no)));
  assert.deepEqual(counted, []);
});
