// 2026-12-04 (owner): "This PC is the manager: it edits, commits and runs the sessions. Everything heavy runs on the
// other PC", and the same day: "the gate group runs there and the hook group runs here, at the same time ... This PC must
// stay usable while it runs: the hook group uses at most half the cores. If the other PC does not answer, both run here
// as planned." Both suites of one install kept this PC at 100% for 13 to 15 minutes: the limit of test slots was never
// passed (the installer asked Node the wrong question), and no suite ever ran on the other PC.
// With another PC set, workflow-install.sh now runs both suites before the first live write, on a copy of the files this
// PC will hold after the install: the gate suite there, the hook suite here. After the write only the test files that
// need this PC run. "A second PC is an option, never a need": no other PC, or no answer, is one line and both suites here.
import { test, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const top = path.resolve(here, '../..');
const installer = path.join(top, 'scripts/workflow-install.sh');
const suitesScript = path.join(top, 'scripts/remote/remote-suites.sh');
const lockScript = path.join(top, 'skills/gate/scripts/test-machine-lock.mjs');
const slash = (v) => v.replaceAll('\\', '/');
const lists = await import(pathToFileURL(path.join(top, 'scripts/install-lists.mjs')).href);
const cores = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
// 2026-12-09 (one PC is the default): a suite alone here gets the slots of ALL this PC's cores (install-lists.mjs
// concurrency-alone); a check held to half of them sees only those in availableParallelism. The other PC is never held:
// there the cores it may use count (review by Codex, note 15).
const allCores = os.cpus().length || cores;
const HOST = 'fake-pc.invalid';   // never a real machine: a name under .invalid resolves nowhere

// Git's own bash and its tools first on PATH (remote-sync.test.mjs: `bash` on PATH can be the WSL launcher, and Git's
// bin\bash.exe puts its own ssh before the stand-in below).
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

// The other PC, played by a folder: C:\FakeTemp there is <bin>/remote here. Every command the script sends is answered
// as a Windows PC with Git for Windows answers it, and the runner script really runs, inside the copied tree.
//   <bin>/down: it does not answer. <bin>/only-address: it answers only at that address. <bin>/drop: the connection is
//   lost while a suite runs. <bin>/drop-again: it is lost when a file runs again alone. <bin>/stall-clean: the removal of
//   the copy hangs there. <bin>/lose-one-check: its next answer to "is this there?" is lost. <bin>/os,
//   <bin>/git-exec-path, <bin>/node-version: its answers.
const FAKE_SSH = String.raw`#!/usr/bin/env bash
d="$(dirname "$0")"
for last in "$@"; do :; done
printf '%s\n' "$last" >> "$d/ssh-calls"
[ -f "$d/down" ] && exit 255
if [ -f "$d/only-address" ]; then case " $* " in *" HostName=$(cat "$d/only-address") "*) ;; *) exit 255 ;; esac; fi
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
  'if exist "'*'echo there') if [ -f "$d/lose-one-check" ]; then rm "$d/lose-one-check"; exit 255; fi; [ -e "$(map "$(quoted)")" ] && echo there ;;
  'cd /d "'*) (cd "$(map "$(quoted)")" && tar -xzf stage.tgz && rm stage.tgz && echo unpacked) ;;
  *'run-suites.sh" '*)
    [ -f "$d/drop" ] && exit 255
    script="$(printf '%s' "$last" | sed 's/^.*" -l "\([^"]*\)".*$/\1/')"
    words="$(printf '%s' "$last" | sed 's/^.*run-suites\.sh" //')"
    if [ -f "$d/drop-again" ]; then case "$words" in again*) exit 255 ;; esac; fi
    bash "$(map "$script")" $words ;;
  'if exist "'*'rmdir /s /q'*) if [ -f "$d/stall-clean" ]; then exec sleep 90; fi; rm -rf "$(map "$(quoted)")" ;;
  *) echo "fake ssh: unknown command: $last" >&2; exit 1 ;;
esac
exit 0
`;
const FAKE_SCP = String.raw`#!/usr/bin/env bash
d="$(dirname "$0")"
[ -f "$d/down" ] && exit 255
if [ -f "$d/only-address" ]; then case " $* " in *" HostName=$(cat "$d/only-address") "*) ;; *) exit 255 ;; esac; fi
map() { case "$1" in *:C:/FakeTemp*) printf '%s' "$1" | sed "s|^[^:]*:C:/FakeTemp|$d/remote|" ;; *) printf '%s' "$1" ;; esac; }
dest=""; sources=""
while [ $# -gt 0 ]; do
  case "$1" in -q) shift ;; -o) shift; shift ;; *) [ -z "$dest" ] || sources="$sources
$dest"; dest="$1"; shift ;; esac
done
printf '%s\n' "$sources" | while IFS= read -r s; do [ -n "$s" ] || continue; cp "$(map "$s")" "$(map "$dest")" || exit 1; done
`;
// A fake `node` first on PATH for `node --test …` (any other call is the real node). Each run writes one line to
// <bin>/runs.txt: where it ran (there = the copy on the other PC, stage = the copy here, live = the installed files),
// the suite, its arguments, what the copied file and the live file held at that moment, whether the other PC was held,
// its temp folder and its SANAD_SUITES. It prints <bin>/<where>-<suite>.txt (a run that names files: <where>-<suite>-named.txt when
// there is one), else a clean log; its exit is 1 when that log has a failing test.
// A run that is asked for the list of its skipped tests (a second reporter with a file to write) gets
// <bin>/<where>-<suite>-skipped.txt there, else "none was skipped"; with <bin>/no-report nothing is written. In the line
// of the run that file's name reads <report>. Each call of the lock tool's hold command is one line of <bin>/lock-calls.
const FAKE_NODE = String.raw`#!/usr/bin/env bash
if [ "$1" != "--test" ]; then
  if [ "$2" = hold ]; then printf '%s\n' "$*" >> "$SANAD_FAKE_DIR/lock-calls"; fi
  exec "$SANAD_TEST_REAL_NODE" "$@"
fi
d="$SANAD_FAKE_DIR"
args=""; report=""
for a in "$@"; do
  case "$a" in
    --test-reporter-destination=stdout) ;;
    --test-reporter-destination=*) report="$(printf '%s' "$a" | sed 's/^--test-reporter-destination=//')"; a="--test-reporter-destination=<report>" ;;
  esac
  args="$args $a"
done
suite=gate; doc="$PWD/../reference/a.md"
case "$PWD" in */hooks/tests) suite=hooks; doc="$PWD/../../skills/gate/reference/a.md" ;; esac
where=live; case "$PWD" in */remote/*) where=there ;; */stage/*) where=stage ;; esac
named=0; for a in "$@"; do case "$a" in *.test.*) named=1 ;; esac; done
held="$(ls "$SANAD_STATE_DIR"/test-machine/*/check-*.json 2>/dev/null | wc -l | tr -d ' ')"
echo "$where $suite |$args | copy: $(tr -d '\r\n' < "$doc") | live: $(tr -d '\r\n' < "$SANAD_FAKE_LIVE_DOC") | held: $held | temp: $TEMP | nested: $SANAD_SUITES" >> "$d/runs.txt"
# A test leaves a file of its own in the copy it runs in; <bin>/edit-live names a live file that changes while the suites run.
if [ "$where" = stage ]; then echo scratch > "$PWD/left-by-a-test.txt"; fi
if [ "$where" = stage ] && [ -f "$d/edit-live" ]; then echo "changed by another session" >> "$(cat "$d/edit-live")"; fi
# <bin>/edit-late names a live file that changes once, while only the chosen test files run on the installed files.
if [ "$where" = live ] && [ "$named" = 1 ] && [ -f "$d/edit-late" ]; then echo "changed by another session" >> "$(cat "$d/edit-late")"; rm "$d/edit-late"; fi
if [ -n "$report" ] && [ ! -f "$d/no-report" ]; then { cat "$d/$where-$suite-skipped.txt" 2>/dev/null || printf 'END\t0\n'; } > "$report"; fi
out="$d/$where-$suite.txt"
if [ "$named" = 1 ] && [ -f "$d/$where-$suite-named.txt" ]; then out="$d/$where-$suite-named.txt"; fi
[ -f "$out" ] || out="$d/clean.txt"
cat "$out"
grep -q '^ℹ fail 0' "$out"
`;
const CLEAN = '✔ fixture (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ skipped 0\n';
// A log with one failing test, as node's spec reporter prints it.
const failing = (file, title, line) => ['ℹ tests 2', 'ℹ pass 1', 'ℹ fail 1', 'ℹ skipped 0', '', '✖ failing tests:', '', `test at ${file}:10:1`, `✖ ${title} (1396.25ms)`, `  ${line}`, ''].join('\n');
// A log with skipped tests.
const skipping = (...titles) => ['✔ fixture (1ms)', ...titles.map((t) => `﹣ ${t} (0.2114ms) # a tool is not on this PC`), `ℹ tests ${titles.length + 1}`, 'ℹ pass 1', 'ℹ fail 0', `ℹ skipped ${titles.length}`, ''].join('\n');
const SLOW = ['sanad.test.mjs', 'next answers in under 1 second on a repository with 1,500 untracked files, and reads no proof for it', 'AssertionError [ERR_ASSERTION]: next took 1396 ms'];

// A small live tree, a base and a candidate that changes one text file, with the installer pointed at the live tree.
// `config`: more lines of the [sanad] part of the global git config; `host`: '' sets no other PC.
function fixture(t, { host = HOST, config = '' } = {}) {
  const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-other-pc-'))));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const base = root + '/base', cand = root + '/candidate', live = root + '/live', bin = root + '/bin';
  const put = (folder, rel, content) => { const target = path.join(folder, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };
  for (const folder of [base, cand, live]) {
    put(folder, 'claude/hooks/tests/fixture.test.cjs', 'require("node:test")("fixture", () => {});\n');
    put(folder, 'claude/hooks/tests/skills.test.js', 'require("node:test")("reads the installed files", () => {});\n');
    put(folder, 'claude/skills/gate/tests/fixture.test.cjs', 'require("node:test")("fixture", () => {});\n');
    put(folder, 'claude/skills/gate/tests/tool.test.mjs', "import test from 'node:test';\ntest('needs a tool of this PC', () => {});\n");
    put(folder, 'claude/skills/gate/reference/a.md', 'old text\n');
    // The real scripts of this tree; one that is not there yet is left out (the old copy has no script for the other PC).
    for (const rel of ['scripts/install-lists.mjs', 'scripts/remote/remote-suites.sh', 'scripts/remote/skipped-files.mjs', 'skills/gate/scripts/test-machine-lock.mjs', 'skills/gate/scripts/is-main.mjs']) {
      if (fs.existsSync(path.join(top, rel))) put(folder, 'claude/' + rel, fs.readFileSync(path.join(top, rel), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  put(cand, 'claude/skills/gate/reference/a.md', 'new text\n');
  const source = fs.readFileSync(installer, 'utf8').replaceAll('\r\n', '\n');
  const rootLine = 'C="$HOME/.claude"; A="$HOME/.agents/skills"; X="$HOME/.codex"';
  assert.equal(source.split(rootLine).length, 2);
  fs.writeFileSync(root + '/install.sh', source.replace(rootLine, `C='${live}/claude'; A='${live}/agents/skills'; X='${live}/codex'`));
  fs.writeFileSync(root + '/gitconfig', host || config ? `[sanad]\n${host ? `\tremoteHost = ${host}\n` : ''}${config}` : '');
  fs.mkdirSync(bin + '/remote', { recursive: true });
  for (const [name, text] of [['ssh', FAKE_SSH], ['scp', FAKE_SCP], ['node', FAKE_NODE]]) fs.writeFileSync(`${bin}/${name}`, text, { mode: 0o755 });
  const there = (name, text) => fs.writeFileSync(`${bin}/${name}`, text);
  there('os', 'Windows_NT\n'); there('git-exec-path', 'C:/Program Files/Git/mingw64/libexec/git-core\n'); there('node-version', process.version + '\n'); there('clean.txt', CLEAN);
  fs.writeFileSync(root + '/review-report.md', 'The other engine read this release.\n');
  // 2026-12-05: these files test the whole install; the fast path has its own file
  const env = { ...process.env, SANAD_INSTALL: 'whole', SANAD_REVIEW: root + '/review-report.md', SANAD_E2E_RUN: 'none', SANAD_REPLAY: 'none', GIT_CONFIG_GLOBAL: root + '/gitconfig', GIT_CONFIG_NOSYSTEM: '1',
    SANAD_STATE_DIR: root + '/state', WORKFLOW_TYPESCRIPT_RUNNER: 'fixture', HOME: root + '/home', USERPROFILE: root + '/home',
    SANAD_FAKE_DIR: bin, SANAD_FAKE_LIVE_DOC: live + '/claude/skills/gate/reference/a.md', SANAD_TEST_REAL_NODE: slash(process.execPath) };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH' || key === 'NODE_TEST_CONTEXT' || key.startsWith('SANAD_SUITES')) delete env[key];
  env.PATH = [bin, BASH.tools, process.env.PATH ?? process.env.Path].filter(Boolean).join(path.delimiter);
  const start = (args, extra = {}) => new Promise((resolve) => {
    const child = spawn(BASH.exe, args, { env: { ...env, ...extra }, windowsHide: true, timeout: 150000 });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
    child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
    child.on('close', (status) => resolve({ status, stdout, stderr, all: stdout + stderr }));
  });
  const text = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  return {
    root, base, cand, live, bin, put, there, env,
    run: (name, extra) => start([root + '/install.sh', cand, base, name], extra),
    script: (args, extra) => start([suitesScript, ...args], extra),
    runs: () => text(bin + '/runs.txt').split('\n').filter(Boolean),
    sent: () => text(bin + '/ssh-calls').split('\n').filter(Boolean),
    lockCalls: () => text(bin + '/lock-calls').split('\n').filter(Boolean),
    doc: () => text(live + '/claude/skills/gate/reference/a.md'),
    releases: () => text(live + '/claude/backups/RELEASES.md'),
    copiesThere: () => fs.readdirSync(bin + '/remote'),
    held: () => { try { return fs.readdirSync(`${root}/state/test-machine/${HOST}`).filter((n) => n.endsWith('.json')); } catch { return []; } },
  };
}
const slots = (n) => `--test --test-concurrency=${n} --test-reporter=spec`;
// A run before the write also asks for the list of its skipped tests: the second reporter, and the file it writes.
const before = (n, suite) => `${slots(n)} --test-reporter-destination=stdout --test-reporter=${suite === 'hooks' ? '../..' : '../../..'}/scripts/remote/skipped-files.mjs --test-reporter-destination=<report>`;
// The list a run writes of its skipped tests: one line for the test file of each, then their number.
const skippedIn = (...files) => files.map((f) => `S\t${f}\n`).join('') + `END\t${files.length}\n`;
const NOT_THE_SAME = (file) => `SUITES: run here — the installed files are not the files the suites read (${file} differs): a file changed while they ran`;
const BOTH_HERE = [`live gate | ${slots(lists.concurrency('gate', cores))} |`, `live hooks | ${slots(lists.concurrency('hooks', cores))} |`];
// The runs of one install, without what each run saw: 'where suite | arguments |'.
const shape = (f) => f.runs().map((l) => l.split(' | ').slice(0, 2).join(' | ').trimEnd() + ' |').sort();

describe('an install with another PC set', { concurrency: 4 }, () => {
  it('with no other PC, one line says so and both suites run here, each with its limit of test slots', async (t) => {
    const f = fixture(t, { host: '' });
    const r = await f.run('one-pc');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — no other PC is set \(git config --global sanad\.remoteHost <its ssh name>\)$/m);
    assert.deepEqual(shape(f), BOTH_HERE, 'the limit reaches node: the hook suite 2 slots, the gate suite the rest');
    assert.ok(f.runs().every((l) => l.includes('| live: new text |')), 'as before, both run after the write');
    assert.deepEqual(f.sent(), [], 'nothing is sent anywhere');
  });

  it('the gate suite runs on the other PC and the hook suite here, both before any file is written, on the files this PC will hold', async (t) => {
    const f = fixture(t);
    const r = await f.run('split');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: before the install, on the files this PC will hold after it — the gate suite on fake-pc\.invalid, the hook suite here$/m);
    const runs = f.runs();
    const gate = runs.find((l) => l.startsWith('there gate | '));
    const hooks = runs.find((l) => l.startsWith('stage hooks | '));
    assert.ok(gate && hooks, runs.join('\n'));
    assert.ok(gate.startsWith(`there gate | ${before(lists.concurrencyAlone('there', cores), 'gate')} | copy: new text | live: old text | held: 1 | `), gate);
    assert.match(gate, /\| temp: .*[\\/]remote[\\/]sanad-suites-\d+-\d+[\\/]t \| /, 'each scratch folder of a test is inside the copy');
    assert.ok(runs.every((l) => l.endsWith(' | nested: here')), 'a test that runs an installer of its own never sends a suite to another PC:\n' + runs.join('\n'));
    assert.ok(hooks.startsWith(`stage hooks | ${before(lists.concurrencyAlone('here', allCores), 'hooks')} | copy: new text | live: old text | `), hooks);
    // After the write: only the test file that reads the installed files, on the installed files.
    assert.match(r.stdout, /^SUITES: hooks test files that run here, on the installed files: skills\.test\.js$/m);
    assert.match(r.stdout, /^SUITES: no gate test file needs this PC$/m);
    const after = runs.filter((l) => l.startsWith('live '));
    assert.equal(after.length, 1, runs.join('\n'));
    assert.ok(after[0].startsWith(`live hooks | ${slots(lists.concurrency('hooks', cores))} skills.test.js | copy: new text | live: new text | held: 0 | `), after[0]);
    assert.equal(f.doc(), 'new text\n');
    assert.match(f.releases(), /split .*· before the write: the gate suite on fake-pc\.invalid, the hook suite here · review: before the install \(review-report\.md\)\n$/);
    const backup = f.live + '/claude/backups/split';
    assert.deepEqual(['tests-gate.log', 'tests-hooks-here.log', 'tests-hooks.log'].filter((n) => !fs.existsSync(`${backup}/${n}`)), [], 'the logs of every run are kept');
    assert.deepEqual(f.copiesThere(), [], 'the copy on the other PC is removed');
    assert.deepEqual(f.held(), [], 'the other PC is let go');
    // Review, 2026-12-04: the hold has no clock of its own (0). It ends with the stop file, or when this install is gone.
    assert.equal(f.lockCalls().length, 1, f.lockCalls().join('\n'));
    assert.match(f.lockCalls()[0], / hold fake-pc\.invalid check workflow-install \S+\/lock\.stop 1800 0 [1-9]\d*$/);
  });

  // 2026-12-05, fifth short check: an install started by a shell with pattern expansion off stopped after the backup folder was made.
  const endsAsAnyOther = async (t, name, env) => {
    const f = fixture(t);
    const r = await f.run(name, env);
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: before the install, on the files this PC will hold after it — the gate suite on fake-pc\.invalid, the hook suite here$/m);
    const runs = f.runs();
    const gate = runs.find((l) => l.startsWith('there gate | '));
    const hooks = runs.find((l) => l.startsWith('stage hooks | '));
    assert.ok(gate && hooks, runs.join('\n'));
    assert.ok(gate.startsWith(`there gate | ${before(lists.concurrencyAlone('there', cores), 'gate')} | copy: new text | live: old text | held: 1 | `), gate);
    assert.ok(hooks.startsWith(`stage hooks | ${before(lists.concurrencyAlone('here', allCores), 'hooks')} | copy: new text | live: old text | `), hooks);
    // After the write: only the test file that reads the installed files, on the installed files.
    assert.match(r.stdout, /^SUITES: hooks test files that run here, on the installed files: skills\.test\.js$/m);
    const after = runs.filter((l) => l.startsWith('live '));
    assert.equal(after.length, 1, runs.join('\n'));
    assert.ok(after[0].startsWith(`live hooks | ${slots(lists.concurrency('hooks', cores))} skills.test.js | copy: new text | live: new text | held: 0 | `), after[0]);
    assert.equal(f.doc(), 'new text\n');
    assert.match(f.releases(), new RegExp(`${name} .*· before the write: the gate suite on fake-pc\\.invalid, the hook suite here · review: before the install \\(review-report\\.md\\)\\n$`));
  };
  it('an install started with pattern expansion off still runs both suites before the write and ends as any other', (t) => endsAsAnyOther(t, 'noglob-split', { SHELLOPTS: 'noglob' }));

  // 2026-12-05: a shell that took 'fail when a pattern matches nothing' from its environment (BASHOPTS=failglob) stopped the install where a pattern found no file.
  it('an install started by a shell that fails when a pattern matches nothing ends as any other', (t) => endsAsAnyOther(t, 'failglob-split', { BASHOPTS: 'failglob' }));

  // Review, 2026-12-04: the file was found by a search for the skipped title. A title built from two strings was found in
  // another file, and the real test never ran here. The runner now names the file of each skipped test.
  it('a test the other PC skipped runs here after the write, in the file the runner named; with no list of them the whole suite runs here', async (t) => {
    const f = fixture(t);
    for (const folder of [f.base, f.cand, f.live]) {
      f.put(folder, 'claude/skills/gate/tests/pane.test.mjs', "import test from 'node:test';\ntest('opens ' + 'pane', { skip: process.platform === 'win32' }, () => {});\n");
      f.put(folder, 'claude/skills/gate/tests/other.test.mjs', "import test from 'node:test';\ntest('nothing opens pane two', () => {});\n");
    }
    f.there('there-gate.txt', skipping('opens pane'));
    f.there('there-gate-skipped.txt', skippedIn('pane.test.mjs'));
    const r = await f.run('skipped-there');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: gate test files that run here, on the installed files: pane\.test\.mjs$/m);
    assert.ok(f.runs().some((l) => l.startsWith(`live gate | ${slots(lists.concurrency('gate', cores))} pane.test.mjs | copy: new text | live: new text | `)), f.runs().join('\n'));
    assert.ok(fs.existsSync(f.live + '/claude/backups/skipped-there/skipped-gate.txt'), 'the list is kept beside the logs');
    const g = fixture(t);
    g.there('there-gate.txt', skipping('needs a tool of this PC'));
    g.there('no-report', '');
    const s = await g.run('skipped-unknown');
    assert.equal(s.status, 0, s.all);
    assert.match(s.stdout, /^SUITES: the whole gate suite runs here again — the files of the tests that were skipped before the write are not known for sure$/m);
    assert.match(s.stdout, /^SUITES: the whole hooks suite runs here again — /m);
    assert.deepEqual(shape(g).filter((l) => l.startsWith('live ')), BOTH_HERE, g.runs().join('\n'));
    assert.ok(g.runs().filter((l) => l.startsWith('live ')).every((l) => l.includes('| copy: new text | live: new text | ')));
  });

  it('a failing test on the other PC stops the install before any file is written, and names the test and the way on', async (t) => {
    const f = fixture(t);
    f.there('there-gate.txt', failing('pre-review.test.mjs', 'a check that is really broken', 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: true !== false'));
    const r = await f.run('fails-there');
    assert.equal(r.status, 2, r.all);
    assert.match(r.stdout, /^ {2}suite failed \(tests-gate\): exit 1, summary: ℹ pass 1 ℹ fail 1 $/m);
    assert.match(r.stdout, /^ {2}failed \(tests-gate\): a check that is really broken$/m);
    assert.match(r.stdout, /^TESTS FAILED before the install \(the gate suite on fake-pc\.invalid, the hook suite here\); nothing was changed\.$/m);
    assert.match(r.stdout, /^A test that fails only on fake-pc\.invalid: SANAD_SUITES=here before the same command runs both suites on this PC\.$/m);
    assert.doesNotMatch(r.stdout, /ROLLED BACK|INSTALLED/);
    assert.equal(f.doc(), 'old text\n');
    assert.equal(fs.existsSync(f.live + '/claude/backups/fails-there'), false, 'no backup folder: the same release name can run again');
    assert.equal(f.releases(), '');
    assert.equal(f.runs().some((l) => l.startsWith('live ')), false, 'nothing ran on the installed files');
    const kept = /^Full test output: (.+tests-hooks\.log) and (.+tests-gate\.log)$/m.exec(r.stdout);
    assert.ok(kept, r.stdout);
    assert.match(fs.readFileSync(kept[2], 'utf8'), /a check that is really broken/);
    fs.rmSync(path.dirname(kept[2]), { recursive: true, force: true });
    assert.deepEqual([f.copiesThere(), f.held()], [[], []], 'the copy there is removed and the other PC is let go');
  });

  it('a failing hook test in the copy here stops the install before any file is written', async (t) => {
    const f = fixture(t);
    f.there('stage-hooks.txt', failing('policy-guard.test.mjs', 'a guard that is really broken', 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 1 !== 2'));
    const r = await f.run('hooks-fail');
    assert.equal(r.status, 2, r.all);
    assert.match(r.stdout, /^ {2}failed \(tests-hooks\): a guard that is really broken$/m);
    assert.match(r.stdout, /nothing was changed\.$/m);
    assert.equal(f.doc(), 'old text\n');
    const kept = /^Full test output: (.+tests-hooks\.log) and /m.exec(r.stdout);
    fs.rmSync(path.dirname(kept[1]), { recursive: true, force: true });
  });

  it('a wall-clock failure on the other PC runs its file again alone, there, and the install goes on', async (t) => {
    const f = fixture(t);
    f.there('there-gate.txt', failing(...SLOW));
    f.there('there-gate-named.txt', `✔ ${SLOW[1]} (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n`);
    const r = await f.run('slow-there');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITE gate: only test files with a wall-clock limit failed under the load of both suites, and they passed alone: sanad\.test\.mjs /m);
    assert.ok(f.runs().some((l) => l.startsWith('there gate | --test --test-reporter=spec sanad.test.mjs | copy: new text | live: old text | held: 1 | ')), f.runs().join('\n'));
    assert.equal(f.doc(), 'new text\n');
  });

  // Review, 2026-12-04: the install ended with "TESTS FAILED" (exit 2). No answer is no verdict: nothing failed.
  it('the other PC stops answering before a file runs again alone: one line, and both suites run here', async (t) => {
    const f = fixture(t);
    f.there('there-gate.txt', failing(...SLOW));
    f.there('drop-again', '');
    const r = await f.run('lost-again');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — the answer for sanad\.test\.mjs, run alone, did not come back from fake-pc\.invalid$/m);
    assert.doesNotMatch(r.stdout, /TESTS FAILED|suite failed/);
    assert.deepEqual(shape(f).filter((l) => l.startsWith('live ')), BOTH_HERE, 'both whole suites, on the installed files');
    assert.doesNotMatch(f.releases(), /before the write/);
    assert.equal(f.doc(), 'new text\n');
    assert.deepEqual([f.copiesThere(), f.held()], [[], []]);
  });

  // Review, 2026-12-04: a removal that hung on the other PC kept the install, and its lock, for ever.
  it('a removal of the copy that hangs on the other PC ends after its limit, and the folder that stays is named', async (t) => {
    const f = fixture(t);
    f.there('stall-clean', '');
    const started = Date.now();
    const r = await f.run('stalled', { SANAD_SUITES_STEP_SECONDS: '4' });
    const seconds = (Date.now() - started) / 1000;
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: a folder of this install stays on fake-pc\.invalid: C:\\FakeTemp\\sanad-suites-\d+-\d+$/m);
    assert.ok(seconds < 70, `the install waited ${Math.round(seconds)} s for a removal that takes 90 s`);
    assert.match(f.releases(), /stalled .*· before the write: the gate suite on fake-pc\.invalid, the hook suite here · review: before the install \(review-report\.md\)\n$/, 'the verdict of both suites stands');
    assert.deepEqual(f.held(), [], 'the other PC is let go');
    assert.equal(fs.existsSync(f.live + '/claude/backups/.install.lock'), false, 'the install lock is free');
  });

  // 2026-12-08 (owner): "It never moves the suites to this PC without telling me." Until then this case ran both suites
  // here with one line nobody had to read; now the install asks before any test (install-other-pc-ask.test.mjs).
  it('the other PC does not answer: the install asks in one line, exit 6, and nothing runs or changes', async (t) => {
    const f = fixture(t);
    f.there('down', '');
    const r = await f.run('no-answer');
    assert.equal(r.status, 6, r.all);
    assert.match(r.stdout, /^ASK: fake-pc\.invalid does not answer at its saved address; its name is not known yet\. Send its new address and save it with: git config --global --replace-all sanad\.remoteAddress <new address> — or run on this PC: SANAD_SUITES=here SANAD_INSTALL=whole SANAD_REVIEW=\S+ bash ~\/\.claude\/scripts\/workflow-install\.sh \S+ \S+ no-answer$/m);
    assert.deepEqual(f.runs(), []);
    assert.equal(f.doc(), 'old text\n');
    assert.equal(f.releases(), '');
    assert.deepEqual(f.held(), []);
  });

  it('the other PC answers only at its address: the copy and the suite go there', async (t) => {
    const f = fixture(t, { config: '\tremoteAddress = 10.9.9.9\n' });
    f.there('only-address', '10.9.9.9');
    const r = await f.run('by-address');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SENT fake-pc\.invalid \(at 10\.9\.9\.9\)$/m);
    assert.ok(f.runs().some((l) => l.startsWith('there gate | ')), f.runs().join('\n'));
  });

  it('another Node version there: the line names both versions and the setting, and both suites run here', async (t) => {
    const f = fixture(t);
    f.there('node-version', 'v0.0.1\n');
    const r = await f.run('other-node');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, new RegExp(`^SUITES: run here — Node differs: ${process.version.replaceAll('.', '\\.')} here, v0\\.0\\.1 on fake-pc\\.invalid\\. Install Node ${process.version.replaceAll('.', '\\.')} there, or name one that is there: git config --global sanad\\.suitesNode <path of node\\.exe on fake-pc\\.invalid>$`, 'm'));
    assert.deepEqual(shape(f), BOTH_HERE);
    assert.deepEqual([f.copiesThere(), f.held()], [[], []]);
    const g = fixture(t, { config: '\tsuitesNode = C:/FakeTemp/node-9/node.exe\n\tsuitesDir = C:/FakeTemp/kept out\n' });
    g.put(g.bin + '/remote', 'node-9/node_modules/npm/bin/npx-cli.js', '');
    const s = await g.run('named-node');
    assert.equal(s.status, 0, s.all);
    assert.ok(g.sent().includes('"C:\\FakeTemp\\node-9\\node.exe" --version'), g.sent().join('\n'));
    assert.match(g.runs().find((l) => l.startsWith('there gate | ')) ?? '', /\| temp: .*[\\/]remote[\\/]kept out[\\/]sanad-suites-\d+-\d+[\\/]t \| /, 'the copy is in the folder sanad.suitesDir names');
  });

  // The first real run on the other PC (2026-12-04) named a node.exe that was copied there alone: a gate test starts npx,
  // which is part of a whole Node install, and failed there only.
  it('a named Node with no npm beside it on the other PC: one line, and both suites run here', async (t) => {
    const f = fixture(t, { config: '\tsuitesNode = C:/FakeTemp/node-9/node.exe\n' });
    const r = await f.run('bare-node');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — sanad\.suitesNode names a node\.exe with no npm beside it on fake-pc\.invalid \(C:\\FakeTemp\\node-9\): name the node\.exe of a whole Node install$/m);
    assert.deepEqual(shape(f), BOTH_HERE);
    assert.deepEqual([f.copiesThere(), f.held()], [[], []]);
  });

  it('the connection is lost while the gate suite runs there: one line, and both suites run here', async (t) => {
    const f = fixture(t);
    f.there('drop', '');
    const r = await f.run('lost');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — the answer of the gate suite did not come back from fake-pc\.invalid \(no result within 3600 s, or the connection was lost\)$/m);
    assert.deepEqual(shape(f).filter((l) => l.startsWith('live ')), BOTH_HERE);
    assert.ok(f.runs().filter((l) => l.startsWith('live ')).every((l) => l.includes('| live: new text |')));
    assert.deepEqual([f.copiesThere(), f.held()], [[], []]);
  });

  // 2026-12-06 (review): the hook suite's failure here was dropped when the gate suite's answer was lost, and the install
  // went on to run both suites here, where the test could pass.
  it('the connection is lost while the gate suite runs there and a hook test failed here: the install stops before any file is written', async (t) => {
    const f = fixture(t);
    f.there('drop', '');
    f.there('stage-hooks.txt', failing('policy-guard.test.mjs', 'a guard that is really broken', 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 1 !== 2'));
    const r = await f.run('lost-and-failed');
    assert.equal(r.status, 2, r.all);
    assert.match(r.stdout, /^SUITES: run here — the answer of the gate suite did not come back from fake-pc\.invalid/m);
    assert.match(r.stdout, /^ {2}failed \(tests-hooks\): a guard that is really broken$/m);
    assert.match(r.stdout, /nothing was changed\.$/m);
    assert.equal(f.doc(), 'old text\n');
    assert.equal(f.runs().filter((l) => l.startsWith('live ')).length, 0, 'no suite runs on the installed files');
    const kept = /^Full test output: (.+tests-hooks\.log) and /m.exec(r.stdout);
    fs.rmSync(path.dirname(kept[1]), { recursive: true, force: true });
  });

  it('a PC that is not Windows, or has no Git for Windows, is one line and both suites here', async (t) => {
    const f = fixture(t);
    f.there('os', '%OS%\n');
    const r = await f.run('not-windows');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — fake-pc\.invalid is not a Windows PC, and a suite runs there on Windows only$/m);
    assert.deepEqual(shape(f), BOTH_HERE);
    const g = fixture(t);
    g.there('git-exec-path', '\n');
    const s = await g.run('no-git');
    assert.equal(s.status, 0, s.all);
    assert.match(s.stdout, /^SUITES: run here — fake-pc\.invalid has no Git for Windows, and its bash runs the suite$/m);
    assert.deepEqual(shape(g), BOTH_HERE);
  });

  it('a live file that changes while the suites run: one line names it, and both suites run here after the write', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.there('edit-live', f.live + '/claude/CLAUDE.md');
    const r = await f.run('live-changed');
    assert.equal(r.status, 0, r.all);
    assert.ok(r.stdout.split('\n').includes(NOT_THE_SAME('claude/CLAUDE.md')), r.stdout);
    assert.deepEqual(shape(f).filter((l) => l.startsWith('live ')), BOTH_HERE, 'both whole suites, on the installed files');
    assert.ok(f.runs().filter((l) => l.startsWith('live ')).every((l) => l.includes('| live: new text |')));
    assert.doesNotMatch(f.releases(), /before the write/);
    assert.deepEqual([f.copiesThere(), f.held()], [[], []]);
  });

  // Review, 2026-12-04: a file of the release that was edited after the copy was made was installed with bytes no test
  // had read, and the verdict of the run before the write was kept for it.
  it('a file of the release that changes while the suites run: the installed files are not the tested ones, so both suites run here on them', async (t) => {
    const f = fixture(t);
    f.there('edit-live', f.cand + '/claude/skills/gate/reference/a.md');
    const r = await f.run('release-changed');
    assert.equal(r.status, 0, r.all);
    assert.equal(f.doc(), 'new text\nchanged by another session\n', 'the installer writes the file as it is at the write');
    assert.ok(r.stdout.split('\n').includes(NOT_THE_SAME('claude/skills/gate/reference/a.md')), r.stdout);
    const after = f.runs().filter((l) => l.startsWith('live '));
    assert.deepEqual(shape(f).filter((l) => l.startsWith('live ')), BOTH_HERE, 'both whole suites, on the installed files');
    assert.ok(after.every((l) => l.includes('| live: new textchanged by another session |')), after.join('\n'));
    assert.doesNotMatch(f.releases(), /before the write/);
    assert.match(f.releases(), /release-changed /);
    // A failing test on those files puts the old files back, as for every install.
    const g = fixture(t);
    g.there('edit-live', g.cand + '/claude/skills/gate/reference/a.md');
    g.there('live-gate.txt', failing('no-time-targets.test.mjs', 'no file names a time target', 'AssertionError [ERR_ASSERTION]: Target: 5 minutes'));
    const s = await g.run('release-changed-fails');
    assert.equal(s.status, 2, s.all);
    assert.match(s.stdout, /^TESTS FAILED after install\.$/m);
    assert.match(s.stdout, /^ROLLED BACK: the previous files are live again$/m);
    assert.equal(g.doc(), 'old text\n');
  });

  // Re-check, 2026-12-04: the files were compared once, right after the write. A live file edited while only the chosen
  // test files ran here was kept, and the release was recorded on the verdict of the run before the write.
  it('a live file that changes while only the chosen test files run here: both whole suites then run on the installed files', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.there('edit-late', f.live + '/claude/CLAUDE.md');
    const r = await f.run('late-change');
    assert.equal(r.status, 0, r.all);
    assert.ok(r.stdout.split('\n').includes(NOT_THE_SAME('claude/CLAUDE.md')), r.stdout);
    const after = shape(f).filter((l) => l.startsWith('live '));
    assert.deepEqual(after, [...BOTH_HERE, `live hooks | ${slots(lists.concurrency('hooks', cores))} skills.test.js |`].sort(), 'the chosen file first, then both whole suites');
    assert.doesNotMatch(f.releases(), /before the write/);
    assert.match(f.releases(), /late-change /);
    // A failing test in that second run puts the old files back.
    const g = fixture(t);
    g.put(g.live, 'claude/CLAUDE.md', 'rules\n');
    g.there('edit-late', g.live + '/claude/CLAUDE.md');
    g.there('live-gate.txt', failing('no-time-targets.test.mjs', 'no file names a time target', 'AssertionError [ERR_ASSERTION]: Target: 5 minutes'));
    const s = await g.run('late-change-fails');
    assert.equal(s.status, 2, s.all);
    assert.match(s.stdout, /^TESTS FAILED after install\.$/m);
    assert.match(s.stdout, /^ROLLED BACK: the previous files are live again$/m);
    assert.equal(g.releases(), '');
  });

  // Re-check, 2026-12-04: the folder was made there, the answer to "is it there?" was lost, and the folder stayed with no
  // word about it: its name was written down only after that answer.
  it('a folder that was made on the other PC, but whose check got no answer, is removed; both suites run here', async (t) => {
    const f = fixture(t);
    f.there('lose-one-check', '');
    const r = await f.run('lost-check');
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — a scratch folder could not be made on fake-pc\.invalid$/m);
    assert.deepEqual(shape(f), BOTH_HERE);
    assert.ok(f.sent().some((l) => /^mkdir ".*sanad-suites-\d+-\d+"$/.test(l)), 'the folder was made there:\n' + f.sent().join('\n'));
    assert.deepEqual([f.copiesThere(), f.held()], [[], []], 'the folder there is removed and the other PC is let go');
  });

  it('SANAD_SUITES=here runs both suites on this PC, and says so', async (t) => {
    const f = fixture(t);
    const r = await f.run('asked-here', { SANAD_SUITES: 'here' });
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^SUITES: run here — SANAD_SUITES=here$/m);
    assert.deepEqual(shape(f), BOTH_HERE);
    assert.deepEqual(f.sent(), []);
  });

  it('a proof that holds the other PC is waited for; one that stays past the wait is one line and both suites here', async (t) => {
    const holder = (f, ms) => new Promise((resolve, reject) => {
      const code = `const { holdTestMachine } = await import(${JSON.stringify(pathToFileURL(lockScript).href)});
        await holdTestMachine(${JSON.stringify(HOST)}, 'proof', 'red-proof', { say: () => {} }); process.stdout.write('HELD\\n'); setTimeout(() => process.exit(0), ${ms});`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: f.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
      t.after(() => child.kill());
      child.stdout.on('data', (d) => { if (String(d).includes('HELD')) resolve(); });
      child.on('exit', (c) => reject(new Error('the proof ended before it held the machine: exit ' + c)));
    });
    const f = fixture(t);
    await holder(f, 6000);
    const r = await f.run('waits', { SANAD_SUITES_WAIT_SECONDS: '60' });
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^TEST MACHINE: waiting for the red-proof run \(pid \d+\) on fake-pc\.invalid to end: a proof and a test run never share it$/m);
    assert.ok(f.runs().some((l) => l.startsWith('there gate | ')), 'the gate suite ran there once the proof ended');
    const g = fixture(t);
    await holder(g, 60000);
    const s = await g.run('stays-busy', { SANAD_SUITES_WAIT_SECONDS: '1' });
    assert.equal(s.status, 0, s.all);
    assert.match(s.stdout, /^TEST MACHINE: still busy with red-proof \(pid \d+\) after 0 min; this run stops and does not run beside it\. Run it again when that run ends\.$/m);
    assert.match(s.stdout, /^SUITES: run here — fake-pc\.invalid could not be held for this install's gate suite$/m);
    assert.deepEqual(shape(g), BOTH_HERE);
  });
});

