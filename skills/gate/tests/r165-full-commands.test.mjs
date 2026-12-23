// 2026-12-21 (owner, 1.6.5 item 6): "where a refusal names a command, print it complete when the values are known
// (notes.mjs prints `--spec <its spec>` today)."
//  1. the gate's missing test run names the spec file `sanad.mjs next` writes for the task's suite, not `<its spec>`;
//  2. the gate's missing whole pre-review run names this repository, its base and this task's notes folder by full path.
// Every folder is a fresh temp folder; SANAD_STATE_DIR points into it (safe-env.mjs and below).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { rememberFullRun } from '../scripts/pre-review-cache.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-full-commands-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
async function task() {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  process.env.SANAD_STATE_DIR = path.join(dir, 'state');
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const lines = [];
  const status = await main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => lines.push(l), {});
  assert.equal(status, 0, lines.join('\n'));
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. the list shows the due date\n');
  fs.writeFileSync(path.join(notes, 'check.md'), 'C1. the list shows the due date → T1\n');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'user', timestamp: '2026-12-21T10:00:00Z', message: { content: 'go' } }) + '\n');
  return { dir, repo, notes, list: { transcript: file, scan: { passingReceipts: [] } } };
}

test('[item 6] the missing test run is named as a complete command: the spec file of the task\'s suite, not <its spec>', async () => {
  const fx = await task();
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'medium' }, fx.list);
  assert.equal(r.tests.ok, false);
  assert.match(r.tests.why, /no passing receipt of `node run full-suite`/);
  assert.doesNotMatch(r.tests.why, /<its spec>/, r.tests.why);
  const spec = /evidence\.mjs'? --spec '?([^\s']+)'?/.exec(r.tests.why);
  assert.ok(spec, r.tests.why);
  assert.ok(fs.existsSync(spec[1]), 'the named spec file is there: ' + spec[1]);
  const written = JSON.parse(fs.readFileSync(spec[1], 'utf8'));
  assert.deepEqual([written.executable, ...written.args].slice(-2), ['run', 'full-suite'], 'it runs the task\'s suite');
});

test('[item 6] the missing whole pre-review run is named with this repository, its base and the notes folder\'s full path', async () => {
  const fx = await task();
  const tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}'), head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  // A passed whole run that was given no full notes path (it counts for no task).
  assert.ok(rememberFullRun(fx.repo, { tree, head, base: 'base', inputs: '', notes: '' }));
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'medium' }, fx.list);
  assert.equal(r.lines.ok, false);
  assert.doesNotMatch(r.lines.why, /<its full path>/, r.lines.why);
  const slash = (p) => p.replace(/\\/g, '/');
  assert.ok(r.lines.why.endsWith(`pre-review.mjs --repo ${slash(gitIn(fx.repo, 'rev-parse', '--show-toplevel'))} --base base --notes ${slash(path.resolve(fx.notes))}`), r.lines.why);
});
