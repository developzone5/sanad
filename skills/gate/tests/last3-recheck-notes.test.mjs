// 2026-12-09 (owner): "one small follow-up PR ... fix notes 1, 2, 4, 6, 7, 8, 9, 10 and 11 of REVIEW-ANSWERS-2.md, each with
// a test that fails first." And: "The CI of merged PR #100 failed on main, in the gate suite step ... fix them first, in this
// same follow-up PR." Each test below fails on e6a02c2 (main after PR #100).
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEPS, due, render, roundPlan } from '../scripts/steps.mjs';
import { main, ciRunsSuite, fixFilesOf } from '../scripts/sanad.mjs';
import * as notes from '../scripts/notes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const notesTool = path.join(here, '..', 'scripts', 'notes.mjs');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// ---- the steps (notes 1, 4, 11) ----
const pin = (n, kind = 'full') => ({ round: n, kind, commit: 'h' + n, ref: 'refs/sanad/review/t/' + n });
function facts(over = {}) {
  return {
    lane: 'small', size: 'small', testsOnly: false, round: 1, stop: 3, base: 'origin/staging',
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
    git: { head: 'h1', headTree: 't1', tree: 't1', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [pin(1)], lastPin: pin(1), pinAtHead: true, reviewReported: true,
    proof: { done: true, early: false, breaks: 0, entries: 1, progress: [], logs: [] },
    checks: { beforeProof: true, full: true }, suite: { done: true, receipt: {}, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h1', ...over,
  };
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const stepText = (id, f = facts()) => STEPS.find((s) => s.id === id).lines(ctx, f).map((l) => l.text).join('\n');

// Note 1 (Blocker): a Big re-check that ended with one owner Question printed the partial proof for ever, while the
// Question waited for the whole proof.
test('note 1: on Big, a re-check that ended with one owner Question gets the whole proof, not the partial one', () => {
  const q = { n: 7, kind: 'Question', text: 'should the export ship in this change too?' };
  const big = { ...ctx, size: 'big', lane: 'big' };
  const f = facts({ lane: 'big', size: 'big', round: 2, pins: [pin(1), pin(2, 'recheck')], lastPin: pin(2, 'recheck'), git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false }, selfRead: 'h2',
    proof: { done: false, early: false, breaks: 0, entries: 1, progress: [], logs: [], breaksEver: true }, checks: { beforeProof: true, full: false },
    notes: { known: true, all: [q], open: [q] }, suite: { done: false, receipt: null, ci: '', mark: '', focusedRuns: [], focusedEach: [] } });
  const plan = roundPlan(big, f);
  const proof = plan.lines.filter((l) => l.step === 'proof').map((l) => l.text);
  assert.equal(proof.length, 1, JSON.stringify(plan));
  assert.doesNotMatch(proof[0], /--changed-since/, 'the whole proof, so the end list can be asked after it');
  assert.match(proof[0], /--breaks \/n\/breaks\.json --then-green --strict-tests/);
  // A Bug still open after the re-check: the answer comes first, as before.
  const bug = { n: 8, kind: 'Bug', text: 'the date is a day off' };
  assert.match(roundPlan(big, { ...f, notes: { known: true, all: [q, bug], open: [q, bug] } }).waits.join('\n'), /1 note\(s\) still to fix and answer \(notes\.mjs answer\): NOTE 8/);
});

// Note 4 (Bug): with a Bug and an undoable Question open, the notes step said "ask at once" and "after the re-check".
test('note 4: the notes step and the end-list line both say that ask at once (loop.md:64) wins for such a Question', () => {
  const q = { n: 2, kind: 'Question', text: 'drop the old export button? it cannot be undone after the release' };
  const bug = { n: 3, kind: 'Bug', text: 'the date is a day off' };
  const f = facts({ notes: { known: true, all: [q, bug], open: [q, bug] } });
  const wins = /ask at once \(loop\.md:64\) wins over (?:the end-list wait|this wait), also when a Bug is open beside it/;
  const step = stepText('notes', f).split('\n');
  assert.match(step.find((l) => l.startsWith('the note check on the open notes')), /Which wins: for such a Question, ask at once \(loop\.md:64\) wins over the end-list wait, also when a Bug is open beside it$/);
  const end = step.find((l) => l.startsWith('FOR THE END LIST'));
  assert.match(end, /asked once the proof and the re-check are done\. Which wins: a Question whose choice cannot be undone, adds or removes what a user sees beyond the ticket, or has no pick is asked at once instead \(notes\.mjs ask --now\): ask at once \(loop\.md:64\) wins over this wait, also when a Bug is open beside it$/);
  assert.equal(render(due(f), ctx, f).filter((l) => wins.test(l)).length, 2, 'both places, in what next prints');
});

// Note 11 (Bug): a sibling field named $state was printed unquoted, and bash expanded it.
test('note 11: the printed --names is one quoted word, and bash keeps $state as written', () => {
  const text = stepText('places-closed', facts({ open: { places: 1, siblings: 2 }, siblingAdds: [{ n: 1, name: '$state' }, { n: 2, name: 'card' }] }));
  const line = text.split('\n').find((l) => l.includes('places.mjs --repo'));
  assert.ok(line.includes("--names '$state,card' --out /n/places.md"), line);
  const word = line.slice(line.indexOf('--names ') + 8, line.indexOf(' --out'));
  const r = spawnSync('bash', ['-c', `printf %s ${word}`], { encoding: 'utf8', windowsHide: true, env: { ...process.env, state: 'EXPANDED' } });
  assert.equal(r.stdout, '$state,card');
});

// ---- the re-check answer (note 2) ----
function pinnedRepo() {
  const repo = tmp('last3-r-');
  gitIn(repo, 'init', '-q');
  fs.mkdirSync(path.join(repo, 'src'));
  const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(repo, 'src', 'Page.tsx'), body.join('\n') + '\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'a');
  const reviewed = gitIn(repo, 'rev-parse', 'HEAD');
  body[20] = 'changed once';
  fs.writeFileSync(path.join(repo, 'src', 'Page.tsx'), body.join('\n') + '\n');
  gitIn(repo, 'commit', '-q', '-am', 'b');
  const checked = gitIn(repo, 'rev-parse', 'HEAD');
  const dir = tmp('last3-p-');
  const old = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: reviewed, at: old }, { kind: 'recheck', commit: checked, at: old }] }));
  // The re-check of `checked` failed: it still finds the copy at the note's place.
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: FAIL\nNOTES:\nGap | src/Page.tsx:20 | N1 translateRole is still a copy\nEND NOTES\n');
  return { repo, dir, body };
}
const answer = (repo, dir, report) => {
  try { return { code: 0, out: execFileSync(process.execPath, [notesTool, 'answer', '--fixed', 'N1', '--what', 'translateRole now calls roleLabel, no behavior change', '--no-behavior', '--notes', dir, '--repo', repo, '--reports', report], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; }
};

// Note 2 (Blocker): after a failed re-check the builder fixed the copy in a new commit; the old FAIL report made
// `answer --no-behavior` refuse without the wait record, so the note held its own next re-check.
test('note 2: a failed re-check of an older commit records the note as waiting for the next re-check', () => {
  const { repo, dir, body } = pinnedRepo();
  const report = path.join(dir, 'fresh-review.md');
  fs.writeFileSync(report, 'RECOMMEND: FAIL\n\nNOTES:\nGap | src/Page.tsx:20 | translateRole is a copy of roleLabel | one helper\nEND NOTES\n\nNOT VERIFIED: none\n');
  const note = { n: 1, text: 'src/Page.tsx:20 | translateRole is a copy of roleLabel | one helper' };
  // At the re-checked commit itself the FAIL stands: no wait.
  assert.match(notes.noBehaviorWhy(dir, note, repo), /^the re-check report does not say RECOMMEND: PASS$/);
  const same = answer(repo, dir, report);
  assert.equal(same.code, 1, same.out);
  assert.doesNotMatch(same.out, /WAITS FOR THE RE-CHECK/);
  // The builder fixes it in a new commit: HEAD is past the re-check pin.
  body[19] = 'translateRole calls roleLabel';
  fs.writeFileSync(path.join(repo, 'src', 'Page.tsx'), body.join('\n') + '\n');
  gitIn(repo, 'commit', '-q', '-am', 'c');
  assert.match(notes.noBehaviorWhy(dir, note, repo), /^the re-check report is of an older commit \([0-9a-f]{12}\), not HEAD \([0-9a-f]{12}\): the next re-check reads this fix; once it reports, answer again$/);
  const moved = answer(repo, dir, report);
  assert.equal(moved.code, 1, moved.out);
  assert.match(moved.out, /^WAITS FOR THE RE-CHECK: NOTE 1 — the proof and the re-check go on; once the re-check reports, run this answer again$/m);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, notes.RECHECK_WAIT), 'utf8')).notes.map((w) => w.n), [1]);
  // A PASS report that names the note again, at an older commit: the same wait.
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: PASS\nNOTES:\nGap | src/Page.tsx:20 | still a copy\nEND NOTES\n');
  assert.match(notes.noBehaviorWhy(dir, note, repo), /^the re-check report is of an older commit/);
});

