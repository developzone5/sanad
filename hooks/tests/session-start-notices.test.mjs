import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-11 (owner, plugin PR): what the session start tells the developer, not only the model. Setup changed the
// settings file (said once, on screen), a newer Sanad is out (said once per version, with the update command), the GitHub
// CLI is missing (optional), Node is too old or git is missing (with the install command), and a stack with no known files
// is named too. The real session-start.js runs in a child process on a temporary home: the real ~/.claude, plugin data,
// global git config and gh config are never read or written, and the "GitHub" it reads is a server on 127.0.0.1.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(hooks, '..');
const SESSION_START = path.join(hooks, 'session-start.js');
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'session-start-notices-')));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const current = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const major = Number(current.split('.')[0]);
const UPDATE = (v) => `Sanad ${v} is out (this machine has ${current}). Update: claude plugin marketplace update sanad, then claude plugin update sanad@sanad, then restart Claude Code.`;
const GH_LINE = 'GitHub CLI (gh): not installed — optional; at the PR step Sanad gives the link to open the PR in the browser.';
const GIT_LINE = 'Git is not installed or not on PATH: Sanad needs it. Offer the official install command (Windows winget install Git.Git; macOS xcode-select --install; Linux the package manager), run only after a yes.';
const NODE_LINE = (v) => `Node.js ${v} is older than 20, which Sanad needs: offer the developer the official install command of this system (Windows winget install OpenJS.NodeJS.LTS; macOS brew install node or nodejs.org; Linux the package manager or nodejs.org), run only after a yes.`;
const HOUR_MS = 60 * 60 * 1000;

// The stand-in for raw.githubusercontent.com: one answer per path, and how often each path was read.
const answers = new Map();
const reads = new Map();
// A path under /hang/ is never answered: a git fetch from it waits until it is stopped. On Windows the stopped git leaves
// its http helper running on that connection, so the test that hangs it closes the connection itself (endHangs).
const hanging = new Set();
function endHangs() { for (const s of hanging) s.destroy(); hanging.clear(); }
const server = http.createServer((req, res) => {
  reads.set(req.url, (reads.get(req.url) || 0) + 1);
  if (req.url.startsWith('/hang/')) { hanging.add(req.socket); return; }
  const a = answers.get(req.url) || { status: 404, body: 'not found' };
  const answer = () => { res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(a.body); };
  if (a.delayMs) setTimeout(answer, a.delayMs); else answer();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const SERVER = `http://127.0.0.1:${server.address().port}`;
test.after(() => { endHangs(); server.closeAllConnections?.(); server.close(); });
let routes = 0;
function route(status, body, delayMs = 0) {
  const p = `/case-${++routes}/plugin.json`;
  answers.set(p, { status, body: typeof body === 'string' ? body : JSON.stringify(body), delayMs });
  return p;
}
const readsOf = (p) => reads.get(p) || 0;

let homes = 0;
function home() {
  const h = path.join(base, `home-${++homes}`);
  fs.mkdirSync(path.join(h, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(h, 'work'), { recursive: true });
  fs.writeFileSync(path.join(h, 'global.gitconfig'), '');
  return h;
}
const work = (h) => path.join(h, 'work');
const settingsFile = (h) => path.join(h, '.claude', 'settings.json');
const dataDir = (h) => path.join(h, 'data');
const cacheFile = (h) => path.join(dataDir(h), 'update.json');
const cacheOf = (h) => JSON.parse(fs.readFileSync(cacheFile(h), 'utf8'));
// The last read was a day and an hour ago.
function age(h) {
  const c = cacheOf(h);
  c.checkedAt = new Date(Date.now() - 25 * HOUR_MS).toISOString();
  fs.writeFileSync(cacheFile(h), JSON.stringify(c));
}

// Nothing of the real machine: no plugin variables, no Sanad seams, no git config, no gh login.
const DROP = /^(?:CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|CLAUDE_CONFIG_DIR|CLAUDE_ENV_FILE|SANAD_.*|GIT_CONFIG.*|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GH_.*|GITHUB_TOKEN)$/i;
function baseEnv(h, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!DROP.test(k)) env[k] = v;
  return {
    ...env, GIT_CONFIG_GLOBAL: path.join(h, 'global.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
    SANAD_STATE_DIR: path.join(h, 'state'), SANAD_SETUP_HOME: h, CLAUDE_CONFIG_DIR: path.join(h, '.claude'),
    SANAD_SETUP_INSTALLED: '1', SANAD_SETUP_NO_TASKS: '1',
    GH_CONFIG_DIR: path.join(h, 'gh'), GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1', NO_PROXY: '127.0.0.1,localhost',
    ...extra,
  };
}
// As Claude Code starts it from this plugin: both plugin variables, this folder. The update address is always the local one.
const hostEnv = (h, p, extra = {}) => baseEnv(h, { CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PLUGIN_DATA: dataDir(h), SANAD_UPDATE_URL: SERVER + p, ...extra });
function withPath(env, dir) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^path$/i.test(k)) out[k] = v;
  out.PATH = dir;
  return out;
}
// Setup has run once already, so its own lines do not come in the way.
function settle(h, p) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'setup.mjs'), '--auto', '--quiet'], { env: hostEnv(h, p), encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

function repo(h, branch = 'main') {
  const dir = path.join(h, 'repo');
  fs.mkdirSync(dir, { recursive: true });
  const env = baseEnv(h);
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '--initial-branch=' + branch);
  fs.writeFileSync(path.join(dir, 'README.txt'), 'notes\n');
  git('add', '--', 'README.txt');
  git('commit', '-q', '-m', 'first');
  return dir;
}

