import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 21 — the one-commit step folds only when every fact is certain): "makeOneCommit
// folds commits only when every fact is certain, otherwise it leaves the branch as it is and prints one line: the branch
// is not prod or integration; the base is the task's own base passed by the printed step, with no fallback list;
// `git ls-remote --heads <remote> <branch>` answered and has no such branch, and there is no tracking ref or
// branch.<b>.merge; no merge commit in the range; the guard's dry run on the current HEAD already says ready. Read HEAD
// once as a commit id and derive everything from that id; re-check HEAD still names refs/heads/<branch> just before
// update-ref; after folding, ask the guard again. The handed push command pushes that id."
// Items: E1 (main folded before the guard refused), E3 (HEAD and its tree read apart), E4 (a pushed branch with no
// tracking ref folded), E5 (no --base: a fallback list chose staging for a develop task), E7 (the handed command pushed
// whatever the branch held). Every folder is a temp folder; the "remote" is a bare repository in it: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-one-commit-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
fs.writeFileSync(path.join(scratch, 'gitconfig'), '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: scratch, USERPROFILE: scratch });
const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.resolve(here, '..', 'scripts');
const sanad = await import(pathToFileURL(path.join(SCRIPTS, 'sanad.mjs')).href);
const steps = await import(pathToFileURL(path.join(SCRIPTS, 'steps.mjs')).href);

const git = (cwd, args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
let repos = 0;
/** staging on a bare remote, and `branch` with `count` commits on it. */
function fixture(count, { branch = 'feature/three' } = {}) {
  const dir = path.join(scratch, `r${++repos}`), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(bare);
  git(bare, ['init', '-q', '--bare']);
  git(repo, ['init', '-q', '-b', 'staging']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture only.\n');
  git(repo, ['add', '--', 'README.md']); git(repo, ['commit', '-q', '-m', 'test: baseline']);
  git(repo, ['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
  git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['config', 'sanad.integration', 'staging']);   // round 2: --base must be the recorded integration branch
  git(repo, ['checkout', '-q', '-b', branch]);
  fs.mkdirSync(path.join(repo, 'src'));
  for (let i = 1; i <= count; i++) {
    fs.writeFileSync(path.join(repo, 'src', `a${i}.ts`), `export const step${i} = ${i};\n`);
    git(repo, ['add', '--', `src/a${i}.ts`]); git(repo, ['commit', '-q', '-m', i === 1 ? 'feat: one (T-42)' : `fix: step ${i}`]);
  }
  return { repo, bare: bare.replace(/\\/g, '/'), top: git(repo, ['rev-parse', '--show-toplevel']).replace(/\\/g, '/') };
}
const ALLOW = { decision: 'allow', reason: '', checks: [], denied: [], asked: [] };
const DENY = { decision: 'deny', reason: 'Blocked by policy-guard: Missing: review', checks: [{ kind: 'review', check: 'the review', state: 'missing', command: 'node review' }], denied: ['Missing: review'], asked: [] };
async function pushCheck(top, extra = [], guard = () => ALLOW) {
  const lines = [];
  const code = await sanad.pushCheck(['--repo', top, '--session-log', path.join(scratch, 'none.jsonl'), ...extra], (l) => lines.push(l), { guard });
  return { code, lines, text: lines.join('\n') };
}
const leftLine = (text, why = /./) => text.split('\n').filter((l) => /^PUSH CHECK: one commit — left as it is: /.test(l) && why.test(l));

test('[family 21, E1] a prod or integration branch is never folded, even with the guard ready', async () => {
  for (const branch of ['main', 'develop', 'release/2']) {
    const { repo, top } = fixture(3, { branch });
    const head = git(repo, ['rev-parse', 'HEAD']);
    const r = await pushCheck(top, ['--base', 'staging']);
    assert.equal(git(repo, ['rev-parse', 'HEAD']), head, `${branch}: left as it is\n${r.text}`);
    assert.equal(leftLine(r.text, /production or integration branch/).length, 1, `${branch}: one line says why\n${r.text}`);
  }
});

// Round 3 (owner's rule): the base of the one commit is origin/<git config sanad.integration> only, never --base or a list.
test('[family 21, E5] the base is the recorded integration branch, with or without --base; the printed step passes the task\'s own base', async () => {
  const { top } = fixture(3);
  const r = await pushCheck(top);
  assert.match(r.text, /one commit — made: the 3 commits since the merge base with origin\/staging/, r.text);
  const ready = steps.STEPS.find((s) => s.id === 'ready');
  const c = { repo: 'C:/work/repo', notes: 'C:/work/notes', base: '0123456789abcdef0123456789abcdef01234567', checkBase: 'origin/develop', engine: 'claude', sides: [] };
  const line = ready.lines(c, { switches: {}, git: {}, browser: null }).map((l) => l.text).find((t) => /sanad\.mjs"? push-check /.test(t)) || '';
  assert.match(line, /push-check --repo \S+ --base origin\/develop$/, line);
});

// Owner audit (item 50): what origin already has is never rewritten; only the commits above origin's tip are folded, so a
// branch pushed up to HEAD (here by URL: no tracking ref is written) has nothing to fold and nothing is said.
test('[family 21, E4] a branch the remote already has is never rewritten, also with no tracking ref; an upstream setting alone (never pushed) folds', async () => {
  const { repo, bare, top } = fixture(3);
  git(repo, ['push', '-q', bare, 'HEAD:refs/heads/feature/three']);   // by URL: no tracking ref is written
  // A newer git (2.56 on CI) writes the tracking ref when the URL is origin's own: take it away, so no git has one.
  if (git(repo, ['for-each-ref', 'refs/remotes/origin/feature/three'])) git(repo, ['update-ref', '-d', 'refs/remotes/origin/feature/three']);
  assert.throws(() => git(repo, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/feature/three']));
  const head = git(repo, ['rev-parse', 'HEAD']);
  let r = await pushCheck(top, ['--base', 'staging']);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head, r.text);
  assert.doesNotMatch(r.text, /one commit —/, r.text);
  assert.equal(r.code, 0, r.text);
  const other = fixture(3);
  git(other.repo, ['config', 'branch.feature/three.merge', 'refs/heads/feature/three']);
  r = await pushCheck(other.top, ['--base', 'staging']);
  assert.match(r.text, /one commit — made/, `round 3: no remote has the branch, so it folds\n${r.text}`);
});

test('[family 21] a merge commit in the range of a branch never pushed is left as it is', async () => {
  const { repo, top } = fixture(2);
  git(repo, ['checkout', '-q', 'staging']);
  fs.writeFileSync(path.join(repo, 'NEWS.md'), 'News.\n'); git(repo, ['add', '--', 'NEWS.md']); git(repo, ['commit', '-q', '-m', 'docs: news']);
  git(repo, ['checkout', '-q', 'feature/three']); git(repo, ['merge', '-q', '--no-edit', 'staging']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head, r.text);
  assert.equal(leftLine(r.text, /merge commit/).length, 1, r.text);
});

test('[family 21, E1] nothing is folded while the guard does not say ready on the current HEAD', async () => {
  const { repo, top } = fixture(3);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top, ['--base', 'staging'], () => DENY);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head, r.text);
  assert.equal(leftLine(r.text, /does not say ready/).length, 1, r.text);
  assert.equal(r.code, 1);
});

test('[family 21, E3, E7] the certain case folds; the guard is asked on the old id and again on the new one; the handed command pushes the id', async () => {
  const { repo, top } = fixture(3);
  const old = git(repo, ['rev-parse', 'HEAD']), tree = git(repo, ['rev-parse', 'HEAD^{tree}']);
  const seen = [];
  const r = await pushCheck(top, ['--base', 'staging'], ({ command }) => { seen.push(command); return ALLOW; });
  assert.equal(r.code, 0, r.text);
  const one = git(repo, ['rev-parse', 'HEAD']);
  assert.notEqual(one, old);
  assert.equal(git(repo, ['rev-parse', 'HEAD^{tree}']), tree);
  assert.ok(seen.some((c) => c.includes(`${old}:refs/heads/feature/three`)), `asked on the old id first:\n${seen.join('\n')}`);
  assert.ok(seen.some((c) => c.includes(`${one}:refs/heads/feature/three`)), `asked again on the new id:\n${seen.join('\n')}`);
  const command = (r.text.match(/^PUSH COMMAND: (.+)$/m) || [])[1];
  // Round 4 (Codex check f10): the top folder is one shell word (quoted when the temp folder has a space).
  assert.equal(command, `git -C ${steps.q(top)} push origin ${one}:refs/heads/feature/three`);
  // The handed command, run against the temp bare remote: the id is pushed; push-check set the upstream the PR guard reads
  // when it handed the push over (owner audit, item 28: no upstream command is handed over; round 4: set at handover).
  assert.doesNotMatch(r.text, /^UPSTREAM COMMAND: /m, r.text);
  assert.match(r.text, /^UPSTREAM: set — feature\/three tracks origin\/feature\/three/m, r.text);
  git(repo, ['push', '-q', 'origin', `${one}:refs/heads/feature/three`]);
  assert.equal(git(repo, ['rev-parse', '@{u}']), one);
});

test('[family 21, E3] HEAD that moves to another branch, or a branch that moves, while the guard is asked: nothing is moved', () => {
  const a = fixture(3);
  git(a.repo, ['branch', 'other', 'staging']);
  const head = git(a.repo, ['rev-parse', 'HEAD']);
  const r = sanad.makeOneCommit(a.top, { branch: 'feature/three', remote: 'origin', base: 'staging', ready: () => { git(a.repo, ['checkout', '-q', 'other']); return true; } });
  assert.equal(r.made, false, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /HEAD no longer names feature\/three/);
  assert.equal(git(a.repo, ['rev-parse', 'refs/heads/feature/three']), head, 'the branch is not moved');
  const b = fixture(3);
  const r2 = sanad.makeOneCommit(b.top, { branch: 'feature/three', remote: 'origin', base: 'staging', ready: () => {
    fs.writeFileSync(path.join(b.repo, 'src', 'late.ts'), 'export const late = 1;\n'); git(b.repo, ['add', '--', 'src/late.ts']); git(b.repo, ['commit', '-q', '-m', 'fix: late']); return true;
  } });
  assert.equal(r2.made, false, r2.lines.join('\n'));
  assert.match(r2.lines.join('\n'), /the branch moved while push-check ran/);
  assert.equal(git(b.repo, ['log', '-1', '--format=%s']), 'fix: late', 'the late commit is kept');
});

test('[hooks builder, run flag] "Run:" only for a check the guard marks run: true; else Next, Command form or Command', async () => {
  const { top } = fixture(1);
  const check = (kind, command, run, after = '') => ({ kind, check: `the ${kind}`, state: 'missing', command, after, run });
  const deny = () => ({ decision: 'deny', reason: 'Blocked by policy-guard: Missing', denied: ['Missing: x'], asked: [], checks: [
    check('evidence', 'node /gate/evidence.mjs --repo /r', true),
    check('reviewer', 'node /gate/review-brief.mjs --repo /r', false),
    check('notes', 'node /gate/note-check.mjs --notes <notes>', false),
    check('gate', '', false, 'then send `GATE: PASS` alone'),
    check('again', 'node /gate/evidence.mjs --repo /r', false),
  ] });
  const r = await pushCheck(top, [], deny);
  const rows = r.lines.filter((l) => /^PUSH CHECK: missing — /.test(l));
  assert.deepEqual(rows, [
    'PUSH CHECK: missing — the evidence. Run: node /gate/evidence.mjs --repo /r',
    'PUSH CHECK: missing — the reviewer. Command: node /gate/review-brief.mjs --repo /r',
    'PUSH CHECK: missing — the notes. Command form (fill in each <…> first): node /gate/note-check.mjs --notes <notes>',
    'PUSH CHECK: missing — the gate. Next: then send `GATE: PASS` alone',
  ], r.text);
});

test('[family 21] the ship page names the push of the id', () => {
  const page = fs.readFileSync(path.resolve(here, '..', '..', 'ship', 'SKILL.md'), 'utf8');
  assert.match(page, /push <remote> <id>:refs\/heads\/<branch>/);
  assert.match(page, /only when every fact is certain/);
});
