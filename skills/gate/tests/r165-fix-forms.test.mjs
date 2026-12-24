import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-21 (Codex review of 1.6.5, findings C5–C12 and C16): the forms start writes and the refusals that must name every
// problem of a run at once (1.6.5 item 13), and the right-to-left test of the plan stop (1.6.5 item 10). Everything is
// written under this test's own temp folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../scripts/sanad.mjs';
import { readPromises, PATHS } from '../scripts/promises.mjs';
import { readRestsOn } from '../scripts/rests-on.mjs';
import { readBeforeNow, FILES_LABEL, OUTSIDE_LABEL } from '../scripts/before-now.mjs';
import { savePlan } from '../scripts/plan-places.mjs';
import { RIGHT_TO_LEFT } from '../scripts/plan-stop.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-fix-forms-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture(extra = () => {}) {
  const dir = path.join(root, `case-${++cases}`);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'src', 'shelf.mjs'), 'export function overdueCount(loans) {\n  return loans.filter((l) => l.late).length;\n}\n');
  extra(repo);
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

test('[C5] start with --ticket names that one ticket file in every line it prints, never ticket-text.md', async () => {
  const fx = fixture();
  const r = await start(fx, '--ticket', path.join(fx.notes, 'ticket-src.md'));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^START: one command runs the lines/m, r.out);
  assert.match(r.out, /Save the ticket's words in '?[^ ]*ticket-src\.md'? first/, r.out);
  assert.doesNotMatch(r.out, /ticket-text\.md/, r.out);
});

test('[C6] an empty ticket file and two unknown names are named in the one start answer', async () => {
  const fx = fixture();
  const ticket = path.join(fx.notes, 'ticket-src.md');
  fs.mkdirSync(fx.notes, { recursive: true });
  fs.writeFileSync(ticket, '');
  const r = await start(fx, '--ticket', ticket, '--names', 'overdueCount,ghostShelf,ghostLoan');
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /no place uses any of these 2 names: ghostShelf, ghostLoan: check the spelling of each/, r.out);
  assert.match(r.out, /^START STOPPED at step 1 \(lines\): exit \d+, and at step 2 \(places\): exit 2\. Fix what they name/m, r.out);
  assert.equal(fs.existsSync(path.join(fx.notes, 'places.md')), false, 'a refused search writes no places list');
});

test('[C7] a name too wide and two missing names are named in the one refusal, and no places list is written', () => {
  const fx = fixture((repo) => { for (let i = 0; i < 101; i++) fs.writeFileSync(path.join(repo, 'src', `card${i}.mjs`), `export const v${i} = shelfCard;\n`); });
  const out = path.join(fx.notes, 'places.md');
  fs.mkdirSync(fx.notes, { recursive: true });
  const r = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', fx.repo, '--names', 'shelfCard,ghostShelf,ghostLoan', '--out', out], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /^TOO WIDE: shelfCard is in 101 files/m, r.stderr);
  assert.match(r.stderr, /no place uses any of these 2 names: ghostShelf, ghostLoan: check the spelling of each/, r.stderr);
  assert.equal(fs.existsSync(out), false, 'no places list');
  // With every other name found, the refusal names the wide name only.
  const ok = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', fx.repo, '--names', 'shelfCard,overdueCount', '--out', out], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(ok.status, 2, ok.stdout + ok.stderr);
  assert.doesNotMatch(ok.stderr, /no place uses/, ok.stderr);
  assert.equal(fs.existsSync(out), false);
});