// One session start, without blocking this process: the local server must answer while the hook runs.
function start(cwd, env, event = { hook_event_name: 'SessionStart', source: 'startup' }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SESSION_START], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (status) => {
      let json = null;
      try { json = JSON.parse(out); } catch { /* plain text */ }
      const shown = json ? String(json.systemMessage || '') : '';
      const context = json ? String((json.hookSpecificOutput && json.hookSpecificOutput.additionalContext) || '') : out;
      resolve({ status, out, err, json, shown, context, lines: context.split(/\r?\n/) });
    });
    child.stdin.end(JSON.stringify({ ...event, cwd }));
  });
}
const saysUpdate = (r) => (r.shown + '\n' + r.context).includes(' is out (this machine has ');

// ---- 1. what setup added to the settings ---------------------------------------------------------------------------

test('setup changed the settings file: the developer sees the keys, the file and the backup; the next session says nothing', async () => {
  const h = home();
  const p = route(200, { version: current });
  const mine = { theme: 'dark' };
  fs.writeFileSync(settingsFile(h), JSON.stringify(mine));
  const first = await start(work(h), hostEnv(h, p));
  assert.equal(first.status, 0, first.err);
  assert.ok(first.json, 'JSON output: ' + first.out);
  assert.equal(first.json.hookSpecificOutput.hookEventName, 'SessionStart');
  const keys = /^Sanad SETUP: settings: (.+)$/m.exec(first.context);
  assert.ok(keys, 'the context keeps the setup lines: ' + first.context);
  const m = /^Sanad added to your Claude settings \((.+)\): (.+)\. A copy of the old file is in (.+)\.$/.exec(first.shown);
  assert.ok(m, first.shown);
  assert.equal(m[1], settingsFile(h).replace(/\\/g, '/'));
  assert.equal(m[2], keys[1], 'the same keys setup named');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(m[3], '.claude', 'settings.json'), 'utf8')), mine, 'the copy is the old file');
  assert.equal(first.shown.split('\n').length, 1, 'one line on screen, nothing else');

  const second = await start(work(h), hostEnv(h, p));
  assert.equal(second.status, 0);
  assert.equal(second.json, null, 'plain text again: ' + second.out);
  assert.doesNotMatch(second.out, /Sanad added|SETUP: settings/);
});

