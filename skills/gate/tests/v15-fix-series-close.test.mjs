import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 27; owner update): a sibling PR of a split task never closes a finding by
// itself, and never by matching diff text. While the series block assigns the finding to a sibling PR that is OPEN, the
// reviewer rechecks the finding on the combined code (both PRs applied) by itself; only that recorded recheck, on the
// combined code of now, with the fault gone, gives "closed by PR #x; merge together or in order" and its merge-order
// line. No recheck, a recheck that finds the fault, a sibling that is closed, merged or unknown, or a recheck of other
// code: the finding stays a blocker. Every close run first deletes the old closed-by mark.
// GitHub is a script of this test's own (SANAD_GH); git runs on a temp repository with an empty config. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as series from '../scripts/series.mjs';
import { SERIES_RULE } from '../scripts/review-brief.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-series-close-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
write(`${root}/gitconfig`, '');
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
const URL1 = 'https://github.com/shop/api/pull/11', URL3 = 'https://github.com/shop/api/pull/13';

// The repository: base; PR 1 (#11) adds the reset-all endpoint at src/routes.js:3; PR 3 (#13), on top of PR 1, removes
// it; PR 2 (#12), on base, changes another file only.
const repo = `${root}/repo`;
const g = (...a) => {
  const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: gitEnv });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const commit = (msg) => g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg);
fs.mkdirSync(repo, { recursive: true });
g('init', '-q', '-b', 'base');
write(`${repo}/src/routes.js`, "import { resetOne, resetEverything } from './reset.js';\napp.post('/admin/reset', resetOne);\n");
write(`${repo}/src/audit.js`, 'export const audit = () => null;\n');
g('add', '-A'); commit('base');
g('checkout', '-qb', 'pr1');
write(`${repo}/src/routes.js`, "import { resetOne, resetEverything } from './reset.js';\napp.post('/admin/reset', resetOne);\napp.post('/admin/reset-all', resetEverything);\n");
g('add', '-A'); commit('PR 1');
const HEAD1 = g('rev-parse', 'HEAD');
g('checkout', '-qb', 'pr3');
write(`${repo}/src/routes.js`, "import { resetOne, resetEverything } from './reset.js';\napp.post('/admin/reset', resetOne);\n");
g('add', '-A'); commit('PR 3');
const HEAD3 = g('rev-parse', 'HEAD');
g('checkout', '-q', 'base'); g('checkout', '-qb', 'pr2');
write(`${repo}/src/audit.js`, 'export const audit = (e) => e;\n');
g('add', '-A'); commit('PR 2');
const HEAD2 = g('rev-parse', 'HEAD');
g('checkout', '-q', 'pr1');
const tree = (a, b) => g('merge-tree', '--write-tree', a, b).split(/\r?\n/)[0];
const COMBINED13 = tree(HEAD1, HEAD3), COMBINED12 = tree(HEAD1, HEAD2);

// PR 1's text with the series block: PR 2 (#12) and PR 3 (#13) opened.
const BLOCK = ['<!-- sanad-series -->', '**This PR is PR 1 of 3 of one task.**', '- PR 1 of 3: this PR',
  '- PR 2 of 3: https://github.com/shop/api/pull/12', `- PR 3 of 3: ${URL3}`, 'Left to another PR of this task:',
  `- T4 → PR 3 of 3 (${URL3}): The old reset-all endpoint is removed.`, '<!-- /sanad-series -->'].join('\n');
const BODY1 = `${BLOCK}\n\n## What changed and why\n\nThe reset of one account.`;