describe('the copy the suites read', { concurrency: 2 }, () => {
  it('holds the live folders, the changed files over them and no removed file; from the Codex folder only what an install writes', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.put(f.live, 'claude/settings.json', '{}\n');
    f.put(f.live, 'claude/projects/p/memory.md', 'private\n');
    f.put(f.live, 'claude/skills/gate/reference/gone.md', 'removed by this release\n');
    f.put(f.live, 'agents/skills/gate/SKILL.md', 'the mirror\n');
    for (const n of ['config.toml', 'AGENTS.md', 'auth.json', 'history.jsonl', 'agents/sanad-boss.toml', 'agents/notes.txt', 'sanad-old.toml']) f.put(f.live, 'codex/' + n, n + '\n');
    f.put(f.cand, 'codex/agents/sanad-boss.toml', 'the new role\n');
    f.put(f.cand, 'agents/skills/gate/SKILL.md', 'the new mirror\n');
    fs.writeFileSync(f.root + '/changed.txt', ['claude/skills/gate/reference/a.md', 'codex/agents/sanad-boss.toml', 'agents/skills/gate/SKILL.md', 'claude/skills/gate/reference/gone.md', 'codex/auth.json', 'elsewhere/x'].join('\n') + '\n');
    f.put(f.cand, 'codex/auth.json', 'never copied\n');
    const r = await f.script(['stage', f.cand, f.live + '/claude', f.live + '/agents/skills', f.live + '/codex', f.root + '/changed.txt', f.root + '/work']);
    assert.equal(r.status, 0, r.all);
    assert.match(r.stdout, /^STAGED$/m);
    const stage = f.root + '/work/stage';
    const all = fs.readdirSync(stage, { recursive: true }).map((n) => slash(String(n))).filter((n) => fs.statSync(`${stage}/${n}`).isFile()).sort();
    assert.deepEqual(all.filter((n) => n.startsWith('codex/')), ['codex/AGENTS.md', 'codex/agents/sanad-boss.toml', 'codex/config.toml']);
    assert.deepEqual(all.filter((n) => /settings\.json|projects\/|gone\.md|elsewhere/.test(n)), []);
    const read = (n) => fs.readFileSync(`${stage}/${n}`, 'utf8');
    assert.deepEqual([read('claude/skills/gate/reference/a.md'), read('codex/agents/sanad-boss.toml'), read('agents/skills/gate/SKILL.md'), read('claude/CLAUDE.md')], ['new text\n', 'the new role\n', 'the new mirror\n', 'rules\n']);
    assert.ok(all.includes('claude/hooks/tests/fixture.test.cjs') && all.includes('claude/scripts/install-lists.mjs'));
  });

  it('same: after the write this PC holds, byte for byte, what the suites read; a changed, new or deleted file is named', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.put(f.live, 'claude/skills/a b/S K.md', 'a name with spaces\n');
    f.put(f.live, 'agents/skills/gate/SKILL.md', 'the mirror\n');
    f.put(f.live, 'claude/skills/synced/app/manifest.json', '{"round":1}\n');
    f.put(f.live, 'claude/skills/.trash/old/SKILL.md', 'removed by the app\n');
    for (const n of ['config.toml', 'auth.json', 'agents/sanad-boss.toml']) f.put(f.live, 'codex/' + n, n + '\n');
    const list = f.root + '/changed.txt', work = f.root + '/work';
    fs.writeFileSync(list, 'claude/skills/gate/reference/a.md\n');
    const roots = [f.live + '/claude', f.live + '/agents/skills', f.live + '/codex'];
    assert.equal((await f.script(['stage', f.cand, ...roots, list, work])).status, 0);
    assert.equal(fs.readFileSync(work + '/stage/claude/skills/synced/app/manifest.json', 'utf8'), '{"round":1}\n', 'the suites read the app\'s own skills as they are');
    const same = async () => { const r = await f.script(['same', ...roots, work]); return [r.status, r.stdout.trim()]; };
    const named = (path_) => [3, NOT_THE_SAME(path_)];
    assert.deepEqual(await same(), named('claude/skills/gate/reference/a.md'), 'before the write this PC still holds the old file');
    f.put(f.live, 'claude/skills/gate/reference/a.md', 'new text\n');   // the install's write
    assert.deepEqual(await same(), [0, 'SAME']);
    // What may differ without a word here: a file no suite reads, and a file a test left in the copy.
    f.put(f.live, 'codex/auth.json', 'a new sign-in\n');
    f.put(f.live, 'claude/settings.json', '{}\n');
    fs.writeFileSync(work + '/stage/claude/hooks/tests/left-by-a-test.txt', 'scratch\n');
    assert.deepEqual(await same(), [0, 'SAME']);
    // 2026-12-04: the Claude app rewrites its own two folders under skills on its own clock (a sync round at 20:20, while
    // a trial's suites ran). No release holds them, so a change there is no word either.
    f.put(f.live, 'claude/skills/synced/app/manifest.json', '{"round":2}\n');
    f.put(f.live, 'claude/skills/synced/app/new-skill/SKILL.md', 'synced meanwhile\n');
    fs.rmSync(f.live + '/claude/skills/.trash/old/SKILL.md');
    assert.deepEqual(await same(), [0, 'SAME']);
    f.put(f.live, 'claude/skills/synced-by-hand/SKILL.md', 'a folder with a name that only looks like the app\'s\n');
    assert.deepEqual(await same(), named('claude/skills/synced-by-hand/SKILL.md'));
    fs.rmSync(f.live + '/claude/skills/synced-by-hand', { recursive: true });
    // Review, 2026-12-04: a file on the changed list was left out of the comparison, so one edited while the suites ran
    // was installed and never seen. It is the first one here.
    for (const [rel, text] of [['claude/skills/gate/reference/a.md', 'new text, edited while the suites ran\n'], ['claude/skills/a b/S K.md', 'edited\n'], ['agents/skills/gate/SKILL.md', 'edited\n'], ['codex/agents/sanad-boss.toml', 'edited\n'], ['claude/hooks/new-hook.js', 'added\n']]) {
      const file = path.join(f.live, rel), before = fs.existsSync(file) ? fs.readFileSync(file) : null;
      f.put(f.live, rel, text);
      assert.deepEqual(await same(), named(rel));
      if (before === null) fs.rmSync(file); else fs.writeFileSync(file, before);
      assert.deepEqual(await same(), [0, 'SAME'], rel + ' is back');
    }
    fs.rmSync(f.live + '/claude/CLAUDE.md');
    assert.deepEqual(await same(), named('claude/CLAUDE.md'));
    fs.rmSync(work + '/staged.sums');
    assert.deepEqual(await same(), [3, `SUITES: run here — the list of the files the suites read is missing in ${work}`]);
  });

  // 2026-12-05, third short check: a refusal by spelling never ends (Synced, TRASH~1, a link); each file of the release is compared by itself, so no spelling matters.
  it('same: every file of the release is compared where the install writes it, also in the app\'s own folders, behind a link and outside the folders the suites read', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.put(f.live, 'claude/skills/a b/S K.md', 'a name with spaces\n');
    f.put(f.live, 'agents/skills/gate/SKILL.md', 'the mirror\n');
    f.put(f.live, 'claude/skills/synced/app/manifest.json', '{"round":1}\n');
    f.put(f.live, 'claude/skills/.trash/old/SKILL.md', 'removed by the app\n');
    for (const n of ['config.toml', 'auth.json', 'agents/sanad-boss.toml']) f.put(f.live, 'codex/' + n, n + '\n');
    fs.mkdirSync(f.live + '/claude/skills/synced/team', { recursive: true });
    const links = [[f.live + '/claude/skills/synced/team', f.live + '/claude/dev']];
    for (const [target, link] of links) fs.symlinkSync(target, link, 'junction');
    try {
      const release = ['claude/skills/gate/reference/a.md', 'claude/skills/synced/app/check.mjs', 'claude/skills/.trash/old/kept.md', 'claude/dev/SKILL.md', 'claude/skills/a b/S K.md', 'agents/skills/gate/SKILL.md', 'codex/agents/sanad-boss.toml'];
      const removed = 'claude/dev/old.md';
      const staged = (rel) => `staged: ${rel}\n`;
      for (const rel of release) f.put(f.cand, rel, staged(rel));
      f.put(f.live, removed, 'to be removed\n');
      const list = f.root + '/changed.txt', work = f.root + '/work';
      fs.writeFileSync(list, [...release, removed].join('\n') + '\n');
      const roots = [f.live + '/claude', f.live + '/agents/skills', f.live + '/codex'];
      const made = await f.script(['stage', f.cand, ...roots, list, work]);
      assert.equal(made.status, 0, made.all);
      assert.match(made.stdout, /^STAGED$/m);
      const same = async () => { const r = await f.script(['same', ...roots, work]); return [r.status, r.stdout.trim()]; };
      // The install's write, by hand.
      for (const rel of release) f.put(f.live, rel, staged(rel));
      fs.rmSync(path.join(f.live, removed));
      assert.deepEqual(await same(), [0, 'SAME']);
      // A file of the release that changes while the suites run is named, wherever it lands.
      for (const rel of release) {
        f.put(f.live, rel, 'edited while the suites ran\n');
        assert.deepEqual(await same(), [3, NOT_THE_SAME(rel)], rel);
        f.put(f.live, rel, staged(rel));
        assert.deepEqual(await same(), [0, 'SAME'], rel + ' is back');
      }
      // A removed file that is there again is named too.
      f.put(f.live, removed, 'came back\n');
      assert.deepEqual(await same(), [3, NOT_THE_SAME(removed)]);
      fs.rmSync(path.join(f.live, removed));
      assert.deepEqual(await same(), [0, 'SAME']);
      fs.rmSync(work + '/release.sums');
      const lost = await same();
      assert.equal(lost[0], 3);
      assert.ok(lost[1].startsWith('SUITES: run here — '), lost[1]);
    } finally {
      // The links only: without `recursive`, rmSync removes the link and leaves the folder it points to.
      for (const [, link] of links.slice().reverse()) fs.rmSync(link, { force: true });
    }
  });

  // 2026-12-05, fourth short check: the copy keeps only the second of two paths that reach one file, so the first file's bytes were never read by the suites.
  it('same: two paths of one release that reach one file of the copy: the bytes the suites did not read are named', async (t) => {
    const f = fixture(t);
    const none = () => t.diagnostic('this disk makes no short names: two paths cannot reach one file of the copy here');
    fs.mkdirSync(f.root + '/probe/Probe Folder Sn', { recursive: true });
    if (!fs.existsSync(f.root + '/probe/PROBEF~1')) return none();
    // The folder with the literal short name is made first, so the long one gets another short name in the candidate.
    f.put(f.cand, 'claude/dev/TEAMFI~1/x.md', 'second bytes\n');
    f.put(f.cand, 'claude/dev/Team Files/x.md', 'first bytes\n');
    const read = (file) => fs.readFileSync(file, 'utf8');
    if (read(f.cand + '/claude/dev/TEAMFI~1/x.md') !== 'second bytes\n' || read(f.cand + '/claude/dev/Team Files/x.md') !== 'first bytes\n') return none();
    const list = f.root + '/changed.txt', work = f.root + '/work';
    fs.writeFileSync(list, 'claude/skills/gate/reference/a.md\nclaude/dev/Team Files/x.md\nclaude/dev/TEAMFI~1/x.md\n');
    const roots = [f.live + '/claude', f.live + '/agents/skills', f.live + '/codex'];
    const made = await f.script(['stage', f.cand, ...roots, list, work]);
    assert.equal(made.status, 0, made.all);
    assert.match(made.stdout, /^STAGED$/m);
    // In the copy the folder `Team Files` is made first and takes the short name TEAMFI~1: the second write lands in the same file.
    if (read(work + '/stage/claude/dev/Team Files/x.md') !== 'second bytes\n') return none();
    // The install's write, with both files apart on this PC.
    f.put(f.live, 'claude/dev/TEAMFI~1/x.md', 'second bytes\n');
    f.put(f.live, 'claude/dev/Team Files/x.md', 'first bytes\n');
    f.put(f.live, 'claude/skills/gate/reference/a.md', 'new text\n');
    assert.deepEqual([read(f.live + '/claude/dev/TEAMFI~1/x.md'), read(f.live + '/claude/dev/Team Files/x.md')], ['second bytes\n', 'first bytes\n']);
    const after = await f.script(['same', ...roots, work]);
    assert.deepEqual([after.status, after.stdout.trim()], [3, NOT_THE_SAME('claude/dev/Team Files/x.md')]);
  });

  // 2026-12-05, fourth short check: a list of the release's files that cannot be opened is a reason to run here, never SAME.
  it('same: a list of the release\'s files that cannot be opened is one line, never SAME', async (t) => {
    const f = fixture(t);
    const list = f.root + '/changed.txt', work = f.root + '/work';
    fs.writeFileSync(list, 'claude/skills/gate/reference/a.md\n');
    const roots = [f.live + '/claude', f.live + '/agents/skills', f.live + '/codex'];
    const made = await f.script(['stage', f.cand, ...roots, list, work]);
    assert.equal(made.status, 0, made.all);
    f.put(f.live, 'claude/skills/gate/reference/a.md', 'new text\n');
    const same = async () => { const r = await f.script(['same', ...roots, work]); return [r.status, r.stdout.trim()]; };
    assert.deepEqual(await same(), [0, 'SAME']);
    const file = work + '/release.sums';
    const unreadable = (answer) => {
      assert.equal(answer[0], 3);
      assert.ok(answer[1].startsWith('SUITES: run here — '), answer[1]);
      assert.notEqual(answer[1], 'SAME');
    };
    if (process.platform === 'win32') {
      const holder = spawn('powershell', ['-NoProfile', '-Command', "$h=[IO.File]::Open($env:SANAD_HOLD,'Open','Read','None'); [Console]::Out.WriteLine('HELD'); [Console]::Out.Flush(); Start-Sleep 60"], { env: { ...process.env, SANAD_HOLD: path.normalize(file) }, windowsHide: true });
      const gone = new Promise((resolve) => { holder.on('exit', resolve); holder.on('error', resolve); });
      try {
        const held = await new Promise((resolve) => {
          let seen = '';
          const timer = setTimeout(() => resolve(false), 20000);
          holder.stdout.setEncoding('utf8').on('data', (c) => { seen += c; if (seen.includes('HELD')) { clearTimeout(timer); resolve(true); } });
          holder.on('error', () => { clearTimeout(timer); resolve(false); });
        });
        if (!held) return t.diagnostic('the file could not be held open here: the case is not run');
        // Not every Git Bash is stopped by a hold: the shell of this test must fail to read the file, or the case proves nothing.
        let shellReads = true;
        try { execFileSync(BASH.exe, ['-c', 'cat -- "$1" > /dev/null 2>&1', '_', file], { env: f.env, windowsHide: true }); } catch { shellReads = false; }
        if (shellReads) return t.diagnostic('this shell can read a file that another process holds: the case is not run here');
        unreadable(await same());
      } finally {
        holder.kill();
        await gone;
      }
    } else {
      if ((process.getuid && process.getuid() === 0)) return t.diagnostic('the file could not be made unreadable here: the case is not run');
      fs.chmodSync(file, 0o000);
      try {
        let readable = true;
        try { fs.accessSync(file, fs.constants.R_OK); } catch { readable = false; }
        if (readable) return t.diagnostic('the file could not be made unreadable here: the case is not run');
        unreadable(await same());
      } finally {
        fs.chmodSync(file, 0o644);
      }
    }
  });

  // 2026-12-05, fifth short check: a shell started with pattern expansion off (SHELLOPTS=noglob) copied no Codex role file into the copy, and the comparison then said 'differs' on every install.
  it('a shell that starts with pattern expansion off still copies the Codex role files, and the comparison says SAME', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.put(f.live, 'codex/config.toml', 'config\n');
    f.put(f.live, 'codex/agents/sanad-boss.toml', 'the role\n');
    const list = f.root + '/changed.txt', work = f.root + '/work';
    fs.writeFileSync(list, 'claude/skills/gate/reference/a.md\n');
    const roots = [f.live + '/claude', f.live + '/agents/skills', f.live + '/codex'];
    const env = { SHELLOPTS: 'noglob' };
    const made = await f.script(['stage', f.cand, ...roots, list, work], env);
    assert.equal(made.status, 0, made.all);
    assert.match(made.stdout, /^STAGED$/m);
    assert.equal(fs.readFileSync(work + '/stage/codex/agents/sanad-boss.toml', 'utf8'), 'the role\n');
    f.put(f.live, 'claude/skills/gate/reference/a.md', 'new text\n');   // the install's write
    const same = async () => { const r = await f.script(['same', ...roots, work], env); return [r.status, r.stdout.trim()]; };
    assert.deepEqual(await same(), [0, 'SAME']);
    f.put(f.live, 'codex/agents/sanad-boss.toml', 'edited\n');
    assert.deepEqual(await same(), [3, NOT_THE_SAME('codex/agents/sanad-boss.toml')]);
  });

  // 2026-12-05: a shell that took 'fail when a pattern matches nothing' from its environment (BASHOPTS=failglob) ended the script at the loop over the Codex role files when there was none: a bare 'no match' line, exit 1, and no copy.
  it('a shell that fails when a pattern matches nothing still compares the Codex files when there is no role file', async (t) => {
    const f = fixture(t);
    f.put(f.live, 'claude/CLAUDE.md', 'rules\n');
    f.put(f.live, 'codex/config.toml', 'one\n');
    const list = f.root + '/changed.txt', work = f.root + '/work';
    fs.writeFileSync(list, 'claude/skills/gate/reference/a.md\n');
    const roots = [f.live + '/claude', f.live + '/agents/skills', f.live + '/codex'];
    const env = { BASHOPTS: 'failglob' };
    const made = await f.script(['stage', f.cand, ...roots, list, work], env);
    assert.equal(made.status, 0, made.all);
    assert.match(made.stdout, /^STAGED$/m);
    assert.equal(fs.readFileSync(work + '/stage/codex/config.toml', 'utf8'), 'one\n');
    f.put(f.live, 'claude/skills/gate/reference/a.md', 'new text\n');   // the install's write
    const same = async () => { const r = await f.script(['same', ...roots, work], env); return [r.status, r.stdout.trim()]; };
    assert.deepEqual(await same(), [0, 'SAME']);
    f.put(f.live, 'codex/config.toml', 'two\n');
    assert.deepEqual(await same(), [3, NOT_THE_SAME('codex/config.toml')]);
  });

  it('clean removes on the other PC only a folder this script made', async (t) => {
    const f = fixture(t);
    const work = f.root + '/work';
    const record = (dir) => { fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(work + '/there.txt', `host=${HOST}\nvia=\ndir=${dir}\nbash=C:\\Git\\bin\\bash.exe\n`); };
    for (const name of ['precious', 'sanad-suites-1204-7', 'sanad-suites-12041530-77x', 'sanad-suites-12041530-77']) f.put(f.bin + '/remote', name + '/kept.txt', 'x\n');
    for (const dir of ['C:\\FakeTemp\\precious', 'C:\\FakeTemp', 'C:\\FakeTemp\\sanad-suites-12041530-77x', 'C:\\FakeTemp\\sanad-suites-12041530-77\\..\\precious']) {
      record(dir);
      assert.equal((await f.script(['clean', work])).status, 0);
    }
    assert.deepEqual(f.sent(), [], 'nothing was asked of the other PC');
    assert.deepEqual(f.copiesThere().sort(), ['precious', 'sanad-suites-1204-7', 'sanad-suites-12041530-77', 'sanad-suites-12041530-77x']);
    record('C:\\FakeTemp\\sanad-suites-12041530-77');
    assert.equal((await f.script(['clean', work])).status, 0);
    assert.deepEqual(f.copiesThere().sort(), ['precious', 'sanad-suites-1204-7', 'sanad-suites-12041530-77x'], 'the folder of this run is removed, and no other');
    assert.equal(fs.existsSync(work + '/there.txt'), false);
    // A folder that may still be there is named: the other PC does not answer when the copy is to be removed.
    record('C:\\FakeTemp\\sanad-suites-1204-7');
    f.there('down', '');
    const silent = await f.script(['clean', work]);
    assert.deepEqual([silent.status, silent.stdout], [0, 'SUITES: fake-pc.invalid did not answer, so a folder of this install may still be there: C:\\FakeTemp\\sanad-suites-1204-7\n']);
  });

  // Review, 2026-12-04: every run alone wrote again.log there. A run that never started (the connection failed) found
  // the log of the file before it, and passed with it.
  it('a file run again alone gets its own answer: a run that did not start never passes with the log of the run before it', async (t) => {
    const f = fixture(t);
    const list = f.root + '/changed.txt', work = f.root + '/work';
    fs.writeFileSync(list, 'claude/skills/gate/reference/a.md\n');
    assert.equal((await f.script(['stage', f.cand, f.live + '/claude', f.live + '/agents/skills', f.live + '/codex', list, work])).status, 0);
    const sent = await f.script(['send', HOST, work]);
    assert.equal(sent.status, 0, sent.all);
    const first = await f.script(['again', work, 'gate', 'tool.test.mjs', f.root + '/one.log']);
    assert.equal(first.status, 0, first.all);
    assert.match(fs.readFileSync(f.root + '/one.log', 'utf8'), /^ℹ fail 0$/m);
    f.there('there-gate-named.txt', failing('fixture.test.cjs', 'fixture', 'AssertionError [ERR_ASSERTION]: really broken'));
    const second = await f.script(['again', work, 'gate', 'fixture.test.cjs', f.root + '/two.log']);
    assert.equal(second.status, 1, 'the exit of the run alone is the runner\'s: ' + second.all);
    assert.match(fs.readFileSync(f.root + '/two.log', 'utf8'), /^ℹ fail 1$/m);
    fs.rmSync(f.bin + '/there-gate-named.txt');
    f.there('drop-again', '');
    const third = await f.script(['again', work, 'gate', 'tool.test.mjs', f.root + '/three.log']);
    assert.equal(third.status, 75, 'no answer for this run is no verdict: ' + third.all);
    assert.equal(fs.readFileSync(f.root + '/three.log', 'utf8'), 'SUITES: run here — the answer for tool.test.mjs, run alone, did not come back from fake-pc.invalid\n');
    // Re-check, 2026-12-04: a name made from the clock and a random number can come twice. Each run has the next number.
    const answers = fs.readdirSync(`${f.bin}/remote/${f.copiesThere()[0]}`).filter((n) => n.startsWith('again')).sort();
    assert.deepEqual(answers.map((n) => n.replace(/p\d+\./, 'p<pid>.')), ['again-a1p<pid>.exit', 'again-a1p<pid>.log', 'again-a2p<pid>.exit', 'again-a2p<pid>.log'], answers.join(' '));
    assert.equal(fs.readFileSync(work + '/again.count', 'utf8').trim(), '3', 'the run that got no answer took a number too');
    const clean = await f.script(['clean', work]);
    assert.deepEqual([clean.status, clean.stdout, f.copiesThere()], [0, '', []]);
  });

  it('a name of the other PC with a shell character is refused, and nothing is sent', async (t) => {
    const f = fixture(t);
    fs.mkdirSync(f.root + '/work/stage/claude', { recursive: true });
    const r = await f.script(['send', 'pc2&calc', f.root + '/work']);
    assert.equal(r.status, 3, r.all);
    assert.match(r.stdout, /^SUITES: run here — the name of the other PC holds a shell character$/m);
    assert.deepEqual(f.sent(), []);
    const s = await f.script(['again', f.root + '/work', 'gate', '../../x.test.mjs', f.root + '/out.log']);
    assert.equal(s.status, 2, s.all);
    assert.deepEqual(f.sent(), []);
  });
});

