import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 24, round 3 — a record of a split task counts only on its own branch and commit):
// "a record counts for the current PR only when its pr is the current PR's integer, its branch is the branch checked out
// now (a detached HEAD has none: nothing counts), and the commit it was made on is HEAD or in HEAD's history; the quick
// approval has its exact shape; a late report counts only when no earlier PR's run could have written it; a missing size
// record says 'run size for this PR'; a commit that only matches the integration branch is not work."
// Items (Codex check fflow): sanad.mjs:711 (PR 2's pins counted on PR 1's branch), :710 (a detached HEAD carried an
// approval to another commit), :816 (quick-pr2.json with words "no" removed the review), :762 (the size made before the
// split was lost for PR 1), :763 (size.txt of another PR completed PR 2's plan), :873 (an integration update counted as
// work), :1071 (PR 1's late report filled PR 2's seat), steps.mjs:573 (the plan step sent PR 2 back to PR 1).
// Temp folders only; no real session log, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r3-split-records-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
for (const k of Object.keys(process.env)) if (/^SANAD_|^CLAUDE_CODE_SESSION_ID$/i.test(k)) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: root, USERPROFILE: root, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_CODEX_HOME: path.join(root, 'no-codex') });
const here = path.dirname(fileURLToPath(import.meta.url));
const sanad = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'sanad.mjs')).href);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const json = (file, v) => write(file, JSON.stringify(v, null, 2) + '\n');
const rm = (file) => fs.rmSync(file, { force: true });

let n = 0;
/** staging with one commit; feature/one with two commits (PR 1); feature/two on feature/one with one commit (PR 2). */
function task(current, { split = true } = {}) {
  const dir = path.join(root, `t${++n}`), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'staging');
  write(path.join(repo, 'README.md'), 'x\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'feature/one');
  for (const i of [1, 2]) { write(path.join(repo, `a${i}.mjs`), `export const a = ${i};\n`); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', `feat: ${i}`); }
  git(repo, 'checkout', '-qb', 'feature/two');
  write(path.join(repo, 'b.mjs'), 'export const b = 1;\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'feat: b');
  git(repo, 'checkout', '-q', 'feature/one');
  json(path.join(notes, 'task.json'), { base: 'staging' });
  write(path.join(notes, 'lines.md'), 'T1. One.\nT2. Two.\n');
  if (split) json(path.join(notes, 'split.json'), { prs: 2, current, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00.000Z' });
  return { repo, notes, at: (b) => git(repo, 'rev-parse', b), facts: () => sanad.readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }) }) };
}
const SIZE = { tool: 'small', saved: 'small', mode: 'plan', files: ['a.mjs'], names: [], at: '2026-12-16T10:00:00.000Z' };
const AT = '2026-12-16T10:00:00.000Z';

test('[family 24 r3, fflow sanad.mjs:711] a pin of PR 2 never counts while PR 1\'s branch is checked out', () => {
  const t = task(2);
  const two = t.at('feature/two'), tree = git(t.repo, 'rev-parse', 'feature/two^{tree}');
  const pin = { kind: 'full', commit: two, tree, mergeBase: t.at('staging'), seats: ['fresh eyes'], frozen: '', at: AT, round: 1, pr: 2, branch: 'feature/two' };
  json(path.join(t.notes, 'review-pin.json'), { version: 1, pins: [pin] });
  assert.equal(t.facts().pins.length, 0, 'feature/one checked out: PR 2\'s pin is not this branch\'s');
  git(t.repo, 'checkout', '-q', 'feature/two');
  assert.equal(t.facts().pins.length, 1, 'on its own branch, at its commit: it counts');
  json(path.join(t.notes, 'review-pin.json'), { version: 1, pins: [{ ...pin, branch: undefined }] });
  assert.equal(t.facts().pins.length, 0, 'a pin with no branch on a split task: not this branch\'s');
});

test('[family 24 r3, fflow sanad.mjs:710] a detached HEAD has no branch: no approval or size record carries to another commit', () => {
  const t = task(2);
  const two = t.at('feature/two');
  git(t.repo, 'checkout', '-q', '--detach', two);
  json(path.join(t.notes, 'quick-pr2.json'), { words: 'go quick', pr: 2, branch: '', head: two, at: AT });
  json(path.join(t.notes, 'size-pr2.json'), { ...SIZE, pr: 2, branch: '', head: two });
  git(t.repo, 'checkout', '-q', '--detach', t.at('feature/one'));
  const f = t.facts();
  assert.equal(f.quick, null, 'the approval saved at another detached commit');
  assert.equal(f.has.size, false);
  git(t.repo, 'checkout', '-q', '--detach', two);
  assert.equal(t.facts().quick, null, 'detached at the same commit: no branch, still nothing counts');
});

