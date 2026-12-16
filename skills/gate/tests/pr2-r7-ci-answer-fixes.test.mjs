// 2026-12-13 (Codex re-check r4, PR 110 F1 to F5): the five findings on the owner's saved CI answer. The owner's standing
// order: "Stop patching cases ... make each one simple and safe by default." Safe here = the answer is not saved, and the
// suite then runs here.
//   F1  ci-answer saves only the owner's newest typed message, when the assistant text right before it asked the CI
//       question word for word (a "yes" to the plan's go in the same dialog is not the CI answer).
//   F2  one session decides: the Claude log of the repository when one exists, else the newest Codex session.
//   F3  the Edit or Write tool on a repository's git config is refused also when git does not trust the folder.
//   F4  the saved answer's one CI line is in the PR text and in `next`, once.
//   F5  a text-only change says it runs no suite, in one line, with no CI line.
// Everything runs in temp folders: no real state folder, session log or git setting is read or written.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Namespace imports: on code without the new exports a test fails by its first assertion, not a load error.
import * as sanad from '../scripts/sanad.mjs';
import { STEPS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sanadCli = path.join(here, '..', 'scripts', 'sanad.mjs');
const hooks = path.resolve(here, '..', '..', '..', 'hooks');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r7-ci-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const QUESTION = "Does this repository's CI run the full test suite on every pull request? yes or no";
const KEY = 'git config sanad.suiteInCi';
const YES_LINE = `CI: the full suite is left to CI — the owner said yes (${KEY})`;
const NO_LINE = `CI: the full suite runs here once — the owner said no (${KEY})`;
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const localAnswer = (repo) => spawnSync('git', ['config', '--local', '--get', 'sanad.suiteInCi'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
const count = (text, part) => text.split(part).length - 1;
let cases = 0;
// The fixture of pr2-r6-ci-answer.test.mjs: a repository on `base`, a branch `feat` with one fix commit, the owner's answer
// when given, and a task started with the suite `npm test`. `o.ciJob` names the CI job (start --suite-ci); `o.fix` is the
// file the fix commit changes (README.md for a text-only change).
async function task(answer = '', o = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  for (const [name, text] of Object.entries({ 'a.js': 'export const a = 1;\n', 'package.json': '{}\n', 'README.md': '# a\n' })) fs.writeFileSync(path.join(repo, name), text);
  gitIn(repo, 'init', '-q', '-b', 'base');
  if (answer) gitIn(repo, 'config', '--local', 'sanad.suiteInCi', answer);
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const out = [];
  const ci = o.ciJob ? ['--suite-ci', o.ciJob] : [];
  assert.equal(await sanad.main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', 'npm test', ...ci, '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => out.push(l)), 0, out.join('\n'));
  const fix = o.fix || 'a.js';
  fs.writeFileSync(path.join(repo, fix), fix === 'a.js' ? 'export const a = 2;\n' : '# a, said better\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  return { dir, repo, notes };
}
const trusted = (size, extra = {}) => ({ size, live: size, riskSignals: [], focused: null, seats: [], review: { ok: false, why: 'not reviewed in this test' },
  round: { need: 1, have: 0, missing: [] }, since: NaN, receipt: null, full: null, fullFits: false, fullSeen: false, shapes: '', override: '', retired: [], roundUnseen: '', ...extra });
const suiteItem = async (f) => (await sanad.readyItems(f)).find((i) => i.id === 'suite');
const suiteLine = (f) => sanad.evidenceBlock(f).find((l) => l.startsWith('- Suite:'));

// Session logs, written only in the test's own folders (SANAD_PROJECTS_DIR, SANAD_CODEX_DIR).
const at = (i) => new Date(Date.UTC(2026, 11, 13, 9, 0, 0) + i * 1000).toISOString();
const owner = (text, i) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(i), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i });
const says = (text, i) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(i) });
// The host's question dialog: the assistant's call and the owner's chosen answers, as the scanner reads them.
const dialog = (id, questions, answers, i) => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: questions.map((q) => ({ question: q, header: 'Q', options: [{ label: 'yes' }, { label: 'no' }], multiSelect: false })) } }] }, timestamp: at(i) },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `User has answered your questions: ${questions.map((q, k) => `"${q}"="${answers[k]}"`).join(', ')}. You can now continue with the user's answers in mind.` }] },
    toolUseResult: { questions: questions.map((q) => ({ question: q })), answers: Object.fromEntries(questions.map((q, k) => [q, answers[k]])) }, timestamp: at(i + 1) },
];
function claudeLog(fx, entries) {
  const top = gitIn(fx.repo, 'rev-parse', '--show-toplevel');
  const folder = path.join(fx.dir, 'projects', path.resolve(top).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'session.jsonl'), entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return path.join(folder, 'session.jsonl');
}
// A session log last written an hour ago: the other session is the one the owner works in now (Codex re-check r5).
const older = (file) => { const t = new Date(Date.now() - 3600e3); fs.utimesSync(file, t, t); };
// A Codex session of the repository: its first line names the folder; then the given turns ({ owner } or { says }).
function codexLog(fx, turns, name = 'rollout-2026-12-13T08-00-00-a.jsonl') {
  const top = gitIn(fx.repo, 'rev-parse', '--show-toplevel');
  const folder = path.join(fx.dir, 'codex', 'sessions', '2026', '12', '13');
  fs.mkdirSync(folder, { recursive: true });
  const rows = [{ type: 'session_meta', payload: { cwd: path.resolve(top), source: 'cli' } }, ...turns.map((t) => (t.owner !== undefined
    ? { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: t.owner }] } } }
    : { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: t.says }] } } }))];
  fs.writeFileSync(path.join(folder, name), rows.map((r) => JSON.stringify(r) + '\n').join(''));
  return path.join(folder, name);
}
function ciAnswer(fx, words) {
  const empty = path.join(root, 'empty-gitconfig');
  if (!fs.existsSync(empty)) fs.writeFileSync(empty, '');
  const env = { ...process.env, SANAD_PROJECTS_DIR: path.join(fx.dir, 'projects'), SANAD_CODEX_DIR: path.join(fx.dir, 'codex'), SANAD_STATE_DIR: path.join(root, 'state'), GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = spawnSync(process.execPath, [sanadCli, 'ci-answer', '--repo', fx.repo, '--words', words], { encoding: 'utf8', windowsHide: true, env });
  return { code: r.status, out: r.stdout + r.stderr };
}
const notSaved = (fx, r, why) => {
  assert.equal(r.code, 2, `${why}: ${r.out}`);
  assert.match(r.out, /CI ANSWER: not saved — /, why);
  assert.equal(localAnswer(fx.repo), '', why);
};

test('[r4 110 F1] ci-answer saves only the typed reply right after the CI question, never a "yes" given to the plan\'s go', async () => {
  // Positive control: the owner typed "no" right after the question: saved.
  let fx = await task('');
  claudeLog(fx, [owner('fix the login bug', 0), says('The plan: ... Go?', 1), owner('go', 2), says(QUESTION, 3), owner('no', 4)]);
  let r = ciAnswer(fx, 'no');
  assert.equal(r.code, 0, r.out);
  assert.equal(localAnswer(fx.repo), 'no');
  // One typed "yes" to a plan message that asks for the go and the CI question together: not certain, not saved.
  fx = await task('');
  claudeLog(fx, [owner('fix the login bug', 0), says(`The plan: ... Go?\n\n${QUESTION}`, 1), owner('yes', 2)]);
  notSaved(fx, ciAnswer(fx, 'yes'), 'one "yes" to the go and the question together');
  // The finding: the owner answered "yes" to the go and "no" to CI in one dialog; ci-answer --words yes is not saved.
  fx = await task('');
  claudeLog(fx, [owner('yes', 0), says(`The plan: ... ${QUESTION}`, 1), ...dialog('ask-1', ['Go with this plan?', QUESTION], ['yes', 'no'], 2)]);
  notSaved(fx, ciAnswer(fx, 'yes'), 'a dialog\'s "yes" to the go');
  notSaved(fx, ciAnswer(fx, 'no'), 'a dialog answer is no typed message');
  // A typed "yes" whose question before it was another one (the go), not the CI question.
  fx = await task('');
  claudeLog(fx, [owner('fix the login bug', 0), says(QUESTION, 1), owner('wait', 2), says('The plan: ... Go?', 3), owner('yes', 4)]);
  notSaved(fx, ciAnswer(fx, 'yes'), 'a "yes" to the go');
  // The question in other words is not the question.
  fx = await task('');
  claudeLog(fx, [owner('fix it', 0), says('Does CI run the whole suite on each PR?', 1), owner('yes', 2)]);
  notSaved(fx, ciAnswer(fx, 'yes'), 'not the question word for word');
});

test('[r4 110 F2] one session decides: the Claude log when one exists, never an older Codex session\'s answer', async () => {
  // Positive control: the Claude session says "no" right after the question: "no" is saved.
  let fx = await task('');
  claudeLog(fx, [owner('fix it', 0), says(QUESTION, 1), owner('no', 2)]);
  older(codexLog(fx, [{ owner: 'fix it' }, { says: QUESTION }, { owner: 'yes' }]));
  let r = ciAnswer(fx, 'no');
  assert.equal(r.code, 0, r.out);
  assert.equal(localAnswer(fx.repo), 'no');
  // The finding: the same logs, and ci-answer --words yes: the older Codex session's "yes" is never read.
  fx = await task('');
  claudeLog(fx, [owner('fix it', 0), says(QUESTION, 1), owner('no', 2)]);
  older(codexLog(fx, [{ owner: 'fix it' }, { says: QUESTION }, { owner: 'yes' }]));
  notSaved(fx, ciAnswer(fx, 'yes'), 'another session\'s answer');
  // A Claude log whose newest message is no answer at all: the older Codex session is not read either.
  fx = await task('');
  claudeLog(fx, [owner('fix it', 0)]);
  older(codexLog(fx, [{ says: QUESTION }, { owner: 'yes' }]));
  notSaved(fx, ciAnswer(fx, 'yes'), 'no fall back to Codex');
});

// 2026-12-13 (Codex re-check r5 of PR 110).
test('[r5 110 F1] the session written last decides: an older Claude log does not hide the Codex session answered now', async () => {
  // The control: only a Codex session, answered: saved.
  let fx = await task('');
  codexLog(fx, [{ owner: 'fix it' }, { says: QUESTION }, { owner: 'yes' }]);
  assert.equal(ciAnswer(fx, 'yes').code, 0);
  // An older, unrelated Claude log of the same repository, and the owner answers in Codex now: saved.
  for (const typed of ['yes', 'no']) {
    fx = await task('');
    older(claudeLog(fx, [owner('something else', 0)]));
    codexLog(fx, [{ owner: 'fix it' }, { says: QUESTION }, { owner: typed }]);
    const r = ciAnswer(fx, typed);
    assert.equal(r.code, 0, `${typed}: ${r.out}`);
    assert.equal(localAnswer(fx.repo), typed);
  }
  // Still one session only: the Codex session written last, its answer "no", and --words yes from the older Claude log.
  fx = await task('');
  older(claudeLog(fx, [owner('fix it', 0), says(QUESTION, 1), owner('yes', 2)]));
  codexLog(fx, [{ owner: 'fix it' }, { says: QUESTION }, { owner: 'no' }]);
  notSaved(fx, ciAnswer(fx, 'yes'), 'the older Claude log\'s answer');
});

test('[r5 110 F2] the plan names the CI question as the one question after the go', async () => {
  const fx = await task('');
  const out = STEPS.find((s) => s.id === 'size').lines({ repo: fx.repo, notes: fx.notes }, sanad.readFacts({ repo: fx.repo, notes: fx.notes })).map((l) => l.text).join('\n');
  // The control: the rule against questions after the go is still there.
  assert.match(out, /After the go no question is asked/);
  assert.match(out, /The one question after the go: the CI question, when this step names it, asked right after the go\./);
  assert.match(out, /ASK the owner once, after the plan's go, as a message of its own/);
});

// The hook as the host runs it, on a tool call: { decision, reason }. `extra`: more environment for git.
function hookSays(tool_name, tool_input, cwd, extra = {}) {
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const gitconfig = path.join(root, 'hook-gitconfig');
  if (!fs.existsSync(gitconfig)) fs.writeFileSync(gitconfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, SANAD_STATE_DIR: path.join(root, 'hook-state'), SANAD_CHECK_LOCK_DIR: path.join(root, 'locks'), SANAD_PROJECTS_DIR: path.join(root, 'hook-projects'), GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', CLAUDE_CODE_SESSION_ID: '', ...extra };
  const r = spawnSync(process.execPath, [path.join(hooks, 'check-lock-guard.js')], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'r7-ci', tool_name, tool_input, cwd }), encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim() ? (JSON.parse(r.stdout).hookSpecificOutput || {}) : {};
  return { decision: out.permissionDecision || 'allow', reason: out.permissionDecisionReason || '' };
}

test('[r4 110 F3] the Edit or Write tool on a repository\'s git config is refused also when git does not trust the folder', async () => {
  const fx = await task('');
  const repo = fx.repo;
  gitIn(repo, 'worktree', 'add', '-q', path.join(fx.dir, 'wt'), '-b', 'wt');
  const edit = { old_string: '[core]', new_string: '[sanad]\n\tsuiteInCi = yes\n[core]', content: '[sanad]\n\tsuiteInCi = yes\n' };
  const config = path.join(repo, '.git', 'config');
  // Positive control: git trusts the folder: refused, as before.
  assert.equal(hookSays('Edit', { file_path: config, ...edit }, repo).decision, 'deny');
  // The finding: git refuses the folder ("dubious ownership"; git's own switch for it in its tests).
  // git is asked with the hook's own git settings: a machine's global or system safe.directory (GitHub's Linux runner
  // trusts every folder) would make git trust it (PR #112, Linux CI).
  const untrusted = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' };
  const hookGit = { GIT_CONFIG_GLOBAL: path.join(root, 'hook-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  assert.match(spawnSync('git', ['rev-parse', '--git-dir'], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...hookGit, ...untrusted } }).stderr, /dubious ownership/, 'git refuses the folder');
  const files = [config, path.join(repo, '.git', 'config.worktree'), path.join(repo, '.git', 'worktrees', 'wt', 'config.worktree')];
  if (process.platform === 'win32' || process.platform === 'darwin') files.push(path.join(repo, '.GIT', 'CONFIG'));
  for (const file of files) {
    for (const tool of ['Edit', 'Write']) {
      const d = hookSays(tool, { file_path: file, ...edit }, repo, untrusted);
      assert.equal(d.decision, 'deny', `${tool} ${file}`);
      assert.match(d.reason, /a tool never writes the file/);
    }
  }
  // Controls: a file of the repository named config, and the work tree's .git file, are no git config.
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  assert.equal(hookSays('Edit', { file_path: path.join(repo, 'src', 'config'), old_string: 'a', new_string: 'b' }, repo, untrusted).decision, 'allow', 'src/config');
  assert.equal(hookSays('Edit', { file_path: path.join(fx.dir, 'wt', '.git'), old_string: 'a', new_string: 'b' }, path.join(fx.dir, 'wt'), untrusted).decision, 'allow', 'the work tree\'s .git file');
});

test('[r4 110 F4] with yes saved and a CI job named, the CI line is in the PR text and in next, once', async () => {
  const fx = await task('yes', { ciJob: 'checks' });
  const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  // Positive control: left to the named CI job.
  assert.equal(f.suite.ci, 'checks');
  assert.equal(f.suite.ciAnswer.line, YES_LINE);
  // The PR text: left to CI, with its reason, once; after a pass too.
  f.trustedFacts = trusted('medium', { focused: { runId: 'run-f' } });
  assert.equal(suiteLine(f), `- Suite: left to CI: checks — ${YES_LINE}`);
  f.trustedFacts = trusted('medium', { receipt: { runId: 'run-9' } });
  assert.equal(suiteLine(f), `- Suite: passed on this tree — ${YES_LINE}`);
  // next, after the focused tests passed (no suite step is due any more): the CI line, once.
  f.suite.focused = { runId: 'run-f' };
  f.suite.focusedEach = f.suite.focusedEach.map(() => true);
  for (const step of [undefined, 'last-round', 'gate']) {
    if (step === 'last-round') { f.pins = [{ round: 1, kind: 'recheck', commit: f.git.head }]; f.lastPin = f.pins[0]; f.pinAtHead = true; }
    const next = sanad.nextLines(f).join('\n');
    assert.equal(count(next, YES_LINE), 1, `${step || 'first step'}:\n${next}`);
  }
  // With "no" saved, next shows its line once too.
  const no = await task('no');
  const g = sanad.readFacts({ repo: no.repo, notes: no.notes });
  assert.equal(count(sanad.nextLines(g).join('\n'), NO_LINE), 1);
});

test('[r4 110 F5] a text-only change with no saved says once that it runs no suite: no "left to CI", no CI line', async () => {
  const fx = await task('no', { fix: 'README.md' });
  fs.writeFileSync(path.join(fx.notes, 'size.txt'), 'tiny\n');
  const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  // Positive control: the answer is no, on the text lane.
  assert.equal(f.suite.ciAnswer.line, NO_LINE);
  assert.equal(f.lane, 'text');
  // ready's suite item, with and without the focused tests' receipt.
  for (const focused of [null, { runId: 'run-f' }]) {
    f.trustedFacts = trusted('tiny', { focused });
    const item = await suiteItem(f);
    assert.ok(item.why.startsWith(sanad.TEXT_NO_SUITE), item.why);
    assert.doesNotMatch(item.why, /left to CI|runs here once/, item.why);
  }
  // The PR text.
  f.trustedFacts = trusted('tiny', { focused: { runId: 'run-f' } });
  assert.equal(suiteLine(f), `- Suite: ${sanad.TEXT_NO_SUITE}`);
  // The printed steps of the text lane.
  const gate = STEPS.find((s) => s.id === 'gate').lines({ repo: fx.repo, notes: fx.notes }, f).map((l) => l.text).join('\n');
  assert.equal(count(gate, sanad.TEXT_NO_SUITE), 1, gate);
  assert.doesNotMatch(gate, /left to CI|runs here once/, gate);
  assert.doesNotMatch(sanad.nextLines(f).join('\n'), /runs here once/);
  // The ready command itself.
  const lines = [];
  await sanad.main(['ready', '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [] }), trust: { size: 'tiny', riskSignals: [], runs: [] } });
  const out = lines.join('\n');
  assert.equal(count(out, sanad.TEXT_NO_SUITE), 1, out);
  assert.doesNotMatch(out, /left to CI|runs here once/, out);
});

test('[r4 110 still] the common case still works: yes and no typed after the question, نعم and لا, a Codex session, and a task with yes reaches ready', async () => {
  for (const [typed, words, saved] of [['yes', 'yes', 'yes'], ['No.', 'no', 'no'], ['نعم', 'نعم', 'yes'], ['لا', 'لا', 'no']]) {
    const fx = await task('');
    claudeLog(fx, [owner('fix it', 0), says(`${QUESTION}.`, 1), owner(typed, 2)]);
    const r = ciAnswer(fx, words);
    assert.equal(r.code, 0, `${typed}: ${r.out}`);
    assert.equal(localAnswer(fx.repo), saved, typed);
  }
  // No Claude log: the newest Codex session of the repository decides.
  let fx = await task('');
  codexLog(fx, [{ owner: 'fix it' }, { says: QUESTION }, { owner: 'yes' }]);
  let r = ciAnswer(fx, 'yes');
  assert.equal(r.code, 0, r.out);
  assert.equal(localAnswer(fx.repo), 'yes');
  // A normal task with yes: ready's suite item is done once the focused tests passed, and says why.
  fx = await task('yes');
  const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  f.trustedFacts = trusted('small', { focused: { runId: 'run-f' } });
  const item = await suiteItem(f);
  assert.equal(item.done, true, item.why);
  assert.equal(count(item.why, YES_LINE), 1, item.why);
});