test('run-here: the listed files and the file of each skipped test, as the runner named it; the whole suite when that list is not sure', () => {
  const names = ['a.test.mjs', 'deep/b.test.mjs', 'small-both-engines.test.mjs', 'c.test.mjs'];
  assert.deepEqual(lists.runHere('gate', skipping(), skippedIn(), names), { all: false, files: ['small-both-engines.test.mjs'] });
  assert.deepEqual(lists.runHere('hooks', skipping(), skippedIn(), names), { all: false, files: [] }, 'a listed file of the other suite is not this suite\'s');
  assert.deepEqual(lists.runHere('gate', skipping('one', 'two'), skippedIn('deep/b.test.mjs', 'a.test.mjs'), names).files, ['a.test.mjs', 'deep/b.test.mjs', 'small-both-engines.test.mjs']);
  assert.deepEqual(lists.runHere('gate', skipping('one'), skippedIn('a.test.mjs', 'a.test.mjs').replaceAll('\n', '\r\n'), names).files, ['a.test.mjs', 'small-both-engines.test.mjs'], 'a skipped group is one more line');
  const whole = (log, report, files = names) => { const r = lists.runHere('gate', log, report, files); return r.all ? r.why : r; };
  const CUT = 'the list of the tests skipped before the write is missing or was cut short';
  assert.equal(whole(skipping('one'), ''), CUT);
  assert.equal(whole(skipping('one'), 'S\ta.test.mjs\n'), CUT, 'no END line: the run was cut short');
  assert.equal(whole(skipping('one'), 'S\ta.test.mjs\nEND\t2\n'), CUT, 'END counts another number of lines');
  assert.equal(whole(skipping('one'), 'S\t\nEND\t1\n'), CUT, 'a line that names no file');
  assert.equal(whole(skipping('one', 'two'), skippedIn('a.test.mjs')), 'the run before the write skipped 2 test(s) and named the file of 1');
  assert.equal(whole(skipping('one'), skippedIn('gone.test.mjs')), 'a test was skipped before the write in a file that is not installed: gone.test.mjs');
  assert.equal(whole('no summary at all\n', skippedIn()), 'the log of the run before the write does not say once how many tests were skipped');
  assert.equal(whole(skipping(), skippedIn(), [...names, 'a b.test.mjs']), 'a test file name holds a space or a sign the command line cannot carry');
  assert.deepEqual([lists.skippedFiles(skippedIn('x.test.js')), lists.skippedFiles(skippedIn()), lists.skippedFiles(undefined)], [['x.test.js'], [], null]);
});

