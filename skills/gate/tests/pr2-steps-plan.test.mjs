// 2026-12-12 (owner, PR 2): what the start and the plan stop print.
//   item 3 (D3): the proof's copies are warmed at the start on one PC too, not only with a second PC;
//   item 5 (D5): the plan is the one stop and the only place for a question; after the go nothing is asked;
//   item 7 (D7): the plan names the linked tickets, and a clash when one names a place or a behaviour of this task;
//   item 9 (D9): the plan names the jobs to start in the background while the owner reads it: warm, build, test brief.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { STEPS } from '../scripts/steps.mjs';
import { repoKey, recordFile } from '../scripts/project.mjs';
// linked-tickets.mjs is new in PR 2. It is loaded here so this file still loads on the code before PR 2, where the plan's
// tests then fail by their own assertions; the parts test asserts the exports first.
const { linkedTickets, linkedLines, readLinked, ownIds, termsOf } = await import('../scripts/linked-tickets.mjs').catch(() => ({}));

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-steps-plan-'))).replace(/\\/g, '/');
process.env.SANAD_STATE_DIR = root + '/state';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function facts(over = {}) {
  return {
    lane: 'small', size: 'small', testsOnly: false, round: 0, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: false, breaks: false },
    open: { places: 0, siblings: 0 }, git: { head: '', clean: true, ahead: 0 }, pins: [], lastPin: null,
    proof: { done: false }, checks: {}, suite: { done: false }, notes: { known: true, all: [], open: [] }, decisions: [],
    ...over,
  };
}
const lines = (id, c, f) => STEPS.find((s) => s.id === id).lines(c, f);
const shown = (ls) => ls.map((l) => (l.plain ? `  ${l.text}` : `  ${l.background ? 'BACKGROUND ' : ''}$ ${l.text}`)).join('\n');

