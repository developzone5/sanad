// 2026-12-09 (owner): two reviews of brightorg/Campus PR #245 gave MERGE and DO NOT MERGE. The Major hung on a fact the
// reviewer could not know (whether any server deploys with DEPLOY.md and docker compose); the reviewer asked it, then
// rated the finding P1 as if the answer were yes. The rule, in full-pr-review.md and pr-review.md: such a finding is not
// P0 or P1 but a question under "Before production release", with the fact that would make it P1 and the places searched;
// a finding proven inside the repo keeps its severity; the verdict comes from the proven findings, and its first line
// names the count of release questions. pr-findings.mjs records it as its own value. No test here has a time limit.
// 2026-12-10 (plugin PR, Part 4): the page wording tests went; what pr-findings.mjs does with the rule stays.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-release-questions-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => path.join(dir, `findings-${++n}.json`);
const run = (...a) => {
  const r = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'pr-findings.mjs'), ...a], { encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const Q = ['--severity', 'release', '--where', 'DEPLOY.md:12', '--text', 'does any server deploy with DEPLOY.md and docker compose? Then the new env name is never set there'];

test('pr-findings.mjs refuses a release question without the fact, without a searched place, or with a proof inside the repo; nothing is written', () => {
  const file = fresh();
  // Each refusal is exit 2 with the REFUSED: line, named by the option it lacks or the proof it was given.
  const noFact = run('add', '--file', file, ...Q, '--searched', 'DEPLOY.md, docker-compose.yml, .github/workflows/');
  assert.equal(noFact.code, 2, noFact.out);
  assert.match(noFact.out, /^REFUSED: .*--fact\b/m);
  const noSearch = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose from DEPLOY.md');
  assert.equal(noSearch.code, 2, noSearch.out);
  assert.match(noSearch.out, /^REFUSED: .*--searched\b/m);
  const cannot = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose', '--searched', 'I cannot know');
  assert.equal(cannot.code, 2, cannot.out);
  assert.match(cannot.out, /^REFUSED: .*--searched\b/m);
  const proven = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose', '--searched', 'DEPLOY.md', '--verified', 'test', '--how', 'env.test.ts fails');
  assert.equal(proven.code, 2, proven.out);
  assert.match(proven.out, /^REFUSED: .*\(--verified test\)/m);
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
});

test('pr-findings.mjs records a release question as its own value, and the report prints the section and its count; a proven P1 keeps its severity', () => {
  const file = fresh();
  const q = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose from DEPLOY.md', '--searched', 'DEPLOY.md, docker-compose.yml, .github/workflows/deploy.yml: no server named');
  assert.equal(q.code, 0, q.out);
  assert.equal(q.out.trim(), 'RECORDED: R1 · release question · severity P1 if: a server deploys with docker compose from DEPLOY.md');
  assert.equal(run('add', '--file', file, '--severity', 'P1', '--where', 'src/a.ts:12', '--text', 'an empty name shows undefined', '--verified', 'test', '--how', 'a.test.ts fails: expected "No name"').code, 0);
  const r = run('report', '--file', file);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.trim(), [
    'PR FINDINGS: 1',
    'F1 · severity P1 · src/a.ts:12 · verified: code only — a.test.ts fails: expected "No name"',
    '   an empty name shows undefined',
    'STEPS NOT RUN: 1',
    '   - the checking session of F1 (severity P1): no checking session of its own was named (typed: failing test)',
    'BEFORE PRODUCTION RELEASE: 1 question(s) to answer; none changes the verdict',
    'R1 · release question · DEPLOY.md:12',
    '   does any server deploy with DEPLOY.md and docker compose? Then the new env name is never set there',
    '   severity P1 if: a server deploys with docker compose from DEPLOY.md',
    '   searched: DEPLOY.md, docker-compose.yml, .github/workflows/deploy.yml: no server named',
  ].join('\n'));
  // Any other word is still refused, and the bare-word rule is as before.
  const bad = run('add', '--file', file, '--severity', 'P3', '--where', 'a:1', '--text', 'x', '--verified', 'code-only');
  assert.equal(bad.code, 2, bad.out);
  assert.match(bad.out, /^REFUSED: --severity\b/m);
});

// The Codex check of this item (2026-12-09): each case below was recorded, or refused, wrongly on deed63c.
test('pr-findings.mjs (review): a proof by --how or --session keeps the severity; a blank fact or "N/A" is refused; a folder with its slash and a Dockerfile are places', () => {
  const file = fresh();
  const fact = ['--fact', 'a server deploys with docker compose'];
  for (const [flag, value] of [['--how', 'env.test.ts fails: expected the new name'], ['--session', 'check-env']]) {
    const r = run('add', '--file', file, ...Q, ...fact, '--searched', 'DEPLOY.md', flag, value);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, new RegExp(`^REFUSED: .*\\(${flag}\\)`, 'm'));
  }
  const blank = run('add', '--file', file, ...Q, '--fact', '   ', '--searched', 'DEPLOY.md');
  assert.equal(blank.code, 2, blank.out);
  assert.match(blank.out, /^REFUSED: .*--fact\b/m);
  for (const searched of ['N/A', 'n/a', 'I cannot know, e.g. prod', 'docs']) {
    const r = run('add', '--file', file, ...Q, ...fact, '--searched', searched);
    assert.equal(r.code, 2, `${searched}: ${r.out}`);
    assert.match(r.out, /^REFUSED: .*--searched\b/m, searched);
  }
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
  for (const searched of ['docs/', '.github/workflows/', 'Dockerfile', 'docker-compose.yml']) assert.equal(run('add', '--file', file, ...Q, ...fact, '--searched', searched).code, 0, searched);
  assert.match(run('report', '--file', file).out, /^BEFORE PRODUCTION RELEASE: 4 question\(s\) to answer; none changes the verdict$/m);
});
