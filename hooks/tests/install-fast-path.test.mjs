// 2026-12-05 (owner): "The fast path for a change to Sanad itself: 1. A change that touches no pass-or-stop file: once the
// tests of the changed files pass, it is installed at once ... The full test groups and one review by the other engine then
// run in the background, on the other PC when one is set. 2. If a background test fails ... the install is undone by itself
// and I get one line that says why. 3. A change that touches a pass-or-stop file ... keeps one review by the other engine
// before the install. 4. A new install waits for the background check of the last one. 5. With one PC only it works the same,
// and the background run uses at most half the cores."
// Every printed line, exit code, file name and state key below is the one of the spec (_handoff/sanad-fast-path/SPEC.md).
// The installer is isolated (its root line is rewritten to a fixture folder; the real ~/.claude is never touched). The suites
// of a fixture are tiny test files: a held suite waits for a "go" file (60 s at most), a failing one throws. Order is shown by
// files (markers), never by clock differences. Every install of the fast path starts a background check that outlives it, so
// each fixture ends its checks (`wait <name>`, after every "go" file is given) before its folder is removed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const top = path.resolve(here, '../..');
const installer = path.join(top, 'scripts/workflow-install.sh');
const listsFile = path.join(top, 'scripts/install-lists.mjs');
const slash = (v) => v.replaceAll('\\', '/');
const lists = await import(pathToFileURL(listsFile).href);
const cores = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
// 2026-12-09 (one PC is the default): a suite alone gets the slots of ALL this PC's cores (install-lists.mjs
// concurrency-alone); a check held to half of them sees only those in availableParallelism.
const allCores = os.cpus().length || cores;
const HOST = 'fake-pc.invalid';
const LIMIT = 170000;   // no test waits for ever

function gitBash() {
  if (process.platform !== 'win32') return { exe: 'bash', tools: '' };
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const tools = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
    if (fs.existsSync(path.join(tools, 'bash.exe'))) return { exe: path.join(tools, 'bash.exe'), tools };
  } catch { /* no git on PATH: plain bash */ }
  return { exe: 'bash', tools: '' };
}
const BASH = gitBash();
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lines = (s) => String(s).split(/\r?\n/);
const text = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
async function until(cond, what, limit = 60000) {
  const end = Date.now() + limit;
  while (Date.now() < end) { if (cond()) return; await nap(50); }
  assert.fail('timed out waiting for ' + what);
}

// ---- the lines of the spec ----
const BG = (name, how) => `BACKGROUND CHECK: started for ${name} — both whole suites, ${how}. Its answer: bash ~/.claude/scripts/workflow-install.sh wait ${name}`;
const THIS_PC = 'on this PC, one after the other';
const REVIEW_OPEN = (n) => `REVIEW: the other engine reads this release now, in the background. Record its answer: bash ~/.claude/scripts/workflow-install.sh review ${n} keep|undo <report file> ["why"]`;
const STILL_OPEN = (n) => `REVIEW: still open for ${n} — bash ~/.claude/scripts/workflow-install.sh review ${n} keep|undo <report file> ["why"]`;
const FAST_FIRST = 'FAST PATH: the test files this change added or edited, and time-limit-list.test.mjs, run now; every other test runs in the background check after the install';
const keptRe = (name, h = 1, g = 2) => new RegExp(`^KEPT ${esc(name)}: both whole suites passed in the background \\(hooks: ℹ pass ${h} ℹ fail 0\\s*· gate: ℹ pass ${g} ℹ fail 0\\s*\\)$`, 'm');
const failWhy = (suite) => `a test of the ${suite === 'hooks' ? 'hook' : 'gate'} suite failed in the background check: ${suite} suite held`;

// A suite held open: it says it started, waits for its "go" file, says it ended, and throws when its "fail" file is there.
// `watch` (hooks only): after the go it looks for 3 s whether the gate suite has started, and writes what it saw.
const holdTest = (dir, suite, watch) => [
  "const fs = require('node:fs');",
  `const D = ${JSON.stringify(dir)};`,
  "const stamp = (s) => fs.appendFileSync(D + '/order.txt', s + '\\n');",
  'const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
  `require('node:test')(${JSON.stringify(suite + ' suite held')}, () => {`,
  `  stamp('${suite}-start'); fs.writeFileSync(D + '/${suite}.started', '1');`,
  '  const end = Date.now() + 60000;',
  `  while (!fs.existsSync(D + '/go-${suite}')) { if (Date.now() > end) throw new Error('no go'); nap(50); }`,
  ...(watch ? ["  const seen = Date.now() + 3000; while (!fs.existsSync(D + '/gate.started') && Date.now() < seen) nap(50);",
    "  fs.writeFileSync(D + '/gate-seen.txt', fs.existsSync(D + '/gate.started') ? 'yes' : 'no');"] : []),
  `  stamp('${suite}-end');`,
  `  if (fs.existsSync(D + '/fail-${suite}')) throw new Error('${suite} suite boom');`,
  '});', ''].join('\n');
// The test of the changed file a.md: it records the page of the copy it runs on and the live page at that moment.
const namesTest = (dir, liveDoc, fail) => [
  "const fs = require('node:fs');",
  '// this test names a.md',
  "require('node:test')('names a.md', () => {",
  "  const copy = fs.readFileSync(__dirname + '/../reference/a.md', 'utf8').trim();",
  `  const live = fs.readFileSync(${JSON.stringify(liveDoc)}, 'utf8').trim();`,
  `  fs.appendFileSync(${JSON.stringify(dir + '/changed-ran.txt')}, 'copy=' + copy + ' live=' + live + '\\n');`,
  ...(fail ? ["  throw new Error('the changed test fails');"] : []),
  '});', ''].join('\n');

