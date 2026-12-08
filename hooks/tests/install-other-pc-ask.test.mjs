// 2026-12-08 (owner): "PART 4 — the other PC is found or I am asked. Fact: its address changed from 10.20.40.46 to
// 10.20.40.52 and the whole suites ran on this PC with no word to me. New rule: when the saved address does not answer, the
// installer tries the PC by its name. If that fails too, it stops before any test starts and asks me in one line for the new
// address, with one command I can paste to save it, and offers "run on this PC" as the other answer. It never moves the
// suites to this PC without telling me."
// The installer is isolated: it sits at <fixture>/home/.claude/scripts/workflow-install.sh, so a command an ASK line names
// runs as it is pasted, and its root line points at a fixture tree (the real ~/.claude is never touched). The other PC is a
// folder and a fake ssh: a PC that does not answer exits 255 at once. The test files of the fixture are real ones, run by the
// real node: each writes the folder it ran in to marks/ran.txt, so a test that started is seen. No test here has a limit
// on time: an install that hangs is seen as a hang.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const top = path.resolve(here, '../..');
const installer = path.join(top, 'scripts/workflow-install.sh');
const suitesScript = path.join(top, 'scripts/remote/remote-suites.sh');
const slash = (v) => v.replaceAll('\\', '/');
const HOST = 'fake-pc.invalid';   // the ssh name: never a real machine, a name under .invalid resolves nowhere
const SAVED = '10.20.40.46';      // the address its ssh config still saves
const MOVED = '10.20.40.52';      // where it answers after the move
const NAME = 'DESKTOP-FAKE1';     // the machine name it gives (`hostname` there)
const HOW = 'bash ~/.claude/scripts/workflow-install.sh';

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
const lines = (s) => String(s).split(/\r?\n/);
const hasLine = (out, line) => assert.ok(lines(out).includes(line), `missing line: ${line}\n${out}`);
const inOrder = (out, wanted) => {
  let at = -1;
  for (const line of wanted) {
    const i = lines(out).findIndex((l, n) => n > at && (line instanceof RegExp ? line.test(l) : l === line));
    assert.ok(i > at, `the line is missing or out of order: ${line}\n${out}`);
    at = i;
  }
};
const ASK = (why, command) => `ASK: ${why}. Send its new address and save it with: git config --global --replace-all sanad.remoteAddress <new address> — or run on this PC: SANAD_SUITES=here ${command}`;
const BG = (name, how) => `BACKGROUND CHECK: started for ${name} — both whole suites, ${how}. Its answer: ${HOW} wait ${name}`;

