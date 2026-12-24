import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-21 (owner, 1.6.5 item 13): "Forms written by the tool, and every problem said at once. … (a) the first
// `sanad.mjs start` writes empty skeletons, with the exact headings, of every notes file whose form a tool checks
// (plan-short.md, promises.md, rests-on.md and the others), never over an existing file; (b) a tool that refuses names every
// problem of that run in one answer, each with the exact line or value it wants (the limit and the line's own length, the
// heading as it must be written, each name it could not find), so one fix round is enough."
// In a real task start ran four times in a row (the ticket file it was given was not the one its own FILES line named, then
// names that do not exist, one by one), the promises file was fixed by hand for its first line, and a plan line was cut
// after a refusal that did not say its length. Everything here is written under this test's own temp folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../scripts/sanad.mjs';
import { SECTIONS, readShort, planProblems, MAX_CHARS } from '../scripts/plan-stop.mjs';
import { PLAN_HEADINGS } from '../scripts/steps.mjs';
import { readPromises, HEADING as PROMISES_HEADING } from '../scripts/promises.mjs';
import { readRestsOn, HEADING as RESTS_HEADING } from '../scripts/rests-on.mjs';
import { readBeforeNow, FILES_LABEL, OUTSIDE_LABEL } from '../scripts/before-now.mjs';
import { savePlan } from '../scripts/plan-places.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-forms-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture() {
  const dir = path.join(root, `case-${++cases}`);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'src', 'shelf.mjs'), 'export function overdueCount(loans) {\n  return loans.filter((l) => l.late).length;\n}\n');
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  return { repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
}
async function start(fx, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--engine', 'claude', ...args], (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  return { status, out: lines.join('\n') };
}
const read = (fx, name) => fs.readFileSync(path.join(fx.notes, name), 'utf8');

test('[1.6.5 13a] the first start writes the forms the checks read, each with its exact headings and nothing a check would take as written', async () => {
  const fx = fixture();
  const r = await start(fx);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^FORMS in .*: plan\.md · plan-short\.md · rests-on\.md · promises\.md · before-now\.md — written empty/m, r.out);
  // The headings are the checkers' own: the short plan's six, the full plan's seven, the two first lines, the two labels.
  assert.deepEqual(read(fx, 'plan-short.md').split('\n').filter((l) => l.startsWith('## ')), SECTIONS.map((h) => `## ${h}`));
  assert.deepEqual(read(fx, 'plan.md').split('\n').filter((l) => l.startsWith('## ')), PLAN_HEADINGS.map((h) => `## ${h}`));
  assert.equal(read(fx, 'promises.md').split('\n')[0], PROMISES_HEADING);
  assert.equal(read(fx, 'rests-on.md').split('\n')[0], RESTS_HEADING);
  // Each check reads the skeleton's form as right, and still asks for the lines only the planner can write.
  const short = readShort(fx.notes).errors.join('\n');
  assert.doesNotMatch(short, /headings must be/, short);
  assert.match(short, /WHAT I WILL DO needs at least one line/, short);
  const plan = planProblems(read(fx, 'plan.md'));
  assert.equal(plan.length, PLAN_HEADINGS.length, plan.join('\n'));
  for (const p of plan) assert.match(p, /has no text under it$/, p);
  const promised = readPromises(fx.notes).errors.join('\n');
  assert.doesNotMatch(promised, /first line must be/, promised);
  assert.match(promised, /the file has no promise/, promised);
  const rests = readRestsOn(fx.notes).errors.join('\n');
  assert.doesNotMatch(rests, /first line must be/, rests);
  assert.match(rests, /the section has no line/, rests);
  const summary = readBeforeNow(fx.notes, fx.repo).problems.join('\n');
  assert.doesNotMatch(summary, new RegExp(`the part "(?:${FILES_LABEL}|${OUTSIDE_LABEL})" is missing`), summary);
  // Never over a file that is there: the planner's own text stays on a later start, and a file written before the first
  // start of another task folder stays too.
  const mine = `${PROMISES_HEADING}\n- The overdue count is a plain number only | test: the shelf card contract test\n`;
  fs.writeFileSync(path.join(fx.notes, 'promises.md'), mine);
  fs.writeFileSync(path.join(fx.notes, 'plan-short.md'), '');
  const again = await start(fx);
  assert.equal(again.status, 0, again.out);
  assert.equal(read(fx, 'promises.md'), mine);
  assert.equal(read(fx, 'plan-short.md'), '', 'an empty file the planner left is kept as it is');
  assert.doesNotMatch(again.out, /^FORMS in/m, 'a later start writes no form');
  const other = fixture();
  fs.mkdirSync(other.notes, { recursive: true });
  fs.writeFileSync(path.join(other.notes, 'rests-on.md'), 'written before the start\n');
  const first = await start(other);
  assert.equal(first.status, 0, first.out);
  assert.equal(read(other, 'rests-on.md'), 'written before the start\n');
  assert.match(first.out, /^FORMS in .*: plan\.md · plan-short\.md · promises\.md · before-now\.md — /m, first.out);
});