// ---- the CI files (notes 6, 7, 8, 9) ----
function ciRepo(yml) {
  const repo = tmp('last3-ci-');
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.github', 'workflows', 'w.yml'), yml);
  return repo;
}
const job = (on, run = 'npx vitest run') => `${on}\njobs:\n  web:\n    steps:\n      - run: ${run}\n        working-directory: web\n`;
const runs = (yml, base = 'origin/staging') => ciRunsSuite(ciRepo(yml), 'web', base).runs;

test('note 6: a trigger in the flow form keeps its branch filter', () => {
  assert.equal(runs(job('on:\n  push: {branches: [main]}')), false, 'a push only to main');
  assert.equal(runs(job('on:\n  pull_request: {branches: [main]}')), false, 'a PR into main only');
  assert.equal(runs(job('on:\n  pull_request: {branches: [main, staging]}')), true, 'a PR into staging');
  assert.equal(runs(job('on:\n  pull_request: {branches-ignore: [staging]}')), false, 'the base ignored');
  assert.equal(runs(job('on:\n  push: {}')), true, 'a push with no filter');
});

test('note 7: a push that runs on tags only does not run on the task\'s branch', () => {
  assert.equal(runs(job("on:\n  push:\n    tags: ['v*']")), false, 'tags, the block form');
  assert.equal(runs(job('on:\n  push: {tags: [v1]}')), false, 'tags, the flow form');
  assert.equal(runs(job("on:\n  push:\n    tags-ignore: ['v*']")), false, 'tags-ignore');
  assert.equal(runs(job('on:\n  push:\n    paths: [web/**]')), true, 'a paths filter alone still runs on a branch push');
});

test('note 8: a test file or filter of another language runs part of the suite; a project or solution is whole', () => {
  for (const run of ['pytest tests/test_smoke.py', 'pytest tests/smoke_test.py', 'python -m pytest tests/test_a.py::test_x', 'go test ./pkg/foo_test.go',
    'go test -run TestX ./...', 'mvn test -Dtest=FooTest', 'gradle test --tests FooTest', 'dotnet test Api.Tests/FooTests.cs', 'bundle exec rspec spec/a_spec.rb && npm test -- x_spec.rb']) {
    assert.equal(runs(job('on: pull_request', run)), false, run);
  }
  for (const run of ['pytest', 'go test ./...', 'dotnet test Api/Api.Tests.csproj', 'dotnet test Api/Api.sln -c Release', 'npx vitest run']) {
    assert.equal(runs(job('on: pull_request', run)), true, run);
  }
});

test('note 9: every line of the run is read, and a step key after a run block still counts', () => {
  const step = (lines) => `on: pull_request\njobs:\n  web:\n    steps:\n${lines}`;
  assert.equal(runs(step('      - run: |\n          npm ci\n          npx vitest run \\\n            smoke.test.ts\n        working-directory: web\n')), false, 'a test file on the backslash line');
  assert.equal(runs(step('      - run: >\n          npx vitest run\n          smoke.test.ts\n        working-directory: web\n')), false, 'a folded block');
  assert.equal(runs(step('      - run: npx vitest run\n          smoke.test.ts\n        working-directory: web\n')), false, 'a plain value on two lines');
  assert.equal(runs(step('      - run: |\n          npm ci\n          npx vitest run\n        working-directory: web\n')), true, 'the whole suite, then the step\'s folder');
  assert.equal(runs(step('      - name: t\n        run: |\n          npx vitest run\n        working-directory: web\n')), true, 'the run key below the name');
});

// ---- the fix files (note 10) ----
test('note 10: a new fix file whose folder is a file at the top is stored from the side\'s folder', () => {
  const top = tmp('last3-ff-');
  fs.writeFileSync(path.join(top, 'config'), 'a root file named config\n');
  fs.mkdirSync(path.join(top, 'web', 'config'), { recursive: true });
  assert.deepEqual(fixFilesOf(top, path.join(top, 'web'), 'config/new.ts'), ['web/config/new.ts']);
  assert.throws(() => fixFilesOf(top, path.join(top, 'web'), 'config/deeper/new.ts'), /no such file, and its folder is found neither from the repository top/);
});

// ---- every path in a printed command is quoted (2026-12-09, owner; speed part 3 owner list, item 6) ----
// The words bash makes of a printed command, without running it: single quotes, double quotes, backslash, blanks.
function shellWords(line) {
  const out = [];
  let cur = null;
  for (let i = 0; i < line.length;) {
    const ch = line[i];
    if (/\s/.test(ch)) { if (cur !== null) out.push(cur); cur = null; i++; continue; }
    cur = cur ?? '';
    if (ch === "'") { const j = line.indexOf("'", i + 1); assert.ok(j > i, `an open quote: ${line}`); cur += line.slice(i + 1, j); i = j + 1; continue; }
    if (ch === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') { if (line[j] === '\\' && /[$`"\\]/.test(line[j + 1] || '')) { cur += line[j + 1]; j += 2; } else cur += line[j++]; }
      assert.ok(j < line.length, `an open quote: ${line}`);
      i = j + 1; continue;
    }
    if (ch === '\\' && i + 1 < line.length) { cur += line[i + 1]; i += 2; continue; }
    cur += ch; i++;
  }
  if (cur !== null) out.push(cur);
  return out;
}
// A path of these folders cut at its space leaves a word that ends in /my.
const SPACED = { gate: 'C:/tools/my gate', repo: 'C:/work/my repo', notes: 'C:/work/my notes/due' };
const cutWords = (line) => shellWords(line).filter((w) => /(?:^|\/)my$/.test(w));
const fromNode = (s) => { const i = s.indexOf('node '); return i < 0 ? s : s.slice(i); };

