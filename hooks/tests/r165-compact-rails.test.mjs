import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 2026-12-21 (owner, 1.6.5 item 1): "on SessionStart (compact, resume), when this work tree has an active Sanad task, add
// one short context block: repo, notes folder, size, and 'run sanad.mjs next now and follow it; start no proof, suite or
// review by hand; a tool's usage comes from --help, never from its source'. Nothing when no task is active."
// The real session-start.js runs in a child process, in a temp git repository; the task pointer is written by the real
// notes-dir.mjs into this test's own state folder (safe-env.mjs). No network: the fetch has no origin, gh is skipped.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(hooks, '..');
const SANAD = path.join(ROOT, 'skills', 'gate', 'scripts', 'sanad.mjs').replace(/\\/g, '/');
const { pointerPath, setTaskDir, writeTask } =await import(pathToFileURL(path.join(ROOT, 'skills', 'gate', 'scripts', 'notes-dir.mjs')).href);

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r165-rails-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
function repo(name) {
  const dir = tmp + '/' + name;
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'fix');
  fs.writeFileSync(dir + '/a.txt', 'a\n');
  git('add', 'a.txt'); git('commit', '-q', '-m', 'first');
  return dir;
}
const env = { ...process.env, SANAD_SESSION_SKIP_STEPS: 'gh|git fetch' };
for (const k of Object.keys(env)) if (/^(?:CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|CLAUDE_ENV_FILE)$/.test(k)) delete env[k];
function start(cwd, source, sid = 'r165-' + source) {
  const r = spawnSync(process.execPath, [path.join(hooks, 'session-start.js')], { cwd, env, encoding: 'utf8', windowsHide: true, input: JSON.stringify({ hook_event_name: 'SessionStart', source, session_id: sid, cwd }) });
  assert.equal(r.status, 0, r.stderr);
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* plain text */ }
  return json ? String((json.hookSpecificOutput && json.hookSpecificOutput.additionalContext) || '') : r.stdout;
}

const withTask = repo('with-task');
const notes = tmp + '/notes-a';
writeTask(notes, { repo: withTask, sides: [] });
setTaskDir(withTask, notes);
fs.writeFileSync(notes + '/size.txt', 'medium\n');

test('after a compact or a resume, a work tree with a Sanad task gets the block: repo, notes, size and the next command', () => {
  for (const source of ['compact', 'resume']) {
    const out = start(withTask, source);
    assert.match(out, new RegExp(`^Sanad task in progress \\(after a ${source}\\):$`, 'm'), out);
    assert.ok(out.includes(`- repo: ${withTask}\n`), out);
    assert.ok(out.includes(`- notes folder: ${notes}\n`), out);
    assert.ok(out.includes('- size: medium\n'), out);
    assert.ok(out.includes(`Run node ${SANAD} next --repo ${withTask} --notes ${notes} now and follow it; start no proof, suite or review by hand; a tool's usage comes from --help, never from its source.`), out);
    // It leads the output, before the git state.
    assert.ok(out.indexOf('Sanad task in progress') < out.indexOf('Session start — git state'), out);
  }
});

test('the size is the larger of size.txt and the size check record; none saved says so', () => {
  fs.writeFileSync(notes + '/size.json', JSON.stringify({ saved: 'big' }));
  assert.ok(start(withTask, 'compact').includes('- size: big\n'));
  fs.rmSync(notes + '/size.json'); fs.rmSync(notes + '/size.txt');
  assert.ok(start(withTask, 'compact').includes('- size: not set yet\n'));
  fs.writeFileSync(notes + '/size.txt', 'medium\n');
});

test('a new session, /clear or a fork gets no block, and the git state is said as before', () => {
  for (const source of ['startup', 'clear', 'fork', '']) {
    const out = start(withTask, source);
    assert.ok(!out.includes('Sanad task in progress'), source + ': ' + out);
    assert.ok(out.includes('Session start — git state'), out);
  }
});

