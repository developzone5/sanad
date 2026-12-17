// 2026-12-16 (Codex review PR 113, family 31, sanad.mjs:1139): "ready" took a re-check whose seats had not all reported
// after the fix: all four early reviewers finished, but only three reported after the fix, and the review item was done.
// The rule: when the last pin is a re-check, the review item waits until every seat of that pin has reported on it
// (reviewReported: a finished run, or report file, of each seat after the pin). A first round is judged by its first-round
// seats, as before. Everything runs in temp folders: no real state folder, session log or git setting is read or written.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// A namespace import: on code without the rule the test fails by its assertion, not a load error.
import * as sanad from '../scripts/sanad.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-recheck-ready-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// A started task on branch `feat`, one fix commit, everything committed.
async function task() {
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'package.json'), '{}\n');
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const out = [];
  assert.equal(await sanad.main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', 'npm test', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => out.push(l)), 0, out.join('\n'));
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  return { repo, notes };
}

test('[family 31 r2] ready: a re-check is done only when every seat of its pin reported after the fix', async () => {
  const { repo, notes } = await task();
  const f = sanad.readFacts({ repo, notes });
  // The trusted reading as the gate hands it in: an accepted review and every first-round seat filled.
  f.trustedFacts = { size: 'big', live: 'big', riskSignals: [], focused: null, seats: ['fresh eyes', 'risk files', 'whole diff', 'other engine'], review: { ok: true, why: '' },
    round: { need: 4, have: 4, missing: [] }, since: Date.now() - 60000, receipt: null, full: null, fullFits: false, fullSeen: false, shapes: '', override: '', retired: [], roundUnseen: '' };
  f.session = { ...(f.session || {}), reviews: [] };
  // No code-side promise check here: the item under test is the re-check's own.
  f.git.ahead = 0; f.git.changed = false; f.otherRead = null;
  const review = async () => (await sanad.readyItems(f)).find((i) => i.id === 'review');
  const pin = { kind: 'recheck', round: 2, commit: f.git.head, seats: ['whole diff', 'fresh eyes', 'risk files', 'other engine'], at: new Date().toISOString() };
  // Three of the four seats reported after the fix.
  Object.assign(f, { lastPin: pin, pinAtHead: true, reviewReported: false, reviewSeats: { need: 4, have: 3, matched: true } });
  let item = await review();
  assert.equal(item.done, false, item.why);
  assert.match(item.why, /the re-check of round 2 has 3 of 4 seat\(s\) reported after the fix: wait for every one/, item.why);
  // Every seat reported: done.
  Object.assign(f, { reviewReported: true, reviewSeats: { need: 4, have: 4, matched: true } });
  item = await review();
  assert.equal(item.done, true, item.why);
  // A re-check pinned at an older commit: the code now was not re-checked.
  Object.assign(f, { pinAtHead: false, reviewReported: false });
  assert.equal((await review()).done, false);
  // A first round is judged by its first-round seats, as before.
  Object.assign(f, { lastPin: { ...pin, kind: 'full' }, pinAtHead: true, reviewReported: false });
  assert.equal((await review()).done, true);
});
