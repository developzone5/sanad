import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 24, round 2 — only the current PR's records count on a split task): "a record
// counts for the current PR only when its `pr` is the integer of the current PR (a string or anything else: not counted),
// and its branch (recorded when it is saved) is the current branch. Size, quick approval and review records are kept per
// PR (file names with the PR number) on a split task; another PR's record never counts and never sends the user to
// another PR. Only the current PR's commits count as its work (git.ahead)."
// Items: sanad.mjs:708 ("pr":"2" counted as PR 1), :847 (another branch's commits counted as the current PR's), :871 (PR 1's
// self-read and tests started PR 2's review: ahead counted PR 1's commits), :709 (PR 1's report counted for PR 2), :865 (PR
// 1's quick.json removed PR 2's review; PR 1's size record sent PR 2 back). Temp folders only; no session log, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-split-records-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
for (const k of Object.keys(process.env)) if (/^SANAD_|^CLAUDE_CODE_SESSION_ID$/i.test(k)) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: root, USERPROFILE: root, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_CODEX_HOME: path.join(root, 'no-codex') });
const here = path.dirname(fileURLToPath(import.meta.url));
const sanad = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'sanad.mjs')).href);
const steps = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'steps.mjs')).href);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const json = (file, v) => write(file, JSON.stringify(v, null, 2) + '\n');

let n = 0;
/** staging with one commit; feature/one with two commits (PR 1); feature/two from staging (PR 2); a split on PR `current`. */
function task(current) {
  const dir = path.join(root, `t${++n}`), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'staging');
  write(path.join(repo, 'README.md'), 'x\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'feature/one');
  for (const i of [1, 2]) { write(path.join(repo, `a${i}.mjs`), `export const a = ${i};\n`); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', `feat: ${i}`); }
  git(repo, 'branch', 'feature/two', 'staging');
  json(path.join(notes, 'task.json'), { base: 'staging' });
  write(path.join(notes, 'lines.md'), 'T1. One.\nT2. Two.\n');
  json(path.join(notes, 'split.json'), { prs: 2, current, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00.000Z' });
  return { repo, notes, facts: () => sanad.readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }) }) };
}
const SIZE = { tool: 'small', saved: 'small', mode: 'plan', files: ['a.mjs'], names: [], at: '2026-12-16T10:00:00.000Z' };

test('[family 24, :708] a size record counts only with the integer PR and the current branch, in its own PR file', () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const head = git(t.repo, 'rev-parse', 'HEAD');
  for (const [file, rec, why] of [
    ['size-pr2.json', { ...SIZE, pr: '2', branch: 'feature/two', head }, 'pr as a string'],
    ['size-pr2.json', { ...SIZE, branch: 'feature/two', head }, 'no pr'],
    ['size-pr2.json', { ...SIZE, pr: 2, branch: 'feature/one', head }, 'another branch'],
    ['size-pr2.json', { ...SIZE, pr: 2, head }, 'no branch'],
    ['size.json', { ...SIZE, pr: 2, branch: 'feature/two', head }, 'the shared file, not the PR\'s own'],
  ]) {
    for (const f of ['size.json', 'size-pr2.json']) fs.rmSync(path.join(t.notes, f), { force: true });
    json(path.join(t.notes, file), rec);
    assert.equal(t.facts().has.size, false, why);
  }
  fs.rmSync(path.join(t.notes, 'size.json'), { force: true });
  json(path.join(t.notes, 'size-pr2.json'), { ...SIZE, pr: 2, branch: 'feature/two', head });
  assert.equal(t.facts().has.size, true, 'the PR\'s own record, integer pr, current branch');
});

test('[family 24, :847, :871] another branch checked out: none of its commits are the current PR\'s work', () => {
  const t = task(2);
  json(path.join(t.notes, 'size-pr2.json'), { ...SIZE, pr: 2, branch: 'feature/two', head: git(t.repo, 'rev-parse', 'staging') });
  const f = t.facts();   // feature/one (PR 1, two commits) is still checked out
  assert.equal(f.git.ahead, 0, 'PR 1\'s commits are not PR 2\'s');
  assert.equal(steps.earlyStart({ ...f, selfRead: f.git.head, suite: { focused: {} } }), false, 'no review of PR 2 starts on PR 1\'s work');
});

test('[family 24, :865] PR 1\'s quick approval and size record never count for PR 2', () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  json(path.join(t.notes, 'quick.json'), { words: 'go quick', at: '2026-12-16T10:00:00.000Z' });
  json(path.join(t.notes, 'quick-pr1.json'), { words: 'go quick', pr: 1, branch: 'feature/one', at: '2026-12-16T10:00:00.000Z' });
  json(path.join(t.notes, 'size.json'), { ...SIZE, pr: 1, branch: 'feature/one' });
  const f = t.facts();
  assert.equal(f.quick, null, 'PR 1\'s go quick keeps PR 2\'s review');
  assert.equal(f.has.size, false);
  // Round 3: the commit it was made on (head) too, in HEAD's history.
  json(path.join(t.notes, 'quick-pr2.json'), { words: 'go quick', pr: 2, branch: 'feature/two', head: git(t.repo, 'rev-parse', 'HEAD'), at: '2026-12-16T10:00:00.000Z' });
  assert.ok(t.facts().quick, 'PR 2\'s own go quick counts');
});

test('[family 24, :709] on a split task a reviewer run counts only from the current PR\'s own first pin on', async () => {
  const t = task(2);
  git(t.repo, 'checkout', '-q', 'feature/two');
  const id = git(t.repo, 'rev-parse', 'HEAD'), tree = git(t.repo, 'rev-parse', 'HEAD^{tree}');
  const pin = (pr, at) => ({ kind: 'full', commit: id, tree, mergeBase: id, seats: ['fresh eyes'], frozen: '', at, round: 1, pr, branch: 'feature/two' });
  json(path.join(t.notes, 'review-pin.json'), { pins: [pin(1, '2026-12-16T10:10:00.000Z'), pin(2, '2026-12-16T11:00:00.000Z')] });
  const start = { command: `node "${path.resolve(here, '..', 'scripts', 'sanad.mjs').replace(/\\/g, '/')}" start`, output: `START: task notes ${t.notes.replace(/\\/g, '/')} for x`, at: '2026-12-16T10:00:00.000Z' };
  const seat = (launchAt) => ({ id: 'r1', seat: 'fresh eyes', launchAt, doneAt: '2026-12-16T12:00:00.000Z' });
  const count = async (launchAt) => {
    const f = t.facts();
    f.session = { reviews: [seat(launchAt)], transcript: '', passing: [] };
    f.trust = { runs: [start], size: 'small', seats: ['fresh eyes'], linkedLogs: [], prompts: new Map([['r1', `brief: ${t.notes.replace(/\\/g, '/')}/brief.md`]]), launches: new Map(), reviewStore: { identity: () => 'x', load: () => [] } };
    return (await sanad.trustedFacts(f)).round.missing;
  };
  assert.deepEqual(await count('2026-12-16T10:20:00.000Z'), ['fresh eyes'], 'PR 1\'s review run, before PR 2\'s first pin, fills no seat of PR 2');
  assert.deepEqual(await count('2026-12-16T11:10:00.000Z'), [], 'PR 2\'s own run counts');
});