// The other PC. `ssh -G` reads the ssh config with no connection: it gives <bin>/saved-address. Every other call is logged
// in <bin>/ssh-calls as "<the way: alias, or the -o HostName value><TAB><command>", then answered as a Windows PC with Git
// for Windows answers it (the runner script really runs, inside the copied tree), or not at all:
//   <bin>/down: no answer. <bin>/alias-down: no answer at the saved address. <bin>/answers-at: the only other ways (names
//   or addresses, one a line) it answers at. <bin>/ok-left: how many "echo ok" it still answers; after them it is down.
const FAKE_SSH = String.raw`#!/usr/bin/env bash
d="$(dirname "$0")"
if [ "$1" = -G ]; then printf 'hostname %s\nport 22\n' "$(cat "$d/saved-address")"; exit 0; fi
via=alias; prev=""
for a in "$@"; do if [ "$prev" = -o ]; then case "$a" in HostName=*) via="$(printf '%s' "$a" | cut -d= -f2-)" ;; esac; fi; prev="$a"; last="$a"; done
printf '%s\t%s\n' "$via" "$last" >> "$d/ssh-calls"
[ -f "$d/down" ] && exit 255
if [ "$last" = 'echo ok' ] && [ -f "$d/ok-left" ]; then
  n="$(cat "$d/ok-left")"; if [ "$n" -le 0 ]; then : > "$d/down"; exit 255; fi; echo "$((n - 1))" > "$d/ok-left"
fi
if [ "$via" = alias ]; then [ ! -f "$d/alias-down" ] || exit 255; else grep -qxF "$via" "$d/answers-at" 2>/dev/null || exit 255; fi
map() { printf '%s' "$1" | tr '\\' '/' | sed "s|^C:/FakeTemp|$d/remote|"; }
quoted() { printf '%s' "$last" | sed 's/^[^"]*"\([^"]*\)".*$/\1/'; }
case "$last" in
  'echo ok') echo ok ;;
  'hostname') printf '%s\r\n' "$(cat "$d/name")" ;;
  'echo %OS%') echo Windows_NT ;;
  'echo %TEMP%') echo 'C:\FakeTemp' ;;
  'git --exec-path') echo 'C:/Program Files/Git/mingw64/libexec/git-core' ;;
  *' --version') cat "$d/node-version" ;;
  *'bash.exe" echo there') echo there ;;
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
via=alias; prev=""
for a in "$@"; do if [ "$prev" = -o ]; then case "$a" in HostName=*) via="$(printf '%s' "$a" | cut -d= -f2-)" ;; esac; fi; prev="$a"; done
if [ "$via" = alias ]; then [ ! -f "$d/alias-down" ] || exit 255; else grep -qxF "$via" "$d/answers-at" 2>/dev/null || exit 255; fi
map() { case "$1" in *:C:/FakeTemp*) printf '%s' "$1" | sed "s|^[^:]*:C:/FakeTemp|$d/remote|" ;; *) printf '%s' "$1" ;; esac; }
dest=""; sources=""
while [ $# -gt 0 ]; do
  case "$1" in -q) shift ;; -o) shift; shift ;; *) [ -z "$dest" ] || sources="$sources
$dest"; dest="$1"; shift ;; esac
done
printf '%s\n' "$sources" | while IFS= read -r s; do [ -n "$s" ] || continue; cp "$(map "$s")" "$(map "$dest")" || exit 1; done
`;
// The node of this test, on both PCs (the other PC is asked for its version and gives the same).
const NODE = String.raw`#!/usr/bin/env bash
exec "$SANAD_TEST_REAL_NODE" "$@"
`;
// A real test file: it writes the folder it ran in, so each run is seen with its place (the copy on the other PC, a copy
// here, or the installed files).
const markTest = (marks, more = '') => `const fs = require('node:fs');
require('node:test')('marks the folder it ran in', () => { fs.appendFileSync(${JSON.stringify(marks + '/ran.txt')}, __dirname.split(require('node:path').sep).join('/') + '\\n'); });
${more}`;
const place = (dir) => {
  const where = dir.includes('/bin/remote/') ? 'there' : dir.includes('/live/claude/') ? 'live' : dir.includes('/stage/claude/') ? 'stage' : 'elsewhere';
  return `${where} ${dir.endsWith('/hooks/tests') ? 'hooks' : 'gate'}`;
};