// The reviewer's case, with the real runner: the skipped test builds its title from two strings, and another file holds
// the whole phrase. The run is started as the installer and the runner on the other PC start it.
test('the real runner names the file of each skipped test: a title built from two strings is still traced to its own file', async (t) => {
  const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-skipped-'))));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const tests = root + '/claude/skills/gate/tests';
  const put = (rel, content) => { fs.mkdirSync(path.dirname(`${root}/${rel}`), { recursive: true }); fs.writeFileSync(`${root}/${rel}`, content); };
  put('claude/scripts/remote/skipped-files.mjs', fs.readFileSync(path.join(top, 'scripts/remote/skipped-files.mjs'), 'utf8'));
  put('claude/skills/gate/tests/pane.test.mjs', "import test from 'node:test';\ntest('opens ' + 'pane', { skip: 'a tool is not on this PC' }, () => {});\ntest('runs', () => {});\n");
  put('claude/skills/gate/tests/other.test.mjs', "import test from 'node:test';\ntest('nothing opens pane two', () => {});\n");
  put('claude/skills/gate/tests/deep/group.test.mjs', "import { describe, it } from 'node:test';\ndescribe('a skipped group', { skip: true }, () => { it('child', () => {}); });\ndescribe('an open group', () => { it('skips in its body', (t) => t.skip('later')); });\n");
  put('claude/skills/gate/tests/plain.test.mjs', "import test from 'node:test';\ntest('a todo is not a skipped test', { todo: true }, () => {});\n");
  // Re-check, 2026-12-04: a test made by a helper of another test file was reported for the helper's file, and the file
  // that calls the helper never ran again. The file is the one the runner started.
  put('claude/skills/gate/tests/shared.test.mjs', "import test from 'node:test';\nexport function needsTool(name) { test(name, { skip: 'a tool is not on this PC' }, () => {}); }\ntest('the helper file has a test of its own', () => {});\n");
  put('claude/skills/gate/tests/feature.test.mjs', "import test from 'node:test';\nimport { needsTool } from './shared.test.mjs';\nneedsTool('a feature that needs the tool');\ntest('the feature file has a test of its own', async () => { await new Promise((r) => setTimeout(r, 300)); });\n");
  const env = { ...process.env, NO_COLOR: '1' };
  for (const key of Object.keys(env)) if (key === 'NODE_TEST_CONTEXT' || key === 'FORCE_COLOR') delete env[key];
  const run = (...files) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=../../../scripts/remote/skipped-files.mjs', `--test-reporter-destination=${root}/skipped-gate.txt`, ...files],
      { cwd: tests, env, windowsHide: true, timeout: 120000 });
    let log = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { log += c; });
    child.stderr.setEncoding('utf8').on('data', (c) => { log += c; });
    child.on('close', (status) => resolve({ status, log, report: fs.readFileSync(root + '/skipped-gate.txt', 'utf8') }));
  });
  const all = await run();
  assert.equal(all.status, 0, all.log);
  assert.match(all.log, /^ℹ skipped 3$/m, all.log);
  // A runner that sends no summary for each started file (an older Node) leaves the list not whole. The one safe answer
  // then is the whole suite, and there is no more to check on this Node.
  if (lists.skippedFiles(all.report) === null) {
    assert.equal(lists.runHere('gate', all.log, all.report, ['pane.test.mjs']).all, true, all.report);
    t.diagnostic(`node ${process.version} names no started file: the whole suite runs after the write`);
    return;
  }
  assert.equal(all.report.split('\n').sort().join('\n'), '\nEND\t4\nS\tdeep/group.test.mjs\nS\tdeep/group.test.mjs\nS\tfeature.test.mjs\nS\tpane.test.mjs', 'three skipped tests and one skipped group');
  assert.match(all.report, /\nEND\t4\n$/, 'the number of lines is the last line');
  const names = ['deep/group.test.mjs', 'feature.test.mjs', 'other.test.mjs', 'pane.test.mjs', 'plain.test.mjs', 'shared.test.mjs'];
  assert.deepEqual(lists.runHere('gate', all.log, all.report, names), { all: false, files: ['deep/group.test.mjs', 'feature.test.mjs', 'pane.test.mjs'] },
    'the file the runner started: not the file that holds the words of the title, and not the file of a helper');
  const one = await run('plain.test.mjs');
  assert.deepEqual([one.status, one.report], [0, 'END\t0\n'], 'a run with no skipped test says so');
});

