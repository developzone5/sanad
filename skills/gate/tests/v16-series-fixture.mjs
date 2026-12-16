// v16-series-fixture.mjs — a two-PR series that GitHub answers about, for the 1.6.0 verdict tests (2026-12-16).
//
// A closed-by mark (pr-findings.mjs close, family 27) counts only after GitHub is asked again, now (series.mjs closes):
// this PR's text holds the series block, the sibling PR is open, and the combined code of their heads is the very tree the
// reviewer rechecked. This makes that world: a temporary repository with PR #11 and PR #13 as commits, and a GitHub that
// is a script of the test's own (SANAD_GH), whose answers the test changes (`sibling('closed')`). No network.
import './safe-env.mjs';
import { gitEnv, tempRoot } from './v16-fixture.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const ORDER = 'MERGE ORDER: merge them together, or in order: PR #11 (PR 1 of 2), then PR #13 (PR 2 of 2)';
const URL11 = 'https://github.com/shop/api/pull/11', URL13 = 'https://github.com/shop/api/pull/13';
const BODY11 = ['<!-- sanad-series -->', '**This PR is PR 1 of 2 of one task.**', '- PR 1 of 2: this PR',
  `- PR 2 of 2: ${URL13}`, '<!-- /sanad-series -->', '', '## What changed and why', '', 'The reset of one account.'].join('\n');

/**
 * Sets SANAD_GH and SERIES_SCENARIO in this process (gh's children inherit them) and returns { head11, head13, closedBy, sibling }:
 * closedBy is the mark close saves after a recheck of the combined code of now; sibling(state, merged) changes what
 * GitHub says of PR #13 from then on.
 */
export function seriesWorld() {
  const root = tempRoot('v16-series');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const env = gitEnv();
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (text) => fs.writeFileSync(path.join(repo, 'reset.js'), text);
  git('init', '-q', '-b', 'base');
  git('config', 'core.autocrlf', 'false');
  put('export const resetOne = () => null;\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'pr11');
  put('export const resetOne = () => null;\nexport const resetAll = () => null;\n');
  git('add', '-A'); git('commit', '-qm', 'PR 11');
  const head11 = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'pr13');
  put('export const resetOne = () => null;\nexport const resetAll = (user) => user.admin && null;\n');
  git('add', '-A'); git('commit', '-qm', 'PR 13');
  const head13 = git('rev-parse', 'HEAD');
  const combined = git('merge-tree', '--write-tree', head11, head13).split(/\r?\n/)[0];
  const gh = path.join(root, 'fake-gh.cjs');
  const scenario = path.join(root, 'scenario.json');
  fs.writeFileSync(gh, [
    "const fs = require('fs');",
    'const sc = JSON.parse(fs.readFileSync(process.env.SERIES_SCENARIO, "utf8"));',
    'const api = process.argv.slice(2).find((x) => /^repos\\//.test(x)) || "";',
    'const pr = sc[(/pulls\\/(\\d+)$/.exec(api) || [])[1]];',
    'if (!pr) { process.stderr.write("HTTP 404: Not Found"); process.exit(1); }',
    'process.stdout.write(JSON.stringify(pr) + "\\n");',
  ].join('\n') + '\n');
  const answer = (state, merged) => fs.writeFileSync(scenario, JSON.stringify({
    11: { body: BODY11, state: 'open', merged: false, head: { sha: head11 } },
    13: { body: 'PR 2', state, merged, head: { sha: head13 } },
  }));
  answer('open', false);
  Object.assign(process.env, { SANAD_GH: gh, SERIES_SCENARIO: scenario });
  // head11: PR #11's head, the commit a review of PR #11 reviews (its record's commit, round 3 family 49).
  return {
    head11, head13,
    closedBy: { pr: 13, order: ORDER, combined, how: 'the admin check is there in the combined code', repo, thisPr: URL11 },
    sibling: (state, merged = false) => answer(state, merged),
  };
}