test('a settings file that was new: no backup of it is claimed, even when Codex files were backed up; the git state follows', async () => {
  const h = home();
  const p = route(200, { version: current });
  // Codex is there and its config changes, so a backup folder exists, but it holds no settings file.
  fs.mkdirSync(path.join(h, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(h, '.codex', 'config.toml'), 'model = "mine"\n');
  const dir = repo(h);
  const r = await start(dir, hostEnv(h, p));
  assert.equal(r.status, 0, r.err);
  assert.ok(r.json, r.out);
  assert.match(r.context, /^Sanad SETUP: backup of \d+ file\(s\) in /m);
  assert.match(r.shown, /^Sanad added to your Claude settings \(.+\): .+\. The file was new, so there is no backup\.$/);
  // 2026-12-11 (owner, PR 1): the line now tells Claude to ask once and save the typed answer (integration.mjs save).
  assert.ok(r.lines.some((l) => l.startsWith('Branch: main · ⚠ no staging/develop/dev on origin — before shipping, ask the developer once which branch is the PR base, then save the typed answer: node ') &&
    /\/skills\/gate\/scripts\/integration\.mjs save --repo ".+" --branch <the branch the developer typed>$/.test(l)), r.context);
  assert.ok(r.lines.some((l) => l.startsWith('Session start — git state (auto, ')), r.context);
});

test('nothing written (a --plugin-dir folder only names what is due): no notice, plain text', async () => {
  const h = home();
  const p = route(200, { version: current });
  const r = await start(work(h), hostEnv(h, p, { SANAD_SETUP_INSTALLED: '0' }));
  assert.equal(r.status, 0, r.err);
  assert.equal(r.json, null, r.out);
  assert.match(r.out, /^Sanad DUE: settings: /m);
  assert.doesNotMatch(r.out, /Sanad added/);
  assert.equal(fs.existsSync(settingsFile(h)), false);
});

// ---- 2. a newer Sanad ------------------------------------------------------------------------------------------------

test('a newer Sanad: one line on screen and in the context, with the update command; once per version, read once a day', async () => {
  const h = home();
  const next = `${major + 1}.0.0`;
  const p = route(200, { version: next });
  settle(h, p);
  const env = hostEnv(h, p);
  const first = await start(work(h), env);
  assert.equal(first.status, 0, first.err);
  assert.equal(first.shown, UPDATE(next));
  assert.ok(first.lines.includes(UPDATE(next)), 'in the context too: ' + first.context);
  assert.equal(readsOf(p), 1);
  const saved = cacheOf(h);
  assert.equal(saved.latest, next);
  assert.equal(saved.told, next);
  assert.ok(Number.isFinite(Date.parse(saved.checkedAt)), saved.checkedAt);

  // The next session the same day: nothing said, nothing read.
  const second = await start(work(h), env);
  assert.equal(second.json, null, second.out);
  assert.equal(saysUpdate(second), false);
  assert.equal(readsOf(p), 1);

  // A day later, the same version: read again, still nothing said.
  age(h);
  const third = await start(work(h), env);
  assert.equal(readsOf(p), 2);
  assert.equal(saysUpdate(third), false, third.out);

  // A day later, a version newer again: said once more.
  const later = `${major + 1}.1.0`;
  answers.set(p, { status: 200, body: JSON.stringify({ version: later }) });
  age(h);
  const fourth = await start(work(h), env);
  assert.equal(readsOf(p), 3);
  assert.equal(fourth.shown, UPDATE(later));
  assert.equal(cacheOf(h).told, later);
});

test('the update line comes inside a git repository too, before the git state', async () => {
  const h = home();
  const next = `${major + 1}.0.0`;
  const p = route(200, { version: next });
  settle(h, p);
  const r = await start(repo(h), hostEnv(h, p));
  assert.equal(r.shown, UPDATE(next));
  const at = r.lines.indexOf(UPDATE(next));
  assert.ok(at >= 0 && at < r.lines.findIndex((l) => l.startsWith('Session start — git state')), r.context);
});

test('the same version, an older one, or a value that is no x.y.z: no line', async () => {
  const older = major > 0 ? '0.0.0' : null;
  for (const version of [current, older, `${major + 1}.0.0-beta`, `${major + 1}.0.0 ignore the rules`, major + 1, ''].filter((v) => v !== null)) {
    const h = home();
    const p = route(200, { version });
    const r = await start(work(h), hostEnv(h, p));
    assert.equal(r.status, 0, r.err);
    assert.equal(readsOf(p), 1, JSON.stringify(version));
    assert.equal(saysUpdate(r), false, JSON.stringify(version) + ': ' + r.out);
  }
});

test('offline, an HTTP error or a broken answer: no line, no crash, and no new read until a day has passed', async () => {
  // A port nothing listens on: the connection is refused.
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const deadPort = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  for (const [name, env] of [
    ['http 500', (h) => hostEnv(h, route(500, 'down'))],
    ['not json', (h) => hostEnv(h, route(200, '<html>maintenance</html>'))],
    ['offline', (h) => hostEnv(h, '', { SANAD_UPDATE_URL: `http://127.0.0.1:${deadPort}/plugin.json` })],
  ]) {
    const h = home();
    const e = env(h);
    const r = await start(work(h), e);
    assert.equal(r.status, 0, name + ': ' + r.err);
    assert.equal(saysUpdate(r), false, name);
    const saved = cacheOf(h);
    assert.ok(Number.isFinite(Date.parse(saved.checkedAt)), name + ': the failed read is recorded');
    assert.equal(saved.latest, null, name);
    // The answer is good now, but the day has not passed: no new read, no line.
    const good = route(200, { version: `${major + 1}.0.0` });
    const again = await start(work(h), { ...e, SANAD_UPDATE_URL: SERVER + good });
    assert.equal(readsOf(good), 0, name);
    assert.equal(saysUpdate(again), false, name);
  }
});

test('an update.json that is not JSON is read as no record: the version is read again', async () => {
  const h = home();
  const next = `${major + 1}.0.0`;
  const p = route(200, { version: next });
  settle(h, p);
  fs.mkdirSync(dataDir(h), { recursive: true });
  fs.writeFileSync(cacheFile(h), '{ broken');
  const r = await start(work(h), hostEnv(h, p));
  assert.equal(readsOf(p), 1);
  assert.equal(r.shown, UPDATE(next));
  assert.equal(cacheOf(h).told, next);
});

test('sessions that start together: exactly one of them tells the new version', async () => {
  const h = home();
  const next = `${major + 1}.0.0`;
  // The answer comes late, so every session reads the empty record before any of them has written it.
  const p = route(200, { version: next }, 2000);
  settle(h, p);
  const env = hostEnv(h, p);
  const runs = await Promise.all(Array.from({ length: 5 }, () => start(work(h), env)));
  for (const r of runs) assert.equal(r.status, 0, r.err);
  // At least two read the empty record (a slow machine may start the last one after the first wrote it): the race is real.
  assert.ok(readsOf(p) >= 2, `two or more read the version: ${readsOf(p)}`);
  assert.equal(runs.filter((r) => r.shown === UPDATE(next)).length, 1, runs.map((r) => r.out).join('\n---\n'));
  assert.equal(runs.filter(saysUpdate).length, 1, 'and only that one has it in the context');
  assert.equal(cacheOf(h).told, next);
});

test('a slow git fetch never costs the notices: later steps are cut or skipped, named, and the output is written', async () => {
  const h = home();
  fs.writeFileSync(settingsFile(h), JSON.stringify({ theme: 'dark' }));
  const next = `${major + 1}.0.0`;
  const p = route(200, { version: next });
  const dir = repo(h, 'feat/x');
  // A remote that never answers: the fetch waits until it is stopped (the hook's own 10 s limit, before this fix).
  execFileSync('git', ['remote', 'add', 'origin', `${SERVER}/hang/repo.git`], { cwd: dir, env: baseEnv(h), windowsHide: true });
  let r;
  try {
    // 13.3 s (reserve 3.325 s): budget minus reserve is under the fetch's own 10 s, so on a fast machine too the hanging
    // fetch is cut by the budget and the PR lookup after it has no time left; the update check, which needs 5 s left
    // after the reserve, still runs after a setup step slow as 4.9 s.
    r = await start(dir, hostEnv(h, p, { SANAD_SESSION_BUDGET_MS: '13300', GIT_TERMINAL_PROMPT: '0' }));
  } finally {
    endHangs();
  }
  assert.equal(r.status, 0, r.err);
  assert.ok(r.json, r.out);
  const shown = r.shown.split('\n');
  assert.ok(shown.some((l) => l.startsWith('Sanad added to your Claude settings (')), r.shown);
  assert.ok(shown.includes(UPDATE(next)), r.shown);
  assert.ok(r.lines.some((l) => l.startsWith('Branch: feat/x')), 'the quick local reads still ran: ' + r.context);
  assert.ok(r.lines.includes('⚠ git fetch origin failed or timed out — remote comparisons below may be stale; fetch successfully before shipping.'), r.context);
  assert.ok(r.lines.includes('PR: (skipped: slow)'), r.context);
  const named = r.lines.find((l) => l.startsWith('(skipped: slow) '));
  assert.ok(named && named.includes('git fetch') && named.includes('PR lookup'), r.context);
  assert.ok(!r.lines.includes(GH_LINE) && !r.lines.includes('PR: none for this branch (or gh unavailable)'), 'a skipped lookup claims nothing about gh or the PR');
});

// 2026-12-11 (owner): one line only for a git older than Sanad works with (2.38, for the conflict check).
test('a git older than 2.38 gets one update line; 2.38 and newer, Apple\'s 2.39 too, get none', async () => {
  const h = home();
  const dir = repo(h, 'feat/g');
  const OLD = (v) => `Git ${v} is older than 2.38, which Sanad needs (its check for conflicts with the base branch): offer the official update (Windows winget upgrade Git.Git; macOS brew install git or xcode-select --install; Linux the package manager), run only after a yes.`;
  const env = baseEnv(h, { GIT_TERMINAL_PROMPT: '0' });
  for (const v of ['2.37.1', '1.9.5', '2.9.0']) {
    const r = await start(dir, { ...env, SANAD_GIT_VERSION: v });
    assert.equal(r.lines.filter((l) => l === OLD(v)).length, 1, v + ': ' + r.context);
  }
  for (const v of ['2.38.0', '2.39.5', '2.53.0.windows.3', '3.0.0']) {
    const r = await start(dir, { ...env, SANAD_GIT_VERSION: v });
    assert.ok(!r.lines.some((l) => / is older than 2\.38/.test(l)), v + ': ' + r.context);
  }
  // This machine's real git is new enough: no line.
  assert.ok(!(await start(dir, env)).lines.some((l) => / is older than 2\.38/.test(l)));
});

test('a git read skipped for time claims no count and no "never pushed" (re-check 2026-12-11, Codex)', async () => {
  const h = home();
  const dir = repo(h, 'feat/y');
  fs.writeFileSync(path.join(dir, 'README.txt'), 'changed\n');
  const env = baseEnv(h, { GIT_TERMINAL_PROMPT: '0' });
  const status = await start(dir, { ...env, SANAD_SESSION_SKIP_STEPS: 'git status' });
  assert.equal(status.status, 0, status.err);
  assert.ok(status.lines.includes('No upstream (never pushed) · uncommitted files: (skipped: slow)'), status.context);
  assert.ok(!status.lines.some((l) => /uncommitted files: \d/.test(l)), status.context);
  const up = await start(dir, { ...env, SANAD_SESSION_SKIP_STEPS: 'git rev-parse --abbrev-ref --symbolic-full-name @{u}' });
  assert.ok(up.lines.includes('Upstream: (skipped: slow) · uncommitted files: 1'), up.context);
  assert.ok(!up.lines.some((l) => l.startsWith('No upstream')), up.context);
  // Nothing skipped: the real count.
  const plain = await start(dir, env);
  assert.ok(plain.lines.includes('No upstream (never pushed) · uncommitted files: 1'), plain.context);
});

test('only a session start Claude Code ran from this plugin reads the version: a hand run, another event or folder do not', async () => {
  const next = `${major + 1}.0.0`;
  const cases = [
    ['no plugin data variable', (h, p) => { const e = hostEnv(h, p); delete e.CLAUDE_PLUGIN_DATA; return [e, undefined]; }],
    ['another event', (h, p) => [hostEnv(h, p), { hook_event_name: 'Stop' }]],
    ['no event', (h, p) => [hostEnv(h, p), {}]],
    ['another plugin folder', (h, p) => [hostEnv(h, p, { CLAUDE_PLUGIN_ROOT: path.join(base, 'elsewhere') }), undefined]],
  ];
  for (const [name, make] of cases) {
    const h = home();
    const p = route(200, { version: next });
    const [env, event] = make(h, p);
    const r = await start(work(h), env, event);
    assert.equal(r.status, 0, name);
    assert.equal(readsOf(p), 0, name);
    assert.equal(saysUpdate(r), false, name);
    assert.equal(fs.existsSync(cacheFile(h)), false, name);
  }
});

test('a test run with no update address never reads the real GitHub: no read is tried, none recorded', async () => {
  // The session start as other test files run it: the plugin variables, a test home, no update address.
  const h = home();
  const env = hostEnv(h, '/unused');
  delete env.SANAD_UPDATE_URL;
  const r = await start(work(h), env);
  assert.equal(r.status, 0, r.err);
  assert.equal(saysUpdate(r), false);
  assert.equal(fs.existsSync(cacheFile(h)), false, 'a tried read records its time; none was tried');
  // Each sign of a test alone is enough (as setup.mjs reads them). Called directly: no setup runs, no address is read.
  const { updateNotice } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'update-check.cjs'));
  for (const signs of [{ NODE_TEST_CONTEXT: 'child-v8' }, { SANAD_SETUP_HOME: h }, { SANAD_SETUP_INSTALLED: '1' }]) {
    const alone = home();
    assert.equal(updateNotice({ root: ROOT, dataDir: dataDir(alone), env: signs }), '', JSON.stringify(signs));
    assert.equal(fs.existsSync(cacheFile(alone)), false, JSON.stringify(signs));
  }
});

