import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (owner, 1.6.5 addition): "The database seat is a real step. loop.md Step 2 says a Medium task with a changed
// query shape gets one Database optimizer seat before code, but steps.mjs never prints it, so it can be skipped silently …
// Once the size is saved with the query signal, sanad.mjs next prints its launch line beside the steps that are left before
// the plan, and code waits for its saved report. Small gets none; Big keeps its panel."
// The real sanad.mjs in child processes, on temp repositories, notes folders and state folders of this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planId } from '../scripts/database-seat.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-db-seat-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const slash = (p) => String(p).replace(/\\/g, '/');
const T1 = 'The orders page shows the open orders only.', T2 = 'The newest order is first.';
// A ticket line's id: the first ten hex digits of the sha256 of its words (siblings.mjs lineHash).
const id = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 10);
// 2026-12-22 (second read of 1.6.5): a report with only two fields counted, and so did one of another query plan. A whole
// report now answers every field its launch line asks for and holds the plan's own id, so this one does both.
const REPORT = (t, ...lines) => `PLAN LINES: ${lines.map(id).join(' ')} PLAN ${planId(t.notes, t.rec())}\nPOSITION: the planned filter needs an index\nRECOMMENDATIONS: add it in the same migration\nRISK: a slow list\nTRAPS: none\nDISSENT: none\nCONFIDENCE: high\nDB SWEEP: index on (status, id) → finding, src/orders.mjs:2\n`;
let cases = 0;

/** A task whose places, second look and check lines are done; its size is saved by size(). */
function task({ engine = 'claude' } = {}) {
  const dir = path.join(root, 'case' + ++cases), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(notes);
  const env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_PROJECTS_DIR: path.join(dir, 'projects'), CLAUDE_CODE_SESSION_ID: '', CODEX_HOME: path.join(dir, 'codex') };
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { windowsHide: true, env });
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.engine', engine); git('config', 'sanad.suiteInCi', 'yes');
  const write = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  const code = (name, text) => fs.writeFileSync(path.join(repo, 'src', name), text);
  code('orders.mjs', 'export async function listOrders(prisma) {\n  return prisma.order.findMany({ take: 20 });\n}\n');
  code('title.mjs', 'export function title(name) {\n  return `Order ${name}`;\n}\n');
  git('add', 'src'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  const run = (name, ...args) => { const r = spawnSync(process.execPath, [path.join(scripts, name), ...args], { env, cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120000 }); return { code: r.status, out: r.stdout + r.stderr }; };
  const ok = (r) => { assert.equal(r.code, 0, r.out); return r.out; };
  ok(run('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--base', 'main', '--engine', engine, '--side', 'app', '--fix-files', 'src/orders.mjs', '--', 'node', '--test', 'src/orders.test.mjs'));
  write('lines.md', `# Lines\n\nT1. ${T1}\n`);
  write('check.md', '- [T1] only open orders are listed\n');
  write('places.md', 'P1 · src/orders.mjs · lines 1 → C1\n');
  write('siblings.md', 'S1 · src/title.mjs:1 the same rule → none: not the same rule\n');
  write('design.md', 'listOrders filters by status and orders by id, newest first.\nIt keeps the page size.\nNo new file.\nNOT: filter in the page — it reads every order\n');
  const size = (files = 'src/orders.mjs', names = 'listOrders', ...more) => ok(run('sanad.mjs', 'size', '--repo', repo, '--notes', notes, '--files', files, '--names', names, ...more));
  const next = () => ok(run('sanad.mjs', 'next', '--repo', repo, '--notes', notes));
  const planDone = () => {
    write('rests-on.md', '# What this change rests on\n- [rests on it] the orders are read in one place, listOrders | checked: src/orders.mjs line 1, the only reader\n');
    write('promises.md', '# What this change promises\n- a closed order is not listed | test: src/orders.test.mjs, open orders\n');
  };
  const rec = () => JSON.parse(fs.readFileSync(path.join(notes, 'size.json'), 'utf8'));
  return { dir, repo, notes, git, run, write, code, size, next, planDone, rec };
}
const stepsOf = (out) => [...out.matchAll(/^STEP (\S+) /gm)].map((m) => m[1]);

test('a Medium task with a changed query: next prints the launch line beside the steps left before the plan, and code waits for its saved report', () => {
  const t = task();
  assert.equal(stepsOf(t.next()).includes('database-seat'), false, 'nothing before the size is saved');
  t.size();
  assert.deepEqual([t.rec().saved, t.rec().risk], ['medium', ['query']]);
  const before = t.next();
  assert.deepEqual(stepsOf(before), ['rests-on', 'database-seat']);
  const launch = /^.*LAUNCH: Agent sanad:braintrust-expert.* · prompt: Seat: Database optimizer, before code\. .*$/m.exec(before);
  assert.ok(launch, before);
  for (const part of ['/skills/braintrust/experts/database.md', slash(path.join(t.notes, 'design.md')), slash(path.join(t.notes, 'lines.md')), slash(path.join(t.notes, 'places.md')), 'src/orders.mjs', 'listOrders', `PLAN LINES: ${id(T1)} `, 'DB SWEEP']) assert.ok(launch[0].includes(part), `${part}\n${launch[0]}`);
  assert.ok(before.includes(slash(path.join(t.notes, 'database-seat.md'))), 'where its answer is saved');
  // The plan's own steps are done: the seat alone holds the code.
  t.planDone();
  assert.deepEqual(stepsOf(t.next()), ['database-seat']);
  t.write('database-seat.md', REPORT(t, T1));
  assert.deepEqual(stepsOf(t.next()), ['tests-fix']);
});

