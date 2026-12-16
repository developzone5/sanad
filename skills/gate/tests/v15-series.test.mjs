// 2026-12-15 (owner, 1.5.0 item 49): "A reviewer judged PR 1 of a three-PR task alone and said "do not merge" for two
// faults that PR 3 of the same task removes. Nothing told it the task was split. Rule: for a split task, Sanad writes a
// fixed block at the top of every PR text: "PR k of N", the links of the other PRs of the series (or "not opened yet"),
// and one line for each thing left to another PR of the series, naming which. When a later PR of the series opens, the
// tool updates this block in the earlier PRs' texts and gives the owner the one command that posts the change. The
// reviewer reads the block. A finding that the block assigns to another PR of the series is checked against that PR's
// real diff: when the diff removes or fixes it, the finding is reported as "closed by PR #x; merge together or in order"
// and does not make the verdict "do not merge" by itself. When that PR does not exist yet or its diff does not close the
// finding, the finding stays a blocker, with one line saying so. The reviewer never takes the block's word without the
// diff. Test: a review of PR 1 with a sibling PR whose diff removes the faulty endpoint reports "closed by" and a
// merge-order line; the same review with no sibling PR, or a sibling that does not touch it, keeps the finding as a
// blocker."
// 2026-12-16 (Codex review PR 113, family 27; owner update): a sibling PR never closes a finding by its diff text. While the
// block assigns the finding to a sibling PR that is open, the reviewer rechecks it itself on the combined code (both PRs
// applied together); only that recorded recheck, with the fault gone, gives "closed by". A sibling not open, no recheck,
// or the fault still there keeps the finding a blocker.
// GitHub is a script of this test's own (SANAD_GH, as pr-watch.mjs reads it): it answers each PR (its text, state and head
// commit) from a scenario file and writes every PR text change to a log. No network; temp folders only; no time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { seriesBlock, withBlock, readBlock, opensWith, OPEN, CLOSE } from '../scripts/series.mjs';
import { readScope, scopeBlock, SERIES_RULE } from '../scripts/review-brief.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const plugin = path.join(here, '..', '..', '..');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-series-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const URL1 = 'https://github.com/shop/api/pull/11', URL2 = 'https://github.com/shop/api/pull/12', URL3 = 'https://github.com/shop/api/pull/13';

// A split task of three PRs: T1 in PR 1, T2 and T3 in PR 2, T4 in PR 3.
function splitNotes(dir, urls = {}) {
  write(`${dir}/lines.md`, 'T1. The admin can reset one account.\nT2. The reset is logged.\nT3. The reset asks for a second admin.\nT4. The old reset-all endpoint is removed.\n');
  write(`${dir}/split.json`, JSON.stringify({ prs: 3, current: 1, lines: { T1: 1, T2: 2, T3: 2, T4: 3 }, starts: {}, at: '2026-12-15T10:00:00Z' }) + '\n');
  if (Object.keys(urls).length) write(`${dir}/series.json`, JSON.stringify({ urls }) + '\n');
  return dir;
}