// The fake GitHub: `api repos/<o>/<r>/pulls/<n>` answers the PR as JSON from the scenario; every call is logged.
const fakeGh = `${root}/fake-gh.cjs`;
write(fakeGh, [
  "const fs = require('fs');",
  'const sc = JSON.parse(fs.readFileSync(process.env.SERIES_SCENARIO, "utf8"));',
  'const a = process.argv.slice(2);',
  'fs.appendFileSync(sc.log, JSON.stringify(a) + "\\n");',
  'const api = a.find((x) => /^repos\\//.test(x)) || "";',
  'const n = (/pulls\\/(\\d+)$/.exec(api) || [])[1];',
  'if (a.some((x) => /vnd\\.github\\.v3\\.diff/.test(x))) { process.stdout.write(sc.diffs && sc.diffs[n] || ""); process.exit(0); }',
  'const pr = sc.prs[n];',
  'if (!pr) { process.stderr.write("HTTP 404: Not Found"); process.exit(1); }',
  'process.stdout.write(JSON.stringify(pr) + "\\n");',
].join('\n') + '\n');
let k = 0;
function scenario(prs, diffs = {}) {
  const file = `${root}/sc-${++k}.json`;
  write(file, JSON.stringify({ prs, diffs, log: `${root}/sc-${k}.log` }));
  return file;
}
const pr = (body, head, state = 'open', merged = false) => ({ body, state, merged, head: { sha: head } });
const OPEN3 = () => ({ 11: pr(BODY1, HEAD1), 13: pr('PR 3', HEAD3) });
function run(script, args, sc) {
  const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { cwd: repo, env: { ...gitEnv, SANAD_GH: fakeGh, SERIES_SCENARIO: sc }, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
let f = 0;
function findings(extra = {}) {
  const file = `${root}/findings-${++f}.json`;
  write(file, JSON.stringify({ findings: [{ severity: 'P0', where: 'src/routes.js:3', text: 'POST /admin/reset-all resets every account', verified: 'session', session: 'check-reset-all', ...extra }], skipped: [] }) + '\n');
  return file;
}
const close = (file, sc, more = [], by = '13') => run('pr-findings.mjs', ['close', '--file', file, '--id', 'F1', '--repo', repo, '--pr', URL1, '--by', by, ...more], sc);
const report = (file, sc) => run('pr-findings.mjs', ['report', '--file', file], sc).out;
const saved = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).findings[0];
const HOW = ['--how', 'read src/routes.js in the combined code: no reset-all route'];

test('[family 27] an open sibling with no recheck on the combined code: the finding stays a blocker, and the line hands the reviewer the combined code to recheck itself', () => {
  // The sibling's diff removes the very line: diff text alone still closes nothing.
  const sc = scenario(OPEN3(), { 13: "diff --git a/src/routes.js b/src/routes.js\n--- a/src/routes.js\n+++ b/src/routes.js\n@@ -3 +2,0 @@\n-app.post('/admin/reset-all', resetEverything);\n" });
  const file = findings();
  const r = close(file, sc);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`^BLOCKER STAYS: src/routes\\.js:3 — PR #13 is open and may fix it, but no recheck on the combined code is recorded: recheck the finding yourself on the combined code \\(PR #11 and PR #13 applied together\\), git tree ${COMBINED13}`, 'm'), r.out);
  assert.match(r.out, new RegExp(`--combined ${COMBINED13} --result gone\\|still --how`), r.out);
  assert.doesNotMatch(r.out, /owner/i, 'the reviewer runs the recheck itself; the owner is never asked');
  assert.equal(saved(file).closedBy, undefined);
  assert.doesNotMatch(report(file, sc), /closed by|CLOSED BY|MERGE ORDER/);
  // The same through series.mjs closes, the line reviewers run.
  const c = run('series.mjs', ['closes', '--repo', repo, '--pr', URL1, '--by', '13', '--where', 'src/routes.js:3'], sc);
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /^BLOCKER STAYS: src\/routes\.js:3 — PR #13 is open and may fix it, but no recheck on the combined code is recorded/m, c.out);
  // The diff-text matching is gone, not patched.
  assert.equal('judgeClose' in series, false);
  assert.equal('removedLines' in series, false);
  assert.ok(!fs.readFileSync(`${root}/sc-${k}.log`, 'utf8').includes('vnd.github.v3.diff'), 'no sibling diff is asked for');
});