test('every path in a printed command is one word with a notes folder that has a space; the PR command\'s --body-file first', async () => {
  const { shipSteps } = await import('../scripts/notes.mjs');
  const repo = tmp('last3-ship-');
  gitIn(repo, 'init', '-q', '-b', 'fix/x'); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'fix(x): one');
  const pr = shipSteps({ repo, base: 'origin/staging', notes: SPACED.notes }).find((l) => /gh pr create/.test(l));
  const words = shellWords(pr.trim());
  assert.equal(words[words.indexOf('--body-file') + 1], `${SPACED.notes}/pr-body.md`, pr);

  const lines = [];
  // The steps: every command line of every step, on a few states.
  const c = { ...ctx, ...SPACED, size: 'big', lane: 'big', sides: [{ name: 'page', cwd: `${SPACED.repo}/web`, test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
  const states = [facts(), facts({ lane: 'big', size: 'big', has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false } }),
    facts({ open: { places: 1, siblings: 1 }, siblingAdds: [{ n: 1, name: 'card' }] }),
    facts({ lane: 'big', size: 'big', proof: { done: false, early: false, breaks: 1, entries: 2, progress: [], logs: [], withBreaks: true, oldStuck: true, oldBlocking: [{ command: 'x', why: 'y' }] }, checks: { beforeProof: true, full: false } })];
  for (const f of states) for (const s of STEPS) { let got = []; try { got = s.lines(c, f) || []; } catch { got = []; } for (const l of got) if (l && !l.plain) lines.push(l.text); }
  // The tools' own printed commands.
  const pre = await import('../scripts/pre-review.mjs');
  lines.push(fromNode(pre.placesWithout('SIZE: small', SPACED.repo).result.out), fromNode(pre.siblingsWithout('SIZE: small', SPACED.repo).result.out).split(';')[0]);
  for (const name of ['break plan', 'places', 'one job']) for (const out of ['no test command', 'break "a b" matches 0 time(s) in src/a.mjs; it must match exactly once', 'x']) {
    for (const l of pre.fixLines([{ name, code: 1, out }], { repo: SPACED.repo, base: 'origin/staging', notes: SPACED.notes })) for (const part of fromNode(l).split(' ; ')) lines.push(part);
  }
  const brief = await import('../scripts/review-brief.mjs');
  lines.push(fromNode(brief.placesRefusal({ measured: 'small', list: '', file: '', checkCount: 0, repo: SPACED.repo })));
  const { pipedLine } = await import('../scripts/evidence.mjs');
  lines.push(fromNode(pipedLine(`${SPACED.gate}/evidence.mjs`, `${SPACED.notes}/evidence/suite.json`)));
  lines.push(...shipSteps({ repo, base: 'origin/staging', notes: SPACED.notes }).filter((l) => /^\s+(?:git|gh) /.test(l)).map((l) => l.trim()));

  assert.ok(lines.length > 30, `${lines.length} commands read`);
  assert.ok(lines.some((l) => shellWords(l).some((w) => w.includes('my notes/due'))), 'the spaced notes folder is in the commands');
  for (const l of lines) assert.deepEqual(cutWords(l), [], `a path cut at its space: ${l}`);
});

// ---- the Big walk (a printed fix that could not run) ----
// The sixth walk: after the fix of the first review the break plan was made again with the printed FIX line, whose
// `--repo C:\Users\...` lost every backslash in Git Bash.
test('the Big walk: a printed FIX line keeps a Windows repo path whole when bash runs it', async () => {
  const { fixLines } = await import('../scripts/pre-review.mjs');
  for (const repo of ['C:\\Users\\Asus\\walk\\shop', 'C:\\My Work\\shop']) {
    const [line] = fixLines([{ name: 'break plan', code: 1, out: 'RED-PROOF: break "x" matches 0 time(s) in src/due.mjs' }], { repo, base: 'origin/staging', notes: 'C:\\n' });
    const word = /--repo ('[^']*'|\S+)/.exec(line)[1];
    const r = spawnSync('bash', ['-c', `printf %s ${word}`], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.stdout, repo.replace(/\\/g, '/'), line);
  }
});

// The same walk: `breaks.mjs add` made a second break of the test and kept the stale one, so the check failed again.
test('the Big walk: a break whose line the fix changed is rewritten in place by the printed FIX line', async () => {
  const { fixLines } = await import('../scripts/pre-review.mjs');
  const [line] = fixLines([{ name: 'break plan', code: 1, out: 'RED-PROOF: break "an order with no due date shows No date" matches 0 time(s) in src/due.mjs; it must match exactly once. Nothing changed.' }], { repo: '/r', base: 'origin/staging', notes: '/n' });
  assert.match(line, /^FIX break plan: rewrite each break named above in place, on the code as it is now \(add would keep the old one\): node \S+\/breaks\.mjs replace --breaks \/n\/breaks\.json --repo \/r --file src\/due\.mjs --line <n> --put-file <file> --must-fail 'an order with no due date shows No date'$/);
  const [other] = fixLines([{ name: 'break plan', code: 1, out: 'a new test has no break' }], { repo: '/r', base: 'origin/staging', notes: '/n' });
  assert.match(other, /breaks\.mjs add --breaks \/n\/breaks\.json --repo \/r --file <f>/, 'another failure keeps the add line');
});

// The same walk: the fix round added a test that only the old code proved red. The whole proof passed, yet the older
// proof entry still blocked it (on the break plan the old code never counts), and next printed the same proof for ever.
test('the Big walk: a proof that passed while an older entry still blocks it is not printed again; the add-a-break line is', () => {
  const why = 'src/due.test.mjs: the file changed, and 1 of its 2 tests today are in no newer passing entry: "[C1] an empty due date shows No date"';
  const big = { ...ctx, size: 'big', lane: 'big' };
  const f = facts({ lane: 'big', size: 'big', round: 2, pins: [pin(1), pin(2, 'recheck')], lastPin: pin(2, 'recheck'), git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    proof: { done: false, early: false, breaks: 1, entries: 2, progress: [], logs: [], breaksEver: true, withBreaks: true, oldStuck: true, oldBlocking: [{ command: 'npx vitest run a.test.ts', why }] },
    checks: { beforeProof: true, full: false }, suite: { done: false, receipt: null, ci: '', mark: '', focusedRuns: [], focusedEach: [] }, selfRead: 'h2' });
  const last = stepText('last-round', f);
  assert.doesNotMatch(last, /red-proof\.mjs/, 'the same proof gives the same answer');
  assert.match(last, /an older proof entry still blocks it: .*"\[C1\] an empty due date shows No date"\. The same proof gives the same answer/);
  assert.match(last, /breaks\.mjs add --breaks \/n\/breaks\.json --repo \/r --file FILE --line N --put-file REPLACEMENT-FILE --must-fail TITLE/);
  const plan = roundPlan(big, f);
  assert.equal(plan.lines.filter((l) => l.step === 'proof').length, 0, JSON.stringify(plan));
  assert.match(plan.waits.join('\n'), /the proof passed on this code, but an older proof entry still blocks it/);
  // Once a break is added after that pass (oldStuck false), the whole proof is printed again.
  assert.match(stepText('last-round', { ...f, proof: { ...f.proof, oldStuck: false } }), /red-proof\.mjs .*--then-green --strict-tests/);
  // A path without the break plan (Small) keeps its proof line: "add a break" is no advice there.
  const small = stepText('last-round', { ...f, lane: 'small', size: 'small' });
  assert.match(small, /red-proof\.mjs /);
  assert.doesNotMatch(small, /breaks\.mjs add/);
});

// ---- a host with report files and no session log (2026-12-09, owner; speed part 1 owner list item 2, note 3) ----
test('Codex host: the round reads the notes of the report files, a fixed Bug reads as fixed, and the end list waits for the re-check', async () => {
  const repo = tmp('last3-codex-repo-'), dir = tmp('last3-codex-notes-'), projects = tmp('last3-codex-projects-');
  gitIn(repo, 'init', '-q', '-b', 'fix/x'); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'fix(x): one');
  const head = gitIn(repo, 'rev-parse', 'HEAD');
  const BUG = 'Bug | src/a.mjs:1 | an empty name | shows "undefined" and not "No name"';
  const report = (bug) => `RECOMMEND: ${bug ? 'FAIL' : 'PASS'}\n\nNOTES:\n${bug ? BUG : 'none'}\nEND NOTES\n\nNOT VERIFIED: none\n`;
  fs.writeFileSync(path.join(dir, 'codex-review.md'), report(true));
  const before = process.env.SANAD_PROJECTS_DIR;
  process.env.SANAD_PROJECTS_DIR = projects;   // no session log of this repository anywhere
  try {
    // The notes are read from the folder's report files: the round no longer waits for them.
    let list;
    assert.doesNotThrow(() => { list = notes.sessionNotes({ repo, notes: dir }); }, 'the notes of the folder\'s report files are read');
    assert.equal(list.source, 'reports');
    assert.deepEqual(list.map((n) => [n.n, n.kind, n.state]), [[1, 'Bug', 'open']]);
    // The fix is answered as the printed steps say; the answer is saved in the notes folder.
    const r = spawnSync(process.execPath, [notesTool, 'answer', '--fixed', 'N1', '--what', 'an empty name shows No name, with its test', '--repo', repo, '--notes', dir], { encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_PROJECTS_DIR: projects } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /^SAVED: 1 answer\(s\) in .*report-answers\.json/m);
    list = notes.sessionNotes({ repo, notes: dir });
    assert.equal(list[0].state, 'fixed', 'a fixed Bug no longer reads as open');
    // The round's facts read the same list: the notes are known and nothing is open.
    fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ pins: [{ round: 1, kind: 'full', commit: head, at: new Date(Date.now() - 60000).toISOString() }] }));
    const s = await import('../scripts/sanad.mjs');
    await s.loadNotesTools();
    const f = s.readFacts({ repo, notes: dir });
    assert.equal(f.notes.known, true, 'the round does not wait for the notes');
    assert.deepEqual(f.notes.open, []);
    // The end list waits for the re-check of the fix round, and counts the Codex re-check report once it is written.
    const pinAt = new Date(Date.now() - 30000).toISOString();
    fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ pins: [{ round: 1, kind: 'full', commit: head, at: new Date(Date.now() - 60000).toISOString() }, { round: 2, kind: 'recheck', commit: head, at: pinAt }] }));
    assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list }), ['the re-check']);
    assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list: Object.assign([], list.map((n) => ({ ...n, state: 'open' })), { source: 'reports' }) }), ['the re-check'], 'a fix round owes its re-check whatever the states read');
    fs.writeFileSync(path.join(dir, 'codex-recheck-2.md'), report(false));
    assert.deepEqual(await notes.owedBeforeAsk({ notesDir: dir, list: notes.sessionNotes({ repo, notes: dir }) }), []);
    // The same note in another report, or in this report rewritten by a later round, is open again.
    fs.writeFileSync(path.join(dir, 'codex-recheck-2.md'), report(true));
    assert.deepEqual(notes.sessionNotes({ repo, notes: dir }).map((n) => [n.seat, n.state]), [['codex-review.md', 'fixed'], ['codex-recheck-2.md', 'open']]);
    fs.writeFileSync(path.join(dir, 'codex-review.md'), report(true).replace('NOT VERIFIED: none', 'NOT VERIFIED: the export'));
    assert.equal(notes.sessionNotes({ repo, notes: dir }).find((n) => n.seat === 'codex-review.md').state, 'open');
  } finally {
    if (before === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = before;
  }
});