test('[family 24 r3, fflow sanad.mjs:816] a quick approval counts only in its exact shape', () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const head = t.at('HEAD');
  const rec = { pr: 2, branch: 'feature/two', head, at: AT };
  for (const [bad, why] of [[{ ...rec, words: 'no' }, 'words "no"'], [{ ...rec, words: 'go quick', at: 'later' }, 'no time'], [{ ...rec, words: 'not now, go quick' }, 'a no in the words'], [{ ...rec, words: 'anything', by: 'setting' }, 'a setting with other words']]) {
    json(path.join(t.notes, 'quick-pr2.json'), bad);
    assert.equal(t.facts().quick, null, why);
  }
  json(path.join(t.notes, 'quick-pr2.json'), { ...rec, words: 'go quick' });
  assert.ok(t.facts().quick, 'the owner\'s own go quick, in its shape');
  const u = task(0, { split: false });
  json(path.join(u.notes, 'quick.json'), { words: 'no', at: AT });
  assert.equal(u.facts().quick, null, 'not split: words "no" are no go quick either');
  json(path.join(u.notes, 'quick.json'), { words: 'go quick', at: AT });
  assert.ok(u.facts().quick);
});

test('[family 24 r3, fflow sanad.mjs:762] the size check made before the split stays PR 1\'s, on its branch and commit', () => {
  const t = task(1);
  const head = t.at('HEAD');
  json(path.join(t.notes, 'size.json'), { ...SIZE, branch: 'feature/one', head });
  let f = t.facts();
  assert.equal(f.has.size, true, 'PR 1 keeps its size check');
  assert.equal(f.size, 'small');
  json(path.join(t.notes, 'size.json'), { ...SIZE, branch: 'feature/two', head });
  assert.equal(t.facts().has.size, false, 'made on another branch');
  json(path.join(t.notes, 'size.json'), { ...SIZE, head });
  assert.equal(t.facts().has.size, false, 'a record with no branch');
  json(path.join(t.notes, 'size.json'), { ...SIZE, branch: 'feature/one', head: t.at('feature/two') });
  assert.equal(t.facts().has.size, false, 'made on a commit that is not in HEAD\'s history');
  const two = task(2);
  git(two.repo, 'checkout', '-q', 'feature/two');
  json(path.join(two.notes, 'size.json'), { ...SIZE, branch: 'feature/two', head: two.at('HEAD') });
  f = two.facts();
  assert.equal(f.has.size, false, 'only PR 1 keeps the record made before the split');
});

test('[family 24 r3, fflow sanad.mjs:763] on a split task size.txt sizes no PR: the PR\'s own record does', () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  write(path.join(t.notes, 'size.txt'), 'small\n');
  json(path.join(t.notes, 'size-pr2.json'), { tool: 'small', mode: 'plan', files: [], names: [], pr: 2, branch: 'feature/two', head: t.at('feature/one'), at: AT });
  const f = t.facts();
  assert.equal(f.has.size, false, 'a record with no saved size: the plan of PR 2 is not done');
  assert.equal(f.size, '');
});

test('[family 24 r3, fflow sanad.mjs:873] a commit that only brings the integration branch in is no work of the PR', () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  json(path.join(t.notes, 'size-pr2.json'), { ...SIZE, pr: 2, branch: 'feature/two', head: t.at('HEAD') });
  assert.equal(t.facts().git.ahead, 0);
  git(t.repo, 'checkout', '-q', 'staging');
  write(path.join(t.repo, 'NEWS.md'), 'news\n'); git(t.repo, 'add', '-A'); git(t.repo, 'commit', '-qm', 'docs: news on staging');
  git(t.repo, 'checkout', '-q', 'feature/two');
  git(t.repo, 'merge', '-q', '--no-edit', 'staging');
  assert.equal(t.facts().git.ahead, 0, 'the merge of staging adds no work of PR 2');
  write(path.join(t.repo, 'c.mjs'), 'export const c = 1;\n'); git(t.repo, 'add', '-A'); git(t.repo, 'commit', '-qm', 'feat: c');
  assert.ok(t.facts().git.ahead > 0, 'PR 2\'s own commit is work');
});

