// 2026-12-21 (Codex review of 1.6.5, "commit and yes"):
//  B1. `node sanad.mjs round` with two commits since the base folds them and goes on; it ended with exit 13 ("unsettled
//      top-level await"): the one commit imported sanad.mjs from inside that entry module's own top-level await;
//  B2. a task started on another feature branch (task.json base) is never folded by a whole pre-review run that reads
//      origin/<integration>, nor by the round (whose base is the integration branch when one is set); nor are commits
//      another branch holds too, with or without a task (push-check and pre-review alike);
//  B3. origin's copy of the branch older than the merge base with the integration branch (A→B→C→D, the branch pushed at
//      A, the integration branch at B): the one commit sits on B, so B is not folded in;
//  B18. only a dialog the owner really answered, opened and answered at valid times before the save, is left aside: one he
//      cancelled (its result is_error: true), one with no answer in its result or with a wrong time blocks the tie;
//  B19. the ready check names the complete command (the spec fillSpecs writes), not `--spec <its spec>`: the suite, the
//      side's tests when CI runs the suite, and the tests chosen for the change.
// Every folder is a fresh temp folder (safe-env.mjs: HOME, state and git config); the "remote" is a bare repository
// there: no network. The children see an empty projects and Codex folder, so no real session is read.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main, makeOneCommit, readFacts, readyItems } from '../scripts/sanad.mjs';
import { runCommand } from '../scripts/run-steps.mjs';
import { preReview } from '../scripts/pre-review.mjs';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-fix-commit-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(scratch, 'none-'));
process.env.SANAD_PROJECTS_DIR = empty;
process.env.SANAD_CODEX_DIR = empty;
delete process.env.CLAUDE_CODE_SESSION_ID;
const git = (cwd, args) => cp.execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
const commit = (repo, file, text, message) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
  git(repo, ['add', '--', file]); git(repo, ['commit', '-q', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
};
let cases = 0;
/** A repository on staging (pushed to a bare origin, sanad.integration staging), checked out on `branch`; its own state. */
function fixture(branch = 'feature/one') {
  const dir = path.join(scratch, `c${++cases}`), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(bare);
  git(bare, ['init', '-q', '--bare']);
  git(repo, ['init', '-q']);
  git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/staging']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  const a = commit(repo, 'src/a.ts', 'export const a = 1;\n', 'test: baseline');
  git(repo, ['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
  git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['config', 'sanad.integration', 'staging']);
  git(repo, ['config', 'sanad.ticketRequired', 'false']);
  git(repo, ['checkout', '-q', '-b', branch]);
  const state = path.join(dir, 'state');
  process.env.SANAD_STATE_DIR = state;
  return { dir, repo, bare, a, notes: path.join(dir, 'notes'), state };
}
async function start(fx, base) {
  const said = [];
  const code = await main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', base, '--side', 'app', '--cwd', fx.repo, '--fix-files', 'src/a.ts', '--', process.execPath, '--test'], (l) => said.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  assert.equal(code, 0, said.join('\n'));
}
const ahead = (repo, from = 'origin/staging') => Number(git(repo, ['rev-list', '--count', `${from}..HEAD`]));

test('[B1] node sanad.mjs round: two commits become one before any check, with no exit 13 (unsettled top-level await)', { timeout: 240000 }, async () => {
  const fx = fixture('feature/round');
  await start(fx, 'origin/staging');
  commit(fx.repo, 'src/a.ts', 'export const a = 2;\n', 'feat: change a');
  commit(fx.repo, 'src/b.ts', 'export const b = 2;\n', 'fix: add b');
  const tree = git(fx.repo, ['rev-parse', 'HEAD^{tree}']);
  // The real entry: sanad.mjs runs the round from its own top-level await (run-steps.mjs), as the builder runs it.
  const r = cp.spawnSync(process.execPath, [path.join(SCRIPTS, 'sanad.mjs'), 'round', '--repo', fx.repo, '--notes', fx.notes], { cwd: fx.repo, encoding: 'utf8', windowsHide: true, timeout: 220000, env: { ...process.env, SANAD_STATE_DIR: fx.state } });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.notEqual(r.status, 13, out);
  assert.doesNotMatch(r.stderr, /unsettled top-level await/, out);
  assert.match(r.stdout, /^PRE-REVIEW: one commit — made: the 2 commits since the merge base with origin\/staging are now one commit/m, out);
  assert.doesNotMatch(r.stdout, /SQUASH FIRST/, out);
  assert.match(r.stdout, /^RUN STEP 1 /m, 'the round went on to its first step');
  assert.equal(ahead(fx.repo), 1, 'one commit on the base');
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD^{tree}']), tree, 'the same tree');
});

/** A task started on origin/feature/base (pushed), with two commits of its own above it. */
async function stacked() {
  const fx = fixture('feature/base');
  const baseTip = commit(fx.repo, 'src/base.ts', 'export const base = 1;\n', 'feat: the base feature');
  git(fx.repo, ['push', '-q', 'origin', 'feature/base']);
  git(fx.repo, ['checkout', '-q', '-b', 'feature/top']);
  await start(fx, 'origin/feature/base');
  commit(fx.repo, 'src/a.ts', 'export const a = 2;\n', 'feat: change a');
  commit(fx.repo, 'src/b.ts', 'export const b = 2;\n', 'fix: add b');
  return { ...fx, baseTip, head: git(fx.repo, ['rev-parse', 'HEAD']) };
}

test('[B2] a whole pre-review run with no --base (origin/<integration>) never folds a task saved on another branch', async () => {
  const fx = await stacked();
  const said = [];
  // As the command line gives it: the base defaults to origin/staging, no --notes (the work tree's task is found).
  const r = await preReview({ repo: fx.repo, base: 'origin/staging', node: process.execPath, remote: null, noCache: true, run: (c) => Promise.resolve({ ...c, code: 0, out: '', ms: 1 }), print: (l) => said.push(l) });
  const out = said.join('\n');
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD']), fx.head, 'nothing moved: ' + out);
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD~2']), fx.baseTip, 'the base branch\'s commit is not folded in');
  assert.match(out, /^PRE-REVIEW: one commit — left as it is: the task's saved base origin\/feature\/base \(task\.json\) is not where this branch leaves origin\/staging/m, out);
  assert.ok(r && typeof r.ok === 'boolean');
});

test('[B2] with no saved task: commits another branch holds too, never pushed, are not folded', () => {
  const fx = fixture('feature/base');
  const baseTip = commit(fx.repo, 'src/base.ts', 'export const base = 1;\n', 'feat: the base feature');
  git(fx.repo, ['checkout', '-q', '-b', 'feature/top']);
  const head = commit(fx.repo, 'src/a.ts', 'export const a = 2;\n', 'feat: change a');
  for (const by of ['pre-review', 'push-check']) {
    const r = makeOneCommit(fx.repo, { branch: 'feature/top', remote: 'origin', head, ready: () => true, by });
    assert.equal(r.made, false, r.lines.join('\n'));
    assert.match(r.lines[0], new RegExp(`one commit — left as it is: ${baseTip.slice(0, 10)}, the first of the 2 commits since the merge base with origin/staging, is also on feature/base: `));
    assert.equal(git(fx.repo, ['rev-parse', 'HEAD']), head, 'nothing moved');
  }
});

test('[B2] a task that cannot be read folds nothing', async () => {
  const fx = fixture('feature/broken');
  await start(fx, 'origin/staging');
  commit(fx.repo, 'src/a.ts', 'export const a = 2;\n', 'feat: change a');
  const head = commit(fx.repo, 'src/b.ts', 'export const b = 2;\n', 'fix: add b');
  fs.writeFileSync(path.join(fx.notes, 'task.json'), '{ not json');
  const r = makeOneCommit(fx.repo, { branch: 'feature/broken', remote: 'origin', head, ready: () => true, by: 'pre-review' });
  assert.equal(r.made, false, r.lines.join('\n'));
  assert.match(r.lines[0], /the task's saved base cannot be read/);
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD']), head, 'nothing moved');
});

test('[B2] the round (its base is the integration branch when one is set) never folds a task saved on another branch', async () => {
  const fx = await stacked();
  const lines = [];
  const code = await runCommand('round', { repo: fx.repo, notes: fx.notes, roundPlan: () => ({ lines: [], waits: [] }) }, (l) => lines.push(l));
  const out = lines.join('\n');
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD']), fx.head, 'nothing moved: ' + out);
  assert.match(out, /^PRE-REVIEW: one commit — left as it is: the task's saved base origin\/feature\/base/m, out);
  assert.match(out, /^SQUASH FIRST:/m, 'the stop stays as before');
  assert.equal(code, 1, out);
});

test('[B3] origin\'s branch older than the merge base with the integration branch: the one commit sits on the merge base', () => {
  // A (staging, and feature/old pushed at A) → B (staging moves on) → C → D (feature/old, a fast-forward onto B).
  const fx = fixture('feature/old');
  git(fx.repo, ['push', '-q', 'origin', 'feature/old']);
  git(fx.repo, ['checkout', '-q', 'staging']);
  const b = commit(fx.repo, 'src/staging.ts', 'export const s = 1;\n', 'feat: B on staging');
  git(fx.repo, ['push', '-q', 'origin', 'staging']);
  git(fx.repo, ['checkout', '-q', 'feature/old']);
  git(fx.repo, ['merge', '-q', '--ff-only', 'staging']);
  commit(fx.repo, 'src/c.ts', 'export const c = 1;\n', 'feat: C');
  const d = commit(fx.repo, 'src/d.ts', 'export const d = 1;\n', 'fix: D');
  const tree = git(fx.repo, ['rev-parse', 'HEAD^{tree}']);
  const r = makeOneCommit(fx.repo, { branch: 'feature/old', remote: 'origin', head: d, ready: () => true, by: 'pre-review' });
  assert.equal(r.made, true, r.lines.join('\n'));
  assert.match(r.lines[0], /the 2 commits since the merge base with origin\/staging are now one commit/, r.lines.join('\n'));
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD^']), b, 'B, a commit of the integration branch, stays under the one commit');
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD^{tree}']), tree, 'the same tree');
  assert.equal(git(fx.repo, ['log', '-1', '--format=%s']), 'feat: C');
});

test('[B3] origin\'s branch and the merge base not one in the other\'s history: no fold', () => {
  const fx = fixture('feature/apart');
  commit(fx.repo, 'src/p.ts', 'export const p = 1;\n', 'feat: P');
  git(fx.repo, ['push', '-q', 'origin', 'feature/apart']);
  git(fx.repo, ['checkout', '-q', 'staging']);
  commit(fx.repo, 'src/staging.ts', 'export const s = 1;\n', 'feat: B on staging');
  git(fx.repo, ['push', '-q', 'origin', 'staging']);
  git(fx.repo, ['checkout', '-q', 'feature/apart']);
  git(fx.repo, ['merge', '-q', '--no-ff', '-m', 'merge staging', 'staging']);
  commit(fx.repo, 'src/c.ts', 'export const c = 1;\n', 'feat: C');
  const d = commit(fx.repo, 'src/d.ts', 'export const d = 1;\n', 'fix: D');
  const r = makeOneCommit(fx.repo, { branch: 'feature/apart', remote: 'origin', head: d, ready: () => true, by: 'pre-review' });
  assert.equal(r.made, false, r.lines.join('\n'));
  assert.match(r.lines[0], /^PRE-REVIEW: one commit — left as it is: origin's feature\/apart \([0-9a-f]{10}\) and the merge base with origin\/staging \([0-9a-f]{10}\) are not one in the other's history/, r.lines.join('\n'));
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD']), d, 'nothing moved');
});

// B18: the session of item 7, with the earlier dialog cancelled (its tool result is_error: true).
const iso = (ms) => new Date(ms).toISOString();
const say = (text, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: iso(ms) });
const userSays = (text, ms) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: iso(ms), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + ms });
const dialog = (id, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: 'Which engine?', options: [{ label: 'Claude' }, { label: 'Codex' }] }] } }] }, timestamp: iso(ms) });
const result = (id, ms, isError) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: isError ? 'The user doesn\'t want to proceed with this tool use.' : 'Your questions have been answered: "Which engine?"="Claude"', ...(isError ? { is_error: true } : {}) }] }, timestamp: iso(ms) });
const PLAN_Q = 'Go with this plan?';
const PLAN = 'The plan.\nReply yes to all, or name the section to change\n' + PLAN_Q;
/** `answer(savedAt)`: the result line of the dialog opened 50 s before the question was saved. */
function yesNo(answer) {
  const d = fs.mkdtempSync(path.join(scratch, 'notes-'));
  const env = { ...process.env, SANAD_STATE_DIR: path.join(scratch, 'yn-state') };
  const node = (args) => cp.spawnSync(process.execPath, [path.join(SCRIPTS, 'notes.mjs'), ...args], { cwd: scratch, encoding: 'utf8', windowsHide: true, env });
  const asked = node(['ask-yn', '--question', PLAN_Q, '--for', 'plan', '--notes', d]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const savedAt = Date.parse(JSON.parse(fs.readFileSync(path.join(d, 'yes-no.json'), 'utf8')).asked.pop().at);
  const log = path.join(d, 'session.jsonl');
  fs.writeFileSync(log, [userSays('Fix the page as the ticket says.', savedAt - 60000), dialog('q1', savedAt - 50000), ...[answer(savedAt)].flat(), say(PLAN, savedAt + 1000), userSays('Yes to all.', savedAt + 2000)].map((e) => JSON.stringify(e) + '\n').join(''));
  return node(['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
}

test('[B18] a cancelled question dialog (is_error) before the saved question is no answer: the typed yes does not tie', () => {
  const r = yesNo((savedAt) => result('q1', savedAt - 45000, true));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /a question dialog came/);
});

const refused = (r) => { assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stderr, /a question dialog came/); };
const withText = (entry, content) => { entry.message.content[0].content = content; return entry; };

test('[B18] a dialog result with no error mark that holds no answer of his is no answer', () => {
  refused(yesNo((savedAt) => withText(result('q1', savedAt - 45000, false), 'The user doesn\'t want to proceed with this tool use.')));
  refused(yesNo((savedAt) => withText(result('q1', savedAt - 45000, false), '')));
});

test('[B18] a dialog whose answer is timed before it was opened is no certain answer', () => {
  refused(yesNo((savedAt) => result('q1', savedAt - 55000, false)));
});

test('[B18] a dialog whose first result has no time stays open, whatever result comes later', () => {
  refused(yesNo((savedAt) => [{ ...result('q1', savedAt - 45000, false), timestamp: '' }, result('q1', savedAt - 44000, false)]));
});

test('[B18] unchanged: the same dialog answered (no error) before the saved question still lets the typed yes tie', () => {
  const r = yesNo((savedAt) => result('q1', savedAt - 45000, false));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^YES\/NO: yes — the owner's answer to "Go with this plan\?"/m);
});

/** A task with a suite and one side, and one commit; `config`: git settings of its repository. */
async function suiteTask(branch, config = {}) {
  const fx = fixture(branch), lines = [];
  for (const [k, v] of Object.entries(config)) git(fx.repo, ['config', k, v]);
  const started = await main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'origin/staging', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'src/a.ts', '--', 'node', '--test', 'a.test.mjs'], (l) => lines.push(l), {});
  assert.equal(started, 0, lines.join('\n'));
  commit(fx.repo, 'src/a.ts', 'export const a = 2;\n', 'fix: a');
  return fx;
}
/** The words the spec file named in `line` runs, its last `n`. */
function specWords(line, n) {
  assert.doesNotMatch(line, /<its spec>/, line);
  const spec = /evidence\.mjs'? --spec '?([^\s')]+)'?/.exec(line);
  assert.ok(spec, line);
  assert.ok(fs.existsSync(spec[1]), 'the named spec file is there: ' + spec[1]);
  const written = JSON.parse(fs.readFileSync(spec[1], 'utf8'));
  return [written.executable, ...written.args].slice(-n);
}
const noSession = { sessionNotes: () => ({ known: true, all: [] }) };
const readyLine = async (fx) => {
  const said = [];
  await main(['ready', '--repo', fx.repo, '--notes', fx.notes], (l) => said.push(l), noSession);
  return said.find((l) => /^READY NOT DONE — suite: /.test(l)) || said.join('\n');
};

test('[B19] the ready check names the complete suite command (the spec fillSpecs writes), not --spec <its spec>', async () => {
  const suite = await readyLine(await suiteTask('feature/ready'));
  assert.match(suite, /no passing receipt of `node run full-suite`/, suite);
  assert.deepEqual(specWords(suite, 2), ['run', 'full-suite'], 'it runs the task\'s suite');
});

test('[B19] with the suite left to CI, the ready check names the side\'s complete test command', async () => {
  const suite = await readyLine(await suiteTask('feature/ci', { 'sanad.suiteInCi': 'yes' }));
  assert.match(suite, /the focused tests have no passing receipt/, suite);
  assert.deepEqual(specWords(suite, 2), ['--test', 'a.test.mjs'], 'it runs the side\'s tests');
});

test('[B19] with tests chosen for the change, the ready check names their complete command', async () => {
  const fx = await suiteTask('feature/chosen');
  const f = readFacts({ repo: fx.repo, notes: fx.notes, deep: true, ...noSession });
  f.suite.chosen = ['node run one-test']; f.suite.choice = 'one test is chosen';
  const suite = (await readyItems(f)).find((i) => i.id === 'suite').why;
  assert.match(suite, /one test is chosen; no passing receipt of them/, suite);
  assert.deepEqual(specWords(suite, 2), ['run', 'one-test'], 'it runs the chosen test');
});