// ---- one PC is the default and stays usable (2026-12-09, owner) ----
// "with no other PC set, each of those runs is started with the half-core limit; with sanad.cores set, with that number;
// with another PC set, nothing changes."
// Loaded softly: on the code before this change there is no cores.mjs, and each test below then fails by its assertion.
let cores = null;
try { cores = await import('../scripts/cores.mjs'); } catch { cores = null; }
const needCores = () => assert.ok(cores, 'skills/gate/scripts/cores.mjs holds the one-PC limit');

const settings = (over = {}) => (key) => ({ 'sanad.remoteHost': '', 'sanad.cores': '', ...over })[key] ?? '';
// A child that runs as the owner's run does: no test-run mark, and a git config of its own with only `lines`.
function ownerEnv(lines = []) {
  const dir = tmp('last3-cores-cfg-');
  fs.writeFileSync(path.join(dir, 'gitconfig'), lines.length ? `[sanad]\n${lines.map((l) => `\t${l}\n`).join('')}` : '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT' || k.startsWith('SANAD_SUITES')) delete env[k];
  return env;
}
const ALL = os.cpus().length || 1, HALF = Math.max(1, Math.floor((os.cpus().length || 1) / 2));

test('one PC: the limit is half of all the cores; sanad.cores sets it; another PC set changes nothing unless the run falls back here', () => {
  needCores();
  assert.deepEqual(cores.coreLimit({ get: settings(), total: 16, env: {} }), { mode: 'one', cores: 8, total: 16, set: 0, host: '' });
  assert.equal(cores.coreLimit({ get: settings({ 'sanad.cores': '3' }), total: 16, env: {} }).cores, 3);
  assert.equal(cores.coreLimit({ get: settings({ 'sanad.cores': '99' }), total: 16, env: {} }).cores, 16, 'never more than the PC has');
  assert.equal(cores.coreLimit({ get: settings({ 'sanad.cores': 'many' }), total: 16, env: {} }).cores, 8, 'a value that is no number: half');
  assert.equal(cores.coreLimit({ get: settings(), total: 1, env: {} }).cores, 1);
  const two = cores.coreLimit({ get: settings({ 'sanad.remoteHost': 'pc2' }), total: 16, env: {} });
  assert.deepEqual([two.mode, two.cores], ['two', 0]);
  assert.equal(cores.coreLimit({ get: settings({ 'sanad.remoteHost': 'pc2' }), total: 16, env: {}, here: true }).cores, 8, 'it did not answer: the run here is held');
  assert.equal(cores.coreLimit({ get: settings({ 'sanad.remoteHost': 'pc2' }), total: 16, env: { SANAD_SUITES: 'here' } }).cores, 8, 'the owner chose "run on this PC"');
  // The one line at the start of a task or an install.
  assert.equal(cores.modeLine(cores.coreLimit({ get: settings(), total: 16, env: {} })), 'MODE: one PC — heavy runs use at most 8 of 16 cores (half of them; git config --global sanad.cores <n> sets another number)');
  assert.equal(cores.modeLine(cores.coreLimit({ get: settings({ 'sanad.cores': '6' }), total: 16, env: {} })), 'MODE: one PC — heavy runs use at most 6 of 16 cores (sanad.cores)');
  assert.equal(cores.modeLine(two), 'MODE: two PCs — heavy runs go to pc2; this PC runs as before');
});

test('one PC: a heavy run is held to its first N cores (Windows: processor affinity; Linux: taskset); another PC set starts nothing', () => {
  needCores();
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { status: 0, stdout: '', stderr: '' }; };
  const hold = (over, more = {}) => { const env = {}; const h = cores.holdToLimit({ get: settings(over), total: 16, pid: 4242, run, platform: 'win32', env, ...more }); return { h, env }; };
  let { h, env } = hold();
  assert.equal(h.held, 'set');
  assert.equal(calls.pop(), 'powershell.exe -NoProfile -NonInteractive -Command (Get-Process -Id 4242).ProcessorAffinity = [IntPtr][long]255');
  assert.equal(env.SANAD_CORES, '8');
  assert.equal(cores.heldLine(h, 'the round'), 'CORES: the round uses at most 8 of 16 cores (one PC)');
  ({ h, env } = hold({ 'sanad.cores': '3' }));
  assert.equal(calls.pop(), 'powershell.exe -NoProfile -NonInteractive -Command (Get-Process -Id 4242).ProcessorAffinity = [IntPtr][long]7');
  assert.equal(env.SANAD_CORES, '3');
  ({ h } = hold({}, { platform: 'linux' }));
  assert.equal(calls.pop(), 'taskset -a -p -c 0-7 4242');
  ({ h, env } = hold({ 'sanad.remoteHost': 'pc2' }));
  assert.deepEqual([h.held, calls.length, env.SANAD_CORES, cores.heldLine(h, 'the round')], ['none', 0, undefined, '']);
  ({ h } = hold({ 'sanad.remoteHost': 'pc2' }, { here: true }));
  assert.equal(h.held, 'set', 'the other PC did not answer: held here');
  calls.length = 0;
  // A run already held (a step of a held round) costs nothing; a system with no way to hold it says so.
  ({ h } = hold({}, { pid: process.pid, usable: () => 8 }));
  assert.deepEqual([h.held, calls.length], ['already', 0]);
  ({ h } = hold({}, { platform: 'darwin' }));
  assert.equal(h.held, 'cannot');
  assert.match(cores.heldLine(h, 'the proof'), /^CORES: the proof runs with no core limit — this system \(darwin\) has no core limit Sanad can set$/);
});

test('one PC: the round and the start of a task, run as the owner runs them, say the mode and hold the round', { skip: process.platform !== 'win32' && 'the hold is read on Windows here' }, () => {
  const repo = tmp('last3-cores-repo-');
  gitIn(repo, 'init', '-q', '-b', 'fix/x'); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'fix(x): one');
  const sanad = path.join(here, '..', 'scripts', 'sanad.mjs');
  const round = (lines) => spawnSync(process.execPath, [sanad, 'round', '--repo', repo], { encoding: 'utf8', windowsHide: true, env: ownerEnv(lines), timeout: 60000 });
  let r = round([]);
  assert.match(r.stdout, new RegExp(`^CORES: the round uses at most ${HALF} of ${ALL} cores \\(one PC\\)$`, 'm'), r.stdout + r.stderr);
  r = round(['cores = 1']);
  assert.match(r.stdout, new RegExp(`^CORES: the round uses at most 1 of ${ALL} cores \\(one PC\\)$`, 'm'), r.stdout + r.stderr);
  r = round(['remoteHost = pc-other']);
  assert.doesNotMatch(r.stdout, /^CORES:/m, 'another PC set: nothing changes');
  assert.match(r.stdout, /^ROUND: no task for this work tree/m);
  const start = (lines) => spawnSync(process.execPath, [sanad, 'start', '--repo', repo, '--notes', tmp('last3-cores-notes-'), '--engine', 'claude'], { encoding: 'utf8', windowsHide: true, env: ownerEnv(lines), timeout: 60000 });
  assert.match(start([]).stdout, new RegExp(`^MODE: one PC — heavy runs use at most ${HALF} of ${ALL} cores`, 'm'));
  assert.match(start(['cores = 1']).stdout, new RegExp(`^MODE: one PC — heavy runs use at most 1 of ${ALL} cores \\(sanad\\.cores\\)$`, 'm'));
  assert.match(start(['remoteHost = pc-other']).stdout, /^MODE: two PCs — heavy runs go to pc-other; this PC runs as before$/m);
});

