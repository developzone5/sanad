// 2026-12-12 (owner, PR 2 FAST PATH item 2, D2): "the full suite is left to CI" is no longer for a small change only.
// On every size the gate takes the focused tests' receipt when the repository's CI runs that side's suite; with no CI
// job that runs it, a Medium or Big change still needs the full suite's receipt here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-notes-ci-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
let cases = 0;

// A repository on a task branch with one fix commit, a notes folder made by `sanad.mjs start`, and a state folder.
async function task({ ci }) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  process.env.SANAD_STATE_DIR = state;
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  const files = ['a.js'];
  if (ci) {
    fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
    // Review F11 (2026-12-12): the CI runs the task's suite command itself; `node --test` alone is not that suite.
    fs.writeFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), `on: pull_request\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node --test\n${ci === 'other' ? '' : '      - run: node run full-suite\n'}`);
    files.push('.github');
  }
  gitIn(repo, 'add', ...files);
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const lines = [];
  const status = await main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => lines.push(l), {});
  assert.equal(status, 0, lines.join('\n'));
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. the list shows the due date\n');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  return { dir, repo, notes, tree: gitIn(repo, 'rev-parse', 'HEAD^{tree}') };
}
// The session log with one passing receipt of the focused test command on this tree (the shape the scanner reads).
function focusedLog(fx) {
  const file = path.join(fx.dir, 'session.jsonl');
  const rec = { runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['--test', 'a.test.mjs'], source: { treeBefore: fx.tree, treeAfter: fx.tree } };
  fs.writeFileSync(file, [
    { type: 'assistant', timestamp: '2026-11-28T10:00:00Z', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: `node ${GATE}/evidence.mjs --spec s.json` } }] } },
    { type: 'user', timestamp: '2026-11-28T10:01:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'CHECK_COMPLETED ' + JSON.stringify(rec) }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const at = fx.repo.replace(/\\/g, '/');
  return { transcript: file, scan: { passingReceipts: [{ toplevel: at, treeBefore: fx.tree, treeAfter: fx.tree, cwd: at }] } };
}

test('D2: a Medium or Big change whose repository CI runs the suite: the focused tests\' receipt counts; without such CI it does not', async () => {
  for (const size of ['medium', 'big']) {
    const fx = await task({ ci: true });
    process.env.SANAD_STATE_DIR = path.join(fx.dir, 'state');
    const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: size }, focusedLog(fx));
    assert.equal(r.tests.ok, true, size + ': ' + r.tests.why);
    assert.equal(r.tests.command, `node --test a.test.mjs (the focused tests; the full suite is left to CI: a ${size} change)`, size);
  }
  // With no CI job that runs the suite, a Medium change still needs the full suite's receipt here.
  const fx = await task({ ci: false });
  process.env.SANAD_STATE_DIR = path.join(fx.dir, 'state');
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'medium' }, focusedLog(fx));
  assert.equal(r.tests.ok, false);
  assert.doesNotMatch(String(r.tests.command || ''), /left to CI/);
});

// Review F11 (2026-12-12): the CI ran some test command (`node --test`), and that was counted as the suite. With a suite
// command set (`node run full-suite`), only a CI that runs that same command leaves the suite to CI; the gate and ready agree.
test('[F11] a CI that runs another test command than the set suite does not take the suite: it runs here once', async () => {
  const fx = await task({ ci: 'other' });
  process.env.SANAD_STATE_DIR = path.join(fx.dir, 'state');
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'medium' }, focusedLog(fx));
  assert.equal(r.tests.ok, false, r.tests.command);
  assert.match(r.tests.why, /no passing receipt of `node run full-suite`/);
  const lines = [];
  await main(['ready', '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  const suite = lines.find((l) => /— suite:/.test(l)) || '';
  assert.match(suite, /not left to CI: the repo's CI does not run the suite command `node run full-suite`/, lines.join('\n'));
});
