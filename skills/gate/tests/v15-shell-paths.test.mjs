// 2026-12-15 (owner, 1.5.0 item 22): "Write every command in the form of the shell it will run in. Yesterday Windows
// backslash paths in a Bash shell stopped the PR from being created."
// The commands notes.mjs prints run in Git Bash / bash (the host's Bash tool, on Windows too). Here Windows-style paths
// (C:\Users\x\...) go in, and no backslash may reach a path of a printed command; text in double quotes (a PR title, the
// owner's words) is written so bash gives it back as it is ($, a backtick, a quote and a backslash escaped).
// Every folder is a fresh temp folder (realpath for macOS); no real session or repository of the owner is touched.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as m from '../scripts/notes.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-shell-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
const run = (args) => spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const WIN = { repo: 'C:\\Users\\x\\repo', notes: 'C:\\Users\\x\\repo-notes\\task 1', reports: 'C:\\Users\\x\\notes\\codex-review.md,C:\\Users\\x\\notes\\claude-review.md', transcript: 'C:\\Users\\x\\.claude\\projects\\s.jsonl' };
const fn = (name) => { assert.equal(typeof m[name], 'function', `notes.mjs exports ${name}`); return m[name]; };

// The text bash gives back for the double-quoted word that starts at `at` (the opening quote), and whether every $ and
// backtick in it was escaped. Inside double quotes bash takes a backslash away only before $ ` " \ and a newline.
function bashDoubleQuoted(line, at) {
  assert.equal(line[at], '"', line);
  let out = '', i = at + 1, bare = false;
  for (; i < line.length && line[i] !== '"'; i++) {
    if (line[i] === '\\' && '$`"\\\n'.includes(line[i + 1])) { out += line[++i]; continue; }
    if (line[i] === '$' || line[i] === '`') bare = true;
    out += line[i];
  }
  assert.equal(line[i], '"', 'the quoted word is closed: ' + line);
  return { text: out, bare };
}

test('[item 22] the source of a printed command (--transcript, --repo, --reports) has forward slashes only', () => {
  const args = fn('sourceArgs')(WIN);
  assert.ok(!args.includes('\\'), args);
  assert.match(args, /--reports '?[^ ]*\/Users\/x\/notes\/codex-review\.md,[^ ]*\/Users\/x\/notes\/claude-review\.md'?/);
  assert.match(args, /--repo [^ ]*\/Users\/x\/repo\b/);
});

test('[item 22] the push and draft PR commands: no backslash in a path, and the title as bash reads it', () => {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  git('checkout', '-q', '-b', 'fix/paths');
  const subject = 'fix: keep $HOME and `pwd` "as typed" in C:\\Users\\x';
  git('commit', '-q', '--allow-empty', '-m', subject);
  const lines = fn('shipSteps')({ repo, base: 'origin/staging', notes: WIN.notes });
  // 2026-12-16 (Codex review PR 113, family 21): the push pins the commit the gate passed by its id, from the repository's
  // top folder (git -C), then a second line sets the upstream; both before gh pr create. `git push -u origin <branch>` is gone.
  const id = git('rev-parse', 'HEAD').trim(), top = git('rev-parse', '--show-toplevel').trim().replace(/\\/g, '/');
  const at = (re) => lines.findIndex((l) => re.test(l));
  const push = lines[at(/^\s+git -C \S+ push /)].trim();
  const upstream = lines[at(/^\s+git -C \S+ branch --set-upstream-to=/)].trim();
  const pr = lines.find((l) => /^\s+gh pr create /.test(l)).trim();
  assert.equal(push, `git -C ${top} push origin ${id}:refs/heads/fix/paths`);
  assert.equal(upstream, `git -C ${top} branch --set-upstream-to=origin/fix/paths fix/paths`);
  assert.ok(!push.includes('\\') && !upstream.includes('\\'), `${push}\n${upstream}`);
  assert.ok(at(/^\s+git -C \S+ push /) < at(/^\s+git -C \S+ branch --set-upstream-to=/) && at(/^\s+git -C \S+ branch --set-upstream-to=/) < at(/^\s+gh pr create /), lines.join('\n'));
  const body = /--body-file ('[^']*'|\S+)$/.exec(pr)[1];
  assert.ok(!body.includes('\\'), body);
  assert.match(body, /Users\/x\/repo-notes\/task 1\/pr-body\.md'?$/);
  const title = bashDoubleQuoted(pr, pr.indexOf('--title ') + '--title '.length);
  assert.equal(title.text, subject, 'bash gives the title back as the commit subject');
  assert.equal(title.bare, false, 'no $ or backtick runs in the title');
});

test('[item 22] the owner\'s words in a printed NEXT command reach bash as he typed them', () => {
  const words = 'keep it as one job, it costs $5 and `make` runs once';
  const log = path.join(root, 'words.jsonl');
  fs.writeFileSync(log, JSON.stringify({ type: 'user', message: { role: 'user', content: words }, origin: { kind: 'human' } }) + '\n');
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const r = run(['decide', '--kind', 'one-job', '--words', words, '--notes', notes, '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const next = r.stdout.split('\n').find((l) => /one-job\.mjs.* --keep "/.test(l));
  assert.ok(next, r.stdout);
  const keep = bashDoubleQuoted(next, next.indexOf('--keep ') + '--keep '.length);
  assert.equal(keep.text, words);
  assert.equal(keep.bare, false);
});

test('[item 22] the new printed lines (the plain lines file, the yes/no answer) carry no backslash path', () => {
  const missing = fn('ownerLines')([{ n: 3, mark: '[N3]', text: 'Question — T2 — x — y?' }], WIN.notes);
  const line = missing.find((l) => l.startsWith('PLAIN MISSING: '));
  assert.ok(line && !/[A-Za-z]:\\|\\Users|repo-notes\\/.test(line), line);
  assert.match(line, /Users\/x\/repo-notes\/task 1\/plain-findings\.json/);
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const r = run(['ask-yn', '--question', 'Push fix/paths → PR base staging?', '--notes', notes]);
  assert.equal(r.status, 0, r.stderr);
  const next = r.stdout.split('\n').find((l) => l.startsWith('NEXT: '));
  assert.ok(next && !next.includes('\\'), next);
});