test('one PC: the hold the install uses reaches the process it names, and every process it starts after that', { skip: process.platform !== 'win32' && 'processor affinity is read on Windows here' }, async (t) => {
  const child = (await import('node:child_process')).spawn(process.execPath, ['-e', "process.stdout.write('ready\\n');process.stdin.once('data',()=>{const c=require('child_process').execFileSync(process.execPath,['-e','process.stdout.write(String(require(\"os\").availableParallelism()))'],{encoding:'utf8'});process.stdout.write(require('os').availableParallelism()+' '+c+'\\n');process.exit(0);});"], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  // The child waits for a line: it is ended however the test ends, so a failed step never leaves the run waiting.
  t.after(() => { try { child.kill(); } catch { /* already ended */ } });
  let out = '';
  child.stdout.setEncoding('utf8');
  const until = (re) => new Promise((resolve) => { const on = (d) => { out += d; if (re.test(out)) { child.stdout.off('data', on); resolve(); } }; child.stdout.on('data', on); });
  await until(/ready\n/);
  const r = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'cores.mjs'), 'apply', '--pid', String(child.pid), '--what', 'the background check'], { encoding: 'utf8', windowsHide: true, env: ownerEnv(['cores = 1']), timeout: 60000 });
  assert.equal(r.stdout.trim(), `CORES: the background check uses at most 1 of ${ALL} cores (one PC)`, r.stderr);
  const done = until(/\d+ \d+\n/);
  child.stdin.write('go\n');
  await done;
  assert.equal(out.split('\n')[1], '1 1', 'the held process and the one it started after the hold see one core');
  const two = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'cores.mjs'), 'apply', '--pid', String(process.pid)], { encoding: 'utf8', windowsHide: true, env: ownerEnv(['remoteHost = pc-other']), timeout: 60000 });
  assert.equal(two.stdout, '', 'another PC set: nothing is held');
});

test('one PC: pre-review holds its checks here (here: false), and a check that falls back from the other PC (here: true)', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const repo = tmp('last3-cores-pr-');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false');
  const put = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  put('web/package.json', '{"name":"web"}\n'); put('web/.gitignore', 'node_modules/\n'); put('web/tsconfig.app.json', '{}\n');
  put('web/node_modules/eslint/bin/eslint.js', 'process.exit(0)'); put('web/node_modules/typescript/bin/tsc', 'process.exit(0)');
  put('web/src/a.ts', 'export const a = 1;\n');
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'base'); gitIn(repo, 'branch', 'base');
  put('web/src/a.ts', 'export const a = 2;\n');
  const holds = [];
  const hold = (o) => { holds.push(o.here); return { limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '' }; };
  const run = (c) => Promise.resolve({ ...c, code: 0, out: '', ms: 1 });
  const printed = [];
  await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold, print: (l) => printed.push(l) });
  assert.deepEqual(holds, [false], 'held once, before the first check here');
  assert.ok(printed.includes('  CORES: pre-review uses at most 4 of 8 cores (one PC)'), printed.join('\n'));
  holds.length = 0;
  await preReview({ repo, base: 'base', node: process.execPath, remote: { host: 'pc2', repo: 'C:/r/app', node: 'node' }, noCache: true, run, hold: (o) => (o.here ? hold(o) : (holds.push(false), { limit: { mode: 'two' }, held: 'none' })), sync: () => ({ ok: false, text: 'REMOTE-DOWN: pc2 does not answer' }) });
  assert.ok(holds.includes(true), `a check that fell back to this PC is held: ${JSON.stringify(holds)}`);
});

test('one PC: the proof holds its copies, the install holds itself and its background check, and the rules say which wins', () => {
  const read = (rel) => fs.readFileSync(path.join(here, '..', '..', '..', rel), 'utf8').replace(/\r\n/g, '\n');
  const proof = read('skills/gate/scripts/red-proof.mjs');
  const at = (text, s) => { const i = text.indexOf(s); assert.ok(i >= 0, `missing: ${s}`); return i; };
  // The proof: held after it knows it runs here, before its first copy; a plan from the other PC is not held.
  assert.ok(at(proof, "heldLine(holdToLimit({ cwd: repo, here: Boolean(remoteHost) && (fellBack || opts.includes('--local')) }), 'the proof')") < at(proof, 'async function runParallel('));
  assert.ok(at(proof, 'if (!plan) {\n    const line = heldLine(') > at(proof, 'fellBack = true;'));
  const install = read('scripts/workflow-install.sh');
  // The install: the mode line and the hold come after the other-PC question, before the fast path's tests.
  assert.ok(at(install, 'echo "ASK: ${_why:-$ask_host does not answer}.') < at(install, 'node "$CAND/claude/skills/gate/scripts/cores.mjs" mode'));
  assert.ok(at(install, 'hold_cores "$CAND/claude/skills/gate/scripts/cores.mjs" "this install, its tests and its background check"') < at(install, 'FAST PATH: the test files this change added'));
  assert.ok(at(install, 'self_pid() {') < at(install, 'changed=(); removed=()\nif [ "$MODE" = install ]; then'), 'defined before the install-only part, so the check has it too');
  assert.match(install, /if \[ -n "\$\{here_why:-\}" \]; then hold_cores "\$C\/skills\/gate\/scripts\/cores\.mjs" "the background check" \$\{suites_host:\+--here\}; fi/);
  // A suite alone keeps the slots of all the cores (a held check sees only half of them).
  const lists = spawnSync(process.execPath, [path.join(here, '..', '..', '..', 'scripts', 'install-lists.mjs'), 'concurrency-alone', 'here'], { encoding: 'utf8', windowsHide: true });
  assert.equal(lists.stdout.trim(), String(Math.max(1, Math.floor(ALL / 5))));
  // Which wins, written where the rules about the other PC are.
  const remote = read('skills/sanad/reference/remote-host.md');
  for (const part of ['**One PC is the default (2026-12-09).**', 'sanad.cores', 'Which wins:', 'sanad.remoteHost', 'sanad.suitesNode', 'the address question']) assert.ok(remote.includes(part), `remote-host.md lacks: ${part}`);
});

// ---- the rules for changing Sanad itself ----
// 2026-12-09 (owner): "before the install, run only the test files the change added or edited plus time-limit-list.test.mjs;
// never run a whole suite by hand, because the install's background check runs both and undoes the install if one fails."
test('the Sanad change page: before the install only the changed tests and the time-limit list run, never a whole suite by hand', () => {
  const page = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'workflow-changes.md'), 'utf8');
  const line = page.split(/\r?\n/).find((l) => l.startsWith('- **Tests before the install**'));
  assert.ok(line, 'the page has its own line for the tests before the install');
  assert.ok(line.includes('before the install, run only the test files the change added or edited plus `time-limit-list.test.mjs`; never run a whole suite by hand, because the install\'s background check runs both and undoes the install if one fails.'), line);
  assert.match(line, /Which wins: for a change to Sanad itself this rule wins over CLAUDE\.md "run the FULL suite exactly once per task": the background check is that one full run/);
});

// ---- the CI of PR #100 (the GitHub runner) ----
// On the Windows runner os.tmpdir() is C:\Users\RUNNER~1\..., and git writes the same folder C:/Users/runneradmin/....
// A folder reached through a link is written another way by git too; the link plays the runner here, on any machine.
test('CI of PR #100: a side\'s folder written another way than git writes the top is inside it, and kept in git\'s spelling', async () => {
  const at = tmp('last3-link-');
  const real = path.join(at, 'real');
  fs.mkdirSync(path.join(real, 'repo', 'web'), { recursive: true });
  fs.mkdirSync(path.join(at, 'outside'));
  const link = path.join(at, 'link');
  fs.symlinkSync(real, link, 'junction');
  const repo = path.join(link, 'repo');
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'web', 'a.ts'), 'export const a = 1;\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const top = path.resolve(gitIn(repo, 'rev-parse', '--show-toplevel'));
  assert.notEqual(top, path.resolve(repo), 'git writes the top another way than the link');
  process.env.SANAD_STATE_DIR = path.join(at, 'state');
  const run = async (...args) => { const lines = []; const status = await main(args, (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [] }) }); return { status, out: lines.join('\n') }; };
  const notesDir = path.join(at, 'notes');
  const side = (name) => JSON.parse(fs.readFileSync(path.join(notesDir, 'task.json'), 'utf8')).sides.find((s) => s.name === name);
  const r = await run('start', '--repo', repo, '--notes', notesDir, '--base', 'base', '--side', 'app', '--cwd', repo, '--fix-files', 'lib/when.ts', '--', 'npx', 'vitest', 'run');
  assert.equal(r.status, 0, r.out);
  assert.equal(path.resolve(side('app').cwd), top, 'the top, in git\'s spelling');
  assert.deepEqual(side('app').fixFiles, ['lib/when.ts']);
  const w = await run('start', '--repo', repo, '--notes', notesDir, '--side', 'page', '--cwd', path.join(repo, 'web'), '--fix-files', 'a.ts', '--', 'npx', 'vitest', 'run');
  assert.equal(w.status, 0, w.out);
  assert.equal(path.resolve(side('page').cwd), path.join(top, 'web'), 'the folder in git\'s spelling');
  assert.deepEqual(side('page').fixFiles, ['web/a.ts']);
  // A link inside the repository that leads out of it is still refused (review, 2026-11-30).
  fs.symlinkSync(path.join(at, 'outside'), path.join(repo, 'out'), 'junction');
  const out = await run('start', '--repo', repo, '--notes', notesDir, '--side', 'other', '--cwd', 'out', '--', 'npx', 'vitest', 'run');
  assert.notEqual(out.status, 0, out.out);
  assert.match(out.out, /--cwd out is outside the repository/);
});

