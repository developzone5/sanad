// 2026-12-08 (owner, last fix part 2, A2): "The plan names each place it will fix, and each place with the same fault it
// will not fix, with the reason. Nothing is added after my "go" without asking me. A place with the ticket's own fault is
// part of the ticket, never "outside"."
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planFacts, savePlan } from '../scripts/plan-places.mjs';
import { STEPS, render } from '../scripts/steps.mjs';

const gate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts').replace(/\\/g, '/');
const slash = (p) => p.replace(/\\/g, '/');

// A notes folder with a places list on a real repo folder, and check lines.
function folder(placeLines, checks = ['the role shows in Arabic on the users page', 'the export shows the Arabic role']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'last2-plan-'));
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(notes);
  for (const f of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) fs.writeFileSync(path.join(repo, 'src', f), Array.from({ length: 30 }, (_, i) => `const v${i} = roleLabel(${i});`).join('\n') + '\n');
  writePlaces(notes, repo, placeLines);
  fs.writeFileSync(path.join(notes, 'check.md'), checks.map((c, i) => `C${i + 1}. ${c}`).join('\n') + '\n');
  return { root, repo, notes };
}
function writePlaces(notes, repo, placeLines) {
  fs.writeFileSync(path.join(notes, 'places.md'), ['# Places that use what this change touches', '', `Repo: ${slash(repo)}`, 'Names: roleLabel', 'Searched: 2026-12-08T00:00:00.000Z', '', ...placeLines, ''].join('\n'));
}

const PLAN = [
  'P1 · roleLabel · src/a.ts · (file) · lines 12, 20 → C1',
  'P2 · roleLabel · src/b.ts · (file) · lines 5 → C2',
  'P3 · roleLabel · src/c.ts · (file) · lines 7 → keep: fixing it changes the saved export file format for other teams',
  'P4 · roleLabel · src/d.ts · (file) · lines 3 → none: it reads the role id, never the shown word',
];

test('[A2.1] the plan stop prints WILL FIX and SAME FAULT, NOT FIXED from places.md, names from the file, none: left out', () => {
  const { notes } = folder(PLAN);
  const f = planFacts(notes, { gate });
  assert.equal(f.closed, true);
  assert.deepEqual(f.block, [
    'PLACES IN THE PLAN (copy these lines into the plan, as they are):',
    'WILL FIX: P1 roleLabel src/a.ts:12 → C1',
    'WILL FIX: P2 roleLabel src/b.ts:5 → C2',
    'SAME FAULT, NOT FIXED: P3 roleLabel — fixing it changes the saved export file format for other teams',
  ]);
  // The size step prints the block and the save command; sanad.mjs passes planFacts(notes) as facts.plan.
  const size = STEPS.find((s) => s.id === 'size');
  const c = { gate, repo: '/r', notes: slash(notes), base: 'origin/staging' };
  const out = render([size], c, { plan: f, has: { size: false } }).join('\n');
  assert.match(out, /^ {4}WILL FIX: P1 roleLabel src\/a\.ts:12 → C1$/m);
  assert.match(out, /^ {4}SAME FAULT, NOT FIXED: P3 roleLabel — fixing it changes the saved export file format for other teams$/m);
  assert.ok(out.includes(`$ node ${gate}/plan-places.mjs --save --notes ${slash(notes)}`), out);
});

// A sibling line of the second look is closed with the place that carries it (S<k> → P<n>, siblings.mjs openReason).
test('[A2.1] a place a second-look sibling line points at is marked (second look S<k>), fixed or kept; an open S line holds the block', () => {
  const { notes } = folder(PLAN);
  const sib = (s1, s2) => ['# Second look', '', 'S1 · src/b.ts:5 · badge — the same English role word → ' + s1, 'S2 · src/c.ts:7 · export header — the same English role word → ' + s2, ''].join('\n');
  fs.writeFileSync(path.join(notes, 'siblings.md'), sib('P2', 'P3'));
  const f = planFacts(notes, { gate });
  assert.deepEqual(f.block, [
    'PLACES IN THE PLAN (copy these lines into the plan, as they are):',
    'WILL FIX: P1 roleLabel src/a.ts:12 → C1',
    'WILL FIX: P2 roleLabel src/b.ts:5 (second look S1) → C2',
    'SAME FAULT, NOT FIXED: P3 roleLabel (second look S2) — fixing it changes the saved export file format for other teams',
  ]);
  // A sibling line with no outcome yet: no block.
  fs.writeFileSync(path.join(notes, 'siblings.md'), sib('P2', ''));
  assert.equal(planFacts(notes, { gate }).closed, false);
  assert.deepEqual(planFacts(notes, { gate }).block, []);
});

test('[A2.1] no block while a place of places.md is still open', () => {
  const { notes } = folder([...PLAN.slice(0, 3), 'P4 · roleLabel · src/d.ts · (file) · lines 3 → ']);
  const f = planFacts(notes, { gate });
  assert.equal(f.closed, false);
  assert.deepEqual(f.block, []);
  assert.throws(() => savePlan(notes), /1 place\(s\) of places\.md are still open/);
});