// A live tree, a base and a candidate that changes the page a.md (editTest: and the gate test file, so the fast path runs
// it before the write); another PC is set (`config`: more lines of the [sanad] part of the global git config).
function fixture(t, { config = '', editTest = false } = {}) {
  const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-ask-'))));
  const base = root + '/base', cand = root + '/candidate', live = root + '/live', bin = root + '/bin', marks = root + '/marks', home = root + '/home';
  const put = (folder, rel, content) => { const target = path.join(folder, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };
  for (const d of [bin + '/remote', marks, home + '/.claude/scripts']) fs.mkdirSync(d, { recursive: true });
  for (const folder of [base, cand, live]) {
    put(folder, 'claude/hooks/tests/mark.test.cjs', markTest(marks));
    put(folder, 'claude/skills/gate/tests/mark.test.cjs', markTest(marks));
    put(folder, 'claude/skills/gate/reference/a.md', 'old text\n');
    for (const rel of ['scripts/install-lists.mjs', 'scripts/remote/remote-suites.sh', 'scripts/remote/skipped-files.mjs', 'skills/gate/scripts/test-machine-lock.mjs', 'skills/gate/scripts/is-main.mjs']) {
      put(folder, 'claude/' + rel, fs.readFileSync(path.join(top, rel), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  put(cand, 'claude/skills/gate/reference/a.md', 'new text\n');
  if (editTest) put(cand, 'claude/skills/gate/tests/mark.test.cjs', markTest(marks, '// edited with a.md\n'));
  const source = fs.readFileSync(installer, 'utf8').replaceAll('\r\n', '\n');
  const rootLine = 'C="$HOME/.claude"; A="$HOME/.agents/skills"; X="$HOME/.codex"';
  assert.equal(source.split(rootLine).length, 2);
  const script = home + '/.claude/scripts/workflow-install.sh';
  fs.writeFileSync(script, source.replace(rootLine, `C='${live}/claude'; A='${live}/agents/skills'; X='${live}/codex'`));
  fs.writeFileSync(root + '/gitconfig', `[sanad]\n\tremoteHost = ${HOST}\n${config}`);
  for (const [name, body] of [['ssh', FAKE_SSH], ['scp', FAKE_SCP], ['node', NODE]]) fs.writeFileSync(`${bin}/${name}`, body, { mode: 0o755 });
  const there = (name, body) => fs.writeFileSync(`${bin}/${name}`, body);
  there('saved-address', SAVED + '\n'); there('name', NAME); there('node-version', process.version + '\n');
  const report = root + '/review-report.md';
  fs.writeFileSync(report, 'The other engine read this release and found no wrong pass.\n');
  const env = { ...process.env, SANAD_E2E_RUN: 'none', SANAD_REPLAY: 'none', GIT_CONFIG_GLOBAL: root + '/gitconfig', GIT_CONFIG_NOSYSTEM: '1',
    SANAD_STATE_DIR: root + '/state', WORKFLOW_TYPESCRIPT_RUNNER: 'fixture', HOME: home, USERPROFILE: home,
    SANAD_FAKE_DIR: bin, SANAD_TEST_REAL_NODE: slash(process.execPath) };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' || ['NODE_TEST_CONTEXT', 'SANAD_INSTALL', 'SANAD_REVIEW', 'WORKFLOW_INSTALL_COPY'].includes(key) || key.startsWith('SANAD_SUITES')) delete env[key];
  }
  env.PATH = [bin, BASH.tools, process.env.PATH ?? process.env.Path].filter(Boolean).join(path.delimiter);
  const start = (args, extra = {}) => new Promise((resolve) => {
    const child = spawn(BASH.exe, args, { env: { ...env, ...extra }, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
    child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
    child.on('close', (status) => resolve({ status, stdout, stderr, all: stdout + stderr }));
  });
  const names = [];
  // Every background check an install started is waited for before the folder goes (a closed release only answers).
  t.after(async () => {
    for (const n of names) await start([script, 'wait', n]);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  });
  const text = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  const calls = () => text(bin + '/ssh-calls').split('\n').filter(Boolean);
  // Every live file (bytes) and folder: equal before and after = nothing changed.
  const snapshot = () => {
    const seen = {};
    const walk = (rel) => {
      for (const entry of fs.readdirSync(path.join(live, rel), { withFileTypes: true })) {
        const item = rel ? rel + '/' + entry.name : entry.name;
        if (entry.isDirectory()) { seen[item + '/'] = 'folder'; walk(item); } else seen[item] = fs.readFileSync(path.join(live, item)).toString('hex');
      }
    };
    walk('');
    return seen;
  };
  return {
    root, base, cand, live, bin, report, there, snapshot, calls,
    // The install with the review read before it (SANAD_REVIEW), so a release that passes closes as kept.
    run: (name, extra = {}) => { names.push(name); return start([script, cand, base, name], { SANAD_REVIEW: report, ...extra }); },
    wait: (name) => start([script, 'wait', name]),
    // A line the owner pastes, run by bash as it is; `name`: the release it installs, whose check is waited for at the end.
    paste: (line, name) => { if (name) names.push(name); return start(['-c', line]); },
    script: (args) => start([suitesScript, ...args]),
    config: (key) => spawnSync('git', ['config', '--global', '--get-all', key], { env, encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/).filter(Boolean),
    // The ways each "echo ok" went: alias, or the HostName it was given.
    tries: () => calls().filter((l) => l.endsWith('\techo ok')).map((l) => l.split('\t')[0]),
    ran: () => text(marks + '/ran.txt').split('\n').filter(Boolean).map(place),
    doc: () => text(live + '/claude/skills/gate/reference/a.md'),
    log: (name) => text(`${live}/claude/backups/${name}/check.log`),
  };
}

describe('the other PC is found, or the owner is asked', { concurrency: 4 }, () => {
  it('(a) the other PC keeps its name each time it answers; when its saved address fails, the install goes on through that name', async (t) => {
    const f = fixture(t);
    const first = await f.script(['reach', HOST]);
    assert.deepEqual([first.status, first.stdout], [0, `REACHED ${HOST}\n`], first.all);
    assert.deepEqual(f.config('sanad.remoteName'), [NAME], 'the name it gave is kept');
    // Its address changes: the saved one no longer answers, its name does.
    f.there('alias-down', ''); f.there('answers-at', NAME + '\n');
    const r = await f.run('by-name', { SANAD_INSTALL: 'whole' });
    assert.equal(r.status, 0, r.all);
    assert.doesNotMatch(r.stdout, /^ASK: /m);
    hasLine(r.stdout, `OTHER PC: ${HOST} answers at ${NAME}, not at its saved address`);
    hasLine(r.stdout, `SENT ${HOST} (at ${NAME})`);
    assert.deepEqual(f.tries(), ['alias', 'alias', NAME, 'alias', NAME], 'reach, then the install\'s question and its copy: each tries the saved address, then the name');
    assert.ok(f.ran().includes('there gate'), 'the gate suite ran on the other PC: ' + f.ran().join(', '));
    assert.equal(f.doc(), 'new text\n');
  });

  it('(b) neither its saved address nor its name answers: one ASK line, exit 6, no test started and nothing changed; the pasted command saves the new address, and the next install reaches the PC there', async (t) => {
    const f = fixture(t, { config: `\tremoteName = ${NAME}\n\tremoteAddress = ${NAME}.local\n\tremoteAddress = 10.20.40.31\n`, editTest: true });
    f.there('alias-down', ''); f.there('answers-at', MOVED + '\n');
    const before = f.snapshot();
    const r = await f.run('moved');
    assert.equal(r.status, 6, r.all);
    const asks = lines(r.stdout).filter((l) => l.startsWith('ASK'));
    assert.deepEqual(asks, [ASK(`${HOST} does not answer at its saved address (${SAVED}), by its name (${NAME}) or at sanad.remoteAddress (10.20.40.31)`,
      `SANAD_REVIEW=${f.report} ${HOW} ${f.cand} ${f.base} moved`)]);
    assert.deepEqual(f.tries(), ['alias', NAME, `${NAME}.local`, '10.20.40.31'], 'the saved address, the name, the name with .local, then each other sanad.remoteAddress, once each');
    assert.deepEqual(f.ran(), [], 'no test started: the edited test file of the change would have run before the write');
    assert.deepEqual(f.snapshot(), before, 'the live tree is byte for byte as before: no backup folder, the lock is freed');
    // The owner pastes the command with the new address.
    const save = /save it with: (git config --global --replace-all sanad\.remoteAddress <new address>) — /.exec(asks[0])[1].replace('<new address>', MOVED);
    const s = await f.paste(save);
    assert.equal(s.status, 0, s.all);
    assert.deepEqual(f.config('sanad.remoteAddress'), [MOVED], 'the new address replaces the old ones');
    // The same install again: it reaches the PC at that address, and so does its background check.
    const next = await f.run('moved');
    assert.equal(next.status, 0, next.all);
    assert.doesNotMatch(next.stdout, /^ASK/m);
    hasLine(next.stdout, `OTHER PC: ${HOST} answers at ${MOVED}, not at its saved address`);
    hasLine(next.stdout, BG('moved', `the gate suite on ${HOST}, the hook suite here`));
    assert.ok(f.ran().includes('stage gate'), 'the edited test ran before the write: ' + f.ran().join(', '));
    const w = await f.wait('moved');
    assert.equal(w.status, 0, w.all);
    assert.match(w.stdout, /^KEPT moved: both whole suites passed in the background/m);
    assert.doesNotMatch(w.stdout, /ran on this PC/);
    assert.ok(f.ran().includes('there gate'), 'the background check ran the gate suite on the other PC: ' + f.ran().join(', '));
    assert.equal(f.doc(), 'new text\n');
  });

  it('(c) SANAD_SUITES=here asks nothing: the "run on this PC" command of the ASK line, pasted as it is, installs, runs the suites here and says so', async (t) => {
    const f = fixture(t);
    f.there('down', '');
    const r = await f.run('asked');
    assert.equal(r.status, 6, r.all);
    const asks = lines(r.stdout).filter((l) => l.startsWith('ASK'));
    assert.deepEqual(asks, [ASK(`${HOST} does not answer at its saved address (${SAVED}); its name is not known yet`, `SANAD_REVIEW=${f.report} ${HOW} ${f.cand} ${f.base} asked`)]);
    const asked = f.calls().length;
    const runHere = /— or run on this PC: (.+)$/.exec(asks[0])[1];
    const p = await f.paste(runHere, 'asked');
    assert.equal(p.status, 0, p.all);
    assert.doesNotMatch(p.stdout, /^ASK/m);
    hasLine(p.stdout, BG('asked', 'on this PC, one after the other'));
    const w = await f.wait('asked');
    assert.equal(w.status, 0, w.all);
    inOrder(w.stdout, ['SUITES: ran on this PC — SANAD_SUITES=here', /^KEPT asked: both whole suites passed in the background/]);
    assert.equal(f.calls().length, asked, 'nothing more was asked of the other PC');
    assert.deepEqual(f.ran(), ['live hooks', 'live gate']);
    assert.equal(f.doc(), 'new text\n');
  });

  it('(d) the other PC stops answering after the install: the background check runs the suites here, and wait says so in one line before KEPT', async (t) => {
    const f = fixture(t);
    f.there('ok-left', '1');   // it answers the install's question, and then no more
    const r = await f.run('lost-after');
    assert.equal(r.status, 0, r.all);
    assert.doesNotMatch(r.stdout, /^ASK/m);
    hasLine(r.stdout, BG('lost-after', `the gate suite on ${HOST}, the hook suite here`));
    const w = await f.wait('lost-after');
    assert.equal(w.status, 0, w.all);
    const why = `${HOST} does not answer at its saved address (${SAVED}) or by its name (${NAME})`;
    inOrder(w.stdout, [`SUITES: ran on this PC — ${why}`, /^KEPT lost-after: both whole suites passed in the background/]);
    hasLine(f.log('lost-after'), `SUITES: in the background on this PC, one after the other — ${why}`);
    assert.deepEqual(f.ran(), ['live hooks', 'live gate'], 'both whole suites ran on this PC');
    assert.deepEqual(f.tries(), ['alias', 'alias', NAME, `${NAME}.local`], 'the check tried the saved address, then the name the install kept');
  });
});