function repoWith(name) {
  const repo = `${root}/${name}`;
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  return repo;
}
function notesWith(name, files) {
  const dir = `${root}/${name}`;
  fs.mkdirSync(dir + '/linked', { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  return dir;
}
const SIDES = [{ name: 'api', cwd: '/r/api', test: 'dotnet test Api.Tests', server: true }, { name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts' }];

// Review F15 (2026-12-12): the warm lines were printed twice, by the start step and by the plan step. Edited: on one PC the
// plan step warms each side (once); with a second PC the start step warms its server sides, as before PR 2, and the plan
// names that instead of a second line.
test('[D3][F15] the proof\'s copies are warmed once, one background line for each side: the plan on one PC, the start with a second PC', () => {
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', size: 'small', sides: SIDES };
  const warmCount = (text) => text.split('\n').filter((l) => /BACKGROUND \$ node \/g\/red-proof\.mjs --repo \S+ --warm /.test(l)).length;
  const startOne = shown(lines('start', c, facts({ has: { lines: false } })));
  const planOne = shown(lines('size', c, facts()));
  assert.equal(warmCount(startOne), 0, 'one PC: the start step prints no warm line\n' + startOne);
  assert.match(planOne, /BACKGROUND \$ node \/g\/red-proof\.mjs --repo \S+ --warm --cwd \/r\/api -- dotnet test Api\.Tests/);
  assert.match(planOne, /BACKGROUND \$ node \/g\/red-proof\.mjs --repo \S+ --warm --cwd \/r\/web -- npx vitest run a\.test\.ts/);
  assert.equal(warmCount(startOne + '\n' + planOne), 2, 'one line per side, in all');
  // With a second PC: its server sides only, at the start, as before; the plan prints no second warm line.
  const two = facts({ has: { lines: false }, switches: { remoteHost: 'pc2' } });
  const startTwo = shown(lines('start', c, two));
  const planTwo = shown(lines('size', c, facts({ switches: { remoteHost: 'pc2' } })));
  assert.match(startTwo, /--warm --cwd \/r\/api -- dotnet test/);
  assert.doesNotMatch(startTwo, /--warm --cwd \/r\/web/);
  assert.equal(warmCount(planTwo), 0, planTwo);
  assert.match(planTwo, /the proof's copies on the second PC: warmed by the start step's background line/);
});

test('[D5][D9] the plan stop is the only place for a question, and names the background jobs: warm, build, test brief', () => {
  const repo = repoWith('plan-repo');
  const notes = notesWith('plan-notes', { 'ticket-text.md': 'ABC-12 Show the due date.\n', 'lines.md': '- [T1] the list shows the due date\n' });
  fs.mkdirSync(path.dirname(recordFile(repoKey(repo).key)), { recursive: true });
  fs.writeFileSync(recordFile(repoKey(repo).key), JSON.stringify({ commands: { build: 'dotnet build App.sln' } }));
  const c = { gate: '/g', repo, notes, base: 'b', engine: 'claude', size: 'small', sides: SIDES };
  const out = shown(lines('size', c, facts()));
  assert.match(out, /the one stop before code, and the only place for a question to the owner; wait for the go/);
  assert.match(out, /After the go no question is asked: for every choice take your pick, or the safe default/);
  assert.match(out, /DECIDED: <choice> — <reason> \(notes\.mjs decide --kind mine\)/);
  assert.match(out, /BACKGROUND \$ node \/g\/red-proof\.mjs --repo \S+ --warm --cwd \/r\/web -- npx vitest run a\.test\.ts/);
  // Review F2 (2026-12-12): edited — the build holds this PC's lock through test-machine-lock.mjs run.
  assert.match(out, new RegExp(`BACKGROUND \\$ cd ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} && node /g/test-machine-lock\\.mjs run -- 'dotnet build App\\.sln'`));
  assert.match(out, new RegExp(`write the test brief now[^\\n]*save it as ${notes.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/test-brief\\.md`));
  // A repository with no saved build command: the plan says so, and prints no build line.
  const bare = repoWith('plan-bare');
  const none = shown(lines('size', { ...c, repo: bare }, facts()));
  assert.match(none, /no build command is saved for this repository/);
  assert.doesNotMatch(none, /BACKGROUND \$ cd /);
});

test('[D7] the plan names no linked ticket when the ticket links to none', () => {
  const notes = notesWith('plan-nolink', { 'ticket-text.md': 'ABC-12 Show the due date.\n', 'lines.md': '- [T1] the list shows the due date\n' });
  const c = { gate: '/g', repo: repoWith('plan-nolink-repo'), notes, base: 'b', engine: 'claude', size: 'small', sides: SIDES };
  assert.match(shown(lines('size', c, facts())), /^ {2}LINKED TICKETS: none$/m);
});

const PLACES = 'Repo: /r\nNames: dueLabel\n\nP1 · dueLabel · src/due.mjs · dueLabel · lines 1 → \n';
test('[D7] a linked ticket that names a place or a ticket line\'s text of this task is a clash at the plan stop', () => {
  const notes = notesWith('plan-link', {
    'ticket-text.md': 'ABC-825 An order with no due date shows "No date".\nRelated: ABC-900, ABC-901\nBlocks ABC-902\n',
    'lines.md': '- [T1] an order with no due date shows "No date"\n',
    'places.md': PLACES,
    'linked/ABC-900.md': 'Rename dueLabel to dateLabel in every list.\n',
    'linked/ABC-901.md': 'When the date is missing, show "No date" in grey.\n',
  });
  const c = { gate: '/g', repo: repoWith('plan-link-repo'), notes, base: 'b', engine: 'claude', size: 'small', sides: SIDES };
  const out = shown(lines('size', c, facts()));
  assert.match(out, /^ {2}LINKED TICKETS: ABC-900, ABC-901, ABC-902 \(this task: ABC-825\)$/m);
  assert.match(out, /CLASH: ABC-900 names dueLabel, place P1 of this task \(src\/due\.mjs\) — say it in the plan, before the go/);
  assert.match(out, /CLASH: ABC-901 names "No date", as ticket line T1 does — say it in the plan, before the go/);
  assert.match(out, new RegExp(`ABC-902: no clash in what is known of it; save its own text as ${notes.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/linked/ABC-902\\.md to check it`));
});

test('[D7] the parts: the task\'s own ID, the terms of a text, and no clash from a line that only names the linked ticket', () => {
  for (const [name, fn] of Object.entries({ linkedTickets, linkedLines, readLinked, ownIds, termsOf })) assert.equal(typeof fn, 'function', `${name} is exported`);
  assert.deepEqual(ownIds('Related: ABC-1\nABC-825 show the date\n'), ['ABC-825']);
  assert.deepEqual(ownIds('no id here'), []);
  assert.deepEqual(termsOf('save() user.roles and "No date", e.g this').sort(), ['"No date"', 'save()', 'user.roles'].sort());
  // T2 names the linked ticket itself: its words are that ticket's, so they make no clash.
  const r = linkedTickets({ ticketText: 'ABC-1 the list\nSee ABC-2\n', linesText: '- [T1] the list shows a count\n- [T2] as ABC-2 says, the "Total" row stays\n' });
  assert.deepEqual(r.linked.map((l) => [l.id, l.clashes.length]), [['ABC-2', 0]]);
  assert.deepEqual(linkedLines(r, '/n'), ['LINKED TICKETS: ABC-2 (this task: ABC-1)', '  ABC-2: no clash in what is known of it; save its own text as /n/linked/ABC-2.md to check it']);
  assert.deepEqual(linkedLines(readLinked('')), ['LINKED TICKETS: none']);
});