test('[C8] a wrong test label does not hide the promise\'s own problems: its length and its missing paths', () => {
  const dir = path.join(root, 'promises');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'promises.md'), '# What this change promises\n- [hidden] x | tests: foo\n');
  const r = readPromises(dir);
  const e = r.errors.join('\n');
  assert.match(e, /P1 needs one " \| test: <the test that proves it>" after the promise \(line 2: after its " \| " comes "tests: foo", not "test: "\)/, e);
  assert.ok(r.errors.includes('P1 does not say what the change promises (at least 8 characters; it has 1)'), e);
  assert.ok(r.errors.includes(`P1 [hidden] has no path line for: ${PATHS.join(', ')} (each one "  - path: <name> | test: …", "| not tested" or "| does not travel: …")`), e);
  assert.ok(r.errors.includes('P1 needs the test that proves it (at least 8 characters; it has 3)'), e);
  assert.equal(r.promises[0].kind, 'hidden');
  // No " | " at all: a promise too short is named in the same answer.
  fs.writeFileSync(path.join(dir, 'promises.md'), '# What this change promises\n- x\n');
  assert.equal(readPromises(dir).errors.length, 2);
  // Several " | ": where the promise ends is not certain, so its length is not judged; the line is still refused.
  fs.writeFileSync(path.join(dir, 'promises.md'), '# What this change promises\n- x | y | test: the shelf card contract test\n');
  assert.deepEqual(readPromises(dir).errors.map((x) => x.slice(0, 16)), ['P1 needs one " |']);
  // A wrong opening mark does not hide a short test.
  fs.writeFileSync(path.join(dir, 'promises.md'), '# What this change promises\n- [secret] the password never shows | test: foo\n');
  const m = readPromises(dir).errors;
  assert.ok(m.some((x) => /^P1 starts with "\["/.test(x)), m.join('\n'));
  assert.ok(m.includes('P1 needs the test that proves it (at least 8 characters; it has 3)'), m.join('\n'));
  // A plain line that reads well still passes.
  fs.writeFileSync(path.join(dir, 'promises.md'), '# What this change promises\n- The overdue count is a plain number | test: the shelf card contract test\n');
  assert.deepEqual(readPromises(dir).errors, []);
});

test('[C9] a wrong opening mark does not hide thin evidence after "checked:"', () => {
  const dir = path.join(root, 'rests-on');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rests-on.md'), '# What this change rests on\n- [wrong] example | checked: db\n');
  const r = readRestsOn(dir);
  const e = r.errors.join('\n');
  assert.match(e, /L1 starts with "\[" but not with the mark "\[rests on it\]"/, e);
  assert.ok(r.errors.includes('L1 "checked" needs the real sample or file it was checked on (at least 8 characters; it has 2)'), e);
  assert.deepEqual(r.lines, [], 'a refused line is never read as a line of the section');
  // A wrong opening mark and no mark at all: both named.
  fs.writeFileSync(path.join(dir, 'rests-on.md'), '# What this change rests on\n- [wrong] example | looked: db\n');
  const both = readRestsOn(dir).errors.join('\n');
  assert.match(both, /L1 starts with "\["/, both);
  assert.match(both, /L1 has no mark/, both);
  assert.match(both, /L1 needs words after its mark: .* \(at least 8 characters; it has 2\)/, both);
  // No " | " does not hide a wrong opening mark, and a line that reads well still passes.
  fs.writeFileSync(path.join(dir, 'rests-on.md'), '# What this change rests on\n- [wrong] example\n');
  assert.equal(readRestsOn(dir).errors.length, 2);
  fs.writeFileSync(path.join(dir, 'rests-on.md'), '# What this change rests on\n- [rests on it] the late flag is saved | checked: src/shelf.mjs\n');
  assert.deepEqual(readRestsOn(dir).errors, []);
  assert.equal(readRestsOn(dir).lines.length, 1);
});