// ---- the other PC of the old fixture (install-suites-other-pc.test.mjs), played by a folder ----
const FAKE_SSH = String.raw`#!/usr/bin/env bash
d="$(dirname "$0")"
for last in "$@"; do :; done
printf '%s\n' "$last" >> "$d/ssh-calls"
[ -f "$d/down" ] && exit 255
map() { printf '%s' "$1" | tr '\\' '/' | sed "s|^C:/FakeTemp|$d/remote|"; }
quoted() { printf '%s' "$last" | sed 's/^[^"]*"\([^"]*\)".*$/\1/'; }
case "$last" in
  'echo ok') echo ok ;;
  'echo %OS%') cat "$d/os" ;;
  'echo %TEMP%') echo 'C:\FakeTemp' ;;
  'git --exec-path') cat "$d/git-exec-path" ;;
  *' --version') cat "$d/node-version" ;;
  *'bash.exe" echo there') echo there ;;
  'if not exist "'*) mkdir -p "$(map "$(quoted)")" ;;
  'mkdir "'*) mkdir -p "$(map "$(quoted)")" ;;
  'if exist "'*'(echo there) else (echo gone)') if [ -e "$(map "$(quoted)")" ]; then echo there; else echo gone; fi ;;
  'if exist "'*'echo there') [ -e "$(map "$(quoted)")" ] && echo there ;;
  'cd /d "'*) (cd "$(map "$(quoted)")" && tar -xzf stage.tgz && rm stage.tgz && echo unpacked) ;;
  *'run-suites.sh" '*)
    script="$(printf '%s' "$last" | sed 's/^.*" -l "\([^"]*\)".*$/\1/')"
    words="$(printf '%s' "$last" | sed 's/^.*run-suites\.sh" //')"
    bash "$(map "$script")" $words ;;
  'if exist "'*'rmdir /s /q'*) rm -rf "$(map "$(quoted)")" ;;
  *) echo "fake ssh: unknown command: $last" >&2; exit 1 ;;
esac
exit 0
`;
const FAKE_SCP = String.raw`#!/usr/bin/env bash
d="$(dirname "$0")"
[ -f "$d/down" ] && exit 255
map() { case "$1" in *:C:/FakeTemp*) printf '%s' "$1" | sed "s|^[^:]*:C:/FakeTemp|$d/remote|" ;; *) printf '%s' "$1" ;; esac; }
dest=""; sources=""
while [ $# -gt 0 ]; do
  case "$1" in -q) shift ;; -o) shift; shift ;; *) [ -z "$dest" ] || sources="$sources
$dest"; dest="$1"; shift ;; esac
done
printf '%s\n' "$sources" | while IFS= read -r s; do [ -n "$s" ] || continue; cp "$(map "$s")" "$(map "$dest")" || exit 1; done
`;
// `node --test` is answered with a canned log and one line of <bin>/runs.txt (where: there = the copy on the other PC,
// stage = a copy here, live = the installed files); any other call is the real node.
const FAKE_NODE = String.raw`#!/usr/bin/env bash
if [ "$1" != "--test" ]; then exec "$SANAD_TEST_REAL_NODE" "$@"; fi
d="$SANAD_FAKE_DIR"
suite=gate; case "$PWD" in */hooks/tests) suite=hooks ;; esac
where=live; case "$PWD" in */remote/*) where=there ;; */stage/*) where=stage ;; esac
echo "$where $suite |$*" >> "$d/runs.txt"
# the list of skipped tests: a second reporter with a file to write gets "none was skipped"
for a in "$@"; do
  case "$a" in
    --test-reporter-destination=stdout) ;;
    --test-reporter-destination=*) { printf 'END\t0\n' > "$(printf '%s' "$a" | sed 's/^--test-reporter-destination=//')"; } ;;
  esac
done
cat "$d/clean.txt"
`;
// A wrapper for the one-PC case: it records where and with which arguments each `node --test` runs, then runs the real one.
const RECORD_NODE = String.raw`#!/usr/bin/env bash
if [ "$1" = "--test" ]; then printf '%s|%s\n' "$PWD" "$*" >> "$SANAD_FAKE_DIR/node-runs.txt"; fi
exec "$SANAD_TEST_REAL_NODE" "$@"
`;
const CLEAN = '✔ fixture (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ skipped 0\n';

function spawnBash(env, args) {
  const child = spawn(BASH.exe, args, { env, windowsHide: true, timeout: 150000 });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
  // 'close' waits for every holder of the pipes; a check that leaked a stream of the install would hold it for the whole
  // check. The exit is the install's own end, so the answer comes 3 s after it at the latest.
  const done = new Promise((resolve) => {
    let timer;
    const fin = (status) => { clearTimeout(timer); resolve({ status, stdout, stderr, all: stdout + stderr }); };
    child.on('close', fin);
    child.on('exit', (status) => { timer = setTimeout(() => fin(status), 3000); });
  });
  return { done, out: () => stdout + stderr };
}