test('only a whole report of this very plan lets the code start', () => {
  const t = task();
  t.size(); t.planDone();
  const held = (text, why) => {
    t.write('database-seat.md', text);
    const out = t.next();
    assert.deepEqual(stepsOf(out), ['database-seat'], String(why));
    assert.match(out, why);
  };
  held('\n', /no report is saved yet/);
  held('The query is fine.\n', /has no PLAN LINES line/);
  held(REPORT(t, 'Another ticket line.'), /the ticket lines changed after the saved report/);
  held(REPORT(t, T1).split('\n')[0] + '\n', /has no answer for POSITION, .*DB SWEEP/);
  t.write('database-seat.md', REPORT(t, T1));
  assert.deepEqual(stepsOf(t.next()), ['tests-fix']);
  // A new ticket line is another plan; a report that read both lines counts, also after one of them is gone.
  t.write('lines.md', `# Lines\n\nT1. ${T1}\nT2. ${T2}\n`);
  held(REPORT(t, T1), /the ticket lines changed after the saved report/);
  t.write('database-seat.md', REPORT(t, T1, T2).replace('PLAN LINES:', '**PLAN LINES:**'));
  assert.deepEqual(stepsOf(t.next()), ['tests-fix']);
  t.write('lines.md', `# Lines\n\nT1. ${T1}\n`);
  assert.deepEqual(stepsOf(t.next()), ['tests-fix']);
});

test('a Codex task gets the Codex launch of the same expert, with its model line', () => {
  const t = task({ engine: 'codex' });
  t.size();
  const out = t.next();
  assert.match(out, /LAUNCH: Codex fresh agent, role sanad-expert\b.* reasoning_effort xhigh, no earlier turns · prompt: Seat: Database optimizer, before code\. /);
  assert.match(out, /^\s*CODEX MODEL/m);
  assert.doesNotMatch(out, /Agent sanad:braintrust-expert/);
});

test('a task that began its code before this version is not held; one with no code yet gets the seat', () => {
  const t = task();
  t.size(); t.planDone();
  // The size record as an older version wrote it.
  const old = t.rec(); delete old.dbSeat;
  t.write('size.json', JSON.stringify(old, null, 2));
  assert.deepEqual(stepsOf(t.next()), ['database-seat'], 'no code yet: the seat is still before the code');
  t.code('orders.mjs', 'export async function listOrders(prisma) {\n  return prisma.order.findMany({ where: { status: "open" }, take: 20 });\n}\n');
  assert.equal(stepsOf(t.next()).includes('database-seat'), false, 'code has begun: nothing new holds it');
  t.size();
  assert.equal(stepsOf(t.next()).includes('database-seat'), false, 'nor after its size is saved again');
  // A task of this version: writing the code first does not skip the seat.
  const now = task();
  now.size(); now.planDone();
  now.code('orders.mjs', 'export async function listOrders(prisma) {\n  return prisma.order.findMany({ where: { status: "open" }, take: 20 });\n}\n');
  assert.deepEqual(stepsOf(now.next()), ['database-seat']);
});

test('Small, Big, Medium without a changed query and the quick lane print no database seat', () => {
  const seated = task(); seated.size();
  assert.equal(stepsOf(seated.next()).includes('database-seat'), true, 'the one task that has the seat');
  const small = task(); small.size('src/title.mjs', 'title');
  assert.equal(small.rec().saved, 'small');
  const medium = task(); medium.size('src/title.mjs', 'title', '--up', 'medium', '--fact', 'the title is read by the export too');
  assert.equal(medium.rec().saved, 'medium');
  const big = task(); big.size('src/orders.mjs', 'listOrders', '--up', 'big', '--fact', 'the list is the source of the invoices');
  assert.deepEqual([big.rec().saved, big.rec().risk], ['big', ['query']]);
  const quick = task(); quick.size();
  quick.write('quick.json', JSON.stringify({ words: 'go quick', at: new Date().toISOString() }));
  for (const [name, t] of Object.entries({ small, medium, big, quick })) {
    assert.equal(stepsOf(t.next()).includes('database-seat'), false, name);
    t.planDone();
    const after = t.next();
    assert.deepEqual(stepsOf(after), ['tests-fix'], name);
    assert.doesNotMatch(after, /Database optimizer/, name);
  }
});
