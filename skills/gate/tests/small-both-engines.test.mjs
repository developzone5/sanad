// 2026-11-28 (owner, batch c task 2; the first reviewer run: the Codex fresh eyes caught 24 faults in 2.3 minutes, the
// Claude fresh eyes 12 in 1.6). A tiny or small round is the task's own fresh eyes and the other engine, as Medium:
// "ready" needs one finished first-round report from each engine, and two runs of the task's own engine never fill both
// seats. The Claude whole-diff seat (routine-reviewer) leaves the Big round; a Codex task keeps its own whole diff.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewSeats } from '../scripts/review-brief.mjs';
import { reviewReported, reviewProgress } from '../scripts/sanad.mjs';

const at = '2026-11-28T08:00:00.000Z';
const t = (m) => Date.parse(`2026-11-28T08:${String(m).padStart(2, '0')}:00.000Z`);
const run = (id, m) => ({ id, seat: 'fresh eyes', launchAt: new Date(t(m)).toISOString(), doneAt: new Date(t(m + 2)).toISOString() });

test('a tiny or small round pins both engines, and ready needs a finished report from each', () => {
  for (const size of ['tiny', 'small']) {
    const pin = { kind: 'full', seats: reviewSeats(size), at };
    assert.deepEqual(pin.seats, ['fresh eyes', 'other engine'], size);
    assert.equal(reviewReported(pin, [run('a', 1)], [], []), false, size + ': the Claude fresh eyes alone');
    assert.equal(reviewReported(pin, [run('a', 1), run('b', 2)], [], []), false, size + ': two Claude runs are not both engines');
    assert.equal(reviewReported(pin, [], [t(5)], []), false, size + ': the other engine alone');
    assert.equal(reviewReported(pin, [run('a', 1)], [t(5)], []), true, size + ': one of each');
    assert.equal(reviewReported(pin, [run('a', 1)], [t(0) - 60000], []), false, size + ': an other-engine report older than the pin');
    assert.equal(reviewProgress(pin, [run('a', 1)], [], []).need, 2, size);
  }
});

test('a Big round has no Claude whole-diff seat; a Codex task keeps its own', () => {
  assert.deepEqual(reviewSeats('big'), ['fresh eyes', 'risk files', 'other engine']);
  assert.deepEqual(reviewSeats('big', 'claude'), ['fresh eyes', 'risk files', 'other engine']);
  assert.deepEqual(reviewSeats('big', 'codex'), ['fresh eyes', 'risk files', 'whole diff', 'other engine']);
  assert.deepEqual(reviewSeats(''), ['fresh eyes', 'risk files', 'other engine'], 'a size not known is the full round');
  assert.deepEqual(reviewSeats('medium'), ['fresh eyes', 'other engine'], 'medium is unchanged');
  const big = { kind: 'full', seats: reviewSeats('big'), at };
  assert.equal(reviewReported(big, [run('a', 1), run('b', 1)], [t(9)], []), true, 'fresh eyes, risk files and the other engine');
  assert.equal(reviewReported(big, [run('a', 1), run('b', 1)], [], []), false, 'no other-engine report');
});

// 2026-11-28 (owner, note 23): on a Claude task the Codex fresh eyes names its role on every size, as on Medium was meant.
test('the Codex fresh-eyes line of a Claude plan names its reviewer role on tiny, small, medium and big', async () => {
  const { buildLaunch } = await import('../scripts/review-brief.mjs');
  for (const size of ['tiny', 'small', 'medium', 'big']) {
    const plan = buildLaunch({ brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size, engine: 'claude' });
    const codex = plan.split('\n').filter((l) => l.includes('codex exec -s read-only'));
    assert.equal(codex.length, 1, size);
    assert.match(codex[0], /Your Codex role is sanad-risk-reviewer: read ~\/\.codex\/agents\/sanad-risk-reviewer\.toml first and follow it\./, size);
  }
});