// A small live tree, a base and a candidate that changes the page a.md, the installer pointed at the live tree.
//   full: also a replaced... no: one page replaced (a.md), one removed (retired.md) and one added in two new folders (note.md)
//   other: another PC is set (the fake one); failChanged: the test of a.md throws; watch / record: see the tests that use them
function fixture(t, o = {}) {
  const { other = false, failChanged = false, watch = false, record = false, full = false, edited = false } = o;
  const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-fast-path-'))));
  const base = root + '/base', cand = root + '/candidate', live = root + '/live', bin = root + '/bin', dir = root + '/marks';
  const names = [];
  const put = (folder, rel, content) => { const target = path.join(folder, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };
  for (const d of [bin + '/remote', dir, root + '/home']) fs.mkdirSync(d, { recursive: true });
  const liveDoc = live + '/claude/skills/gate/reference/a.md';
  for (const folder of [base, cand, live]) {
    if (other) {
      put(folder, 'claude/hooks/tests/fixture.test.cjs', 'require("node:test")("fixture", () => {});\n');
      put(folder, 'claude/hooks/tests/skills.test.js', 'require("node:test")("reads the installed files", () => {});\n');
    } else {
      put(folder, 'claude/hooks/tests/hold.test.cjs', holdTest(dir, 'hooks', watch));
      put(folder, 'claude/skills/gate/tests/hold.test.cjs', holdTest(dir, 'gate', false));
    }
    put(folder, 'claude/skills/gate/tests/names-a.test.cjs', namesTest(dir, liveDoc, failChanged));
    put(folder, 'claude/skills/gate/reference/a.md', 'old text\n');
    for (const rel of ['scripts/install-lists.mjs', 'scripts/remote/remote-suites.sh', 'scripts/remote/skipped-files.mjs', 'skills/gate/scripts/test-machine-lock.mjs', 'skills/gate/scripts/is-main.mjs']) {
      if (fs.existsSync(path.join(top, rel))) put(folder, 'claude/' + rel, fs.readFileSync(path.join(top, rel), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  put(cand, 'claude/skills/gate/reference/a.md', 'new text\n');
  // edited: the change edits the test of a.md too, so it runs before the write (2026-12-08: only an added or edited test file does)
  if (edited) put(cand, 'claude/skills/gate/tests/names-a.test.cjs', namesTest(dir, liveDoc, failChanged) + '// edited with a.md\n');
  if (full) {
    for (const folder of [base, live]) put(folder, 'claude/skills/gate/reference/retired.md', 'retired page\r\n');
    put(cand, 'claude/skills/fresh/reference/note.md', 'a new note\n');
  }
  const source = fs.readFileSync(installer, 'utf8').replaceAll('\r\n', '\n');
  const rootLine = 'C="$HOME/.claude"; A="$HOME/.agents/skills"; X="$HOME/.codex"';
  assert.equal(source.split(rootLine).length, 2);
  fs.writeFileSync(root + '/install.sh', source.replace(rootLine, `C='${live}/claude'; A='${live}/agents/skills'; X='${live}/codex'`));
  fs.writeFileSync(root + '/gitconfig', other ? `[sanad]\n\tremoteHost = ${HOST}\n` : '');
  if (other) {
    for (const [name, body] of [['ssh', FAKE_SSH], ['scp', FAKE_SCP], ['node', FAKE_NODE]]) fs.writeFileSync(`${bin}/${name}`, body, { mode: 0o755 });
    for (const [name, body] of [['os', 'Windows_NT\n'], ['git-exec-path', 'C:/Program Files/Git/mingw64/libexec/git-core\n'], ['node-version', process.version + '\n'], ['clean.txt', CLEAN]]) fs.writeFileSync(`${bin}/${name}`, body);
  }
  if (record) fs.writeFileSync(`${bin}/node`, RECORD_NODE, { mode: 0o755 });
  const env = { ...process.env, SANAD_E2E_RUN: 'none', SANAD_REPLAY: 'none', GIT_CONFIG_GLOBAL: root + '/gitconfig', GIT_CONFIG_NOSYSTEM: '1',
    SANAD_STATE_DIR: root + '/state', WORKFLOW_TYPESCRIPT_RUNNER: 'fixture', HOME: root + '/home', USERPROFILE: root + '/home',
    SANAD_FAKE_DIR: bin, SANAD_FAKE_LIVE_DOC: liveDoc, SANAD_TEST_REAL_NODE: slash(process.execPath) };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' || ['NODE_TEST_CONTEXT', 'SANAD_INSTALL', 'SANAD_REVIEW', 'WORKFLOW_INSTALL_COPY'].includes(key) || key.startsWith('SANAD_SUITES')) delete env[key];
  }
  env.PATH = [bin, BASH.tools, process.env.PATH ?? process.env.Path].filter(Boolean).join(path.delimiter);
  const go = (...suites) => { for (const s of suites) fs.writeFileSync(`${dir}/go-${s}`, 'go'); };
  const checks = [];
  // Ends every check the test left behind: all "go" files are given, then each release is waited for (a closed one only answers).
  t.after(async () => {
    go('hooks', 'gate');
    for (const n of names) await spawnBash(env, [root + '/install.sh', 'wait', n]).done;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  });
  const clone = (from, aText) => {
    const to = fs.mkdtempSync(path.join(root, 'clone-'));
    fs.cpSync(from, to, { recursive: true });
    if (aText !== undefined) fs.writeFileSync(to + '/claude/skills/gate/reference/a.md', aText);
    return slash(to);
  };
  // Every live file (bytes) and folder, without the backups folder: equal before and after = put back byte for byte.
  const snapshot = () => {
    const seen = {};
    const walk = (rel) => {
      for (const entry of fs.readdirSync(path.join(live, rel), { withFileTypes: true })) {
        const item = rel ? rel + '/' + entry.name : entry.name;
        if (item === 'claude/backups') continue;
        if (entry.isDirectory()) { seen[item + '/'] = 'folder'; walk(item); } else seen[item] = fs.readFileSync(path.join(live, item)).toString('hex');
      }
    };
    walk('');
    return seen;
  };
  const backups = live + '/claude/backups';
  const start = (args, extra = {}) => spawnBash({ ...env, ...extra }, [root + '/install.sh', ...args]);
  return {
    root, base, cand, live, bin, dir, put, go, snapshot, clone, backups, checks,
    start, cmd: (args, extra) => start(args, extra).done,
    run: (name, extra, trees) => { names.push(name); return start([trees?.cand ?? cand, trees?.base ?? base, name], extra).done; },
    begin: (name, extra, trees) => { names.push(name); return start([trees?.cand ?? cand, trees?.base ?? base, name], extra); },
    B: (name) => `${backups}/${name}`,
    check: (name) => lines(text(`${backups}/${name}/check.txt`)).filter(Boolean),
    log: (name) => text(`${backups}/${name}/check.log`),
    pending: () => text(backups + '/.pending').trim(),
    releases: () => text(backups + '/RELEASES.md'),
    releaseLine: (name) => lines(text(backups + '/RELEASES.md')).find((l) => l.includes(` · ${name} · `)),
    doc: () => text(liveDoc),
    mark: (n) => text(`${dir}/${n}`), marked: (n) => fs.existsSync(`${dir}/${n}`),
    report: (name = 'report.md', body = 'The other engine read the release and found no wrong pass.\n') => { fs.writeFileSync(`${root}/${name}`, body); return `${root}/${name}`; },
    runs: () => text(bin + '/runs.txt').split('\n').filter(Boolean),
    nodeRuns: () => text(bin + '/node-runs.txt').split('\n').filter(Boolean).map((l) => { const i = l.indexOf('|'); return { pwd: l.slice(0, i), args: l.slice(i + 1) }; }),
    copiesThere: () => fs.readdirSync(bin + '/remote'),
    // Kills the process that holds the check lock, and waits until it is gone.
    killCheck: async () => {
      const pidFile = backups + '/.check.lock/pid';
      await until(() => fs.existsSync(pidFile) && text(pidFile).trim(), 'the check lock to name its process');
      const script = 'p="$(cat "$1" | tr -d "\\r\\n ")"; kill -9 "$p" 2>/dev/null || taskkill //F //PID "$p" >/dev/null 2>&1; for i in $(seq 1 60); do kill -0 "$p" 2>/dev/null || exit 0; sleep 0.1; done; exit 1';
      const r = spawnSync(BASH.exe, ['-c', script, 'kill', pidFile], { env, windowsHide: true, encoding: 'utf8' });
      assert.equal(r.status, 0, 'the check process was not ended: ' + r.stdout + r.stderr);
    },
  };
}
const inOrder = (out, wanted) => {
  let at = -1;
  for (const line of wanted) {
    const i = lines(out).findIndex((l, n) => n > at && (line instanceof RegExp ? line.test(l) : l === line));
    assert.ok(i > at, `the line is missing or out of order: ${line}\n${out}`);
    at = i;
  }
};
const hasLine = (out, line) => assert.ok(lines(out).includes(line), `missing line: ${line}\n${out}`);

describe('the fast path of an install', { concurrency: 3 }, () => {
  // ---- 1 ----
  it('1. (owner 1, S4-S6) a release with no pass-or-stop file: the tests of the changed files run on the copy before any live write, the install ends with its suites still held, then wait and review close it', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { edited: true });
    const report = f.report();
    const r = await f.run('first');
    assert.equal(r.status, 0, r.all);
    const B = f.B('first');
    // S4: the test of a.md read the copy (new text) while the live page still held the old one.
    assert.equal(f.mark('changed-ran.txt').split('\n')[0], 'copy=new text live=old text');
    inOrder(r.stdout, [FAST_FIRST, 'TESTS: no hooks test file runs before the install', 'TESTS: gate: names-a.test.cjs', /^gate changed: ℹ pass 1 ℹ fail 0\s*$/,
      `INSTALLED 2 changed, 0 removed. Backup: ${B}`, BG('first', THIS_PC), REVIEW_OPEN('first')]);
    // the whole suites are still held open: no release line yet, the check is not closed
    await until(() => f.marked('hooks.started'), 'the background hook suite to start');
    assert.equal(f.releases(), '');
    assert.equal(f.pending(), 'first');
    const state = f.check('first');
    assert.equal(state.filter((l) => l.startsWith('suites ')).at(-1), 'suites open');
    assert.equal(state.filter((l) => l.startsWith('review ')).at(-1), 'review open');
    f.go('hooks', 'gate');
    const w = await f.cmd(['wait', 'first']);
    assert.equal(w.status, 0, w.all);
    assert.match(w.stdout, keptRe('first'));
    hasLine(w.stdout, STILL_OPEN('first'));
    assert.equal(f.releases(), '', 'the review is still open: no line yet');
    const k = await f.cmd(['review', 'first', 'keep', report]);
    assert.equal(k.status, 0, k.all);
    assert.match(k.stdout, keptRe('first'));
    const line = f.releaseLine('first');
    assert.ok(line, f.releases());
    assert.match(line, /· checked in the background/);
    assert.match(line, /· review: after the install \(report\.md\)/);
    assert.equal(f.pending(), '', 'the release is closed');
  });

  // ---- 2 ----
  it('2. (S4) only the test files that belong to the change run before the write; a failing one stops with the lines of S4, exit 2, nothing changed', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { failChanged: true, edited: true });
    const before = f.snapshot();
    const r = await f.run('stopped');
    assert.equal(r.status, 2, r.all);
    // the second test file of each suite names no changed file: it never started
    assert.equal(f.marked('hooks.started') || f.marked('gate.started'), false, 'a test file that names no changed file ran before the write');
    assert.ok(f.marked('changed-ran.txt'), 'the test of the changed file ran');
    inOrder(r.stdout, [FAST_FIRST, 'TESTS: gate: names-a.test.cjs', /^  suite failed \(tests-gate-changed\): exit 1, summary: ℹ pass 0 ℹ fail 1\s*$/,
      '  failed (tests-gate-changed): names a.md', /^Full test output: .*tests-hooks-changed\.log.*tests-gate-changed\.log/,
      'TESTS FAILED before the install (the tests of the changed files); nothing was changed.']);
    assert.deepEqual(f.snapshot(), before, 'the live tree is byte for byte as before');
    assert.equal(fs.existsSync(f.B('stopped')), false, 'no backup folder');
    assert.equal(f.pending(), '');
    assert.equal(f.releases(), '');
  });

  // ---- 2b ----
  // 2026-12-09 (owner): "The CI of merged PR #100 failed on main ... find what differs on the GitHub runner and add a check
  // that would have caught it before the push." The runner's temp folder is a short name (C:\Users\RUNNER~1) that git
  // writes another way; the changed tests now run with their temp folder reached through a link, which git also writes
  // another way.
  it('2b. the changed tests run with their temp folder reached through a link, as on the GitHub runner, and the line says so', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const seen = f.dir + '/temp-seen.txt';
    f.put(f.cand, 'claude/skills/gate/tests/temp-link.test.cjs', [
      "const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');",
      "require('node:test')('records its temp folder', () => {",
      "  const t = os.tmpdir();",
      `  fs.appendFileSync(${JSON.stringify(seen)}, path.resolve(t) + '|' + fs.realpathSync.native(t) + '\\n');`,
      '});', ''].join('\n'));
    const r = await f.run('temp-link');
    assert.equal(r.status, 0, r.all);
    inOrder(r.stdout, [FAST_FIRST, 'TESTS: gate: temp-link.test.cjs',
      'TESTS: their temp folder is reached through a link, as the GitHub runner\'s short name RUNNER~1: a test that takes a written path for the one git gives fails here',
      /^gate changed: ℹ pass 1 ℹ fail 0\s*$/]);
    const [written, real] = f.mark('temp-seen.txt').split('\n')[0].split('|');
    assert.match(slash(written), /\/temp-link$/, 'the test saw the link as its temp folder');
    assert.match(slash(real), /\/temp-real$/, 'the link leads to another written path');
  });

  // ---- 3 ----
  for (const suite of ['hooks', 'gate']) {
    it(`3. (owner 2) a whole-suite test that is not a changed test fails in the background (${suite}): the install ends 0, wait says UNDONE, exit 2, the live tree is as before`, { timeout: LIMIT }, async (t) => {
      const f = fixture(t, { full: true });
      const before = f.snapshot();
      const r = await f.run('undo-me');
      assert.equal(r.status, 0, r.all);
      assert.equal(f.doc(), 'new text\n', 'installed');
      fs.writeFileSync(f.dir + `/fail-${suite}`, 'fail');
      f.go('hooks', 'gate');
      const w = await f.cmd(['wait', 'undo-me']);
      assert.equal(w.status, 2, w.all);
      hasLine(w.stdout, `UNDONE undo-me: ${failWhy(suite)} — the previous files are live again`);
      assert.deepEqual(f.snapshot(), before, 'replaced file back, added file and its new folders gone, removed file back');
      assert.equal(f.releases(), '');
      assert.equal(f.pending(), '');
      const state = f.check('undo-me');
      assert.ok(state.includes(`suites failed ${failWhy(suite)}`), state.join('\n'));
      assert.ok(state.includes(`result undone ${failWhy(suite)}`), state.join('\n'));
    });
  }

  // ---- 4 ----
  it('4. (the undo\'s guard) a live file of the release edited after the install is kept and named: UNDO NOT COMPLETE, exit 4; every other file is back', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { full: true });
    const before = f.snapshot();
    const r = await f.run('guarded');
    assert.equal(r.status, 0, r.all);
    const docPath = 'claude/skills/gate/reference/a.md';
    fs.appendFileSync(f.live + '/' + docPath, 'edited by hand\n');
    fs.writeFileSync(f.dir + '/fail-hooks', 'fail');
    f.go('hooks', 'gate');
    const w = await f.cmd(['wait', 'guarded']);
    assert.equal(w.status, 4, w.all);
    const line = lines(w.stdout).find((l) => l.startsWith('UNDO NOT COMPLETE '));
    assert.ok(line, w.all);
    assert.match(line, new RegExp(`^UNDO NOT COMPLETE guarded: ${esc(failWhy('hooks'))}; 1 file\\(s\\) changed after the install and were kept: .*${esc(docPath)}\\. Settle them by hand from ${esc(f.B('guarded'))}/manifest\\.txt$`));
    assert.equal(f.doc(), 'new text\nedited by hand\n', 'the edited file keeps the edit');
    const after = f.snapshot(), was = { ...before };
    delete after[docPath]; delete was[docPath];
    assert.deepEqual(after, was, 'every other file of the release is back');
    assert.equal(f.releases(), '');
    assert.equal(f.pending(), '');
    assert.ok(f.check('guarded').some((l) => l.startsWith('result undo-not-complete ')), f.check('guarded').join('\n'));
  });

  // ---- 5 ----
  const reviewCases = [['5a. a file under claude/hooks/', 'claude/hooks/x.js', 'module.exports = 1;\n'],
    ['5b. claude/skills/gate/scripts/pre-review.mjs', 'claude/skills/gate/scripts/pre-review.mjs', 'export {};\n'],
    ['5c. a file under claude/scripts/', 'claude/scripts/helper.mjs', 'export {};\n']];
  for (const [title, file, body] of reviewCases) {
    it(`${title}: REVIEW FIRST (exit 5, nothing changed); with SANAD_REVIEW it installs on the fast path and no review command is needed`, { timeout: LIMIT }, async (t) => {
      const f = fixture(t);
      f.put(f.cand, file, body);
      f.go('hooks', 'gate');
      const before = f.snapshot();
      const r = await f.run('needs-review');
      assert.equal(r.status, 5, r.all);
      hasLine(r.stdout, `REVIEW FIRST: ${file} is a pass-or-stop file (1 such file(s) in this release). The other engine reads the release before the install; then run the same command with SANAD_REVIEW=<its report file>. Nothing was changed.`);
      assert.deepEqual(f.snapshot(), before);
      assert.equal(fs.existsSync(f.B('needs-review')), false, 'no backup folder');
      const report = f.report('report.md');
      const ok = await f.run('needs-review', { SANAD_REVIEW: report });
      assert.equal(ok.status, 0, ok.all);
      hasLine(ok.stdout, `REVIEW: read before the install by the other engine (${report})`);
      const w = await f.cmd(['wait', 'needs-review']);
      assert.equal(w.status, 0, w.all);
      assert.match(w.stdout, /^KEPT needs-review: /m);
      assert.equal(w.stdout.includes('REVIEW: still open'), false);
      assert.match(f.releaseLine('needs-review') ?? '', /review: before the install \(report\.md\)/);
      assert.equal(f.pending(), '');
    });
  }
  it('5d. SANAD_REVIEW naming a missing file, and an empty file: ABORTED, exit 1, nothing changed', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const before = f.snapshot();
    const missing = `${f.root}/no-such-report.md`;
    const empty = f.report('empty.md', '');
    for (const value of [missing, empty]) {
      const r = await f.run('no-report', { SANAD_REVIEW: value });
      assert.equal(r.status, 1, r.all);
      hasLine(r.stdout, `ABORTED: SANAD_REVIEW names no readable report file (${value}); nothing was changed.`);
      assert.deepEqual(f.snapshot(), before);
      assert.equal(fs.existsSync(f.B('no-report')), false);
    }
  });

  // ---- 6 ----
  it('6. reviewFirst: each prefix is first, a PRINTS_ONLY script, a skill page, a gate test, an agent file and a Codex role are after, a file on no list is first, no file is first', () => {
    assert.deepEqual(lists.REVIEW_FIRST_PREFIXES, ['claude/hooks/', 'claude/scripts/', 'claude/skills/gate/scripts/']);
    assert.deepEqual([...lists.PRINTS_ONLY].sort(), ['breaks.mjs', 'guard-score.mjs', 'lines.mjs', 'review-score.mjs', 'reviewer-test.mjs']);
    const stop = (file, n = 1) => ({ first: true, why: `${file} is a pass-or-stop file (${n} such file(s) in this release)` });
    for (const file of ['claude/hooks/x.js', 'claude/hooks/lib/y.cjs', 'claude/scripts/z.sh', 'claude/skills/gate/scripts/pre-review.mjs']) assert.deepEqual(lists.reviewFirst([file]), stop(file), file);
    const after = { first: false, why: 'no changed file is a pass-or-stop file' };
    for (const name of lists.PRINTS_ONLY) assert.deepEqual(lists.reviewFirst(['claude/skills/gate/scripts/' + name]), after, name);
    for (const file of ['claude/skills/sanad/SKILL.md', 'claude/skills/gate/reference/a.md', 'claude/skills/gate/tests/x.test.mjs', 'claude/agents/a.md', 'codex/agents/r.toml']) assert.deepEqual(lists.reviewFirst([file]), after, file);
    assert.deepEqual(lists.reviewFirst(['claude/settings.json']), { first: true, why: 'claude/settings.json is on no list (1 such file(s)), so the review comes first' });
    assert.equal(lists.reviewFirst([]).first, true, 'no file named: first');
    assert.deepEqual(lists.reviewFirst(['claude/hooks/a.js', 'claude/hooks/b.js']), stop('claude/hooks/a.js', 2));
    assert.deepEqual(lists.reviewFirst(['claude/skills/gate/reference/a.md', 'claude/hooks/a.js']), stop('claude/hooks/a.js', 1));
    assert.deepEqual(lists.reviewFirst(['claude/skills/gate/scripts/lines.mjs', 'claude/skills/gate/scripts/red-proof.mjs']), stop('claude/skills/gate/scripts/red-proof.mjs', 1), 'a PRINTS_ONLY script is not counted');
  });
  it('6b. the PRINTS_ONLY list: every name is a real file in skills/gate/scripts/, and no other gate script loads one of them', () => {
    const gate = path.join(top, 'skills/gate/scripts');
    for (const name of lists.PRINTS_ONLY) assert.ok(fs.statSync(path.join(gate, name)).isFile(), name + ' is not a file of skills/gate/scripts/');
    const printed = new Set([...lists.PRINTS_ONLY].map((n) => path.resolve(gate, n)));
    let seen = 0;
    for (const entry of fs.readdirSync(gate, { recursive: true })) {
      const file = path.join(gate, String(entry));
      if (!fs.statSync(file).isFile() || !/\.(?:mjs|cjs|js)$/.test(file) || printed.has(path.resolve(file))) continue;
      seen++;
      const body = fs.readFileSync(file, 'utf8');
      const specs = [...body.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\(\s*|createRequire\([^)]*\)\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specs) assert.equal(printed.has(path.resolve(path.dirname(file), spec)), false, `${entry} loads ${spec}, which is on PRINTS_ONLY`);
    }
    assert.ok(seen > 10, 'the gate scripts were read');
  });

  // ---- 7 ----
  it('7. changedTests: only a changed or added test file and time-limit-list.test.mjs, sorted, once per suite; a missing test file left out, a name with a space fails', () => {
    const t = (name) => ({ name });
    // a changed test file is itself in the answer (and a test that only names it is not); one not in the tree is left out
    assert.deepEqual(lists.changedTests(['claude/hooks/tests/x.test.cjs', 'claude/hooks/tests/gone.test.cjs'], { hooks: [t('x.test.cjs'), t('y.test.cjs')], gate: [] }), { hooks: ['x.test.cjs'], gate: [] });
    // 2026-12-08: a test that names a changed or removed file is no longer run before the write
    const suites = { hooks: [t('z.test.cjs'), t('c.test.cjs'), t('time-limit-list.test.mjs')], gate: [t('g.test.cjs')] };
    assert.deepEqual(lists.changedTests(['claude/hooks/lib/a.cjs', 'claude/hooks/lib/b.cjs', 'claude/skills/gate/reference/gone.md'], suites), { hooks: ['time-limit-list.test.mjs'], gate: [] });
    assert.deepEqual(lists.changedTests(['claude/hooks/tests/z.test.cjs', 'claude/skills/gate/tests/g.test.cjs'], suites), { hooks: ['time-limit-list.test.mjs', 'z.test.cjs'], gate: ['g.test.cjs'] });
    assert.deepEqual(lists.changedTests([], { hooks: [t('z.test.cjs')], gate: [] }), { hooks: [], gate: [] });
    // a test file name the command line cannot carry makes the answer fail
    const failed = (fn) => { try { const r = fn(); return r === null || r === undefined || r === false; } catch { return true; } };
    assert.equal(failed(() => lists.changedTests(['claude/hooks/lib/a.cjs'], { hooks: [t('my test.test.cjs')], gate: [] })), true);
  });
  it('7b. the CLI: changed-tests (the changed test files and the time-limit list; the END line and its count) and review-first', { timeout: LIMIT }, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-fast-lists-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    const put = (rel, body) => { const target = path.join(root, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, body); };
    const tree = root + '/tree';
    for (const f of ['claude/skills/alpha/SKILL.md', 'claude/skills/beta/SKILL.md', 'claude/skills/gate/reference/a.md', 'claude/hooks/lib/code-paths.cjs']) put('tree/' + f, 'page\n');
    put('tree/claude/hooks/tests/h-code.test.cjs', "require('../lib/code-paths.cjs');\n");
    put('tree/claude/hooks/tests/h-removed.test.cjs', '// reads old.md\n');
    put('tree/claude/hooks/tests/h-skill-plain.test.cjs', '// SKILL.md\n');
    put('tree/claude/hooks/tests/h-skill-alpha.test.cjs', '// SKILL.md of alpha\n');
    put('tree/claude/hooks/tests/h-unrelated.test.cjs', '// nothing\n');
    put('tree/claude/hooks/tests/sub/h-nested.test.cjs', '// a.md\n');
    put('tree/claude/skills/gate/tests/g-b.test.cjs', '// code-paths.cjs and a.md\n');
    put('tree/claude/hooks/tests/time-limit-list.test.mjs', '// the list\n');
    const cli = (...args) => spawnSync(process.execPath, [listsFile, ...args], { encoding: 'utf8', windowsHide: true });
    put('changed.txt', ['claude/hooks/lib/code-paths.cjs', 'claude/skills/alpha/SKILL.md', 'claude/skills/gate/reference/a.md', 'claude/skills/gate/reference/old.md',
      'claude/hooks/tests/h-unrelated.test.cjs', 'claude/hooks/tests/gone.test.cjs', 'claude/hooks/tests/sub/h-nested.test.cjs'].join('\n') + '\n');
    const r = cli('changed-tests', root + '/changed.txt', tree);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, ['hooks\th-unrelated.test.cjs', 'hooks\tsub/h-nested.test.cjs', 'hooks\ttime-limit-list.test.mjs', 'END\t3', ''].join('\n'));
    put('none.txt', 'claude/skills/gate/reference/unknown.md\n');
    assert.equal(cli('changed-tests', root + '/none.txt', tree).stdout, 'hooks\ttime-limit-list.test.mjs\nEND\t1\n');
    put('spaced/claude/hooks/tests/bad name.test.cjs', '// a.md\n');
    put('spaced/claude/skills/gate/tests/ok.test.cjs', '// a.md\n');
    const bad = cli('changed-tests', root + '/changed.txt', root + '/spaced');
    assert.equal(bad.status, 2, bad.stdout + bad.stderr);
    put('first.txt', 'claude/hooks/x.js\n');
    put('after.txt', 'claude/skills/gate/reference/a.md\n');
    const first = cli('review-first', root + '/first.txt');
    assert.equal(first.stdout, 'REVIEW=first\tclaude/hooks/x.js is a pass-or-stop file (1 such file(s) in this release)\n');
    assert.equal(first.status, 0, first.stderr);
    assert.equal(cli('review-first', root + '/after.txt').stdout, 'REVIEW=after\tno changed file is a pass-or-stop file\n');
    assert.equal(cli('review-first', root + '/missing.txt').status, 2);
  });

  // ---- 8 ----
  it('8a. review undo on a kept-so-far release: the old files are back byte for byte, UNDONE line, exit 0, no RELEASES line', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { full: true });
    const before = f.snapshot();
    f.go('hooks', 'gate');
    const report = f.report();
    assert.equal((await f.run('rev-undo')).status, 0);
    const w = await f.cmd(['wait', 'rev-undo']);
    assert.equal(w.status, 0, w.all);
    hasLine(w.stdout, STILL_OPEN('rev-undo'));
    const u = await f.cmd(['review', 'rev-undo', 'undo', report, 'the other engine found a wrong pass']);
    assert.equal(u.status, 0, u.all);
    hasLine(u.stdout, 'UNDONE rev-undo: the review by the other engine: the other engine found a wrong pass — the previous files are live again');
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.releases(), '');
    assert.equal(f.pending(), '');
  });
  it('8b. review keep while the check still runs: the "not finished" line, exit 0; the later wait closes it as kept with the RELEASES line', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const report = f.report();
    assert.equal((await f.run('rev-keep')).status, 0);
    await until(() => f.marked('hooks.started'), 'the background hook suite to start');
    const k = await f.cmd(['review', 'rev-keep', 'keep', report]);
    assert.equal(k.status, 0, k.all);
    hasLine(k.stdout, 'REVIEW: kept for rev-keep; its background check is not finished: bash ~/.claude/scripts/workflow-install.sh wait rev-keep');
    assert.equal(f.releases(), '');
    f.go('hooks', 'gate');
    const w = await f.cmd(['wait', 'rev-keep']);
    assert.equal(w.status, 0, w.all);
    assert.match(w.stdout, keptRe('rev-keep'));
    assert.equal(w.stdout.includes('REVIEW: still open'), false);
    assert.match(f.releaseLine('rev-keep') ?? '', /review: after the install \(report\.md\)/);
    assert.equal(f.pending(), '');
  });
  it('8c. wrong review calls (no report file, an empty one, undo with no why, an unknown release) are exit 2 and change nothing', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    f.go('hooks', 'gate');
    const report = f.report();
    const empty = f.report('empty.md', '');
    assert.equal((await f.run('wrong')).status, 0);
    assert.equal((await f.cmd(['wait', 'wrong'])).status, 0);
    const state = f.check('wrong').join('\n');
    for (const args of [['wrong', 'keep', f.root + '/no-such.md'], ['wrong', 'keep', empty], ['wrong', 'undo', report], ['wrong', 'undo', empty, 'why'], ['nope', 'keep', report]]) {
      const r = await f.cmd(['review', ...args]);
      assert.equal(r.status, 2, args.join(' ') + '\n' + r.all);
    }
    assert.equal(f.check('wrong').join('\n'), state, 'no state changed');
    assert.equal(f.doc(), 'new text\n');
  });

  // ---- 9 ----
  it('9a. (owner 4, S1) a second install while the first one\'s check is held prints WAITING and writes nothing until it ends; then it installs', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const report = f.report();
    assert.equal((await f.run('first', { SANAD_REVIEW: report })).status, 0);
    await until(() => f.marked('hooks.started'), 'the first check to start');
    const trees = { cand: f.clone(f.cand, 'newer text\n'), base: f.clone(f.cand) };
    fs.appendFileSync(trees.cand + '/claude/skills/gate/tests/names-a.test.cjs', '// edited with a.md\n');   // its test runs before the write
    const second = f.begin('second', { SANAD_REVIEW: report }, trees);
    let ended = false; second.done.then(() => { ended = true; });
    await until(() => second.out().includes('WAITING: the background check of first still runs; this install goes on when it ends\n'), 'the WAITING line');
    assert.equal(f.doc(), 'new text\n', 'nothing is written while it waits');
    assert.equal(f.mark('changed-ran.txt').includes('copy=newer text'), false, 'its tests did not run yet');
    assert.equal(fs.existsSync(f.B('second')), false);
    assert.equal(ended, false);
    f.go('hooks', 'gate');
    const r = await second.done;
    assert.equal(r.status, 0, r.all);
    assert.equal(f.doc(), 'newer text\n');
    assert.equal(f.mark('changed-ran.txt').includes('copy=newer text live=new text'), true, 'its tests ran after the first check ended');
    assert.ok(f.releaseLine('first'), 'the first release was closed as kept');
  });
  it('9b. the first check was killed with its suites open: the second install says LAST INSTALL, runs it, then installs', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const report = f.report();
    assert.equal((await f.run('first', { SANAD_REVIEW: report })).status, 0);
    await until(() => f.marked('hooks.started'), 'the first check to start');
    await f.killCheck();
    assert.equal(f.check('first').filter((l) => l.startsWith('suites ')).at(-1), 'suites open');
    const trees = { cand: f.clone(f.cand, 'newer text\n'), base: f.clone(f.cand) };
    const second = f.begin('second', { SANAD_REVIEW: report }, trees);
    await until(() => second.out().includes('LAST INSTALL: the background check of first had not finished; it runs now\n'), 'the LAST INSTALL line');
    f.go('hooks', 'gate');
    const r = await second.done;
    assert.equal(r.status, 0, r.all);
    assert.ok(f.releaseLine('first'), 'its check ran in the foreground and closed it');
    assert.equal(f.doc(), 'newer text\n');
  });
  it('9c. the last release has suites passed and review open: the second install is ABORTED, exit 1, nothing changed', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    f.go('hooks', 'gate');
    assert.equal((await f.run('first')).status, 0);
    const w = await f.cmd(['wait', 'first']);
    hasLine(w.stdout, STILL_OPEN('first'));
    const after1 = f.snapshot();
    const trees = { cand: f.clone(f.cand, 'newer text\n'), base: f.clone(f.cand) };
    const r = await f.run('second', {}, trees);
    assert.equal(r.status, 1, r.all);
    hasLine(r.stdout, 'ABORTED: first still waits for the answer of its review by the other engine: bash ~/.claude/scripts/workflow-install.sh review first keep|undo <report file> ["why"]; nothing was changed.');
    assert.deepEqual(f.snapshot(), after1);
    assert.equal(fs.existsSync(f.B('second')), false);
  });
  it('9d. the last release was undone: the second install prints its UNDONE line and goes on to its own drift guard', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    fs.writeFileSync(f.dir + '/fail-hooks', 'fail');
    f.go('hooks', 'gate');
    assert.equal((await f.run('first')).status, 0);
    const w = await f.cmd(['wait', 'first']);
    assert.equal(w.status, 2, w.all);
    // the state a crash between the result line and the removal of .pending leaves
    fs.writeFileSync(f.backups + '/.pending', 'first\n');
    fs.rmSync(f.dir + '/fail-hooks');
    const trees = { cand: f.clone(f.base, 'second text\n'), base: f.base };
    const r = await f.run('second', { SANAD_REVIEW: f.report() }, trees);
    assert.equal(r.status, 0, r.all);
    inOrder(r.stdout, [`UNDONE first: ${failWhy('hooks')} — the previous files are live again`, /^INSTALLED 1 changed, 0 removed\. Backup: /]);
    assert.equal(f.doc(), 'second text\n');
    assert.equal(f.releaseLine('first'), undefined, 'the undone release has no RELEASES line');
  });

  // ---- 10 ----
  it('10. (owner 5) no other PC: the check says so, the gate suite starts only after the hook suite ended, and each run carries --test-concurrency=<concurrency-alone here> [waits 3 s on a clock to see that the gate suite did not start]', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { record: true, watch: true });
    f.go('gate');
    assert.equal((await f.run('one-pc')).status, 0);
    await until(() => f.marked('hooks.started'), 'the hook suite to start');
    f.go('hooks');
    const w = await f.cmd(['wait', 'one-pc']);
    assert.equal(w.status, 0, w.all);
    assert.ok(lines(f.log('one-pc')).includes('SUITES: in the background on this PC, one after the other — no other PC is set (git config --global sanad.remoteHost <its ssh name>)'), f.log('one-pc'));
    assert.equal(f.mark('gate-seen.txt'), 'no', 'the gate suite had not started when the hook suite ended');
    assert.deepEqual(f.mark('order.txt').split('\n').filter(Boolean), ['hooks-start', 'hooks-end', 'gate-start', 'gate-end']);
    const n = lists.concurrencyAlone('here', allCores);
    const whole = f.nodeRuns().filter((r) => r.pwd.includes('/live/claude/'));
    assert.equal(whole.length, 2, JSON.stringify(f.nodeRuns()));
    assert.ok(whole[0].pwd.endsWith('/claude/hooks/tests') && whole[1].pwd.endsWith('/claude/skills/gate/tests'), 'hooks, then gate: ' + JSON.stringify(whole));
    for (const r of whole) assert.ok(r.args.split(' ').includes(`--test-concurrency=${n}`), `--test-concurrency=${n} in: ${r.args}`);
  });

  // ---- 11 ----
  it('11. another PC set: the check runs the gate suite there and the hook suite here on a copy, then the files that need this PC, and wait says KEPT', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { other: true });
    const r = await f.run('other');
    assert.equal(r.status, 0, r.all);
    hasLine(r.stdout, BG('other', `the gate suite on ${HOST}, the hook suite here`));
    const w = await f.cmd(['wait', 'other']);
    assert.equal(w.status, 0, w.all);
    assert.match(w.stdout, /^KEPT other: both whole suites passed in the background \(hooks: ℹ pass 1 ℹ fail 0\s*· gate: ℹ pass 1 ℹ fail 0\s*\)$/m);
    assert.ok(lines(f.log('other')).includes(`SUITES: in the background, on a copy of the installed files — the gate suite on ${HOST}, the hook suite here`), f.log('other'));
    const runs = f.runs();
    const there = runs.findIndex((l) => l.startsWith('there gate |')), stage = runs.findIndex((l) => l.startsWith('stage hooks |'));
    const live = runs.findIndex((l) => l.startsWith('live hooks |') && l.includes('skills.test.js'));
    assert.ok(there >= 0 && stage >= 0 && live > Math.max(there, stage), runs.join('\n'));
    assert.deepEqual(f.copiesThere(), [], 'the copy on the other PC is removed');
  });

  // ---- 12 ----
  // 2026-12-06 (review): a whole install whose review comes after it waits for that review as the fast path does; before,
  // it wrote its release line with no review, and the printed review command refused the release.
  it('12a. (S3) SANAD_INSTALL=whole: the FAST PATH not used line, both suites before the install ends, no .pending while they run; with the review still open the release waits for it, and review keep closes it', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const h = f.begin('whole', { SANAD_INSTALL: 'whole' });
    let ended = false; h.done.then(() => { ended = true; });
    await until(() => f.marked('hooks.started') && f.marked('gate.started'), 'both suites to start');
    assert.equal(ended, false, 'the install waits for its suites');
    assert.equal(f.releases(), '');
    assert.equal(f.pending(), '');
    hasLine(h.out(), 'FAST PATH: not used — SANAD_INSTALL=whole; every suite runs before the install counts, as before');
    f.go('hooks', 'gate');
    const r = await h.done;
    assert.equal(r.status, 0, r.all);
    assert.equal(r.stdout.includes('BACKGROUND CHECK'), false);
    hasLine(r.stdout, 'REVIEW: the other engine reads this release now. Record its answer: bash ~/.claude/scripts/workflow-install.sh review whole keep|undo <report file> ["why"]');
    assert.equal(f.releases(), '', 'no release line while the review is open');
    assert.equal(f.pending(), 'whole');
    const state = f.check('whole');
    assert.equal(state.filter((l) => l.startsWith('suites ')).at(-1), 'suites passed', state.join('\n'));
    assert.equal(state.filter((l) => l.startsWith('review ')).at(-1), 'review open', state.join('\n'));
    const k = await f.cmd(['review', 'whole', 'keep', f.report()]);
    assert.equal(k.status, 0, k.all);
    assert.match(k.stdout, /^KEPT whole: /m);
    assert.match(f.releaseLine('whole') ?? '', /hooks: ℹ pass 1 ℹ fail 0\s*· gate: ℹ pass 2 ℹ fail 0.* · review: after the install \(report\.md\)$/);
    assert.equal(f.releases().includes('checked in the background'), false);
    assert.equal(f.pending(), '');
  });
  it('12c. (S3) SANAD_INSTALL=whole with the review open and a failing suite: rolled back, closed as undone, no .pending; review undo of a whole install puts the old files back', { timeout: LIMIT }, async (t) => {
    const f = fixture(t, { full: true });
    const before = f.snapshot();
    fs.writeFileSync(f.dir + '/fail-gate', 'fail');
    f.go('hooks', 'gate');
    const r = await f.run('whole-fails', { SANAD_INSTALL: 'whole' });
    assert.equal(r.status, 2, r.all);
    hasLine(r.stdout, 'ROLLED BACK: the previous files are live again');
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.pending(), '');
    assert.ok(f.check('whole-fails').some((l) => l.startsWith('result undone ')), f.check('whole-fails').join('\n'));
    fs.rmSync(f.dir + '/fail-gate');
    const ok = await f.run('whole-undo', { SANAD_INSTALL: 'whole' });
    assert.equal(ok.status, 0, ok.all);
    assert.equal(f.doc(), 'new text\n');
    const u = await f.cmd(['review', 'whole-undo', 'undo', f.report(), 'a builder gets a wrong pass']);
    assert.equal(u.status, 0, u.all);
    hasLine(u.stdout, 'UNDONE whole-undo: the review by the other engine: a builder gets a wrong pass — the previous files are live again');
    assert.deepEqual(f.snapshot(), before);
    assert.equal(f.pending(), '');
    assert.equal(f.releases(), '');
  });
  it('12d. a release name with / or \\ is refused by the install too (exit 2, the usage), before anything is changed', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const before = f.snapshot();
    for (const name of ['docs/update', 'docs\\update']) {
      const r = await f.cmd([f.cand, f.base, name]);
      assert.equal(r.status, 2, r.all);
      assert.match(r.stdout, /^ {2}\(a release name is one folder name: no \/ or \\\)$/m);
      assert.deepEqual(f.snapshot(), before);
      assert.equal(fs.existsSync(f.backups), false, 'no backups folder');
    }
  });
  it('12e. a change to the lists file is read first even when that lists file answers "after" for it', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    const file = f.cand + '/claude/scripts/install-lists.mjs';
    const src = fs.readFileSync(file, 'utf8');
    const cut = src.replace(/export const REVIEW_FIRST_PREFIXES = \[[^\]]*\];/, 'export const REVIEW_FIRST_PREFIXES = [];');
    assert.notEqual(cut, src, 'the fixture lost its own prefix');
    fs.writeFileSync(file, cut);
    const before = f.snapshot();
    const r = await f.run('lists-lost-prefix');
    assert.equal(r.status, 5, r.all);
    hasLine(r.stdout, 'REVIEW FIRST: claude/scripts/install-lists.mjs decides which change is read first, so the review comes first. The other engine reads the release before the install; then run the same command with SANAD_REVIEW=<its report file>. Nothing was changed.');
    assert.deepEqual(f.snapshot(), before);
  });
  it('12b. (S3) a candidate with no remote-suites.sh: the FAST PATH not used line, then the whole install', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    f.go('hooks', 'gate');
    fs.rmSync(f.cand + '/claude/scripts/remote/remote-suites.sh');
    const r = await f.run('no-suites-script', { SANAD_REVIEW: f.report() });
    assert.equal(r.status, 0, r.all);
    hasLine(r.stdout, 'FAST PATH: not used — the candidate has no install-lists.mjs or remote-suites.sh; every suite runs before the install counts, as before');
    assert.equal(r.stdout.includes('BACKGROUND CHECK'), false);
    assert.match(f.releaseLine('no-suites-script') ?? '', /review: before the install \(report\.md\)/);
    assert.equal(f.pending(), '');
    assert.equal(fs.existsSync(f.B('no-suites-script') + '/check.txt'), false);
  });

  // ---- 13 ----
  it('13. a killed check is not a failed test: the installed files and .pending stay, no result line; wait runs it again and says KEPT; check on a closed release runs no suite again; an unknown name is exit 2', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    assert.equal((await f.run('killed', { SANAD_REVIEW: f.report() })).status, 0);
    await until(() => f.marked('hooks.started'), 'the check to start');
    await f.killCheck();
    assert.equal(f.doc(), 'new text\n', 'the installed files stay');
    assert.equal(f.pending(), 'killed');
    assert.equal(f.check('killed').some((l) => l.startsWith('result ')), false, 'no result line');
    f.go('hooks', 'gate');
    const w = await f.cmd(['wait', 'killed']);
    assert.equal(w.status, 0, w.all);
    assert.match(w.stdout, keptRe('killed'));
    assert.ok(f.releaseLine('killed'));
    const starts = () => f.mark('order.txt').split('\n').filter((l) => l === 'hooks-start').length;
    const before = starts();
    const c = await f.cmd(['check', 'killed']);
    assert.equal(c.status, 0, c.all);
    assert.match(c.stdout, keptRe('killed'));
    assert.equal(starts(), before, 'a closed release runs no suite again');
    const u = await f.cmd(['check', 'no-such-release']);
    assert.equal(u.status, 2, u.all);
    hasLine(u.stdout, 'check: no-such-release is not a release with a background check');
  });

  // 2026-12-06 (review): two `wait` commands after a killed check both took its dead lock and both ran the check.
  it('13b. a killed check and two wait commands at once: only one of them runs the check again; both say KEPT', { timeout: LIMIT }, async (t) => {
    const f = fixture(t);
    assert.equal((await f.run('raced', { SANAD_REVIEW: f.report() })).status, 0);
    await until(() => f.marked('hooks.started'), 'the check to start');
    await f.killCheck();
    const starts = () => f.mark('order.txt').split('\n').filter((l) => l === 'hooks-start').length;
    const before = starts();
    fs.rmSync(f.dir + '/hooks.started');
    const w1 = f.start(['wait', 'raced']), w2 = f.start(['wait', 'raced']);
    await until(() => f.marked('hooks.started'), 'a check to start again');
    await nap(4000);   // a second check, if one was let in, starts its hook suite within this time
    assert.equal(starts(), before + 1, 'one check runs again, not two');
    f.go('hooks', 'gate');
    for (const w of [await w1.done, await w2.done]) {
      assert.equal(w.status, 0, w.all);
      assert.match(w.stdout, keptRe('raced'));
    }
    assert.equal(f.releases().split('\n').filter((l) => l.includes(' · raced · ')).length, 1, 'one release line');
  });

  // ---- 14 ----
  // 2026-12-05 (owner): "Text-only edits should go through the fast path too."
  it('14. the pages say the fast path: the kinds line of skills/sanad/reference/workflow-changes.md, remote-host.md, and (in the repository only) README.md and codex/README.md', () => {
    // 2026-12-07 (owner, speed part 3 task 3): the kinds moved out of SKILL.md, which every project task loads, into their own page.
    const skill = fs.readFileSync(path.join(here, '../../skills/sanad/reference/workflow-changes.md'), 'utf8');
    const entry = fs.readFileSync(path.join(here, '../../skills/sanad/SKILL.md'), 'utf8');
    assert.ok(entry.includes('[workflow-changes.md](reference/workflow-changes.md)'), 'SKILL.md lacks the pointer to the kinds page');
    assert.equal(entry.includes('Workflow changes have three kinds'), false, 'SKILL.md still holds the kinds line');
    const kinds = skill.split(/\r?\n/).find((l) => l.startsWith('- **Workflow changes have three kinds'));
    assert.ok(kinds, 'the kinds line is missing');
    for (const part of ['Every kind is built as a release:', '`bash ~/.claude/scripts/workflow-install.sh wait <release-name>`', '`SANAD_REVIEW=<its report file>`',
      '`bash ~/.claude/scripts/workflow-install.sh review <release-name> keep|undo <report file> ["why"]`', '`SANAD_INSTALL=whole`',
      'Text-only edits should go through the fast path too.', 'never edit the installed copy in place']) assert.ok(kinds.includes(part), `the kinds line lacks: ${part}`);
    for (const gone of ['No candidate copy, no installer', 'Kinds 2 and 3 are built as a release']) assert.equal(skill.includes(gone), false, `SKILL.md still holds: ${gone}`);
    const remote = fs.readFileSync(path.join(here, '../../skills/sanad/reference/remote-host.md'), 'utf8');
    assert.ok(remote.includes('the background check of `workflow-install.sh`'), 'remote-host.md lacks the background check');
    // README.md and codex/README.md exist in the repository only (a .git entry beside them), not in an installed copy or a copied tree.
    const inRepo = (rel) => { const file = path.join(here, '../..', rel); return fs.existsSync(file) && fs.existsSync(path.join(here, '../..', '.git')) ? fs.readFileSync(file, 'utf8') : null; };
    const readme = inRepo('README.md');
    if (readme !== null) {
      assert.ok(readme.includes('`bash ~/.claude/scripts/workflow-install.sh wait <release-name>`'), 'README.md lacks the wait command');
      assert.ok(readme.includes('`SANAD_REVIEW=<its report file>`'), 'README.md lacks SANAD_REVIEW');
      assert.equal(readme.includes('installs, runs both test suites and appends one line'), false, 'README.md still holds the old install text');
    }
    const codex = inRepo('codex/README.md');
    if (codex !== null) {
      assert.ok(codex.includes('A text-only change goes through the installer too'), 'codex/README.md lacks the new text');
      assert.equal(codex.includes('the one exception is a text-only change'), false, 'codex/README.md still holds the old exception');
    }
  });
});