// ---- the review by Codex of this PR (2026-12-09): each test below fails on 0c0fcb9, the reviewed commit ----
const withEnv = async (over, fn) => {
  const before = Object.fromEntries(Object.keys(over).map((k) => [k, process.env[k]]));
  Object.assign(process.env, over);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const reportText = (verdict, block) => `${verdict}\n\nNOTES:\n${block}\nEND NOTES\n\nNOT VERIFIED: none\n`;
const BUG_A = 'Bug | src/a.mjs:1 | an empty name | shows "undefined" and not "No name"';

test('review note 1: with report files only, a bold FAIL report is a finished report, and its Bug is listed', async () => {
  const repo = tmp('last3-n1-repo-'), dir = tmp('last3-n1-notes-');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'a');
  fs.writeFileSync(path.join(dir, 'codex-review.md'), reportText('RECOMMEND: PASS', 'none'));
  fs.writeFileSync(path.join(dir, 'claude-review.md'), reportText('**RECOMMEND: FAIL**', BUG_A));
  await withEnv({ SANAD_PROJECTS_DIR: tmp('last3-n1-projects-'), CLAUDE_CODE_SESSION_ID: '' }, () => {
    const list = notes.sessionNotes({ repo, notes: dir });
    assert.equal(list.source, 'reports');
    assert.deepEqual(list.map((n) => [n.seat, n.kind]), [['claude-review.md', 'Bug']]);
  });
});

test('review note 3: a session log older than the task is another task\'s; the round and the printed --repo command read the report files', async () => {
  const repo = tmp('last3-n3-repo-'), dir = tmp('last3-n3-notes-'), projects = tmp('last3-n3-projects-'), state = tmp('last3-n3-state-');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'a');
  fs.writeFileSync(path.join(dir, 'codex-review.md'), reportText('RECOMMEND: FAIL', BUG_A));
  const store = await import('../scripts/notes-dir.mjs');
  await withEnv({ SANAD_PROJECTS_DIR: projects, SANAD_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: '' }, async () => {
    store.writeTask(dir, { repo, startedAt: new Date().toISOString(), sides: [] });
    store.setTaskDir(repo, dir);
    const logDir = path.join(projects, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(logDir, { recursive: true });
    const log = path.join(logDir, 'older.jsonl');
    fs.writeFileSync(log, JSON.stringify({ type: 'user', message: { role: 'user', content: 'another task' } }) + '\n');
    const hourAgo = new Date(Date.now() - 3600000);
    fs.utimesSync(log, hourAgo, hourAgo);
    for (const args of [{ repo, notes: dir }, { repo }]) {
      let list;
      assert.doesNotThrow(() => { list = notes.sessionNotes(args); }, Object.keys(args).join(','));
      assert.equal(list.source, 'reports', Object.keys(args).join(','));
      assert.deepEqual(list.map((n) => n.kind), ['Bug']);
    }
    // A log written since the task started is this task's: it is read as before.
    const now = new Date(Date.now() + 1000);
    fs.utimesSync(log, now, now);
    assert.equal(notes.sessionNotes({ repo, notes: dir }).source, 'session');
  });
});

test('review note 2: a proof that failed on today\'s code is not read as stuck on an older entry; running it again stays the next step', async () => {
  const s = await import('../scripts/sanad.mjs');
  const pr = await import('../scripts/proof-record.mjs');
  const crypto = (await import('node:crypto')).default;
  const repo = tmp('last3-n2-repo-'), dir = tmp('last3-n2-notes-');
  gitIn(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'a');
  await withEnv({ SANAD_STATE_DIR: tmp('last3-n2-state-') }, async () => {
    await s.loadNotesTools();
    const today = pr.codeFingerprint(repo);
    assert.ok(today, 'git gives the code id');
    const ago = (ms) => new Date(Date.now() - ms).toISOString();
    const write = (b) => {
      fs.mkdirSync(pr.proofDir(), { recursive: true });
      const top = pr.canonicalTop(repo);
      fs.writeFileSync(path.join(pr.proofDir(), crypto.createHash('sha1').update(top).digest('hex').slice(0, 16) + '.json'),
        JSON.stringify({ top, entries: { a: { ok: true, code: today, command: ['node', '--test', 'a.test.mjs'], at: ago(20000) }, b } }));
    };
    const facts = () => s.readFacts({ repo, notes: dir, sessionNotes: () => ({ known: true, all: [], open: [] }) }).proof;
    write({ ok: false, code: today, command: ['node', '--test', 'b.test.mjs'], at: ago(10000), reason: 'a break was not caught' });
    assert.equal(facts().oldStuck, false, 'proof B failed on this code: it runs again after its fix');
  });
});

test('review note 5: a fix made after a PASS re-check of an older commit waits for the next re-check', () => {
  const { repo, dir, body } = pinnedRepo();
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), 'RECOMMEND: PASS\nNOTES:\nnone\nEND NOTES\n');
  const note = { n: 1, text: 'src/Page.tsx:35 | the label is a copy | one helper' };
  assert.match(notes.noBehaviorWhy(dir, note, repo), /^git shows no change at src\/Page\.tsx:35/, 'at the re-checked commit itself, nothing changed there');
  body[34] = 'the label calls roleLabel';
  fs.writeFileSync(path.join(repo, 'src', 'Page.tsx'), body.join('\n') + '\n');
  gitIn(repo, 'commit', '-q', '-am', 'c');
  assert.match(notes.noBehaviorWhy(dir, note, repo), /^the re-check report is of an older commit \([0-9a-f]{12}\), not HEAD \([0-9a-f]{12}\)/);
});

test('review notes 7 to 10: only a branches list names branches; a quoted key is read; a selecting flag or a continued line runs part of the suite', () => {
  assert.equal(runs(job('on:\n  pull_request: {branches: [main], paths: [staging]}')), false, 'staging is a path here, not a branch');
  assert.equal(runs(job('on:\n  pull_request:\n    branches: [main]\n    paths: [staging]')), false, 'the block form');
  assert.equal(runs(job("on:\n  push: {'tags': ['v*']}")), false, 'a quoted tags key');
  assert.equal(runs(job("on:\n  push:\n    'tags': ['v*']")), false, 'a quoted tags key, the block form');
  assert.equal(runs(job('on:\n  pull_request:\n    branches:\n      - main\n      - staging')), true, 'a list under the key');
  assert.equal(runs(job("on:\n  pull_request:\n    branches: ['stag*']")), true, 'a pattern');
  assert.equal(runs(job("on:\n  pull_request:\n    branches: ['release/**', '!staging']")), false, 'no pattern names the base');
  assert.equal(runs(job('on:\n  pull_request:\n    branches-ignore:\n      - staging')), false, 'the base ignored, the list form');
  for (const run of ['pytest -m smoke', 'pytest --lf', 'npx jest --onlyChanged', 'npx vitest run --changed', 'npx jest --shard=1/3']) assert.equal(runs(job('on: pull_request', run)), false, run);
  assert.equal(runs(job('on: pull_request', 'python -m pytest')), true, 'python -m before the test command is no filter');
  const step = (lines) => `on: pull_request\njobs:\n  web:\n    steps:\n${lines}`;
  assert.equal(runs(step('      - run: |\n          dotnet test `\n            --filter Smoke\n        working-directory: web\n')), false, 'a PowerShell backtick');
  assert.equal(runs(step('      - run: |\n          dotnet test ^\n            --filter Smoke\n        working-directory: web\n')), false, 'a cmd caret');
  assert.equal(runs(step('      - run: |\n          dotnet test\n        working-directory: web\n')), true, 'the whole suite');
});

test('review notes 11 and 12: a printed FIX line names a break file with a space, and quotes a path with parentheses', async () => {
  const { fixLines } = await import('../scripts/pre-review.mjs');
  const [stale] = fixLines([{ name: 'break plan', code: 1, out: 'RED-PROOF: break "x" matches 0 time(s) in src/order totals.mjs; it must match exactly once. Nothing changed.' }], { repo: '/r', base: 'origin/staging', notes: '/n' });
  assert.match(stale, /breaks\.mjs replace .*--file 'src\/order totals\.mjs'/, stale);
  for (const repo of ['C:\\Work(2026)\\shop', 'C:\\a&b\\shop', 'C:\\x;y\\shop']) {
    const [line] = fixLines([{ name: 'break plan', code: 1, out: 'a new test has no break' }], { repo, base: 'origin/staging', notes: 'C:\\n' });
    const word = /--repo ('[^']*'|\S+)/.exec(line)[1];
    const r = spawnSync('bash', ['-c', `printf %s ${word}`], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.stdout, repo.replace(/\\/g, '/'), line);
  }
});

