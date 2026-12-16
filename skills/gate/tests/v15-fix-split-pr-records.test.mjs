import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 24, the sanad/steps part — split state carry-over): "every per-task record the
// steps read for 'pushed' and planning/tests-fix done carries the split PR number it was made under; on a split task only
// records of the current PR count, so PR K starts with its own plan and tests-fix steps and no after-push steps of PR K-1."
// Item E11: `split.mjs --current 2` while the reviewed and pushed PR 1 was checked out gave PR 2 the after-push steps of
// PR 1. Records here: the size record (the plan step's record, which now keeps the PR number and the commit it was made on)
// and the review pins (a pin with no PR number is PR 1's). A temp repository with a bare "remote" in the same temp folder:
// no network, no real session or state folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-split-pr-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
Object.assign(process.env, { HOME: `${root}/home`, USERPROFILE: `${root}/home`, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`, SANAD_CODEX_HOME: `${root}/no-codex` });
delete process.env.CLAUDE_CODE_SESSION_ID;
const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const sanad = await import(pathToFileURL(path.join(scripts, 'sanad.mjs')).href);
const steps = await import(pathToFileURL(path.join(scripts, 'steps.mjs')).href);

const repo = `${root}/shop`, bare = `${root}/origin.git`, notes = `${root}/notes`;
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const split = (...a) => spawnSync(process.execPath, [path.join(scripts, 'split.mjs'), ...a], { encoding: 'utf8', windowsHide: true });
const session = () => ({ known: true, all: [], reviews: [], transcript: '', passing: [] });
const facts = () => sanad.readFacts({ repo, notes, deep: true, sessionNotes: session });
const ids = (f) => steps.due(f).map((s) => s.id);

test('[family 24, E11] PR 2 of a split task starts with its own plan and tests-fix steps, never the after-push steps of PR 1', async () => {
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(bare);
  git(bare, 'init', '-q', '--bare');
  git(repo, 'init', '-q', '-b', 'staging');
  write(`${repo}/README.md`, 'Shop.\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', bare); git(repo, 'push', '-q', 'origin', 'staging');
  git(repo, 'checkout', '-qb', 'feature/limit');
  // PR 1: planned (size record), split saved, code committed, reviewed (a pin at HEAD), pushed with its upstream.
  write(`${notes}/task.json`, JSON.stringify({ base: 'origin/staging' }) + '\n');
  write(`${notes}/lines.md`, 'T1. The order limit comes from a setting.\nT2. The order page shows the limit.\n');
  write(`${notes}/check.md`, '- [T1] the limit comes from the setting\n- [T2] the page shows it\n');
  write(`${notes}/places.md`, '# Places\n'); write(`${notes}/siblings.md`, '# Second look\n');
  write(`${notes}/size.txt`, 'small\n');
  // Round 2: a split task's record lives in its PR's own file, with the integer PR and the branch it was made on; round 3:
  // and the commit it was made on (head), in HEAD's history.
  write(`${notes}/size-pr1.json`, JSON.stringify({ tool: 'small', saved: 'small', files: ['src/limit.mjs'], names: [], pr: 1, branch: 'feature/limit', head: git(repo, 'rev-parse', 'HEAD'), at: '2026-12-15T09:00:00Z' }) + '\n');
  assert.equal(split('--notes', notes, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2').status, 0);
  write(`${repo}/src/limit.mjs`, 'export const limit = (env) => Number(env.ORDER_LIMIT);\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'feat: the order limit comes from a setting');
  const pr1 = git(repo, 'rev-parse', 'HEAD');
  write(`${notes}/review-pin.json`, JSON.stringify({ pins: [{ round: 1, kind: 'full', pr: 1, branch: 'feature/limit', commit: pr1, at: '2026-12-15T10:00:00Z', seats: [] }] }) + '\n');
  git(repo, 'push', '-q', '-u', 'origin', 'feature/limit');
  const one = facts();
  assert.equal(one.pushed, true, 'PR 1 is pushed');
  // PR 2 becomes the current one, on the same branch, at PR 1's pushed tip.
  assert.equal(split('--notes', notes, '--current', '2').status, 0);
  let f = facts();
  assert.equal(f.pushed, false, 'PR 1\'s push is no push of PR 2');
  assert.equal(f.pins.length, 0, 'PR 1\'s review pin is no pin of PR 2');
  assert.equal(f.has.size, false, 'PR 1\'s plan record is no plan of PR 2');
  let due = ids(f);
  assert.ok(!due.includes('after-push'), due.join(', '));
  assert.equal(due[0], 'size', `PR 2 starts with its own plan: ${due.join(', ')}`);
  // PR 2's plan record (as sanad.mjs size saves it: the PR number and the commit it was made on): the tests-fix step is due.
  write(`${notes}/size-pr2.json`, JSON.stringify({ tool: 'small', saved: 'small', files: ['src/page.mjs'], names: [], pr: 2, branch: 'feature/limit', head: pr1, at: '2026-12-15T11:00:00Z' }) + '\n');
  write(`${notes}/rests-on.md`, '# What this change rests on\n- [rests on it] the setting ORDER_LIMIT is set on every server | checked: the deploy file of the test server\n');
  write(`${notes}/promises.md`, '# What this change promises\n- the page never shows a limit below one | test: page.test.mjs shows one for a zero setting\n');
  f = facts();
  assert.equal(f.has.size, true);
  const tests = steps.STEPS.find((s) => s.id === 'tests-fix');
  assert.equal(tests.done(f), false, 'PR 1\'s commit does not mark PR 2\'s tests-fix done');
  due = ids(f);
  assert.ok(due.includes('tests-fix') && !due.includes('after-push'), due.join(', '));
  write(`${repo}/src/page.mjs`, 'export const text = (n) => `Up to ${n} items`;\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'feat: the order page shows the limit');
  f = facts();
  assert.equal(tests.done(f), true, 'a commit made under PR 2 marks it done');
  assert.equal(f.pushed, false, 'not pushed yet');
  // PR 2 has no pin of its own: no fix round and no --recheck of PR 1's review; the rule is review-brief.mjs pinsOf's.
  const rb = await import(pathToFileURL(path.join(scripts, 'review-brief.mjs')).href);
  const allPins = JSON.parse(fs.readFileSync(`${notes}/review-pin.json`, 'utf8')).pins;
  assert.equal(f.pins.length, rb.pinsOf(allPins, rb.splitPrOf(notes)).length);
  due = ids(f);
  assert.ok(!due.includes('fix-round'), due.join(', '));
  const ctx = { gate: '/g', repo, notes, base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', sides: [] };
  assert.doesNotMatch(steps.render(steps.due(f), ctx, f).join('\n'), /--recheck/);
  git(repo, 'push', '-q', 'origin', 'feature/limit');
  write(`${notes}/review-pin.json`, JSON.stringify({ pins: [{ round: 1, kind: 'full', pr: 1, branch: 'feature/limit', commit: pr1, at: '2026-12-15T10:00:00Z', seats: [] }, { round: 1, kind: 'full', pr: 2, branch: 'feature/limit', commit: git(repo, 'rev-parse', 'HEAD'), at: '2026-12-15T12:00:00Z', seats: [] }] }) + '\n');
  f = facts();
  assert.equal(f.pins.length, 1, 'only PR 2\'s own pin counts');
  assert.equal(f.pushed, true, 'PR 2 pushed under PR 2 counts');
});