// Review by Codex (2026-12-08): the owner answers "Yes, include it" for P3 and again for P4. The printed decide command
// for P4 must write its own record, or P4 stays asked after the owner's yes.
test('[A2.2] the same owner words for two added places are two decisions, and both asks close', () => {
  const { notes, repo } = folder(PLAN);
  savePlan(notes);
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the role shows in Arabic on the users page\nC2. the export shows the Arabic role\nC3. the badge shows the Arabic role\n');
  writePlaces(notes, repo, [PLAN[0], PLAN[1], 'P3 · roleLabel · src/c.ts · (file) · lines 7 → C2', 'P4 · roleLabel · src/d.ts · (file) · lines 3 → C3']);
  const t = path.join(notes, 'session.jsonl');
  fs.writeFileSync(t, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Yes, include it' }, timestamp: '2026-12-08T09:00:00.000Z' }) + '\n');
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^CLAUDE_|^SANAD_/.test(k)) delete env[k];
  for (const p of ['P3', 'P4']) {
    const r = spawnSync(process.execPath, [`${gate}/notes.mjs`, 'decide', '--kind', 'outside', '--question', `${p} roleLabel was not in the plan`, '--words', 'Yes, include it', '--notes', notes, '--transcript', t], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^DECIDED: D\d+ · outside/m, `${p}: ${r.stdout}`);
  }
  assert.deepEqual(planFacts(notes, { gate }).asks, []);
});

test('[A2.2][A2.3] after the go a place closed with a NEW check line, or a keep: place fixed, is asked; a caller place closed with a planned check line is not', () => {
  const { notes, repo } = folder(PLAN);
  const r = spawnSync(process.execPath, [`${gate}/plan-places.mjs`, '--save', '--notes', notes], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PLAN SAVED: 2 place\(s\) to fix, 1 with the same fault not fixed/);
  const saved = JSON.parse(fs.readFileSync(path.join(notes, 'plan-places.json'), 'utf8'));
  assert.deepEqual(saved.willFix.map((p) => `${p.n} ${p.name} ${p.file}`), ['1 roleLabel src/a.ts', '2 roleLabel src/b.ts']);
  assert.deepEqual(saved.notFixed.map((p) => `${p.n} ${p.file} ${p.reason}`), ['3 src/c.ts fixing it changes the saved export file format for other teams']);
  // After the go: a new check line C3 closes P4; P3 (keep:) is fixed now; P5, a caller the planned fix opened, is closed
  // with the planned C1; P6, another new caller, is closed none:.
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the role shows in Arabic on the users page\nC2. the export shows the Arabic role\nC3. the badge shows the Arabic role\n');
  writePlaces(notes, repo, [PLAN[0], PLAN[1], 'P3 · roleLabel · src/c.ts · (file) · lines 7 → C2', 'P4 · roleLabel · src/d.ts · (file) · lines 3 → C3',
    'P5 (new) · roleLabel · src/a.ts · (file) · lines 25 → C1', 'P6 (new) · roleLabel · src/b.ts · (file) · lines 9 → none: a caller that passes the id only']);
  const check = spawnSync(process.execPath, [`${gate}/plan-places.mjs`, '--check', '--notes', notes], { encoding: 'utf8' });
  assert.equal(check.status, 1, check.stderr);
  // 2026-12-12 (PR 2 item 5, D5): no longer asked mid-task; the safe default and its record command are printed.
  const asks = check.stdout.split('\n').filter((l) => l.startsWith('DECIDE, DO NOT ASK:'));
  assert.deepEqual(asks, [
    'DECIDE, DO NOT ASK: P3 roleLabel was not in the plan you said go to (src/c.ts:7; the plan left it with keep:, and it is fixed now)',
    'DECIDE, DO NOT ASK: P4 roleLabel was not in the plan you said go to (src/d.ts:3; closed with C3, a check line the plan did not hold)',
  ]);
  assert.ok(check.stdout.includes(`then record it for the end list: node ${gate}/notes.mjs decide --kind mine --words "P4 roleLabel added after the go: fixed, it has the ticket's own fault" --why "<why>" --notes ${slash(notes)}`), check.stdout);
  // `next` prints them once the size is saved (the go was given).
  const f = planFacts(notes, { gate });
  const out = render([], { gate, repo: '/r', notes: slash(notes) }, { plan: f, has: { size: true } }).join('\n');
  assert.match(out, /^DECIDE, DO NOT ASK: P4 roleLabel was not in the plan you said go to/m);
  // The owner's words naming P3 and P4 answer them.
  fs.writeFileSync(path.join(notes, 'decisions.json'), JSON.stringify({ version: 1, decisions: [{ id: 'D1', kind: 'outside', question: 'P3 roleLabel was not in the plan', words: 'yes fix it too', notes: [] }, { id: 'D2', kind: 'outside', question: 'P4 roleLabel was not in the plan', words: 'fine, add the badge', notes: [] }] }));
  const after = spawnSync(process.execPath, [`${gate}/plan-places.mjs`, '--check', '--notes', notes], { encoding: 'utf8' });
  assert.equal(after.status, 0, after.stdout);
  assert.equal(after.stdout, 'PLAN PLACES: nothing added after the go\n');
});