test('[C10] an open second-look line is sent to siblings.mjs, an open place to places.mjs', () => {
  const dir = path.join(root, 'plan-places');
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(notes, { recursive: true });
  for (const f of ['a.ts', 'b.ts']) fs.writeFileSync(path.join(repo, 'src', f), 'const v = overdueCount(1);\n');
  const places = (p2) => ['# Places that use what this change touches', '', `Repo: ${repo.replace(/\\/g, '/')}`, 'Names: overdueCount', 'Searched: 2026-12-21T00:00:00.000Z', '',
    'P1 · overdueCount · src/a.ts · (file) · lines 1 → C1', `P2 · overdueCount · src/b.ts · (file) · lines 1 → ${p2}`, ''].join('\n');
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the shelf card shows the overdue count\n');
  fs.writeFileSync(path.join(notes, 'siblings.md'), ['# Second look', '', 'S1 · src/b.ts:1 · card — the same count shown another way', ''].join('\n'));
  // Only the S line is open.
  fs.writeFileSync(path.join(notes, 'places.md'), places('C1'));
  let message = '';
  try { savePlan(notes); } catch (error) { message = error.message; }
  assert.match(message, /1 line\(s\) of the second look in siblings\.md are still open: close each one first \(siblings\.mjs --close\): S1/, message);
  assert.doesNotMatch(message, /places\.mjs/, message);
  // A place and an S line: each with its own tool.
  fs.writeFileSync(path.join(notes, 'places.md'), places(''));
  assert.throws(() => savePlan(notes), /^Error: 1 place\(s\) of places\.md are still open: close each one first \(places\.mjs --close\): P2; 1 line\(s\) of the second look in siblings\.md are still open: close each one first \(siblings\.mjs --close\): S1$/);
  const show = spawnSync(process.execPath, [path.join(scripts, 'plan-places.mjs'), '--show', '--notes', notes], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(show.status, 2, show.stdout + show.stderr);
  assert.match(show.stderr, /\(places\.mjs --close\): P2; .*\(siblings\.mjs --close\): S1/, show.stderr);
});

test('[C11] the start after one whose form writes failed half way writes the missing forms, and keeps every file there, an empty one too', async () => {
  const fx = fixture();
  // The third form's write fails (a full disk), on this process's own fs, for this one text only.
  const real = fs.writeFileSync;
  fs.writeFileSync = (file, text, ...rest) => {
    if (text === '# What this change rests on\n') throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    return real(file, text, ...rest);
  };
  let failed;
  try { failed = await start(fx).catch((error) => ({ status: 1, out: error.message })); } finally { fs.writeFileSync = real; }
  assert.notEqual(failed.status, 0, failed.out);
  // The planner emptied one form that was written before the failure.
  fs.writeFileSync(path.join(fx.notes, 'plan-short.md'), '');
  const again = await start(fx);
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /^FORMS in .*: rests-on\.md · promises\.md · before-now\.md — written empty/m, again.out);
  assert.equal(read(fx, 'rests-on.md'), '# What this change rests on\n', 'the form whose write failed is whole, not left empty');
  assert.equal(read(fx, 'plan-short.md'), '', 'an empty file is kept');
  // Every form was written now: one taken away on purpose stays away on a later start.
  fs.rmSync(path.join(fx.notes, 'before-now.md'));
  const later = await start(fx);
  assert.equal(later.status, 0, later.out);
  assert.doesNotMatch(later.out, /^FORMS in/m, later.out);
  assert.equal(fs.existsSync(path.join(fx.notes, 'before-now.md')), false, 'a form deleted on purpose is not brought back');
});

test('[C12] the before / now skeleton holds the table head and its rule, and no behaviour row: one row and the two parts make it pass', async () => {
  const fx = fixture();
  const r = await start(fx);
  assert.equal(r.status, 0, r.out);
  const skeleton = read(fx, 'before-now.md');
  assert.deepEqual(skeleton.split('\n').slice(0, 2), ['| before | now |', '|---|---|'], skeleton);
  // Unfilled, it is still refused, and asks for a row.
  const empty = readBeforeNow(fx.notes, fx.repo).problems.join('\n');
  assert.match(empty, /the table needs its head "\| before \| now \|", the line "\|---\|---\|" and at least one row/, empty);
  // One behaviour row under the rule and the two parts filled: nothing else is asked.
  const filled = skeleton.replace('|---|---|\n', '|---|---|\n| the card showed no count | the card shows the overdue count |\n')
    .replace(`${FILES_LABEL}\n`, `${FILES_LABEL}\n- src/shelf.mjs — counts the overdue loans\n`)
    .replace(`${OUTSIDE_LABEL}\n`, `${OUTSIDE_LABEL}\n- nothing\n`);
  fs.writeFileSync(path.join(fx.notes, 'before-now.md'), filled);
  assert.deepEqual(readBeforeNow(fx.notes, fx.repo).problems, []);
});

test('[C16] right-to-left means a right-to-left letter: Adlam counts, Arabic punctuation and digits alone do not', () => {
  assert.equal(RIGHT_TO_LEFT.test('T3. The tag reads 𞤀𞤣𞤤𞤢𞤥 → C3'), true, 'Adlam letters');
  assert.equal(RIGHT_TO_LEFT.test('T2. 1 كتاب, 2 كتابان → C2'), true, 'Arabic letters');
  assert.equal(RIGHT_TO_LEFT.test('T4. שלום → C4'), true, 'Hebrew letters');
  assert.equal(RIGHT_TO_LEFT.test('T5. Is it due؟ yes، in ٣ days → C5'), false, 'Arabic question mark, comma and digits only');
});
