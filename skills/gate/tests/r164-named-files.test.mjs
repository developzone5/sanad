import './safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 item 4): "Named files. Sanad's own steps stage files by name, never git add -u or -A, so Sanad
// never stops mid-task on a guard it tripped itself."
// These tests pin: stage.mjs prints one git add line that names every changed, new (not ignored) and deleted file, and the
// rename's both paths; that line stages exactly those files; the push guard lets it through as it is (it is unchanged and
// still asks on -u and refuses -A); and the commit steps print stage.mjs, not a bare "stage the named files".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBash } from '../scripts/git-bash.mjs';   // Git's own bash on Windows, never the WSL launcher

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const hooks = path.join(here, '..', '..', '..', 'hooks');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-named-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });

function repo() {
  const dir = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(dir, 'src'));
  for (const f of ['src/a.js', 'src/b.js', 'src/old.js', 'gone.txt']) fs.writeFileSync(path.join(dir, f), f + '\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'build/\n');
  git('add', '--', 'src/a.js', 'src/b.js', 'src/old.js', 'gone.txt', '.gitignore'); git('commit', '-qm', 'base');
  fs.appendFileSync(path.join(dir, 'src/a.js'), 'changed\n');
  fs.writeFileSync(path.join(dir, 'src/new file.js'), 'new\n');
  fs.rmSync(path.join(dir, 'gone.txt'));
  git('mv', 'src/old.js', 'src/renamed.js');
  fs.mkdirSync(path.join(dir, 'build')); fs.writeFileSync(path.join(dir, 'build', 'out.js'), 'ignored\n');
  return { dir, git };
}
const stage = (...args) => spawnSync(process.execPath, [path.join(scripts, 'stage.mjs'), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });

test('[1.6.4 item 4] stage.mjs prints one git add line naming every changed file; running it stages exactly those', () => {
  const r0 = repo();
  const r = stage('--repo', r0.dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], 'STAGE: run this line as printed (every file named; never git add -u, -A or .):');
  const top = r0.dir.replace(/\\/g, '/');
  const word = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w}'`);
  // The staged rename names its new path; its old path is already removed in the index.
  assert.equal(lines[1], `git -C ${word(top)} add -- gone.txt src/a.js 'src/new file.js' src/renamed.js`);
  assert.doesNotMatch(lines[1], /build\//, 'an ignored file is never named');
  assert.doesNotMatch(lines[1], / add (?:-u|-A|--all|\.)(?: |$)/);
  // The line, run as printed, stages those files and nothing else.
  const ran = spawnSync(gitBash().exe, ['-c', lines[1]], { encoding: 'utf8', windowsHide: true });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(r0.git('diff', '--cached', '--name-status').trim().split(/\r?\n/).sort(), ['A\tsrc/new file.js', 'D\tgone.txt', 'M\tsrc/a.js', 'R100\tsrc/old.js\tsrc/renamed.js'].sort());
  assert.equal(r0.git('status', '--porcelain', '--untracked-files=all').split(/\r?\n/).filter((l) => /^.[MD?]/.test(l)).length, 0, 'nothing changed is left unstaged');
  // Nothing to stage: one line, no git add.
  const clean = fs.mkdtempSync(path.join(root, 'clean-'));
  execFileSync('git', ['init', '-q'], { cwd: clean, windowsHide: true });
  assert.equal(stage('--repo', clean).stdout, 'STAGE: nothing to stage\n');
  // --only keeps the line to the files given.
  const r2 = repo();
  assert.match(stage('--repo', r2.dir, '--only', 'src/a.js').stdout, / add -- src\/a\.js\n$/);
});

test('[1.6.4 item 4] the push guard lets the printed line through, unchanged: it still asks on -u and refuses -A', () => {
  const r0 = repo();
  const line = stage('--repo', r0.dir).stdout.trim().split(/\r?\n/)[1];
  const guard = (command) => {
    const out = spawnSync(process.execPath, [path.join(hooks, 'policy-guard.js')], { cwd: r0.dir, encoding: 'utf8', windowsHide: true, timeout: 20000,
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: r0.dir, session_id: 'r164', tool_input: { command } }) });
    const text = (out.stdout || '').trim();
    if (!text) return 'allow';
    const j = JSON.parse(text);
    return (j.hookSpecificOutput && j.hookSpecificOutput.permissionDecision) || j.decision || 'allow';
  };
  assert.equal(guard(line), 'allow', line);
  assert.equal(guard(`git -C ${r0.dir.replace(/\\/g, '/')} add -u`), 'ask');
  assert.equal(guard(`git -C ${r0.dir.replace(/\\/g, '/')} add -A`), 'deny');
});

// ---------- 2026-12-20: findings of the Codex attack on PR 118, each red on the code before its fix ----------
test('[PR 118 attack] the printed line works after a staged removal, and names files with odd names as they are', () => {
  const r0 = repo();
  r0.git('rm', '-q', 'src/b.js');
  fs.writeFileSync(path.join(r0.dir, 'a[b].js'), 'x\n'); fs.writeFileSync(path.join(r0.dir, 'ab.js'), 'other\n');
  fs.writeFileSync(path.join(r0.dir, '-A'), 'x\n');
  const only = stage('--repo', r0.dir, '--only', 'a[b].js', '-A', 'src/a.js').stdout.trim().split(/\r?\n/)[1];
  const ran = spawnSync(gitBash().exe, ['-c', only], { encoding: 'utf8', windowsHide: true });
  assert.equal(ran.status, 0, only + '\n' + ran.stderr);
  const staged = r0.git('diff', '--cached', '--name-only', '--no-renames').trim().split(/\r?\n/);
  assert.ok(staged.includes('a[b].js') && staged.includes('-A') && staged.includes('src/a.js'), staged.join(', '));
  assert.ok(!staged.includes('ab.js'), 'a name with [ ] is no pattern');
  const all = stage('--repo', r0.dir).stdout.trim().split(/\r?\n/)[1];
  const ranAll = spawnSync(gitBash().exe, ['-c', all], { encoding: 'utf8', windowsHide: true });
  assert.equal(ranAll.status, 0, all + '\n' + ranAll.stderr);
  assert.equal(r0.git('status', '--porcelain', '--untracked-files=all').split(/\r?\n/).filter((l) => /^.[MD?]/.test(l)).length, 0);
});

test('[PR 118 attack] --only takes a file named like an option, and with no file it prints no line for everything', () => {
  const r0 = repo();
  fs.writeFileSync(path.join(r0.dir, '--draft'), 'x\n');
  assert.match(stage('--repo', r0.dir, '--only', '--draft').stdout, / add -- \.\/--draft\n$/);
  const none = stage('--repo', r0.dir, '--only');
  assert.equal(none.status, 2, none.stdout);
  assert.doesNotMatch(none.stdout, /git -C/);
});

test('[1.6.4 item 4] the commit steps print stage.mjs, never a bare "stage the named files" or "add FILES"', () => {
  const steps = fs.readFileSync(path.join(scripts, 'steps.mjs'), 'utf8');
  assert.doesNotMatch(steps, /then stage the named files and commit/);
  assert.doesNotMatch(steps, /add FILES, then/);
  assert.match(steps, /\$\{tool\(c, 'stage\.mjs'\)\} --repo \$\{p\(c\.repo\)\}   \(run the git add line it prints, as printed/);
  assert.match(steps, /the git add line that \$\{tool\(c, 'stage\.mjs'\)\} --repo \$\{p\(c\.repo\)\} prints/);
});
