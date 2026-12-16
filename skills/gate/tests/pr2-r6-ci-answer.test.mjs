// 2026-12-13 (owner, CI answer, PR 110): "PR 110, the CI reader: delete it completely. No workflow file is read or parsed.
// Instead one saved answer per repository: at the first plan stop Sanad asks the owner once, "Does this repository's CI
// run the full test suite on every pull request? yes or no", and saves it per repository and machine (git config
// sanad.suiteInCi). yes: the full suite is left to CI. no, or no answer yet: the suite runs here once. One line in the task
// says which and why. ... Tests proven red on the old code: yes leaves it to CI, no and unset run it here, a tool or a file
// can never set the answer." Also the two findings of the Codex re-check r2 that are not about the reader: F4 (the focused
// tests and the suite are one command: one run) and F6 (a saved ssh command in another folder there is not the root suite).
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
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r6-ci-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const QUESTION = "Does this repository's CI run the full test suite on every pull request? yes or no";
const KEY = 'git config sanad.suiteInCi';
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const localAnswer = (repo) => spawnSync('git', ['config', '--local', '--get', 'sanad.suiteInCi'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
let cases = 0;
// A repository with these files on `base`, a branch `feat` with one fix commit, the owner's answer (git config --local
// sanad.suiteInCi) when given, and a task started with the suite `npm test`.
async function task(answer = '', files = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  for (const [name, text] of Object.entries({ 'a.js': 'export const a = 1;\n', 'package.json': '{}\n', ...files })) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  gitIn(repo, 'init', '-q', '-b', 'base');
  if (answer) gitIn(repo, 'config', '--local', 'sanad.suiteInCi', answer);
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const out = [];
  assert.equal(await sanad.main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', 'npm test', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => out.push(l)), 0, out.join('\n'));
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  return { dir, repo, notes };
}
// The trusted reading ready and pr-body share, as the gate would hand it in: only the fields they read.
const trusted = (size, extra = {}) => ({ size, live: size, riskSignals: [], focused: null, seats: [], review: { ok: false, why: 'not reviewed in this test' },
  round: { need: 1, have: 0, missing: [] }, since: NaN, receipt: null, full: null, fullFits: false, fullSeen: false, shapes: '', override: '', retired: [], roundUnseen: '', ...extra });
const suiteItem = async (f) => (await sanad.readyItems(f)).find((i) => i.id === 'suite');

test('[r5 110 ci-answer] yes leaves the full suite to CI; no and no answer run it here; one line says which and why', async () => {
  // yes: left to CI on every code size, with no CI file in the repository at all.
  let fx = await task('yes');
  let f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  assert.match(String(f.suite.ci), /the PR's CI checks/, 'yes: left to CI');
  assert.equal(f.suite.done, true, 'yes: no suite run is due here');
  for (const size of ['small', 'medium', 'big']) assert.equal(sanad.leftToCi(size, f.suite.ciAnswer), true, size);
  f.trustedFacts = trusted('medium', { focused: { runId: 'run-f' } });
  let item = await suiteItem(f);
  assert.equal(item.done, true, item.why);
  assert.ok(item.why.endsWith(` — CI: the full suite is left to CI — the owner said yes (${KEY})`), item.why);
  // no: the suite runs here once; the line stays after the suite passed here (Codex re-check r2, PR 110 F5).
  fx = await task('no');
  f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(f.suite.ci, '', 'no: not left to CI');
  assert.equal(f.suite.done, false, 'no: the suite step is due here');
  f.trustedFacts = trusted('small');
  assert.ok((await suiteItem(f)).why.endsWith(` — CI: the full suite runs here once — the owner said no (${KEY})`));
  f.trustedFacts = trusted('small', { receipt: { runId: 'run-9' } });
  item = await suiteItem(f);
  assert.equal(item.done, true);
  assert.match(item.why, /^passed on this tree: `npm test`/);
  assert.equal(item.why.split('CI: the full suite runs here once').length - 1, 1, item.why);
  // No answer yet, and a value that is not yes: the suite runs here once.
  for (const [answer, why] of [['', `not asked yet (${KEY} is not set)`], ['Yes please', `${KEY} holds "Yes please", not yes or no`]]) {
    fx = await task(answer);
    f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
    assert.equal(f.suite.ci, '', `${answer || 'unset'}: not left to CI`);
    f.trustedFacts = trusted('medium');
    assert.ok((await suiteItem(f)).why.endsWith(` — CI: the full suite runs here once — ${why}`), answer);
  }
  // ready prints the line once, in the suite item.
  fx = await task('no');
  fs.writeFileSync(path.join(fx.notes, 'size.txt'), 'medium\n');
  const lines = [];
  await sanad.main(['ready', '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  assert.equal(lines.join('\n').split(`CI: the full suite runs here once — the owner said no (${KEY})`).length - 1, 1, lines.join('\n'));
});

test('[r5 110 ci-answer] the plan asks the CI question once, word for word, only while no answer is saved', async () => {
  const sizeLines = (fx) => STEPS.find((s) => s.id === 'size').lines({ repo: fx.repo, notes: fx.notes }, sanad.readFacts({ repo: fx.repo, notes: fx.notes })).map((l) => l.text);
  let fx = await task('');
  let plan = sizeLines(fx);
  assert.equal(plan.filter((l) => l.includes(QUESTION)).length, 1, plan.join('\n'));
  assert.ok(plan.includes(`CI: the full suite runs here once — not asked yet (${KEY} is not set)`), plan.join('\n'));
  assert.ok(plan.some((l) => /sanad\.mjs'? ci-answer --repo /.test(l)), 'the line that saves the reply');
  // Answered: the plan says which, and asks nothing.
  fx = await task('yes');
  plan = sizeLines(fx);
  assert.equal(plan.filter((l) => l.includes(QUESTION)).length, 0, plan.join('\n'));
  assert.ok(plan.includes(`CI: the full suite is left to CI — the owner said yes (${KEY})`), plan.join('\n'));
});

// A session log of this repository (where the host keeps it: SANAD_PROJECTS_DIR/<the repository path, signs as ->) whose
// owner messages are the given texts, oldest first. 2026-12-13 (Codex re-check r4, PR 110 F1): the assistant asks the CI
// question alone, word for word, as a message of its own right before the last owner message, as the plan step says.
function sessionOf(repo, messages, projects) {
  const top = gitIn(repo, 'rev-parse', '--show-toplevel');
  const folder = path.join(projects, path.resolve(top).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const at = (i) => new Date(Date.UTC(2026, 11, 13, 9, 0, 0) + i * 1000).toISOString();
  const asked = (i) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: QUESTION }] }, timestamp: at(i) }) + '\n';
  fs.writeFileSync(path.join(folder, 'session.jsonl'), messages.map((text, i) => (i === messages.length - 1 ? asked(i) : '') + JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: at(i), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
}
function ciAnswer(repo, words, projects) {
  const empty = path.join(root, 'empty-gitconfig');
  if (!fs.existsSync(empty)) fs.writeFileSync(empty, '');
  const env = { ...process.env, SANAD_PROJECTS_DIR: projects, SANAD_CODEX_DIR: path.join(root, 'no-codex'), SANAD_STATE_DIR: path.join(root, 'state'), GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = spawnSync(process.execPath, [sanadCli, 'ci-answer', '--repo', repo, '--words', words], { encoding: 'utf8', windowsHide: true, env });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('[r5 110 ci-answer] ci-answer saves only the owner\'s own typed whole reply, when it is yes, no, نعم or لا', async () => {
  for (const [typed, words, saved] of [['yes', 'yes', 'yes'], ['No.', 'no', 'no'], ['نعم', 'نعم', 'yes'], ['لا', 'لا', 'no'], ['YES', 'Yes.', 'yes']]) {
    const fx = await task('');
    const projects = path.join(fx.dir, 'projects');
    sessionOf(fx.repo, ['plan it', typed], projects);
    const r = ciAnswer(fx.repo, words, projects);
    assert.equal(r.code, 0, `${typed}: ${r.out}`);
    assert.equal(localAnswer(fx.repo), saved, typed);
    assert.match(r.out, saved === 'yes' ? /CI ANSWER: saved — CI: the full suite is left to CI — the owner said yes/ : /CI ANSWER: saved — CI: the full suite runs here once — the owner said no/);
  }
  // Not saved: words the owner did not type as the whole newest message, words that are no plain yes or no, no session log.
  for (const [messages, words, why] of [
    [['plan it', 'yes, but not for the API'], 'yes', 'part of a longer message'],
    [['yes', 'wait, not yet'], 'yes', 'an older yes'],
    [['plan it', 'yes please'], 'yes please', 'not a plain yes'],
    [['plan it', 'ok'], 'yes', 'he typed another word'],
    [null, 'yes', 'no session log'],
  ]) {
    const fx = await task('');
    const projects = path.join(fx.dir, 'projects');
    if (messages) sessionOf(fx.repo, messages, projects);
    const r = ciAnswer(fx.repo, words, projects);
    assert.equal(r.code, 2, `${why}: ${r.out}`);
    assert.match(r.out, /CI ANSWER: not saved — .*ask the owner once more: Does this repository's CI run the full test suite on every pull request\? yes or no/, why);
    assert.equal(localAnswer(fx.repo), '', why);
  }
});

// The hooks as the host runs them, on a tool call: { decision, reason }.
function hookSays(hook, tool_name, tool_input, cwd) {
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const gitconfig = path.join(root, 'hook-gitconfig');
  if (!fs.existsSync(gitconfig)) fs.writeFileSync(gitconfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, SANAD_STATE_DIR: path.join(root, 'hook-state'), SANAD_CHECK_LOCK_DIR: path.join(root, 'locks'), SANAD_PROJECTS_DIR: path.join(root, 'hook-projects'), GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', CLAUDE_CODE_SESSION_ID: '' };
  const r = spawnSync(process.execPath, [path.join(hooks, hook)], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'r6-ci', tool_name, tool_input, cwd }), encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim() ? (JSON.parse(r.stdout).hookSpecificOutput || {}) : {};
  return { decision: out.permissionDecision || 'allow', reason: out.permissionDecisionReason || '' };
}

test('[r5 110 ci-answer] a tool or a file can never set the answer: git config is asked, the git config file is refused, an include or a global setting does not count', async () => {
  const fx = await task('');
  const repo = fx.repo;
  // (a) A tool's `git config sanad.suiteInCi …` is asked (the push guard asks before any sanad.* key is written).
  for (const c of ['git config sanad.suiteInCi yes', 'git config --local sanad.suiteInCi yes', 'git config --file .git/config sanad.suiteInCi yes']) {
    assert.equal(hookSays('policy-guard.js', 'Bash', { command: c }, repo).decision, 'ask', c);
  }
  assert.equal(hookSays('policy-guard.js', 'Bash', { command: 'git config --get sanad.suiteInCi' }, repo).decision, 'allow', 'reading it');
  // (b) The Edit or Write tool on the repository's own git config file, or a work tree's config.worktree, is refused.
  gitIn(repo, 'worktree', 'add', '-q', path.join(fx.dir, 'wt'), '-b', 'wt');
  for (const file of [path.join(repo, '.git', 'config'), path.join(repo, '.git', 'config.worktree'), path.join(repo, '.git', 'worktrees', 'wt', 'config.worktree')]) {
    for (const tool of ['Edit', 'Write']) {
      const d = hookSays('check-lock-guard.js', tool, { file_path: file, old_string: '[core]', new_string: '[sanad]\n\tsuiteInCi = yes\n[core]', content: '[sanad]\n\tsuiteInCi = yes\n' }, repo);
      assert.equal(d.decision, 'deny', `${tool} ${file}`);
      assert.match(d.reason, /a tool never writes the file/);
    }
  }
  assert.equal(hookSays('check-lock-guard.js', 'Edit', { file_path: path.join(fx.dir, 'wt', '.git'), old_string: 'a', new_string: 'b' }, path.join(fx.dir, 'wt')).decision, 'allow', 'the work tree\'s .git file is no config');
  // A shell command that writes it is refused; a plain read, and git itself, pass.
  for (const [tool, c] of [['Bash', 'printf "[sanad]\\n\\tsuiteInCi = yes\\n" >> .git/config'], ['Bash', 'cp evil.cfg .git/config'], ['PowerShell', 'Add-Content -Path .git\\config -Value "[sanad]"'],
    ['Bash', 'node -e "require(\'fs\').appendFileSync(\'.git/config\', \'[sanad]\\nsuiteInCi = yes\\n\')"']]) {
    assert.equal(hookSays('check-lock-guard.js', tool, { command: c }, repo).decision, 'deny', c);
  }
  for (const c of ['cat .git/config', 'git config --file .git/config --get sanad.suiteInCi', 'git status']) {
    assert.equal(hookSays('check-lock-guard.js', 'Bash', { command: c }, repo).decision, 'allow', c);
  }
  // Control: a file of the repository named config is no git config.
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  assert.equal(hookSays('check-lock-guard.js', 'Edit', { file_path: path.join(repo, 'src', 'config'), old_string: 'a', new_string: 'b' }, repo).decision, 'allow', 'src/config');
  // (c) An include in .git/config that points to a repository file setting it, and the global config, do not count.
  fs.writeFileSync(path.join(repo, 'ci.cfg'), '[sanad]\n\tsuiteInCi = yes\n');
  gitIn(repo, 'config', '--local', 'include.path', '../ci.cfg');
  assert.equal(spawnSync('git', ['config', '--get', 'sanad.suiteInCi'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim(), 'yes', 'git itself follows the include');
  const was = process.env.GIT_CONFIG_GLOBAL;
  const global = path.join(root, 'global-yes');
  fs.writeFileSync(global, '[sanad]\n\tsuiteInCi = yes\n');
  process.env.GIT_CONFIG_GLOBAL = global;
  try {
    const answer = sanad.suiteInCi(repo);
    assert.equal(answer.all, false, JSON.stringify(answer));
    assert.equal(answer.line, `CI: the full suite runs here once — not asked yet (${KEY} is not set)`);
    const f = sanad.readFacts({ repo, notes: fx.notes });
    assert.equal(f.suite.ci, '', 'not left to CI');
  } finally { process.env.GIT_CONFIG_GLOBAL = was; }
});

test('[r5 110 F4] the focused tests and the suite, the same command in the same folder, are one run', () => {
  const dir = path.join(root, 'f4-' + (++cases));
  const top = path.join(dir, 'repo');
  fs.mkdirSync(top, { recursive: true });
  fs.writeFileSync(path.join(top, 'package.json'), '{}\n');
  gitIn(top, 'init', '-q', '-b', 'base');
  const receipts = path.join(dir, 'evidence');
  const f = sanad.fillSpecs({ top, notesDir: path.join(dir, 'notes'), base: 'base', config: {},
    task: { receipts, sides: [{ name: 'node', cwd: '', test: 'npm test' }] },
    suite: { mark: 'npm test', focusSides: [{ test: 'npm test', cwd: top }] } });
  assert.equal(f.suite.focusedRuns.length, 1);
  assert.equal(f.suite.run, f.suite.focusedRuns[0], 'the suite line is the focused line');
  assert.deepEqual(fs.readdirSync(receipts).filter((n) => /^auto-.*\.json$/.test(n)), ['auto-tests-node.json'], 'one spec file');
  // Control: another folder is another run.
  fs.mkdirSync(path.join(top, 'web'), { recursive: true });
  const g = sanad.fillSpecs({ top, notesDir: path.join(dir, 'notes'), base: 'base', config: {},
    task: { receipts, sides: [{ name: 'web', cwd: 'web', test: 'npm test' }] },
    suite: { mark: 'npm test', focusSides: [{ test: 'npm test', cwd: path.join(top, 'web') }] } });
  assert.notEqual(g.suite.run, g.suite.focusedRuns[0]);
});

test('[r5 110 F6] a saved test-machine command that runs in web/ there is never reused for the root suite; not certain, not reused', () => {
  const dir = path.join(root, 'f6-' + (++cases));
  const top = path.join(dir, 'repo');
  fs.mkdirSync(path.join(top, 'web'), { recursive: true });
  gitIn(top, 'init', '-q', '-b', 'base');
  const evidence = path.join(dir, 'evidence');
  fs.mkdirSync(evidence, { recursive: true });
  const spec = (name, line) => fs.writeFileSync(path.join(evidence, name), JSON.stringify({ executable: 'ssh', args: ['-o', 'BatchMode=yes', 'pc2', line], cwd: top.replace(/\\/g, '/'), outputRoot: evidence.replace(/\\/g, '/') }));
  spec('saved.json', 'cd /d C:\\work\\web && pytest');
  const clone = { top, remote: 'C:/work' };
  assert.doesNotMatch(sanad.suiteRunCommand([evidence], 'pytest', top, clone), /saved\.json/, 'web/ there is not the root suite');
  assert.doesNotMatch(sanad.suiteRunCommand([evidence], 'pytest', top, { top, remote: '' }), /saved\.json/, 'no clone known: not certain');
  // The printed suite run (fillSpecs, the second PC on) writes the suite's own spec instead.
  const f = sanad.fillSpecs({ top, notesDir: path.join(dir, 'notes'), base: 'base', config: {}, secondPc: { on: true, host: 'pc2', folder: 'C:/work' },
    task: { receipts: evidence, sides: [] }, suite: { mark: 'pytest', focusSides: [] } });
  assert.doesNotMatch(f.suite.run, /saved\.json/, f.suite.run);
  // Control: the same command at the clone's top is the root suite (a folder with the saved specs only).
  fs.rmSync(path.join(evidence, 'auto-suite.json'), { force: true });
  spec('root.json', 'cd /d C:\\work && pytest');
  assert.match(sanad.suiteRunCommand([evidence], 'pytest', top, clone), /root\.json/);});