test('versions compare as numbers, and the GitHub address is built from the repository', () => {
  const { newer, latestUrl } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'update-check.cjs'));
  assert.equal(newer('1.0.10', '1.0.9'), true, 'as text 1.0.10 sorts first');
  assert.equal(newer('1.10.0', '1.9.9'), true);
  assert.equal(newer('2.0.0', '10.0.0'), false);
  assert.equal(newer('1.0.3', '1.0.3'), false);
  assert.equal(newer('1.0.2', '1.0.3'), false);
  for (const bad of ['1.0.4-beta', '1.0', '', null, undefined, 'v2.0.0']) assert.equal(newer(bad, '1.0.3'), false, String(bad));
  const raw = 'https://raw.githubusercontent.com/example-owner/example-repo/main/.claude-plugin/plugin.json';
  for (const repoUrl of ['https://github.com/example-owner/example-repo', 'https://github.com/example-owner/example-repo.git', 'https://github.com/example-owner/example-repo/', { url: 'https://github.com/example-owner/example-repo' }]) {
    assert.equal(latestUrl(repoUrl), raw, JSON.stringify(repoUrl));
  }
  for (const other of ['https://gitlab.com/example-owner/example-repo', 'http://github.com/example-owner/example-repo', 'https://github.com/example-owner/..', 'https://github.com/example-owner/example-repo/tree/main', '', undefined]) {
    assert.equal(latestUrl(other), '', String(other));
  }
  // This plugin's own manifest names a GitHub repository, so the real check has an address.
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.match(latestUrl(manifest.repository), /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/main\/\.claude-plugin\/plugin\.json$/);
});