// Second re-check, 2026-12-04: a test file that ended before its summary left its skipped test to the summary of the next
// file, so the wrong file ran again here. The list is whole only when every started file sent its summary. The runner's
// events are given by hand here, so the check does not depend on the Node version that runs it.
// 2026-12-05, real trial, check line: "A started test file that reports no test (it holds only comments, or it ends
// before its tests run) sends no summary; the runner reports the file itself as passed. The list of skipped tests then
// stays whole and names that file, so the file runs again on this PC after the write and a test it hid is not lost. A
// started file with neither a summary nor that pass, or whose own report is failed or skipped, is still not whole."
test('the list of skipped tests is whole only when every started file sent its summary or was reported itself as passed; else the whole suite runs here', async () => {
  const reporter = (await import(pathToFileURL(path.join(top, 'scripts/remote/skipped-files.mjs')).href)).default;
  const at = (name) => path.join(process.cwd(), name);
  const started = (name) => ({ type: 'test:enqueue', data: { nesting: 0, file: at(name), name } });
  const aTest = (file, name, skip) => [{ type: 'test:enqueue', data: { nesting: 0, file: at(file), name } }, { type: 'test:pass', data: { nesting: 0, file: at(file), name, skip } }];
  const summary = (name, skipped) => ({ type: 'test:summary', data: { file: name ? at(name) : undefined, counts: { skipped } } });
  const written = async (events) => { let out = ''; for await (const chunk of reporter((async function* () { yield* events; })())) out += chunk; return out; };
  const both = [started('feature.test.mjs'), started('deep/shared.test.mjs')];
  // The helper's file is named on the skipped test; the file that started it is the one written.
  const whole = await written([...both, ...aTest('deep/shared.test.mjs', 'needs a tool', 'no tool'), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 1), ...aTest('deep/shared.test.mjs', 'own'), summary('deep/shared.test.mjs', 0), summary(null, 1)]);
  assert.equal(whole, 'S\tfeature.test.mjs\nEND\t1\n');
  assert.deepEqual(lists.skippedFiles(whole), ['feature.test.mjs']);
  const fileLevel = (name, type = 'test:pass', extra = {}) => ({ type, data: { nesting: 0, file: at(name), name, ...extra } });
  const emptyFile = (...events) => [started('empty.test.mjs'), started('feature.test.mjs'), ...aTest('feature.test.mjs', 'needs a tool', 'no tool'), summary('feature.test.mjs', 1), ...events, summary(null, 1)];
  const filesOf = (out, n) => { assert.match(out, new RegExp('\\nEND\\t' + n + '\\n$')); return lists.skippedFiles(out)?.slice().sort(); };
  const out1 = await written(emptyFile(fileLevel('empty.test.mjs')));
  assert.deepEqual(filesOf(out1, 2), ['empty.test.mjs', 'feature.test.mjs'], 'a file with no test is named with the file of the skipped test: ' + JSON.stringify(out1));
  assert.deepEqual(lists.runHere('gate', skipping('needs a tool'), out1, ['feature.test.mjs', 'empty.test.mjs', 'other.test.mjs']), { all: false, files: ['empty.test.mjs', 'feature.test.mjs'] });
  const out2 = await written([started('empty.test.mjs'), started('feature.test.mjs'), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 0), fileLevel('empty.test.mjs'), summary(null, 0)]);
  assert.equal(out2, 'S\tempty.test.mjs\nEND\t1\n', 'no skipped test anywhere: the file with no test is still named');
  assert.deepEqual(lists.runHere('gate', skipping(), out2, ['feature.test.mjs', 'empty.test.mjs']), { all: false, files: ['empty.test.mjs'] });
  const out3 = await written([started('deep/empty.test.mjs'), started('exits.test.mjs'), fileLevel('deep/empty.test.mjs'), fileLevel('exits.test.mjs'), summary(null, 0)]);
  assert.deepEqual(filesOf(out3, 2), ['deep/empty.test.mjs', 'exits.test.mjs'], 'only such files, one in a subfolder: ' + JSON.stringify(out3));
  const out4 = await written([started('empty.test.mjs'), started('feature.test.mjs'), fileLevel('empty.test.mjs'), ...aTest('feature.test.mjs', 'needs a tool', 'no tool'), summary('feature.test.mjs', 1), summary(null, 1)]);
  assert.deepEqual(filesOf(out4, 2), ['empty.test.mjs', 'feature.test.mjs'], 'the own pass comes before the other file: ' + JSON.stringify(out4));
  const notWhole = {
    'a started file with no summary has a failed file-level event': emptyFile(fileLevel('empty.test.mjs', 'test:fail', { details: { error: new Error('the file failed') } })),
    'a started file with no summary has a skipped file-level event': emptyFile(fileLevel('empty.test.mjs', 'test:pass', { skip: true })),
    'the pass names another spelling of the started file': [started('Empty.test.mjs'), started('feature.test.mjs'), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 0), fileLevel('empty.test.mjs'), summary(null, 0)],
    'one file reported itself as passed, and another started file sent neither a summary nor a pass': [started('empty.test.mjs'), started('feature.test.mjs'), started('deep/shared.test.mjs'), fileLevel('empty.test.mjs'), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 0), summary(null, 0)],
    'a file reported itself as passed, and a skip has no file summary after it': [started('empty.test.mjs'), started('feature.test.mjs'), summary('feature.test.mjs', 0), ...aTest('feature.test.mjs', 'late', true), fileLevel('empty.test.mjs'), summary(null, 1)],
    'the run was cut short after a file reported itself as passed': [started('empty.test.mjs'), fileLevel('empty.test.mjs')],
    'a started file sent no summary': [...both, ...aTest('deep/shared.test.mjs', 'needs a tool', 'no tool'), summary('deep/shared.test.mjs', 0), summary(null, 1)],
    'the runner names no started file': [...aTest('feature.test.mjs', 'needs a tool', true), summary('feature.test.mjs', 1), summary(null, 1)],
    'a skip has no file summary after it': [started('feature.test.mjs'), summary('feature.test.mjs', 0), ...aTest('feature.test.mjs', 'late', true), summary(null, 1)],
    'no file summary at all': [...both, ...aTest('feature.test.mjs', 'needs a tool', true), summary(null, 1)],
    'the run was cut short': [started('feature.test.mjs'), ...aTest('feature.test.mjs', 'needs a tool', true), summary('feature.test.mjs', 1)],
    // 2026-12-05, short check: a folder that tells two spellings apart holds two started files.
    'two started files differ only in the case of a letter, and the one with the skipped test sent no summary': [started('Feature.test.mjs'), started('feature.test.mjs'), ...aTest('Feature.test.mjs', 'needs a tool', 'no tool'), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 0), summary(null, 1)],
    'two started files differ only in the case of a letter, and the other one sent no summary': [started('Feature.test.mjs'), started('feature.test.mjs'), ...aTest('feature.test.mjs', 'needs a tool', 'no tool'), ...aTest('Feature.test.mjs', 'runs'), summary('Feature.test.mjs', 0), summary(null, 1)],
  };
  for (const [why, events] of Object.entries(notWhole)) {
    const out = await written(events);
    assert.equal(lists.skippedFiles(out), null, `${why}: ${JSON.stringify(out)}`);
    assert.equal(lists.runHere('gate', skipping('needs a tool'), out, ['feature.test.mjs', 'deep/shared.test.mjs']).all, true, why);
  }
  assert.equal(await written([started('feature.test.mjs'), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 0), summary(null, 0)]), 'END\t0\n');
  // 2026-12-05, short check: when both spellings send their summaries, the file keeps its own spelling.
  assert.equal(await written([started('Feature.test.mjs'), started('feature.test.mjs'), ...aTest('Feature.test.mjs', 'needs a tool', 'no tool'), summary('Feature.test.mjs', 1), ...aTest('feature.test.mjs', 'runs'), summary('feature.test.mjs', 0), summary(null, 1)]), 'S\tFeature.test.mjs\nEND\t1\n');
});

