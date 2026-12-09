// 2026-12-09 (owner): two reviews of safcsp/Schools PR #845 gave MERGE and DO NOT MERGE. The Major hung on a fact the
// reviewer could not know (whether any server deploys with DEPLOY.md and docker compose); the reviewer asked it, then
// rated the finding P1 as if the answer were yes. The rule, in full-pr-review.md and pr-review.md: such a finding is not
// P0 or P1 but a question under "Before production release", with the fact that would make it P1 and the places searched;
// a finding proven inside the repo keeps its severity; the verdict comes from the proven findings, and its first line
// names the count of release questions. pr-findings.mjs records it as its own value. No test here has a time limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const skills = path.join(here, '..', '..');
const read = (...p) => fs.readFileSync(path.join(skills, ...p), 'utf8').replace(/\r\n/g, '\n');
const fullReview = () => read('sanad', 'reference', 'full-pr-review.md');
const prReview = () => read('ship', 'reference', 'pr-review.md');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-release-questions-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => path.join(dir, `findings-${++n}.json`);
const run = (...a) => {
  const r = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'pr-findings.mjs'), ...a], { encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const Q = ['--severity', 'release', '--where', 'DEPLOY.md:12', '--text', 'does any server deploy with DEPLOY.md and docker compose? Then the new env name is never set there'];

test('full-pr-review.md: a fact the reviewer cannot check makes a release question, not P0 or P1; the search is named; a proof keeps its severity; the verdict and its count', () => {
  const page = fullReview();
  const section = (/## Release questions\n([\s\S]*?)\n## /.exec(page) || [, ''])[1];
  assert.match(section, /- If a finding's harm depends on a fact the reviewer cannot check from the repo, CI or the PR \(for example how production is deployed, or whether a file is used outside the repo\), it is not P0 or P1\. It is reported under "Before production release" as a question, with the fact that would make it P1\./);
  assert.match(section, /- The reviewer first looks for the answer in the repo \(deploy files, CI config, docs\) and writes where it looked\. "I cannot know" with no search named is not accepted\./);
  assert.match(section, /- A finding proven inside the repo \(a failing test, repro steps run, a separate checking session\) keeps its severity\./);
  assert.match(section, /- The verdict does not change with such a question: it is MERGE or DO NOT MERGE from the proven findings, and its first line names the count of release questions to answer before production\./);
  assert.match(section, /pr-findings\.mjs add --file <notes>\/findings-<NEW>\.json --severity release --where <file:line> --text "<the question>" --fact "<the fact that would make it P1>" --searched "<the files and folders searched>"/);
  // Which rule wins, against D2 (items 2, 3 and 5), a proof inside the repo, the brief's severities and pr-review.md.
  assert.match(section, /Which rule wins: this rule decides first whether a finding is P0 or P1 at all\. So a release question gets no checking session of its own \(After the reports, item 2\), is never a `code only` P1 \(item 3\), and does not hold the finish line \(item 5\)\. Once the fact is known and makes the harm real, the finding is a P1 and all of those apply\. A proof inside the repo wins over this rule: that finding keeps its severity\./);
  assert.match(section, /In \[pr-review\.md\]\(\.\.\/\.\.\/ship\/reference\/pr-review\.md\) it is a Question comment, never a Blocker or a Bug\./);
  // The reviewer sessions get the rule in their brief, and report the section.
  const brief = (/## Brief\n\n```text\n([\s\S]*?)\n```/.exec(page) || [, ''])[1];
  assert.match(brief, /A finding whose harm depends on a fact you cannot check from the repo, CI or the PR \(for example how production is deployed, or whether a file is used outside the repo\) is not P0 or P1\. First look for the answer in the repo \(deploy files, CI config, docs\) and write where you looked; "I cannot know" with no search named is not accepted\./);
  assert.match(brief, /After the findings, the line "Before production release:" with each question, the fact that would make it P1 and where you looked, or "none"\./);
  assert.match(brief, /Such a question does not change your verdict\./);
});

test('pr-review.md: the verdict line names the count of release questions; an unknown fact is a Question, never a Blocker or a Bug', () => {
  const page = prReview();
  const lead = page.split('\n').find((l) => l.startsWith('- **Lead with the verdict**')) || '';
  assert.match(lead, /The verdict comes from the proven findings only, and the same line names how many release questions to answer before production: "Merge it — 1 question to answer before production"\./);
  const rule = page.split('\n').find((l) => l.startsWith('- **A fact you cannot check is a question, not a P1**')) || '';
  assert.match(rule, /first look for it in the repo \(deploy files, CI config, docs\) and say where you looked; "I cannot know" with no search named is not accepted\. Then it is a Question under "Before production release", with the fact that would make it a Bug, and it never changes the verdict\. A finding proven inside the repo keeps its severity\./);
  assert.match(page, /Question = the author must decide; a release question is a Question that names the fact that would make it a Bug\./);
});

test('pr-findings.mjs refuses a release question without the fact, without a searched place, or with a proof inside the repo; nothing is written', () => {
  const file = fresh();
  const noFact = run('add', '--file', file, ...Q, '--searched', 'DEPLOY.md, docker-compose.yml, .github/workflows/');
  assert.equal(noFact.code, 2, noFact.out);
  assert.match(noFact.out, /^REFUSED: a release question needs --fact "<the fact that would make it P1>"$/m);
  const noSearch = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose from DEPLOY.md');
  assert.equal(noSearch.code, 2, noSearch.out);
  assert.match(noSearch.out, /^REFUSED: a release question needs --searched "<the files and folders searched for the answer: deploy files, CI config, docs>"; "I cannot know" with no place named is not accepted$/m);
  const cannot = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose', '--searched', 'I cannot know');
  assert.equal(cannot.code, 2, cannot.out);
  assert.match(cannot.out, /"I cannot know" with no place named is not accepted/);
  const proven = run('add', '--file', file, ...Q, '--fact', 'a server deploys with docker compose', '--searched', 'DEPLOY.md', '--verified', 'test', '--how', 'env.test.ts fails');
  assert.equal(proven.code, 2, proven.out);
  assert.match(proven.out, /^REFUSED: a finding proven inside the repo \(--verified test\) keeps its severity: record it as P0, P1 or P2, not as a release question$/m);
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
  assert.match(bad.out, /^REFUSED: --severity must be P0, P1, P2 or release/m);
});

// The Codex check of this item (2026-12-09): each case below was recorded, or refused, wrongly on deed63c.
test('pr-findings.mjs (review): a proof by --how or --session keeps the severity; a blank fact or "N/A" is refused; a folder with its slash and a Dockerfile are places', () => {
  const file = fresh();
  const fact = ['--fact', 'a server deploys with docker compose'];
  for (const [flag, value] of [['--how', 'env.test.ts fails: expected the new name'], ['--session', 'check-env']]) {
    const r = run('add', '--file', file, ...Q, ...fact, '--searched', 'DEPLOY.md', flag, value);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, new RegExp(`^REFUSED: a finding proven inside the repo \\(${flag}\\) keeps its severity: record it as P0, P1 or P2, not as a release question$`, 'm'));
  }
  const blank = run('add', '--file', file, ...Q, '--fact', '   ', '--searched', 'DEPLOY.md');
  assert.equal(blank.code, 2, blank.out);
  assert.match(blank.out, /^REFUSED: a release question needs --fact/m);
  for (const searched of ['N/A', 'n/a', 'I cannot know, e.g. prod', 'docs']) {
    const r = run('add', '--file', file, ...Q, ...fact, '--searched', searched);
    assert.equal(r.code, 2, `${searched}: ${r.out}`);
    assert.match(r.out, /^Name each file with its extension \(DEPLOY\.md\) and each folder with its slash \(docs\/\)\.$/m, searched);
  }
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
  for (const searched of ['docs/', '.github/workflows/', 'Dockerfile', 'docker-compose.yml']) assert.equal(run('add', '--file', file, ...Q, ...fact, '--searched', searched).code, 0, searched);
  assert.match(run('report', '--file', file).out, /^BEFORE PRODUCTION RELEASE: 4 question\(s\) to answer; none changes the verdict$/m);
});
