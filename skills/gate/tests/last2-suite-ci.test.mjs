// 2026-12-08 (owner, last fix part 2, C6; test 11 problem 12): "The PR text says 'left to CI' for a side only when the
// repo's CI really runs that side's suite. Where it does not, a Small task runs that side's suite once and the text says so."
// 2026-12-13 (owner, CI answer): whether the repo's CI runs the suite is the owner's saved answer (git config
// sanad.suiteInCi); no CI file is read. The two tests that pinned the CI file reader are gone with it.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, readFacts, evidenceBlock } from '../scripts/sanad.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-last2-ci-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
// `answer`: the owner's saved answer for this repository (git config --local sanad.suiteInCi), or none.
function fixture(answer = '') {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'Api'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'web', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'Api', 'b.cs'), 'class B {}\n');
  gitIn(repo, 'init', '-q', '-b', 'base');
  if (answer) gitIn(repo, 'config', '--local', 'sanad.suiteInCi', answer);
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}
async function start(fx) {
  const lines = [];
  const status = await main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--suite', 'npx vitest run', '--side', 'page', '--cwd', 'web', '--fix-files', 'web/a.ts', '--', 'npx', 'vitest', 'run', 'a.test.ts'], (l) => lines.push(l));
  assert.equal(status, 0, lines.join('\n'));
  fs.writeFileSync(path.join(fx.notes, 'size.txt'), 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'web', 'a.ts'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix(a): two');
}

test('C6: Small with no yes from the owner: the suite is due here, and the PR text never says left to CI', async () => {
  const fx = fixture('no');
  await start(fx);
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(f.lane, 'small');
  assert.equal(f.suite.ci, '', 'not left to CI');
  assert.equal(f.suite.done, false, 'the suite step is due');
  f.trustedFacts = { size: 'small', receipt: null };
  const none = evidenceBlock(f).find((l) => l.startsWith('- Suite:'));
  assert.equal(none, '- Suite: NOT RUN on this tree — CI: the full suite runs here once — the owner said no (git config sanad.suiteInCi)');
  f.trustedFacts = { size: 'small', receipt: { runId: 'run-7' } };
  const ran = evidenceBlock(f).find((l) => l.startsWith('- Suite:'));
  assert.equal(ran, '- Suite: full suite: run once here (receipt run-7) — CI: the full suite runs here once — the owner said no (git config sanad.suiteInCi)');
  assert.doesNotMatch(evidenceBlock(f).join('\n'), /left to CI:/);
});

test('C6: Small with the owner\'s yes: the suite is left to CI, as before', async () => {
  const fx = fixture('yes');
  await start(fx);
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.match(f.suite.ci, /the PR's CI checks/);
  f.trustedFacts = { size: 'small', receipt: null };
  assert.match(evidenceBlock(f).find((l) => l.startsWith('- Suite:')), /^- Suite: left to CI: /);
});