// 2026-12-05, real trial, check line: "A started test file that reports no test (it holds only comments, or it ends
// before its tests run) sends no summary; the runner reports the file itself as passed. The list of skipped tests then
// stays whole and names that file, so the file runs again on this PC after the write and a test it hid is not lost. A
// started file with neither a summary nor that pass, or whose own report is failed or skipped, is still not whole."
test('the real runner and a test file that reports no test: the list stays whole and names that file, so it runs again here', async (t) => {
  const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-skipped-'))));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const tests = root + '/claude/hooks/tests';
  const put = (rel, content) => { fs.mkdirSync(path.dirname(`${root}/${rel}`), { recursive: true }); fs.writeFileSync(`${root}/${rel}`, content); };
  put('claude/scripts/remote/skipped-files.mjs', fs.readFileSync(path.join(top, 'scripts/remote/skipped-files.mjs'), 'utf8'));
  put('claude/hooks/tests/empty.test.mjs', '// this file holds only a comment\n');
  put('claude/hooks/tests/one.test.mjs', "import test from 'node:test';\ntest('runs', () => {});\ntest('needs a tool', { skip: 'no tool' }, () => {});\n");
  put('claude/hooks/tests/selfskip.test.mjs', "import test from 'node:test';\nif (!process.env.SANAD_NO_SUCH_TOOL) process.exit(0);\ntest('uses the tool', () => {});\n");
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.SANAD_NO_SUCH_TOOL;
  for (const key of Object.keys(env)) if (key === 'NODE_TEST_CONTEXT' || key === 'FORCE_COLOR') delete env[key];
  const run = (...files) => new Promise((resolve) => {
    const second = files[0] === '--plain' ? (files.shift(), []) : ['--test-reporter=../../scripts/remote/skipped-files.mjs', `--test-reporter-destination=${root}/skipped-hooks.txt`];
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', ...second, ...files],
      { cwd: tests, env, windowsHide: true, timeout: 120000 });
    let log = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { log += c; });
    child.stderr.setEncoding('utf8').on('data', (c) => { log += c; });
    child.on('close', (status) => resolve({ status, log, report: second.length ? fs.readFileSync(root + '/skipped-hooks.txt', 'utf8') : '' }));
  });
  // A runner that sends no summary for each started file (an older Node) leaves even this one file's list not whole.
  const alone = await run('one.test.mjs');
  assert.equal(alone.status, 0, alone.log);
  if (lists.skippedFiles(alone.report) === null) return t.diagnostic(`node ${process.version} names no started file: the whole suite runs after the write`);
  const both = await run();
  assert.equal(both.status, 0, both.log);
  const names = ['empty.test.mjs', 'one.test.mjs', 'selfskip.test.mjs'];
  assert.deepEqual(lists.skippedFiles(both.report)?.slice().sort(), names, both.log + both.report);
  assert.match(both.report, /\nEND\t3\n$/, both.log + both.report);
  assert.deepEqual(lists.runHere('hooks', both.log, both.report, names), { all: false, files: names }, both.log + both.report);
  // The named files pass when they run alone, as the installer runs them after the write.
  const again = await run('--plain', 'empty.test.mjs', 'selfskip.test.mjs');
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^ℹ pass 2$/m, again.log);
  assert.match(again.log, /^ℹ fail 0$/m, again.log);
  // A file that ends before its skipped test is reported must not hide that test.
  put('claude/hooks/tests/exitsync.test.mjs', "import test from 'node:test';\ntest('needs a tool', { skip: 'no tool' }, () => {});\nprocess.exit(0);\n");
  const hidden = await run('exitsync.test.mjs', 'one.test.mjs');
  assert.equal(hidden.status, 0, hidden.log);
  const r = lists.runHere('hooks', hidden.log, hidden.report, ['exitsync.test.mjs', 'one.test.mjs']);
  assert.ok(r.all || r.files.includes('exitsync.test.mjs'), 'a file that ends before its skipped test is reported is not lost: it runs here: ' + JSON.stringify(r) + hidden.log + hidden.report);
});