test('[family 27] open sibling and a recheck of the combined code of now that finds the fault gone: closed by the sibling, with the merge-order line', () => {
  const sc = scenario(OPEN3());
  const file = findings();
  assert.equal(close(file, sc).code, 1, 'the recheck of F1 starts');
  const r = close(file, sc, ['--combined', COMBINED13, '--result', 'gone', ...HOW]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^CLOSED BY PR #13: src\/routes\.js:3 — closed by PR #13; merge together or in order$/m, r.out);
  assert.match(r.out, /^MERGE ORDER: merge them together, or in order: PR #11 \(PR 1 of 3\), then PR #13 \(PR 3 of 3\)$/m, r.out);
  assert.match(r.out, new RegExp(`^CHECKED: the recheck on the combined code \\(git tree ${COMBINED13}: PR #11 at ${HEAD1.slice(0, 12)} with PR #13 at ${HEAD3.slice(0, 12)}\\) found the fault gone: read src/routes\\.js in the combined code: no reset-all route$`, 'm'), r.out);
  assert.equal(saved(file).closedBy.pr, 13);
  assert.equal(saved(file).closedBy.combined, COMBINED13);
  const rep = report(file, sc);
  assert.match(rep, /^ {3}closed by PR #13; merge together or in order — not "do not merge" by itself$/m, rep);
  assert.match(rep, /^MERGE ORDER: merge them together, or in order: PR #11 \(PR 1 of 3\), then PR #13 \(PR 3 of 3\)$/m, rep);

  // A later close run that does not close deletes the old mark first: the recheck now finds the fault still there.
  const again = close(file, sc, ['--combined', COMBINED13, '--result', 'still']);
  assert.equal(again.code, 1, again.out);
  assert.match(again.out, /^BLOCKER STAYS: src\/routes\.js:3 — the recheck on the combined code .* found the fault still there/m, again.out);
  assert.equal(saved(file).closedBy, undefined, 'the old closed-by mark is deleted');
  assert.doesNotMatch(report(file, sc), /closed by|CLOSED BY|MERGE ORDER/);
});

test('[family 27] the fault still in the combined code, a closed or merged or unknown sibling, or a recheck of other code: the finding stays a blocker', () => {
  const cases = [
    ['still there', { 11: pr(BODY1, HEAD1), 12: pr('PR 2', HEAD2) }, '12', ['--combined', COMBINED12, '--result', 'still'], /the recheck on the combined code .* found the fault still there/],
    ['closed sibling', { 11: pr(BODY1, HEAD1), 13: pr('PR 3', HEAD3, 'closed', false) }, '13', ['--combined', COMBINED13, '--result', 'gone', ...HOW], /PR #13 is closed, not open: only a recheck with an open sibling PR can close a finding/],
    ['merged sibling', { 11: pr(BODY1, HEAD1), 13: pr('PR 3', HEAD3, 'closed', true) }, '13', ['--combined', COMBINED13, '--result', 'gone', ...HOW], /PR #13 is merged, not open/],
    ['unknown sibling', { 11: pr(BODY1, HEAD1) }, '13', ['--combined', COMBINED13, '--result', 'gone', ...HOW], /PR #13's state could not be read \(HTTP 404: Not Found\)/],
    ['state not given', { 11: pr(BODY1, HEAD1), 13: { body: 'PR 3', head: { sha: HEAD3 } } }, '13', ['--combined', COMBINED13, '--result', 'gone', ...HOW], /PR #13 is unknown, not open/],
    ['other code', OPEN3(), '13', ['--combined', COMBINED12, '--result', 'gone', ...HOW], new RegExp(`the recheck was on ${COMBINED12}, but the combined code of PR #11 and PR #13 now is git tree ${COMBINED13}`)],
    ['not in the block', { 11: pr(BODY1.replace(`- PR 3 of 3: ${URL3}`, '- PR 3 of 3: not opened yet'), HEAD1), 13: pr('PR 3', HEAD3) }, '13', ['--combined', COMBINED13, '--result', 'gone', ...HOW], /PR #13 is not an opened PR of this series in PR #11's block/],
    ['no block', { 11: pr('## What changed', HEAD1), 13: pr('PR 3', HEAD3) }, '13', ['--combined', COMBINED13, '--result', 'gone', ...HOW], /PR #11's text has no series block/],
  ];
  for (const [name, prs, by, more, line] of cases) {
    const sc = scenario(prs);
    // Each starts closed by an earlier run: the new run deletes that first.
    const file = findings({ closedBy: { pr: Number(by), order: 'MERGE ORDER: old' } });
    const r = close(file, sc, more, by);
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, /^BLOCKER STAYS: src\/routes\.js:3 — /m, `${name}: ${r.out}`);
    assert.match(r.out, line, `${name}: ${r.out}`);
    assert.equal(saved(file).closedBy, undefined, `${name}: the old closed-by mark is deleted`);
    assert.doesNotMatch(report(file, sc), /closed by|CLOSED BY|MERGE ORDER/, name);
  }
  // A refused run (no --how for gone) deletes the old mark too.
  const file = findings({ closedBy: { pr: 13, order: 'MERGE ORDER: old' } });
  const r = close(file, scenario(OPEN3()), ['--combined', COMBINED13, '--result', 'gone']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /--result gone needs --how/, r.out);
  assert.equal(saved(file).closedBy, undefined);
});

test('[family 27] the review brief tells the reviewer to run the recheck on the combined code itself, never to ask the owner, and never to write CLOSED BY in place of a note', () => {
  assert.match(SERIES_RULE, /yourself/);
  assert.match(SERIES_RULE, /never ask the owner to run it/);
  assert.match(SERIES_RULE, /combined code \(this PR and that PR applied together\)/);
  assert.match(SERIES_RULE, /--combined <tree> --result gone\|still --how/);
  assert.match(SERIES_RULE, /keep the finding as its note at its severity/);
  assert.doesNotMatch(SERIES_RULE, /in place of a note/);
  assert.doesNotMatch(SERIES_RULE, /removes or changes the line|real diff/);
});

// 2026-12-16 (Codex review PR 113, family 27, round 2): the rule made narrower. This PR is never its own sibling; a refused
// close run (a missing argument included) removes the old closed-by mark; the report asks GitHub again before it shows a
// closure, and shows none when it cannot read that the sibling is open with the same combined code.
test('[family 27 r2] a PR that lists its own address in its block is never its own sibling: --by this PR keeps the finding a blocker', () => {
  const self = BODY1.replace('- PR 2 of 3: https://github.com/shop/api/pull/12', `- PR 2 of 3: ${URL1}`);
  const sc = scenario({ 11: pr(self, HEAD1) });
  const file = findings();
  const r = close(file, sc, ['--combined', tree(HEAD1, HEAD1), '--result', 'gone', ...HOW], '11');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^BLOCKER STAYS: src\/routes\.js:3 — PR #11 is this PR: a PR never closes its own finding/m, r.out);
  assert.equal(saved(file).closedBy, undefined);
});

test('[family 27 r2] a close run refused for a missing argument removes the earlier closed-by mark', () => {
  for (const drop of ['--by', '--repo', '--pr']) {
    const file = findings({ closedBy: { pr: 13, order: 'MERGE ORDER: old', combined: COMBINED13 } });
    const all = { '--repo': repo, '--pr': URL1, '--by': '13' };
    const args = ['close', '--file', file, '--id', 'F1', ...Object.entries(all).filter(([k]) => k !== drop).flat()];
    const r = run('pr-findings.mjs', args, scenario(OPEN3()));
    assert.equal(r.code, 2, `${drop}: ${r.out}`);
    assert.match(r.out, /REFUSED: close needs/, r.out);
    assert.equal(saved(file).closedBy, undefined, `${drop}: the old closed-by mark is removed`);
  }
});

test('[family 27 r2] the report asks GitHub again: a sibling closed since, a combined tree that moved, or GitHub not answering shows no closure', () => {
  const sc = scenario(OPEN3());
  const file = findings();
  assert.equal(close(file, sc).code, 1, 'the recheck of F1 starts: the tool names the combined tree');
  assert.equal(close(file, sc, ['--combined', COMBINED13, '--result', 'gone', ...HOW]).code, 0);
  assert.match(report(file, sc), /closed by PR #13; merge together or in order/);
  const gone = [
    ['abandoned', scenario({ 11: pr(BODY1, HEAD1), 13: pr('PR 3', HEAD3, 'closed', false) }), /PR #13 is closed, not open/],
    ['moved', scenario({ 11: pr(BODY1, HEAD1), 13: pr('PR 3', HEAD2) }), /the recheck was on/],
    ['no answer', scenario({}), /could not be read/],
  ];
  for (const [name, sc2, why] of gone) {
    const rep = report(file, sc2);
    assert.doesNotMatch(rep, /closed by PR #13; merge together|CLOSED BY ANOTHER PR|MERGE ORDER/, `${name}: ${rep}`);
    assert.match(rep, /^ {3}not closed by PR #13 now — BLOCKER STAYS: src\/routes\.js:3 — /m, `${name}: ${rep}`);
    assert.match(rep, why, `${name}: ${rep}`);
  }
  // A saved mark without the recheck's record (an older file) shows no closure either.
  const old = findings({ closedBy: { pr: 13, order: 'MERGE ORDER: old' } });
  const rep = report(old, sc);
  assert.doesNotMatch(rep, /closed by PR #13; merge together|MERGE ORDER/, rep);
  assert.match(rep, /not closed by PR #13 now — the saved mark holds no recheck to ask GitHub about again/, rep);
});

// 2026-12-16 (Codex recheck PR 113, family 27, round 2): the closure rests only on what the tools record. A verdict counts
// only on the combined tree the tool named for this very finding (its own started recheck); a series block that is not a
// whole series with this PR in it names no sibling; a close run missing an argument's value removes the old mark; the
// report shows the merge order GitHub gives now.
test('[family 27 r2] a verdict counts only after this finding\'s own recheck was started on that combined tree', () => {
  const sc = scenario(OPEN3());
  const two = `${root}/findings-two.json`;
  write(two, JSON.stringify({ findings: [
    { severity: 'P0', where: 'src/routes.js:3', text: 'first', verified: 'session', session: 's1' },
    { severity: 'P0', where: 'src/routes.js:4', text: 'second', verified: 'session', session: 's2' },
  ], skipped: [] }) + '\n');
  const closeId = (id, more = []) => run('pr-findings.mjs', ['close', '--file', two, '--id', id, '--repo', repo, '--pr', URL1, '--by', '13', ...more], sc);
  assert.equal(closeId('F1').code, 1);
  // F2's verdict on F1's tree, with no recheck of F2 started: a blocker still, nothing recorded.
  const r = closeId('F2', ['--combined', COMBINED13, '--result', 'gone', '--how', 'ok']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^BLOCKER STAYS: src\/routes\.js:4 — no recheck of this finding was started on git tree [0-9a-f]+: run this close without --combined and --result first/m, r.out);
  assert.equal(JSON.parse(fs.readFileSync(two, 'utf8')).findings[1].closedBy, undefined);
  assert.equal(closeId('F2').code, 1);
  assert.equal(closeId('F2', ['--combined', COMBINED13, '--result', 'gone', ...HOW]).code, 0);
});

test('[family 27 r2] a series block that is no whole series with this PR in it names no sibling', () => {
  const lone = ['<!-- sanad-series -->', '**This PR is PR 1 of 1 of one task.**', `- PR 1 of 1: ${URL3}`, '<!-- /sanad-series -->'].join('\n');
  const twice = BLOCK.replace('- PR 2 of 3: https://github.com/shop/api/pull/12', '- PR 3 of 3: https://github.com/shop/api/pull/12');
  for (const body of [lone, twice]) {
    const sc = scenario({ 11: pr(body, HEAD1), 13: pr('PR 3', HEAD3) });
    const r = close(findings(), sc);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^BLOCKER STAYS: src\/routes\.js:3 — PR #11's text has no whole series block/m, r.out);
  }
});

test('[family 27 r2] a close run with an argument left without its value removes the old mark', () => {
  const file = findings({ closedBy: { pr: 13, order: 'MERGE ORDER: old', combined: COMBINED13 } });
  const r = run('pr-findings.mjs', ['close', '--file', file, '--id', 'F1', '--repo', repo, '--pr', URL1, '--by', '13', '--combined', COMBINED13, '--result', 'still', '--how'], scenario(OPEN3()));
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /REFUSED: --how needs a value/, r.out);
  assert.equal(saved(file).closedBy, undefined);
});

test('[family 27 r2] the report gives the merge order of now, not the saved one', () => {
  const sc = scenario(OPEN3());
  const file = findings();
  assert.equal(close(file, sc).code, 1);
  assert.equal(close(file, sc, ['--combined', COMBINED13, '--result', 'gone', ...HOW]).code, 0);
  const swapped = ['<!-- sanad-series -->', '**This PR is PR 3 of 3 of one task.**', `- PR 1 of 3: ${URL3}`, '- PR 2 of 3: https://github.com/shop/api/pull/12', '- PR 3 of 3: this PR', '<!-- /sanad-series -->'].join('\n');
  const rep = report(file, scenario({ 11: pr(swapped, HEAD1), 13: pr('PR 3', HEAD3) }));
  assert.match(rep, /^MERGE ORDER: merge them together, or in order: PR #13 \(PR 1 of 3\), then PR #11 \(PR 3 of 3\)$/m, rep);
  assert.doesNotMatch(rep, /PR #11 \(PR 1 of 3\), then PR #13/, rep);
});