// The fake GitHub: `api repos/o/r/pulls/<n> --jq .body` (the PR text), `api repos/o/r/pulls/<n>` (the PR as JSON: body,
// state, merged, head.sha), and a PATCH of a PR text. A diff is never asked for: diff text closes nothing (family 27).
const fakeGh = `${root}/fake-gh.cjs`;
write(fakeGh, [
  "const fs = require('fs');",
  'const sc = JSON.parse(fs.readFileSync(process.env.SERIES_SCENARIO, "utf8"));',
  'const a = process.argv.slice(2);',
  'fs.appendFileSync(sc.log + ".calls", JSON.stringify(a) + "\\n");',
  'const api = a.find((x) => /^repos\\//.test(x)) || "";',
  'const n = (/pulls\\/(\\d+)$/.exec(api) || [])[1];',
  'if (a.includes("PATCH")) {',
  '  const f = a[a.indexOf("-F") + 1].replace(/^body=@/, "");',
  '  fs.appendFileSync(sc.log, JSON.stringify({ n, body: fs.readFileSync(f, "utf8") }) + "\\n");',
  '  sc.prs[n].body = fs.readFileSync(f, "utf8"); fs.writeFileSync(process.env.SERIES_SCENARIO, JSON.stringify(sc));',
  '  process.stdout.write(n + "\\n"); process.exit(0);',
  '}',
  'if (a.some((x) => /vnd\\.github\\.v3\\.diff/.test(x))) { process.stderr.write("a diff was asked for"); process.exit(1); }',
  'if (sc.prs[n] === undefined) { process.stderr.write("HTTP 404: Not Found"); process.exit(1); }',
  'if (a.includes("--jq") && a[a.indexOf("--jq") + 1] === ".body") { process.stdout.write(sc.prs[n].body + "\\n"); process.exit(0); }',
  'process.stdout.write(JSON.stringify(sc.prs[n]) + "\\n");',
].join('\n') + '\n');
// A PR as GitHub answers it.
const pr = (body, head = '0'.repeat(40), state = 'open', merged = false) => ({ body, state, merged, head: { sha: head } });
function scenario(name, prs) {
  const file = `${root}/${name}.json`;
  write(file, JSON.stringify({ prs, log: `${root}/${name}.log` }));
  return file;
}
function run(script, args, sc, cwd = root) {
  const env = { ...process.env, SANAD_GH: fakeGh, SERIES_SCENARIO: sc };
  const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { cwd, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

test('[1.5.0 49] the series block: "PR k of N", each other PR\'s address or "not opened yet", and each line left to a later PR, naming which', () => {
  const notes = splitNotes(`${root}/block`);
  assert.deepEqual(seriesBlock(notes), [
    OPEN,
    '**This PR is PR 1 of 3 of one task.**',
    '- PR 1 of 3: this PR',
    '- PR 2 of 3: not opened yet',
    '- PR 3 of 3: not opened yet',
    'Left to another PR of this task:',
    '- T2 → PR 2 of 3 (not opened yet): The reset is logged.',
    '- T3 → PR 2 of 3 (not opened yet): The reset asks for a second admin.',
    '- T4 → PR 3 of 3 (not opened yet): The old reset-all endpoint is removed.',
    CLOSE,
  ]);
  splitNotes(notes, { 1: URL1, 2: URL2 });
  const pr2 = seriesBlock(notes, 2);
  assert.ok(pr2.includes(`- PR 1 of 3: ${URL1}`) && pr2.includes('- PR 2 of 3: this PR') && pr2.includes('- PR 3 of 3: not opened yet'), pr2.join('\n'));
  assert.ok(pr2.includes('- T4 → PR 3 of 3 (not opened yet): The old reset-all endpoint is removed.') && !pr2.some((l) => /T[123] →/.test(l)), pr2.join('\n'));
  assert.ok(seriesBlock(notes, 3).includes('Left to another PR of this task: none'));
  // Not split: no block.
  fs.mkdirSync(`${root}/plain`, { recursive: true });
  assert.equal(seriesBlock(`${root}/plain`), null);
  // At the top of a text with none; in place of the old one in a text that has one; the rest kept.
  const text = withBlock('## What changed and why\n\nThe reset.\n', seriesBlock(notes, 1));
  assert.ok(opensWith(text, seriesBlock(notes, 1)), text);
  assert.match(text, /^## What changed and why$/m);
  const again = withBlock(`intro\n${text}`, seriesBlock(notes, 2));
  assert.equal(again.split(OPEN).length, 2, 'one block, never two');
  assert.match(again, /^intro\n<!-- sanad-series -->\n\*\*This PR is PR 2 of 3/);
  assert.deepEqual(readBlock(text).map((p) => [p.k, p.self, p.number]), [[1, true, null], [2, false, 12], [3, false, null]]);
});

test('[1.5.0 49] a later PR opens: the tool prints the one command that posts the block, and that command updates the earlier PRs\' texts on GitHub', () => {
  const notes = splitNotes(`${root}/opened`, { 1: URL1 });
  const old1 = `${seriesBlock(notes, 1).join('\n')}\n\n## What changed and why\n\nPR 1 text the owner edited on GitHub.`;
  const sc = scenario('opened', { 11: pr(old1), 12: pr('## What changed and why\n\nPR 2.') });
  const r = run('series.mjs', ['opened', '--notes', notes, '--pr', '2', '--url', URL2], sc);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^SERIES: PR 2 of 3 opened: https:\/\/github\.com\/shop\/api\/pull\/12$/m, r.out);
  assert.match(r.out, /^SERIES: the block in the text of PR 1 \(https:\/\/github\.com\/shop\/api\/pull\/11\) is out of date\. The one command that posts the change, for the owner:$/m, r.out);
  const post = r.out.split(/\r?\n/).filter((l) => /series\.mjs'? post /.test(l));
  assert.equal(post.length, 1, `one command:\n${r.out}`);
  assert.equal(fs.existsSync(`${root}/opened.log`), false, '"opened" posts nothing itself: the command is the owner\'s');
  // The owner's command, run as printed.
  const w = post[0].match(/'[^']*'|\S+/g).map((x) => x.replace(/^'|'$/g, ''));
  assert.equal(w[0], 'node');
  const p = run(path.basename(w[1]), w.slice(2), sc);
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /^SERIES POSTED: PR 1 \(#11\) has the block of now$/m, p.out);
  assert.match(p.out, /^SERIES POSTED: PR 2 \(#12\) has the block of now$/m, p.out);
  const log = fs.readFileSync(`${root}/opened.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const pr1 = log.find((x) => x.n === '11').body;
  assert.ok(pr1.includes(`- PR 2 of 3: ${URL2}`) && pr1.includes('- T2 → PR 2 of 3 (https://github.com/shop/api/pull/12): The reset is logged.'), pr1);
  assert.match(pr1, /PR 1 text the owner edited on GitHub\./, 'the owner\'s own text is kept');
  assert.equal(pr1.split(OPEN).length, 2);
  assert.ok(opensWith(log.find((x) => x.n === '12').body, seriesBlock(notes, 2)));
  // Run again: nothing changed, nothing posted.
  const again = run(path.basename(w[1]), w.slice(2), sc);
  assert.match(again.out, /^SERIES: PR 1 \(#11\) is up to date$/m, again.out);
  assert.equal(fs.readFileSync(`${root}/opened.log`, 'utf8').trim().split('\n').length, 2);
});

// The owner's test: a review of PR 1 of shop/api. PR 1 (#11) adds the reset-all endpoint at src/routes.js:3 (a P0
// finding); PR 3 (#13), on top of PR 1, removes it. 2026-12-16 (Codex review PR 113, family 27): the repository holds both
// PRs' head commits, so the combined code (both applied together) can be made and rechecked.
function reviewRepo(dir) {
  const g = (...a) => {
    const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: `${root}/no-gitconfig`, GIT_CONFIG_NOSYSTEM: '1' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const commit = (msg) => g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg);
  fs.mkdirSync(dir, { recursive: true });
  g('init', '-q', '-b', 'base');
  write(`${dir}/src/routes.js`, "import { resetOne, resetEverything } from './reset.js';\napp.post('/admin/reset', resetOne);\n");
  g('add', '-A'); commit('base');
  g('checkout', '-qb', 'pr1');
  write(`${dir}/src/routes.js`, "import { resetOne, resetEverything } from './reset.js';\napp.post('/admin/reset', resetOne);\napp.post('/admin/reset-all', resetEverything);\n");
  g('add', '-A'); commit('PR 1');
  const head1 = g('rev-parse', 'HEAD');
  g('checkout', '-qb', 'pr3');
  write(`${dir}/src/routes.js`, "import { resetOne, resetEverything } from './reset.js';\napp.post('/admin/reset', resetOne);\n");
  g('add', '-A'); commit('PR 3');
  const head3 = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'pr1');
  const combined = g('merge-tree', '--write-tree', head1, head3).split(/\r?\n/)[0];
  return { repo: dir, head1, head3, combined };
}
function pr1Body(urls) {
  const notes = splitNotes(`${root}/series-${Object.keys(urls).join('')}`, urls);
  return `${seriesBlock(notes, 1).join('\n')}\n\n## What changed and why\n\nThe reset of one account.`;
}
function findingsWith(name) {
  const file = `${root}/${name}/findings.json`;
  write(file, JSON.stringify({ findings: [{ severity: 'P0', where: 'src/routes.js:3', text: 'POST /admin/reset-all resets every account with no second admin', verified: 'session', session: 'check-reset-all' }], skipped: [] }) + '\n');
  return file;
}

// 2026-12-16 (Codex review PR 113, family 27): closed only by the reviewer's own recheck on the combined code, with the
// sibling PR open; diff text is never read.
const HOW = ['--how', 'read src/routes.js in the combined code: no reset-all route'];
test('[1.5.0 49] review of PR 1 with an open sibling PR and a recheck on the combined code that finds the endpoint gone: "closed by" and a merge-order line, not "do not merge" by itself', () => {
  const { repo, head1, head3, combined } = reviewRepo(`${root}/review-closed`);
  const sc = scenario('closed', { 11: pr(pr1Body({ 1: URL1, 3: URL3 }), head1), 13: pr('PR 3', head3) });
  const file = findingsWith('closed');
  const close = (more) => run('pr-findings.mjs', ['close', '--file', file, '--id', 'F1', '--repo', repo, '--pr', URL1, '--by', '13', ...more], sc, repo);
  // No recheck yet: it stays, and the line hands the reviewer the combined code to recheck itself.
  const first = close([]);
  assert.equal(first.code, 1, first.out);
  assert.match(first.out, new RegExp(`^BLOCKER STAYS: src/routes\\.js:3 — PR #13 is open and may fix it, but no recheck on the combined code is recorded: recheck the finding yourself on the combined code \\(PR #11 and PR #13 applied together\\), git tree ${combined}`, 'm'), first.out);
  // The reviewer read the combined code: the fault is gone.
  const r = close(['--combined', combined, '--result', 'gone', ...HOW]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^CLOSED BY PR #13: src\/routes\.js:3 — closed by PR #13; merge together or in order$/m, r.out);
  assert.match(r.out, /^MERGE ORDER: merge them together, or in order: PR #11 \(PR 1 of 3\), then PR #13 \(PR 3 of 3\)$/m, r.out);
  assert.match(r.out, new RegExp(`^CHECKED: the recheck on the combined code \\(git tree ${combined}: PR #11 at ${head1.slice(0, 12)} with PR #13 at ${head3.slice(0, 12)}\\) found the fault gone: read src/routes\\.js in the combined code: no reset-all route$`, 'm'), r.out);
  const rep = run('pr-findings.mjs', ['report', '--file', file], sc, repo).out;
  assert.match(rep, /^ {3}closed by PR #13; merge together or in order — not "do not merge" by itself$/m, rep);
  assert.match(rep, /^CLOSED BY ANOTHER PR OF THE SERIES: 1 \(F1 by PR #13\); none makes the verdict "do not merge" by itself$/m, rep);
  assert.match(rep, /^MERGE ORDER: merge them together, or in order: PR #11 \(PR 1 of 3\), then PR #13 \(PR 3 of 3\)$/m, rep);
  assert.ok(!fs.readFileSync(`${root}/closed.log.calls`, 'utf8').includes('vnd.github.v3.diff'), 'no sibling diff is asked for');
});

test('[1.5.0 49] the same review with the sibling not opened, closed or merged, no recheck, or the fault still in the combined code keeps the finding a blocker with one line', () => {
  const { repo, head1, head3, combined } = reviewRepo(`${root}/review-stays`);
  const body = pr1Body({ 1: URL1, 3: URL3 });
  const gone = ['--combined', combined, '--result', 'gone', ...HOW];
  const cases = [
    ['not-opened', { 11: pr(pr1Body({ 1: URL1 }), head1), 13: pr('PR 3', head3) }, gone, /^BLOCKER STAYS: src\/routes\.js:3 — PR #13 is not an opened PR of this series in PR #11's block \(not opened yet, or not of this task\)$/m],
    ['closed', { 11: pr(body, head1), 13: pr('PR 3', head3, 'closed', false) }, gone, /^BLOCKER STAYS: src\/routes\.js:3 — PR #13 is closed, not open: only a recheck with an open sibling PR can close a finding$/m],
    ['merged', { 11: pr(body, head1), 13: pr('PR 3', head3, 'closed', true) }, gone, /^BLOCKER STAYS: src\/routes\.js:3 — PR #13 is merged, not open: only a recheck with an open sibling PR can close a finding$/m],
    ['no-recheck', { 11: pr(body, head1), 13: pr('PR 3', head3) }, [], /^BLOCKER STAYS: src\/routes\.js:3 — PR #13 is open and may fix it, but no recheck on the combined code is recorded/m],
    ['still', { 11: pr(body, head1), 13: pr('PR 3', head3) }, ['--combined', combined, '--result', 'still'], new RegExp(`^BLOCKER STAYS: src/routes\\.js:3 — the recheck on the combined code \\(git tree ${combined}\\) found the fault still there$`, 'm')],
    ['no-block', { 11: pr('## What changed and why\n\nPR 3 (#13) removes the reset-all endpoint.', head1), 13: pr('PR 3', head3) }, gone, /^BLOCKER STAYS: src\/routes\.js:3 — PR #11's text has no series block, so no other PR is known to close it$/m],
    ['no-sibling', { 11: pr(body, head1) }, gone, /^BLOCKER STAYS: src\/routes\.js:3 — PR #13's state could not be read \(HTTP 404: Not Found\)/m],
  ];
  for (const [name, prs, more, line] of cases) {
    const sc = scenario(`stays-${name}`, prs);
    const file = findingsWith(`stays-${name}`);
    const r = run('pr-findings.mjs', ['close', '--file', file, '--id', 'F1', '--repo', repo, '--pr', URL1, '--by', '13', ...more], sc, repo);
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, line, `${name}: ${r.out}`);
    assert.match(r.out, /^F1 stays a blocker; nothing recorded\.$/m, r.out);
    const rep = run('pr-findings.mjs', ['report', '--file', file], sc, repo).out;
    assert.doesNotMatch(rep, /closed by|CLOSED BY|MERGE ORDER/, `${name}: ${rep}`);
    // series.mjs closes, the check reviewers run: the same answer.
    const c = run('series.mjs', ['closes', '--repo', repo, '--pr', URL1, '--by', '13', '--where', 'src/routes.js:3', ...more], sc, repo);
    assert.equal(c.code, 1, c.out);
    assert.match(c.out, line, c.out);
  }
});

test('[1.5.0 49] the review briefs of a split task carry the block and the rule; the ship steps give the "opened" line', async () => {
  const notes = splitNotes(`${root}/brief`);
  write(`${notes}/scope.md`, 'Reset one account.\n');
  const lines = scopeBlock(readScope(notes, ''));
  assert.ok(lines.includes('## This PR is one PR of a split task — the series block at the top of its PR text'), lines.join('\n'));
  assert.ok(lines.includes('- T4 → PR 3 of 3 (not opened yet): The old reset-all endpoint is removed.') && lines.includes(SERIES_RULE), lines.join('\n'));
  // 2026-12-16 (Codex review PR 113, family 27): the rule says the recheck on the combined code, run by the reviewer.
  assert.match(SERIES_RULE, /never take the block's word or that PR's diff text for it/);
  assert.match(SERIES_RULE, /a recheck on the combined code \(this PR and that PR applied together\)/);
  assert.match(SERIES_RULE, /Do that recheck yourself, never ask the owner to run it/);
  assert.match(SERIES_RULE, /--combined <tree> --result gone\|still --how/);
  assert.match(SERIES_RULE, /closed by PR #<n>; merge together or in order/);
  assert.match(SERIES_RULE, /does not make the verdict "do not merge" by itself/);
  assert.match(SERIES_RULE, /Any other answer \(that PR is not open, the combined code cannot be made, no recheck, or the fault still there\) keeps the finding a note at its severity/);
  // Not split: no block in the brief.
  write(`${root}/plain-brief/scope.md`, 'Reset one account.\n');
  assert.ok(!scopeBlock(readScope(`${root}/plain-brief`, '')).some((l) => /split task/.test(l)));
  const { shipSteps } = await import('../scripts/notes.mjs');
  const steps = shipSteps({ repo: root, base: 'origin/staging', notes });
  assert.ok(steps.some((l) => /^ {2}6\. Split task: once the PR is open, save its address .*series\.mjs'? opened --notes \S+ --pr 1 --url <the PR's address>/.test(l)), steps.join('\n'));
  assert.ok(!shipSteps({ repo: root, base: 'origin/staging', notes: `${root}/plain-brief` }).some((l) => /series\.mjs/.test(l)));
});

test('[1.5.0 49] pages: the full PR review, the review checklist and the rare cases say the series rule', () => {
  const read = (p) => fs.readFileSync(path.join(plugin, p), 'utf8');
  // 2026-12-16 (Codex review PR 113, family 27): the pages say the recheck on the combined code, run by the reviewer itself
  // only while the sibling PR is open, never by the owner; never the block's word or the sibling's diff text.
  const full = read('skills/sanad/reference/full-pr-review.md');
  assert.match(full, /A split task's PR text opens with a series block/);
  assert.match(full, /never closed by the block's word or by that PR's diff text: only a recheck on the combined code \(this PR and that PR applied together\), which you run yourself, only while that PR is open; never ask the owner to run it\. Run `node \$\{CLAUDE_PLUGIN_ROOT\}\/skills\/gate\/scripts\/series\.mjs closes /);
  assert.match(full, /--combined <tree> --result gone\|still --how/);
  assert.match(full, /`SERIES: <file:line> closed by PR #<n>; merge together or in order` and its `MERGE ORDER:` line; it does not make the verdict FIX by itself/);
  assert.match(full, /Any other answer \(that PR is not open, the combined code cannot be made, no recheck, or the fault still there\): report the finding at its severity, with that one line/);
  assert.match(full, /pr-findings\.mjs close --file <notes>\/findings-<NEW>\.json --id F<n> /);
  assert.doesNotMatch(full, /a finding a later PR removes is still a finding of this PR/);
  assert.doesNotMatch(full, /checked against that PR's real diff/);
  const list = read('skills/sanad/reference/review-checklist.md');
  assert.match(list, /^- `SERIES:` .*never closed by the block's word or by that PR's diff text: only a recheck on the combined code .*which you run yourself .*only while that PR is open; never ask the owner to run it\..*`CLOSED BY`: .*merge together or in order.*no reason for "do not merge" by itself\. Any other answer .*stays a note at its severity/m);
  assert.doesNotMatch(list, /checked against that PR's real diff/);
  const rare = read('skills/sanad/reference/loop-rare-cases.md');
  assert.match(rare, /\*\*The series block\.\*\* A split task's PR text opens with a fixed block/);
  assert.match(rare, /prints the one command that updates the block in the earlier PRs' texts \(`series\.mjs post`\), for the owner to run/);
  assert.match(rare, /Only while that PR is open does the reviewer recheck the finding itself, on the combined code/);
  assert.match(rare, /and never asks the owner to run it/);
  assert.doesNotMatch(rare, /checked against that PR's real diff/);
});