test('a suite alone on its PC: a fifth of the cores as slots here, all but two there', () => {
  assert.deepEqual([16, 8, 4, 1, 32].map((n) => lists.concurrencyAlone('here', n)), [3, 1, 1, 1, 6]);
  assert.deepEqual([16, 8, 2, 1].map((n) => lists.concurrencyAlone('there', n)), [14, 6, 1, 1]);
  assert.equal(lists.concurrencyAlone('here', NaN), 1);
});

// A test file that reads the copied tree when it sits in one, and the installed files otherwise, proves the write only
// when it runs after it. Each such file of both suites is on the list, and the list names no other file.
test('every test file that reads the installed files outside a copy is on the run-here list, and no other file', () => {
  const found = [];
  for (const folder of ['hooks/tests/', 'skills/gate/tests/']) {
    for (const entry of fs.readdirSync(path.join(top, folder), { recursive: true })) {
      const f = slash(String(entry));
      if (!/(?:^|\/)(?:test|test-[^/]+|[^/]+[._-]test)\.[cm]?js$/.test(f) || f === 'install-suites-other-pc.test.mjs') continue;
      const text = fs.readFileSync(path.join(top, folder, f), 'utf8');
      if (/existsSync\(path\.join\(\w+, 'claude\/skills\/sanad\/SKILL\.md'\)\)/.test(text)) found.push('claude/' + folder + f);
    }
  }
  assert.deepEqual([...lists.RUN_HERE_FILES].sort(), found.sort());
});