// The text half: the Codex reviewer roles get the one "not a note" rule, and the rule pages say the new seats. Read from
// the staged candidate when there is one, else from the installed copy.
const here = path.dirname(fileURLToPath(import.meta.url));
const staged = path.resolve(here, '..', '..', '..', '..');
const candidate = fs.existsSync(path.join(staged, 'claude/skills/sanad/SKILL.md'));
// 2026-11-29 (CI of main after PR #74 failed: no ~/.codex on the runner). Run from the repository (its codex/ folder holds
// the roles), every file is the repository's own. Run from an installed copy on a machine with no Codex install (the CI
// runner's gate suite), the two Codex roles are left out by name, and the CI step "Bundled Codex roles" runs this file
// from the repository, so they are still checked there.
const repoRoot = path.resolve(here, '..', '..', '..');
const repo = !candidate && fs.existsSync(path.join(repoRoot, 'codex', 'config.example.toml'));
const claudeRoot = candidate ? path.join(staged, 'claude') : repo ? repoRoot : path.join(os.homedir(), '.claude');
const codexRoot = candidate ? path.join(staged, 'codex') : repo ? path.join(repoRoot, 'codex') : path.join(os.homedir(), '.codex');
const codexRoles = ['sanad-reviewer.toml', 'sanad-risk-reviewer.toml'];
const codexHere = codexRoles.every((role) => fs.existsSync(path.join(codexRoot, 'agents', role)));
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');
test('the Codex reviewer roles say what is not a note, and the rule pages give Small both engines', (t) => {
  // 2026-12-08 (owner, last fix part 1, Codex short check): the repository and a staged candidate must hold both roles;
  // only an installed copy on a machine with no Codex install may leave them out.
  if ((repo || candidate) && !codexHere) assert.fail(`the Codex roles are missing from ${codexRoot}`);
  if (!codexHere) t.diagnostic(`the Codex roles are not installed here (${codexRoot}); the repository run checks them`);
  for (const role of codexHere ? codexRoles : []) {
    assert.match(read(codexRoot, 'agents', role), /Three things are not notes, so never write them as a Blocker, Bug, Gap or Question line: a missing test, a file that is not in the change, and behavior the ticket asks for\./, role);
    // 2026-12-08 (owner, last fix part 1, A1): the ticket's own fault at a found place wins over "a file that is not in
    // the change is not a note" (review-checklist.md, Report item 5).
    assert.match(read(codexRoot, 'agents', role), /One exception wins over that line: a place the places search found that has the fault the ticket fixes is part of the ticket, so left unfixed, without a keep: line the user approved in the plan, it is a Blocker note, also in a file that is not in the change \(review-checklist\.md, Report item 5\)\./, role);
  }
  assert.match(read(claudeRoot, 'CLAUDE.md'), /Small and Medium get one FRESH EYES review[^\n]*and the other engine's fresh eyes, launched together/);
  assert.match(read(claudeRoot, 'skills', 'gate', 'SKILL.md'), /fresh eyes and the other engine for Small and Medium \(one finished report from each engine\)/);
  const loop = read(claudeRoot, 'skills', 'sanad', 'reference', 'loop.md');
  assert.match(loop, /\*\*Small\*\* — [^\n]*Fresh eyes and the other engine, started with the proof's first two runs\./);
  assert.doesNotMatch(loop, /one review|One quick review|the whole diff, fresh eyes/);
  assert.match(read(claudeRoot, 'skills', 'sanad', 'reference', 'full-pr-review.md'), /Small and Medium fresh eyes and the other engine, Big the full round/);
  assert.doesNotMatch(read(claudeRoot, 'agents', 'recheck-reviewer.md'), /The whole-diff review of a Big task uses routine-reviewer/);
  // 2026-11-28 (owner, notes 26 and 33): the last places that still said Small gets one review.
  assert.match(read(claudeRoot, 'CLAUDE.md'), /\*\*Small\*\* \(one side, no risk signal: no experts, fresh eyes and the other engine together,/);
  assert.match(read(claudeRoot, 'skills', 'sanad', 'reference', 'boss-routing.md'), /\(Small and Medium: fresh eyes and the other engine\)/);
  assert.match(read(claudeRoot, 'skills', 'sanad', 'reference', 'loop-rare-cases.md'), /the tests-only path \(tests pass, the two reviews, no breaks, no second look\)/);
  assert.match(read(claudeRoot, 'skills', 'ship', 'SKILL.md'), /Small and Medium: fresh eyes and the other engine; Big:/);
  for (const page of [['CLAUDE.md'], ['skills', 'sanad', 'reference', 'boss-routing.md'], ['skills', 'sanad', 'reference', 'loop-rare-cases.md'], ['skills', 'ship', 'SKILL.md']]) {
    assert.doesNotMatch(read(claudeRoot, ...page), /one quick review|Small: one fresh-eyes review|Small: fresh eyes;|tests pass, one review/, page.join('/'));
  }
});