// The second look's OUTSIDE PR line on a place with the ticket's own fault is refused.
function second(placeLines, report) {
  const dirs = folder(placeLines);
  fs.writeFileSync(path.join(dirs.notes, 'siblings-brief.md'), '# Sibling check — before code\n');
  fs.writeFileSync(path.join(dirs.notes, 'siblings-report.md'), report.join('\n') + '\n');
  return { ...dirs, run: spawnSync(process.execPath, [`${gate}/siblings.mjs`, '--record', path.join(dirs.notes, 'siblings-report.md'), '--notes', dirs.notes], { encoding: 'utf8' }) };
}
const NEVER_OUTSIDE = "this place has the ticket's own fault: it is part of the ticket — fix it (→ C<n>) or keep it with a reason (→ keep: …), never OUTSIDE";

test('[A2.4] siblings --record refuses an OUTSIDE PR line on a place closed with a check line or keep:', () => {
  for (const [line, spot] of [['P1 · roleLabel · src/a.ts · (file) · lines 12 → C1', 'src/a.ts:12'], ['P1 · roleLabel · src/a.ts · (file) · lines 12 → keep: fixing it changes the saved export file format', 'src/a.ts:12']]) {
    const { run, notes } = second([line], ['SIBLINGS: none', `OUTSIDE PR: ${spot} — the role word is English here`, 'SAME JOB: none']);
    assert.equal(run.status, 2, run.stdout);
    assert.ok(run.stderr.includes(`OUTSIDE PR: ${spot} — ${NEVER_OUTSIDE} (P1 ((file)) is closed `), run.stderr);
    assert.equal(fs.existsSync(path.join(notes, 'siblings.md')), false, 'nothing is written');
  }
});

test('[A2.4] siblings --record refuses an OUTSIDE PR line on the line of a SIBLING; another fault on a none: other fault place is kept', () => {
  const { run } = second(['P1 · roleLabel · src/a.ts · (file) · lines 12 → C1'], ['SIBLING: src/b.ts:5 · badge — the same English word', 'OUTSIDE PR: src/b.ts:5 — the badge word', 'SAME JOB: none']);
  assert.equal(run.status, 2, run.stdout);
  assert.ok(run.stderr.includes(`OUTSIDE PR: src/b.ts:5 — ${NEVER_OUTSIDE} (S1 names the same line as a sibling)`), run.stderr);
  const ok = second(['P1 · roleLabel · src/a.ts · (file) · lines 12 → none: other fault — a missing tooltip, not the role word'], ['SIBLINGS: none', 'OUTSIDE PR: src/a.ts:12 — a missing tooltip', 'SAME JOB: none']);
  assert.equal(ok.run.status, 0, ok.run.stderr);
  assert.match(fs.readFileSync(path.join(ok.notes, 'siblings.md'), 'utf8'), /^- OUTSIDE PR: src\/a\.ts:12 — a missing tooltip$/m);
  // Closed later with a check line, the recorded OUTSIDE line makes --check open.
  writePlaces(ok.notes, ok.repo, ['P1 · roleLabel · src/a.ts · (file) · lines 12 → C1']);
  const chk = spawnSync(process.execPath, [`${gate}/siblings.mjs`, '--check', path.join(ok.notes, 'siblings.md'), '--places', path.join(ok.notes, 'places.md')], { encoding: 'utf8' });
  assert.equal(chk.status, 1, chk.stdout + chk.stderr);
  assert.ok(chk.stdout.includes(`OPEN: OUTSIDE src/a.ts:12 — ${NEVER_OUTSIDE} (P1 ((file)) is closed C1); take the line out of the OUTSIDE list of siblings.md`), chk.stdout);
});

// Review by Codex (2026-12-08): one function holds the ticket's fault (fixed, C1) and an unrelated one. The unrelated
// fault is written "other fault —" and stays outside; the refusal names that way out.
test('[A2.4] an OUTSIDE line whose why starts "other fault —" stays outside, on a place fixed in this task', () => {
  const { run, notes } = second(['P1 · roleLabel · src/a.ts · (file) · lines 12 → C1'], ['SIBLINGS: none', 'OUTSIDE PR: src/a.ts:14 — other fault — the export date is in the wrong time zone', 'SAME JOB: none']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(fs.readFileSync(path.join(notes, 'siblings.md'), 'utf8'), /^- OUTSIDE PR: src\/a\.ts:14 — other fault — the export date is in the wrong time zone$/m);
  const chk = spawnSync(process.execPath, [`${gate}/siblings.mjs`, '--check', path.join(notes, 'siblings.md'), '--places', path.join(notes, 'places.md')], { encoding: 'utf8' });
  assert.doesNotMatch(chk.stdout, /OPEN: OUTSIDE/, chk.stdout);
  const refused = second(['P1 · roleLabel · src/a.ts · (file) · lines 12 → C1'], ['SIBLINGS: none', 'OUTSIDE PR: src/a.ts:12 — the role word', 'SAME JOB: none']);
  assert.ok(refused.run.stderr.includes('if it is another fault in the same place, start its why with "other fault —"'), refused.run.stderr);
});
