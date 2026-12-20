// 2026-11-28 (owner, batch c task 2; the first reviewer run: the Codex fresh eyes caught 24 faults in 2.3 minutes, the
// Claude fresh eyes 12 in 1.6). A tiny or small round is the task's own fresh eyes and the other engine, as Medium:
// "ready" needs one finished first-round report from each engine, and two runs of the task's own engine never fill both
// seats. The Claude whole-diff seat (routine-reviewer) leaves the Big round; a Codex task keeps its own whole diff.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewSeats } from '../scripts/review-brief.mjs';
import { reviewReported, reviewProgress } from '../scripts/sanad.mjs';

const at = '2026-11-28T08:00:00.000Z';
const t = (m) => Date.parse(`2026-11-28T08:${String(m).padStart(2, '0')}:00.000Z`);
const run = (id, m, seat = 'fresh eyes') => ({ id, seat, launchAt: new Date(t(m)).toISOString(), doneAt: new Date(t(m + 2)).toISOString() });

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
  assert.equal(reviewReported(big, [run('a', 1), run('b', 1, 'risk files')], [t(9)], []), true, 'fresh eyes, risk files and the other engine');
  assert.equal(reviewReported(big, [run('a', 1), run('b', 1, 'risk files')], [], []), false, 'no other-engine report');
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
// 2026-12-10 (plugin PR, Part 4): the test of the Codex roles' and the rule pages' words went; reviewSeats and
// reviewReported above are what acts on "Small gets both engines".