test('no block when the work tree has no task, or its pointer names a folder with no task.json', () => {
  const plain = repo('no-task');
  assert.ok(!start(plain, 'compact').includes('Sanad task in progress'));
  const gone = repo('no-task-json');
  setTaskDir(gone, tmp + '/notes-empty');
  assert.ok(!start(gone, 'compact').includes('Sanad task in progress'));
});

test("no block when Sanad is off for this session; a pointer to another work tree's task is refused, not followed", () => {
  const offFile = path.join(process.env.SANAD_STATE_DIR, 'sanad-off.json');
  fs.writeFileSync(offFile, JSON.stringify({ sessions: { 'r165-off': { state: 'off', at: new Date().toISOString() } }, projects: {} }));
  assert.ok(!start(withTask, 'compact', 'r165-off').includes('Sanad task in progress'));
  assert.ok(start(withTask, 'compact', 'r165-on').includes('Sanad task in progress'), 'another session is still on');
  fs.rmSync(offFile);
  const other = repo('other');
  // The pointer of `other` written by hand to name withTask's notes folder: taskDirOf refuses it (other-task).
  const top = fs.realpathSync.native(other).replace(/\\/g, '/').toLowerCase();
  const file = path.join(process.env.SANAD_STATE_DIR, 'sanad-task', crypto.createHash('sha1').update(top).digest('hex').slice(0, 16) + '.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, top, repo: other, notes }));
  assert.ok(!start(other, 'compact').includes('Sanad task in progress'));
});

// 2026-12-21 (Codex review of 1.6.5, C3): "A task record with tree A's `top` and tree B's `repo` prints a command targeting
// B with A's notes." The block now comes only when the task's own repository is this work tree, by its real git top.
const pointerOf = (dir) => {
  const top = fs.realpathSync.native(dir).replace(/\\/g, '/').toLowerCase();
  return path.join(process.env.SANAD_STATE_DIR, 'sanad-task', crypto.createHash('sha1').update(top).digest('hex').slice(0, 16) + '.json');
};
test("a task whose record names another tree's repository under this tree's top gets no block", () => {
  const a = repo('c3-a'), b = repo('c3-b');
  const n = tmp + '/notes-c3';
  writeTask(n, { repo: a, sides: [] });
  setTaskDir(a, n);
  assert.ok(start(a, 'compact').includes(`- repo: ${a}\n`), 'the task of tree A resumes in tree A');
  const rec = JSON.parse(fs.readFileSync(n + '/task.json', 'utf8'));
  fs.writeFileSync(n + '/task.json', JSON.stringify({ ...rec, repo: b }));
  const out = start(a, 'compact');
  assert.ok(!out.includes('Sanad task in progress'), out);
  assert.ok(!out.includes(`--repo ${b}`), out);
});

// The pointer folded letter case, so on a case-sensitive file system two trees whose names differ only in case shared one
// pointer; the block compares the real paths with their case and names no other tree's task.
// 2026-12-22 (second review of 1.6.5: such a shared pointer let one tree's start overwrite the other's): each tree now has
// its own pointer there (notes-dir.mjs pointerPath), so this test no longer says that they share one; the older shared
// pointer of the other tree is written by hand below, and is still not resumed.
const caseSensitive = (() => { const d = tmp + '/CaseProbe'; fs.mkdirSync(d); try { return !fs.existsSync(tmp + '/caseprobe'); } finally { fs.rmdirSync(d); } })();
// Registered only where two such trees can exist (Linux in CI), so a run elsewhere counts no skipped test.
if (caseSensitive) test('on a case-sensitive file system, a tree whose name differs only in case does not resume the other tree\'s task', () => {
  const upper = repo('CaseTree'), lower = repo('casetree');
  const n = tmp + '/notes-case';
  writeTask(n, { repo: upper, sides: [] });
  setTaskDir(upper, n);
  assert.ok(start(upper, 'compact').includes('Sanad task in progress'));
  assert.ok(!start(lower, 'compact').includes('Sanad task in progress'));
  fs.writeFileSync(pointerOf(lower), JSON.stringify({ version: 1, top: lower.toLowerCase(), repo: upper, notes: n }));
  assert.ok(!start(lower, 'compact').includes('Sanad task in progress'));
});

// C4: "A Tiny task resumes with 'not set yet'. A Small second PR can resume as Big using the first PR's record." The size is
// read by Sanad's own readers: the current PR's record (its PR, this branch, its commit in HEAD's history) on a split task.
const taskIn = (name) => {
  const t = repo(name), n = tmp + '/notes-' + name;
  writeTask(n, { repo: t, sides: [] });
  setTaskDir(t, n);
  return { t, n };
};
test('a tiny task resumes as tiny', () => {
  const { t, n } = taskIn('c4-tiny');
  fs.writeFileSync(n + '/size.txt', 'tiny\n');
  const out = start(t, 'compact');
  assert.ok(out.includes('- size: tiny\n'), out);
});

test('on a split task the size is the current PR\'s own record, never the first PR\'s', () => {
  const { t, n } = taskIn('c4');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: t, encoding: 'utf8', windowsHide: true }).trim();
  fs.writeFileSync(n + '/lines.md', 'T1. The list shows ten rows.\nT2. The export keeps the order.\n');
  fs.writeFileSync(n + '/split.json', JSON.stringify({ prs: 2, current: 2, lines: { T1: 1, T2: 2 }, starts: {} }));
  fs.writeFileSync(n + '/size.json', JSON.stringify({ saved: 'big', why: 'PR 1 touched the access rules', branch: 'fix', head }));
  fs.writeFileSync(n + '/size-pr2.json', JSON.stringify({ pr: 2, saved: 'small', why: 'one file, no risk signal', branch: 'fix', head }));
  assert.ok(start(t, 'compact').includes('- size: small\n'), start(t, 'compact'));
  // A record of another branch is not this PR's: no size is known.
  fs.writeFileSync(n + '/size-pr2.json', JSON.stringify({ pr: 2, saved: 'small', why: 'one file, no risk signal', branch: 'other', head }));
  assert.ok(start(t, 'compact').includes('- size: not set yet\n'));
});