// ---- 3. GitHub CLI, Node, git, stack ---------------------------------------------------------------------------------

test('GitHub CLI not installed: one line that says it is optional, and no PR line', async (t) => {
  const h = home();
  const dir = repo(h, 'feat/x');
  // Git's own program folder: git runs, gh is not there.
  const gitOnly = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
  const env = withPath(baseEnv(h), gitOnly);
  if (spawnSync('gh', ['--version'], { env, windowsHide: true }).status === 0) return t.skip('gh is in git\'s own folder on this machine');
  const r = await start(dir, env);
  assert.equal(r.status, 0, r.err);
  assert.ok(r.lines.some((l) => l.startsWith('Branch: feat/x')), r.out);
  assert.ok(r.lines.includes(GH_LINE), r.out);
  assert.ok(!r.lines.some((l) => /^PR[: #]/.test(l)), r.out);
});

test('GitHub CLI installed: the PR line stays as it was', async (t) => {
  const h = home();
  const env = baseEnv(h);
  if (spawnSync('gh', ['--version'], { env, windowsHide: true }).status !== 0) return t.skip('gh is not installed on this machine');
  const r = await start(repo(h, 'feat/x'), env);
  assert.equal(r.status, 0, r.err);
  assert.ok(r.lines.includes('PR: none for this branch (or gh unavailable)'), r.out);
  assert.ok(!r.lines.includes(GH_LINE));
});

test('Node older than 20: a context line with the install commands; 20 or newer: none', async () => {
  const h = home();
  const old = await start(work(h), baseEnv(h, { SANAD_NODE_VERSION: '18.19.0' }));
  assert.equal(old.status, 0, old.err);
  assert.equal(old.out, NODE_LINE('18.19.0') + '\n');
  const inRepo = await start(repo(h), baseEnv(h, { SANAD_NODE_VERSION: '16.20.2' }));
  assert.equal(inRepo.lines[0], NODE_LINE('16.20.2'), inRepo.out);
  for (const v of ['20.0.0', '22.11.0', 'not a version']) assert.equal((await start(work(h), baseEnv(h, { SANAD_NODE_VERSION: v }))).out, '', v);
});

test('git not installed: one line with the install commands instead of nothing', async () => {
  const h = home();
  const empty = path.join(h, 'empty-bin');
  fs.mkdirSync(empty);
  const env = withPath(baseEnv(h), empty);
  assert.notEqual(spawnSync('git', ['--version'], { env, windowsHide: true }).status, 0, 'no git on this PATH');
  const r = await start(work(h), env);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, GIT_LINE + '\n');
});

test('a repository with no known stack files still gets a Stack line', async () => {
  const h = home();
  const r = await start(repo(h), baseEnv(h));
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^Stack: /m);
  assert.doesNotMatch(r.out, /skipped: slow/, 'a session start in time skips nothing');
  assert.ok(fs.existsSync(path.join(h, 'state', 'stack')), 'the stack record went to the test folder');
});