test('[family 24 r3, fflow steps.mjs:573] the plan step of PR 2 asks the size for this PR and never sends it back to PR 1', async () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const f = t.facts();
  assert.equal(f.has.size, false);
  const steps = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'steps.mjs')).href);
  const text = steps.STEPS.find((s) => s.id === 'size').lines(sanad.context(f), f).map((l) => l.text).join('\n');
  assert.match(text, /run size for this PR \(PR 2 of the split task\)/, text);
  assert.doesNotMatch(text, /--current 1/, text);
});

test('[family 24 r3, fflow sanad.mjs:1071] a report another PR\'s run may have written fills no seat of the current PR', async () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const id = t.at('HEAD'), tree = git(t.repo, 'rev-parse', 'HEAD^{tree}');
  const notes = t.notes.replace(/\\/g, '/');
  const pin = (pr, at, branch) => ({ kind: 'full', commit: pr === 1 ? t.at('feature/one') : id, tree, mergeBase: t.at('staging'), seats: ['fresh eyes'], frozen: '', at, round: pr, pr, branch });
  json(path.join(t.notes, 'review-pin.json'), { version: 1, pins: [pin(1, '2026-12-16T10:10:00.000Z', 'feature/one'), pin(2, '2026-12-16T11:00:00.000Z', 'feature/two')] });
  const report = path.join(t.notes, 'codex-review.md');
  write(report, 'RECOMMEND: PASS\nNOTES: none\n');
  const at = (iso) => { const s = Date.parse(iso) / 1000; fs.utimesSync(report, s, s); };
  const codex = `codex exec -s read-only -o "${notes}/codex-review.md" "review" > "${notes}/codex.log" 2>&1`;
  const line = (o) => JSON.stringify(o);
  const launch = (callId, ts) => [
    line({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: 'Bash', input: { command: codex, run_in_background: true } }] } }),
  ];
  const log = path.join(root, `session-${n}.jsonl`);
  const start = { command: `node "${path.resolve(here, '..', 'scripts', 'sanad.mjs').replace(/\\/g, '/')}" start`, output: `START: task notes ${notes} for x`, at: '2026-12-16T10:00:00.000Z' };
  const seat = { id: 'r1', seat: 'fresh eyes', launchAt: '2026-12-16T11:05:00.000Z', doneAt: '2026-12-16T11:30:00.000Z' };
  const missing = async (runs) => {
    const f = t.facts();
    f.session = { reviews: [seat], transcript: log, passing: [] };
    f.trust = { runs: [start, ...runs], size: 'big', seats: ['fresh eyes', 'other engine'], linkedLogs: [], prompts: new Map([['r1', `brief: ${notes}/brief.md`]]), launches: new Map(), reviewStore: { identity: () => 'x', load: () => [] } };
    return (await sanad.trustedFacts(f)).round.missing;
  };
  // PR 1 launched the other engine at 10:20 and it had not finished when PR 2's review started; the report is from 11:20.
  fs.writeFileSync(log, [...launch('c1', '2026-12-16T10:20:00.000Z'), ...launch('c2', '2026-12-16T11:06:00.000Z')].join('\n') + '\n');
  at('2026-12-16T11:20:00.000Z');
  assert.deepEqual(await missing([]), ['other engine'], 'PR 1\'s run may have written it: not PR 2\'s report');
  // PR 1's run ended at 10:40, before PR 2's first pin: a report after that pin is PR 2's.
  const done = (callId, ts) => ({ id: callId, command: codex, tool: 'Bash', output: '', at: ts });
  assert.deepEqual(await missing([done('c1', '2026-12-16T10:40:00.000Z')]), [], 'every earlier run ended before PR 2\'s pin');
  // PR 1's run ended at 11:10, after PR 2's launch at 11:06: the 11:20 report may be either one's.
  assert.deepEqual(await missing([done('c1', '2026-12-16T11:10:00.000Z')]), ['other engine'], 'ended after PR 2\'s launch: not sure');
  // PR 2 launched again at 11:15, after PR 1's run ended: the 11:20 report is PR 2's.
  fs.writeFileSync(log, [...launch('c1', '2026-12-16T10:20:00.000Z'), ...launch('c2', '2026-12-16T11:06:00.000Z'), ...launch('c3', '2026-12-16T11:15:00.000Z')].join('\n') + '\n');
  assert.deepEqual(await missing([done('c1', '2026-12-16T11:10:00.000Z')]), [], 'launched again after the earlier run ended');
});