// Whatever is broken on disk, the session starts (start() asserts exit 0) and the git state is still said.
test('a broken record never stops a session start: a bad size or split gives no size, a bad task or pointer no block', () => {
  const { t, n } = taskIn('broken');
  const block = (what) => { const out = start(t, 'compact'); assert.ok(out.includes('Session start — git state'), what + '\n' + out); return out; };
  fs.writeFileSync(n + '/size.txt', 'big\n');
  for (const bad of ['{ not json', JSON.stringify({ prs: 2, current: 9, lines: {} })]) {
    fs.writeFileSync(n + '/split.json', bad);
    assert.ok(block('split ' + bad).includes('- size: not set yet\n'), 'an unreadable split never shows the whole task\'s size: ' + bad);
  }
  fs.rmSync(n + '/split.json');
  fs.rmSync(n + '/size.txt');
  fs.mkdirSync(n + '/size.txt');
  fs.writeFileSync(n + '/size.json', '{"saved": 7}');
  assert.ok(block('size').includes('- size: not set yet\n'));
  const good = fs.readFileSync(n + '/task.json', 'utf8');
  for (const bad of ['{ not json', JSON.stringify({ ...JSON.parse(good), repo: tmp + '/gone' })]) {
    fs.writeFileSync(n + '/task.json', bad);
    assert.ok(!block('task ' + bad).includes('Sanad task in progress'), bad);
  }
  fs.writeFileSync(n + '/task.json', good);
  fs.writeFileSync(pointerPath(t), '{ not json');   // 2026-12-22: the pointer that is read, whose name keeps the case off Windows
  assert.ok(!block('pointer').includes('Sanad task in progress'));
});