test('[1.6.5 13b] start names the ticket file the task reads, and one start answer names a missing ticket and every unknown name', async () => {
  const fx = fixture();
  const ticket = path.join(fx.notes, 'ticket-src.md');
  const r = await start(fx, '--ticket', ticket);
  assert.equal(r.status, 0, r.out);
  const files = r.out.split('\n').find((l) => l.startsWith('FILES in '));
  assert.match(files, /: ticket-src\.md \(the ticket's words you save/, files);
  assert.doesNotMatch(files, /ticket-text\.md/, 'the line names the file the task reads, not another one');
  // The ticket is not saved yet and two of the three names exist nowhere: one run says all three problems.
  const run = await start(fx, '--names', 'overdueCount,ghostShelf,ghostLoan');
  const out = run.out;
  assert.match(out, /no place uses any of these 2 names: ghostShelf, ghostLoan: check the spelling of each/, out);
  assert.match(out, /^START STOPPED at step 1 \(places\): exit 2\. Fix what it names, and save the ticket's words in .*ticket-src\.md, then run this start command again/m, out);
});

test('[1.6.5 13b] places.mjs names every name it could not find in one refusal', () => {
  const fx = fixture();
  const r = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', fx.repo, '--names', 'ghostShelf,overdueCount,ghostLoan', '--out', path.join(root, `places-${cases}.md`)], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /no place uses any of these 2 names: ghostShelf, ghostLoan: check the spelling of each/, r.stderr);
});

test('[1.6.5 13b] promises and rests-on name the heading as it must be written, the line that stands there, every line\'s problems and each length', () => {
  const dir = path.join(root, 'forms-checks');
  fs.mkdirSync(dir, { recursive: true });
  // No heading at all: the first line is a promise, and its own problems are named in the same answer.
  fs.writeFileSync(path.join(dir, 'promises.md'), '- no id leaves | test: a test\n- [hidden] x | test: the shelf card contract test\n');
  const p = readPromises(dir).errors;
  assert.ok(p.includes(`its first line must be "${PROMISES_HEADING}" (line 1 is "- no id leaves | test: a test")`), p.join('\n'));
  assert.ok(p.includes('P1 needs the test that proves it (at least 8 characters; it has 6)'), p.join('\n'));
  assert.ok(p.includes('P2 does not say what the change promises (at least 8 characters; it has 1)'), p.join('\n'));
  // A wrong heading is quoted; a line too short in both its parts is named for both.
  fs.writeFileSync(path.join(dir, 'rests-on.md'), '# Rests on\n- [rests on it] UTC | checked: db\n');
  const r = readRestsOn(dir).errors;
  assert.ok(r.includes(`its first line must be "${RESTS_HEADING}" (line 1 is "# Rests on")`), r.join('\n'));
  assert.ok(r.includes('L1 does not say what the change depends on (at least 8 characters; it has 3)'), r.join('\n'));
  assert.ok(r.includes('L1 "checked" needs the real sample or file it was checked on (at least 8 characters; it has 2)'), r.join('\n'));
});

test('[1.6.5 13b] the short plan names each long line with its length and the limit, every fault of a line, and each heading as it must be written', () => {
  const dir = path.join(root, 'short-plan');
  fs.mkdirSync(dir, { recursive: true });
  const long = `Each shelf card shows how many books are overdue, counted from the loans that passed their due date, plus ${'x'.repeat(40)}`;
  const both = 'Each card reads the count from the shelf.mjs helper';
  fs.writeFileSync(path.join(dir, 'plan-short.md'), [
    '## WHAT I WILL DO', `- ${long}`, `- ${both}`, '## WHAT CAN STOP IT', '## RISKS', '## NOT CHECKED', '## ADDED BY ME (NEEDS YOUR YES)', '## MY RECOMMENDATIONS', '',
  ].join('\n'));
  const e = readShort(dir).errors.join('\n');
  assert.ok(long.length > MAX_CHARS);
  assert.match(e, new RegExp(`is not short and plain \\(line 2: longer than ${MAX_CHARS} characters: it has ${long.length}\\)`), e);
  assert.match(e, /is not short and plain \(line 3: a file name\)/, e);
  assert.match(e, /the headings must be exactly these six, in this order: "## WHAT I WILL DO", "## WHAT CAN STOP IT", "## WHAT BREAKS ON DEPLOY"/, e);
  assert.match(e, /missing: "## WHAT BREAKS ON DEPLOY"; not one of the six: "## RISKS"/, e);
  // A line with two faults gets both in the one answer.
  fs.writeFileSync(path.join(dir, 'plan-short.md'), [`## ${SECTIONS[0]}`, `- ${both} ${'y'.repeat(120)}`, ...SECTIONS.slice(1).map((h) => `## ${h}`), ''].join('\n'));
  assert.match(readShort(dir).errors.join('\n'), new RegExp(`longer than ${MAX_CHARS} characters: it has \\d+; a file name\\)`));
  // An empty WHAT I WILL DO is named in the same answer as wrong headings.
  fs.writeFileSync(path.join(dir, 'plan-short.md'), [`## ${SECTIONS[0]}`, '## RISKS', ''].join('\n'));
  const both2 = readShort(dir).errors.join('\n');
  assert.match(both2, /the headings must be exactly these six/, both2);
  assert.match(both2, /WHAT I WILL DO needs at least one line/, both2);
});

test('[1.6.5 13b] the plan\'s places save names each open place by its number', () => {
  const dir = path.join(root, 'plan-places');
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(notes, { recursive: true });
  for (const f of ['a.ts', 'b.ts', 'c.ts']) fs.writeFileSync(path.join(repo, 'src', f), 'const v = overdueCount(1);\n');
  fs.writeFileSync(path.join(notes, 'places.md'), ['# Places that use what this change touches', '', `Repo: ${repo.replace(/\\/g, '/')}`, 'Names: overdueCount', 'Searched: 2026-12-21T00:00:00.000Z', '',
    'P1 · overdueCount · src/a.ts · (file) · lines 1 → C1', 'P2 · overdueCount · src/b.ts · (file) · lines 1 → ', 'P3 · overdueCount · src/c.ts · (file) · lines 1 → ', ''].join('\n'));
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the shelf card shows the overdue count\n');
  assert.throws(() => savePlan(notes), /2 place\(s\) of places\.md are still open: close each one first \(places\.mjs --close\): P2, P3/);
});