// fflow sanad.mjs:2108 (family 24) and :2099 (family 23): pr-body reads the split once, before it writes anything. A split
// record changed after that read (a new current PR, or a truncated file) never gives the PR text another PR's heading and
// never stops it half written. `during` runs right after the evidence block is written, before the series block is.
async function prBody(t, during) {
  const file = path.join(t.notes, 'pr-body.md');
  write(file, 'Two.\n\n## How it was checked\n\n<!-- sanad-evidence tree= -->\n<!-- /sanad-evidence -->\n');
  const real = fs.writeFileSync;
  let fired = false;
  fs.writeFileSync = function (target, ...rest) {
    const out = real.call(this, target, ...rest);
    if (!fired && path.resolve(String(target)) === path.resolve(file)) { fired = true; during(); }
    return out;
  };
  const lines = [];
  let code;
  try { code = await sanad.main(['pr-body', '--repo', t.repo, '--notes', t.notes], (l) => lines.push(l), { sessionNotes: () => ({ known: false, all: [] }) }); }
  finally { fs.writeFileSync = real; }
  return { code, out: lines.join('\n'), text: fs.readFileSync(file, 'utf8'), fired };
}

test('[family 24 r3, fflow sanad.mjs:2108] the series heading is the PR whose evidence the text holds', async () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const r = await prBody(t, () => json(path.join(t.notes, 'split.json'), { prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: AT }));
  assert.ok(r.fired, r.out);
  assert.equal(r.code, 0, r.out);
  assert.match(r.text, /^<!-- sanad-series -->\n\*\*This PR is PR 2 of 2 of one task\.\*\*/, r.text);
  assert.doesNotMatch(r.text, /This PR is PR 1 of 2/, 'the heading of another PR beside PR 2\'s evidence');
});

test('[family 23 r3, fflow sanad.mjs:2099] pr-body reads every record before it writes: a later broken split.json leaves no half-written text', async () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const r = await prBody(t, () => write(path.join(t.notes, 'split.json'), '{"prs": 2, "cur'));
  assert.ok(r.fired, r.out);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /could not read the task/, r.out);
  assert.match(r.text, /^<!-- sanad-series -->\n\*\*This PR is PR 2 of 2 of one task\.\*\*/, 'the series block of the one read is written with the evidence');
  assert.match(r.text, /<!-- sanad-evidence tree=[0-9a-f]+ -->/);
});

test('[family 23 r3, fflow split.mjs:81] a ticket line that is not in lines.md gives no PR its work', async () => {
  const t = task(2);
  const { readSplit } = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'split.mjs')).href);
  json(path.join(t.notes, 'split.json'), { prs: 2, current: 1, lines: { T1: 1, T2: 1, T99: 2 }, starts: {}, at: AT });
  assert.throws(() => readSplit(t.notes), /split\.json maps T99, a line that is not in lines\.md \(it has T1\.\.T2\)/);
  json(path.join(t.notes, 'split.json'), { prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: AT });
  assert.equal(readSplit(t.notes).current, 1, 'the lines of lines.md: the split reads as before');
});

test('[family 23 r3, fflow sanad.mjs:1239] a series.json that cannot be read stops the block, naming the file', async () => {
  const t = task(2);
  fs.mkdirSync(path.join(t.notes, 'series.json'));
  const { seriesBlock } = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'series.mjs')).href);
  assert.throws(() => seriesBlock(t.notes), /series\.json could not be read \(EISDIR\)/);
  const before = fs.existsSync(path.join(t.notes, 'pr-body.md'));
  const lines = [];
  const code = await sanad.main(['pr-body', '--repo', t.repo, '--notes', t.notes], (l) => lines.push(l), { sessionNotes: () => ({ known: false, all: [] }) });
  assert.equal(code, 1, lines.join('\n'));
  assert.match(lines.join('\n'), /PR TEXT: not written — the split task's record cannot be read: .*series\.json could not be read \(EISDIR\)/);
  assert.equal(fs.existsSync(path.join(t.notes, 'pr-body.md')), before, 'nothing written');
});