test('review note 13: another PC set and the owner chose to run here: the install is held, as its MODE line says', { skip: process.platform !== 'win32' && 'processor affinity is read on Windows here' }, async (t) => {
  needCores();
  const coresTool = path.join(here, '..', 'scripts', 'cores.mjs');
  const child = (await import('node:child_process')).spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => { try { child.kill(); } catch { /* already ended */ } });
  const env = { ...ownerEnv(['remoteHost = pc-other', 'cores = 1']), SANAD_SUITES: 'here' };
  const mode = spawnSync(process.execPath, [coresTool, 'mode'], { encoding: 'utf8', windowsHide: true, env, timeout: 60000 });
  assert.match(mode.stdout, /^MODE: one PC — heavy runs use at most 1 of \d+ cores \(sanad\.cores\); pc-other did not answer/);
  const r = spawnSync(process.execPath, [coresTool, 'apply', '--pid', String(child.pid), '--what', 'this install'], { encoding: 'utf8', windowsHide: true, env, timeout: 60000 });
  assert.equal(r.stdout.trim(), `CORES: this install uses at most 1 of ${ALL} cores (one PC)`, r.stderr);
});

test('review note 14: the fast path\'s retry of a failed test keeps the linked temp folder', () => {
  const sh = fs.readFileSync(path.join(here, '..', '..', '..', 'scripts', 'workflow-install.sh'), 'utf8').replace(/\r\n/g, '\n');
  const fn = (name) => { const m = new RegExp(`\\n${name}\\(\\) \\{[\\s\\S]*?\\n\\}\\n`).exec(sh); assert.ok(m, name); return m[0]; };
  assert.match(fn('again_ok'), /SANAD_SUITES=here \$\{tmp_env\[@\]\+"\$\{tmp_env\[@\]\}"\} node --test --test-reporter=spec "\$file"/);
  const fast = fn('fast_path');
  assert.match(fast, /local tmp_link="\$FW\/temp-link" tmp_env=\(\)/);
  assert.match(fast, /again_ok gate "\$FW\/stage\/claude\/skills\/gate\/tests"/, 'the retry runs inside fast_path, where tmp_env is set');
  // Bash gives a function's local list to the functions it calls; elsewhere the list is empty, even under set -u.
  const r = spawnSync('bash', ['-c', 'set -u; g() { env ${tmp_env[@]+"${tmp_env[@]}"} sh -c \'printf %s "${SANAD_T_LINK:-none}"\'; }; f() { local tmp_env=(SANAD_T_LINK=/link); g; }; f; printf " "; g'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.stdout, '/link none', r.stderr);
});

test('review note 15: the other PC is never held, so its slots come from the cores it may use; here from all of them', { skip: (process.platform !== 'win32' || (os.cpus().length || 1) < 4) && 'a held process is started through cmd start /affinity here' }, () => {
  const lists = path.join(here, '..', '..', '..', 'scripts', 'install-lists.mjs');
  const held = (where) => spawnSync('cmd.exe', ['/d', '/s', '/c', `"start "" /b /wait /affinity 3 "${process.execPath}" "${lists}" concurrency-alone ${where}"`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 60000 });
  const there = held('there');
  assert.equal(there.stdout.trim(), '1', `two cores to use there: max(1, 2 - 2) ${there.stderr}`);
  const at = held('here');
  assert.equal(at.stdout.trim(), String(Math.max(1, Math.floor(ALL / 5))), `here: a fifth of all the cores, as before ${at.stderr}`);
});

// ---- the quick lane at the plan stop (2026-12-09, owner: "Sanad says which lane it recommends and why, in the plan's first
// line ... A new setting, sanad.quickUpTo ... A task with a risk signal, and every Big task, always take the full lane") ----
let sanadMod = null;
const needLane = async () => {
  sanadMod = sanadMod || await import('../scripts/sanad.mjs');
  assert.equal(typeof sanadMod.laneAdvice, 'function', 'sanad.mjs laneAdvice gives the plan\'s LANE line');
  return sanadMod;
};

test('quick lane: the plan\'s first line recommends "go quick" with no risk signal and "go" with one, for Small and Medium', async () => {
  const s = await needLane();
  for (const size of ['small', 'medium']) {
    const calm = s.laneAdvice({ size, risk: [] });
    assert.deepEqual([calm.lane, calm.auto], ['quick', false], size);
    assert.equal(calm.line, `LANE: I recommend "go quick" — a ${size} task with no risk signal; "go" keeps the full lane with the review`);
    const risky = s.laneAdvice({ size, risk: ['query'] });
    assert.deepEqual([risky.lane, risky.auto], ['full', false], size);
    assert.equal(risky.line, 'LANE: I recommend "go" (the full lane) — risk signal: database query shape; the review stays, whatever sanad.quickUpTo says');
    assert.match(s.laneAdvice({ size, risk: [], up: { to: size, fact: 'the export reads the same rule' } }).line, /^LANE: I recommend "go" \(the full lane\) — risk signal: the fact the size check missed: the export reads the same rule;/);
    assert.match(s.laneAdvice({ size, risk: null }).line, /^LANE: I recommend "go" \(the full lane\) — risk signal: the size check gave no answer;/);
  }
  assert.equal(s.laneAdvice({ size: 'big', risk: [] }).line, '', 'Big with no setting: nothing changes');
});

test('quick lane: sanad.quickUpTo none, small and medium against Small, Medium and Big, with and without a risk signal', async () => {
  const s = await needLane();
  // "<setting> <size> <calm|risk>" → [lane, the setting takes the quick lane by itself]
  const want = {
    'none small calm': ['quick', false], 'none small risk': ['full', false], 'none medium calm': ['quick', false], 'none medium risk': ['full', false], 'none big calm': ['full', false], 'none big risk': ['full', false],
    'small small calm': ['quick', true], 'small small risk': ['full', false], 'small medium calm': ['quick', false], 'small medium risk': ['full', false], 'small big calm': ['full', false], 'small big risk': ['full', false],
    'medium small calm': ['quick', true], 'medium small risk': ['full', false], 'medium medium calm': ['quick', true], 'medium medium risk': ['full', false], 'medium big calm': ['full', false], 'medium big risk': ['full', false],
  };
  for (const [key, [lane, auto]] of Object.entries(want)) {
    const [set, size, r] = key.split(' ');
    const a = s.laneAdvice({ size, risk: r === 'risk' ? ['contract'] : [], upTo: { value: set } });
    assert.deepEqual([a.lane, a.auto], [lane, auto], key);
    if (auto) assert.match(a.line, new RegExp(`^LANE: the quick lane, taken by your setting sanad\\.quickUpTo = ${set} — a ${size} task with no risk signal: no reviewer reads it, and the reports start NOT REVIEWED`), key);
    if (size === 'big') assert.equal(a.line, set === 'none' ? '' : 'LANE: the full lane — a big task always keeps the review, whatever sanad.quickUpTo says', key);
    else if (r === 'risk') assert.match(a.line, /^LANE: I recommend "go" \(the full lane\) — risk signal: the shared API contract; the review stays, whatever sanad\.quickUpTo says$/, key);
    else if (!auto) assert.match(a.line, new RegExp(`^LANE: I recommend "go quick" — a ${size} task with no risk signal`), key);
  }
  assert.match(s.laneAdvice({ size: 'medium', risk: [], upTo: { value: 'small' } }).line, /\(sanad\.quickUpTo = small covers smaller tasks only\)$/);
  // The setting is read from git; another word is read as none, and the line says so.
  assert.deepEqual(s.quickUpToOf('/r', () => ''), { value: 'none' });
  assert.deepEqual(s.quickUpToOf('/r', () => 'Medium\n'), { value: 'medium' });
  assert.deepEqual(s.quickUpToOf('/r', () => 'big'), { value: 'none', bad: 'big' });
  assert.match(s.laneAdvice({ size: 'small', risk: [], upTo: { value: 'none', bad: 'big' } }).line, /"go quick" .* \(sanad\.quickUpTo = big is not none, small or medium: read as none\)$/);
});

test('quick lane: the size command prints the lane as the plan\'s first line; the setting takes and ends the quick lane; the owner\'s words stay', async () => {
  const s = await needLane();
  const at = tmp('last3-lane-');
  const repo = path.join(at, 'repo'), notesDir = path.join(at, 'notes');
  fs.mkdirSync(repo);
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export function shown(x) { return x; }\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'base'); gitIn(repo, 'checkout', '-q', '-b', 'feat');
  await withEnv({ SANAD_STATE_DIR: path.join(at, 'state') }, async () => {
    const opts = { sessionNotes: () => ({ known: true, all: [] }) };
    const run = async (...args) => { const lines = []; const status = await s.main(args, (l) => lines.push(l), opts); return { status, out: lines.join('\n') }; };
    const started = await run('start', '--repo', repo, '--notes', notesDir, '--base', 'base', '--side', 'page', '--', 'node', '--test', 'a.test.mjs');
    assert.equal(started.status, 0, started.out);
    const size = (...extra) => run('size', '--repo', repo, '--notes', notesDir, '--files', 'a.js', '--names', 'shown', ...extra);
    const quickFile = path.join(notesDir, s.QUICK_RECORD);
    const facts = () => s.readFacts({ repo, notes: notesDir, sessionNotes: opts.sessionNotes });
    // The default (no setting): only the recommendation line is new.
    let r = await size();
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /^SIZE SAVED: small/m);
    assert.match(r.out, /^LANE: I recommend "go quick" — a small task with no risk signal; "go" keeps the full lane with the review \(the plan's first line\)$/m);
    assert.equal(fs.existsSync(quickFile), false, 'no setting: the owner answers');
    // sanad.quickUpTo = small: the task takes the quick lane by itself, and its reports start NOT REVIEWED.
    gitIn(repo, 'config', 'sanad.quickUpTo', 'small');
    r = await size();
    assert.match(r.out, /^LANE: the quick lane, taken by your setting sanad\.quickUpTo = small — a small task with no risk signal: no reviewer reads it, and the reports start NOT REVIEWED; "go" goes on \(the plan's first line\)$/m);
    const rec = JSON.parse(fs.readFileSync(quickFile, 'utf8'));
    assert.deepEqual([rec.words, rec.by], ['sanad.quickUpTo = small', 'setting']);
    const f = facts();
    assert.equal(f.quick && f.quick.by, 'setting');
    assert.equal(s.quickLine(f), 'NOT REVIEWED — the owner\'s setting sanad.quickUpTo = small took the quick lane at the plan: no reviewer read this change');
    const gate = notes.gateLine([], { goals: 1, reviewed: true, trusted: { tests: { ok: true, command: 'node --test' }, lines: { ok: true }, review: { ok: true, quick: rec.words, quickBy: 'setting' }, proof: { ok: true } } });
    assert.match(gate.line, /NOT REVIEWED \(quick lane: the owner's setting sanad\.quickUpTo = small\)/);
    // A risk signal (here a size up with the fact the size check missed) ends it: the full lane is back.
    r = await size('--up', 'medium', '--fact', 'the export reads the same due date rule');
    assert.match(r.out, /^QUICK: off — the quick lane your setting took no longer fits this medium task; the full lane, with the review, is back$/m);
    assert.match(r.out, /^LANE: I recommend "go" \(the full lane\) — risk signal: the fact the size check missed: the export reads the same due date rule; the review stays/m);
    assert.equal(fs.existsSync(quickFile), false);
    // The owner's own "go quick" words are never replaced by the setting.
    const q = await run('quick', '--repo', repo, '--notes', notesDir, '--words', 'go quick');
    assert.equal(q.status, 0, q.out);
    await size();
    assert.equal(JSON.parse(fs.readFileSync(quickFile, 'utf8')).words, 'go quick');
    // A quick lane the setting took holds only while the setting covers the task: set back to none, it is gone.
    fs.writeFileSync(quickFile, JSON.stringify({ words: 'sanad.quickUpTo = small', by: 'setting' }));
    assert.equal(facts().quick && facts().quick.by, 'setting');
    gitIn(repo, 'config', 'sanad.quickUpTo', 'none');
    assert.equal(facts().quick, null, 'the setting set back to none');
  });
});

// ---- the Codex check of the two later items (2026-12-09): each test below fails on deed63c ----
test('quick lane (review): with the owner\'s own "go quick" words, the plan\'s first line names the lane those words keep, never the other', async () => {
  const s = await needLane();
  const at = tmp('last3-lane-own-');
  const repo = path.join(at, 'repo'), notesDir = path.join(at, 'notes');
  fs.mkdirSync(repo);
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export function shown(x) { return x; }\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'base'); gitIn(repo, 'checkout', '-q', '-b', 'feat');
  await withEnv({ SANAD_STATE_DIR: path.join(at, 'state') }, async () => {
    const opts = { sessionNotes: () => ({ known: true, all: [] }) };
    const run = async (...args) => { const lines = []; const status = await s.main(args, (l) => lines.push(l), opts); return { status, out: lines.join('\n') }; };
    assert.equal((await run('start', '--repo', repo, '--notes', notesDir, '--base', 'base', '--side', 'page', '--', 'node', '--test', 'a.test.mjs')).status, 0);
    assert.equal((await run('quick', '--repo', repo, '--notes', notesDir, '--words', 'go quick')).status, 0);
    const r = await run('size', '--repo', repo, '--notes', notesDir, '--files', 'a.js', '--names', 'shown', '--up', 'medium', '--fact', 'the export reads the same due date rule');
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /^LANE: the quick lane, by your own words "go quick" — without them this medium task would keep the full lane \(risk signal: the fact the size check missed: the export reads the same due date rule\); your words win, as before \(the plan's first line\)$/m);
    assert.doesNotMatch(r.out, /I recommend "go" \(the full lane\)/, 'the plan never says one lane while the steps run the other');
  });
});

test('quick lane (review): the one word "quick" alone is a go quick; words that turn it around are still refused', async () => {
  const s = await needLane();
  for (const w of ['quick', 'Quick.', ' quick! ', 'go quick']) assert.equal(s.isGoQuick(w), true, w);
  for (const w of ['no quick pass, keep both reviews', 'not quick', 'quick, but keep the review', 'go']) assert.equal(s.isGoQuick(w), false, w);
  assert.match(stepText('size'), /the owner still answers with one word: "go", or "go quick" \(also "quick" alone\)/);
});

test('quick lane (review): a quick-lane task keeps its quick record when a review record of HEAD passed too', () => {
  assert.equal(typeof notes.gateReview, 'function', 'notes.mjs gateReview gives the gate its review record');
  const quick = { quick: { words: 'sanad.quickUpTo = small', by: 'setting' } };
  assert.deepEqual(notes.gateReview({ ok: true }, quick), { ok: true, quick: 'sanad.quickUpTo = small', quickBy: 'setting' });
  assert.deepEqual(notes.gateReview({ ok: false, why: 'no review record of HEAD' }, quick), { ok: true, quick: 'sanad.quickUpTo = small', quickBy: 'setting' });
  assert.deepEqual(notes.gateReview({ ok: true }, { quick: null }), { ok: true });
  assert.deepEqual(notes.gateReview({ ok: false, why: 'no review record of HEAD' }, { quick: null }), { ok: false, why: 'no review record of HEAD' });
});

// The install's background check (2026-12-09): a saved answer is no message the guards read, so on a host with report
// files a note may be answered again (the new answer replaces it, as before answers were saved). A note past the
// reviewer's five keeps its own rule: answered again, it still needs the owner's words. Fails on 884063d.
test('report files: a note closed by a saved answer may be answered again; a saved past-five note still needs the owner\'s words', () => {
  const list = Object.assign([
    { n: 1, kind: 'Bug', state: 'fixed', saved: true, was: 'open', answer: 'NOTE 1: fixed — x', place: 'src/a.ts:1', text: 'Bug | src/a.ts:1 | a | b', report: 'r.md' },
    { n: 2, kind: 'Gap', state: 'user', saved: true, was: 'end-list', answer: 'NOTE 2: user — "keep it"', place: 'src/b.ts:2', text: 'Gap | src/b.ts:2 | a | b', report: 'r.md' },
  ], { source: 'reports', transcript: '', checked: false, scan: null, folder: '' });
  list.groups = [];
  const again = notes.judgeAnswers(list, { fixed: [1], what: 'a.ts reads the input now; a.test.ts checks it', user: [], refuted: [] });
  assert.deepEqual(again.refused, [], 'the saved fixed note is answered again');
  assert.deepEqual(again.lines.map((l) => l.n), [1]);
  const past = notes.judgeAnswers(list, { fixed: [2], what: 'b.ts reads the input now', user: [], refuted: [] });
  assert.deepEqual(past.refused.map((r) => [r.n, r.reason]), [[2, notes.PAST_FIVE_WAY]]);
  const owner = notes.judgeAnswers(list, { fixed: [], user: [2], words: 'keep it as it is, the label is fine', refuted: [] });
  assert.deepEqual(owner.refused, []);
});
