// 2026-12-02 (owner, the last faults of test 7, task 3): the browser check never waits for nothing. Test 7 spent four
// minutes starting the app and the container engine for a check that had no accounts record and could not run.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main } from '../scripts/sanad.mjs';
import { STEPS } from '../scripts/steps.mjs';
import { bashEnv, gitBash } from '../scripts/git-bash.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';
import { siteFile } from '../scripts/browser-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'browser-check.mjs');
const webScript = path.join(here, '..', '..', '..', 'scripts', 'remote', 'remote-web.sh');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-start-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let cases = 0;

// A repository with a remote app start that is a stand-in: it writes down that it ran.
// 2026-12-11 (owner, PR 1 item 3): `asked` records that the owner asked for the second PC in the task; without it the
// saved host starts nothing there.
function fixture({ record = true, web = 'echo "READY http://localhost:1"', url = 'http://localhost:1', remote = true, asked = false } = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'Shop'), notes = path.join(dir, 'notes'), state = path.join(dir, 'state'), tool = path.join(dir, 'tool');
  for (const d of [repo, notes, path.join(state, 'browser-sites')]) fs.mkdirSync(d, { recursive: true });
  const gitconfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_BROWSER_TOOL_DIR: tool, SANAD_REMOTE_WEB: path.join(dir, 'web.sh') };
  delete env.CLAUDE_CODE_SESSION_ID;
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env, windowsHide: true }).trim();
  git('init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  git('add', 'a.js'); git('commit', '-q', '-m', 'base'); git('checkout', '-q', '-b', 'feat');
  if (remote) { git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteWebUp', 'START'); git('config', 'sanad.remoteWebPorts', '1'); }
  if (remote && asked) askSecondPc(repo, { state, notes });
  fs.writeFileSync(env.SANAD_REMOTE_WEB, `#!/usr/bin/env bash\necho "$*" >> "$(dirname "$0")/web-ran"\n${web}\n`);
  if (record) fs.writeFileSync(siteFile(repo, '', { SANAD_STATE_DIR: state }),JSON.stringify({ url, login: { path: '/login', user: '#u', password: '#p', submit: '#go' }, accounts: { Teacher: { user: 't', password: 'secret-word' } } }));
  // A browser tool that starts no browser: the run goes as far as the app's start.
  fs.mkdirSync(path.join(tool, 'node_modules', 'playwright-core'), { recursive: true });
  fs.writeFileSync(path.join(tool, 'package.json'), '{}');
  fs.writeFileSync(path.join(tool, 'node_modules', 'playwright-core', 'index.js'), 'exports.chromium = { launch: async () => { if (process.env.BS_BROWSER) return { close: async () => {} }; throw new Error("no browser here"); } };\n');
  const plan = () => fs.writeFileSync(path.join(notes, 'browser-plan.json'), JSON.stringify({ pages: ['/x'], roles: ['Teacher'] }));
  const run = (more = [], extra = {}) => new Promise((done) => {
    const c = spawn(process.execPath, [script, 'run', '--notes', notes, '--repo', repo, ...more], { env: { ...env, ...extra }, windowsHide: true });
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (status) => done({ status, out, err }));
  });
  const started = () => fs.existsSync(path.join(dir, 'web-ran'));
  return { dir, repo, notes, state, env, git, plan, run, started, md: () => fs.readFileSync(path.join(notes, 'browser.md'), 'utf8') };
}
const BROWSER = { BS_BROWSER: '1' };

test('no accounts record: one line, exit 3, no plan asked, and the app is not started', async () => {
  const fx = fixture({ record: false });
  fs.writeFileSync(path.join(fx.notes, 'browser.json'), '{"rows":[{"passed":true}]}');
  const r = await fx.run();
  assert.equal(r.status, 3, r.out + r.err);
  assert.equal(r.out, 'browser check: not done — no accounts record for Shop\n');
  assert.equal(r.err, '');
  assert.equal(fx.started(), false, 'no app start');
  assert.equal(fx.md(), 'browser check: not done — no accounts record for Shop\n');
  assert.equal(fs.existsSync(path.join(fx.notes, 'browser.json')), false, 'an older pass is gone');
});

test('a record and an app that does not start: one line with the reason, exit 3', async () => {
  const fx = fixture({ asked: true, web: 'echo "NOTE: the container engine on pc2 is not running; opening it"; echo "DOCKER-DOWN: the container engine on pc2 did not start within 60s. Ask the user to open it there."; exit 6' });
  fx.plan();
  const r = await fx.run([], BROWSER);
  assert.equal(r.status, 3, r.out + r.err);
  assert.equal(r.out, 'browser check: not done — the app did not start: DOCKER-DOWN: the container engine on pc2 did not start within 60s. Ask the user to open it there.\n');
  assert.match(fx.md(), /^browser check: not done — the app did not start: DOCKER-DOWN/);
  assert.equal(fx.started(), true);
});

test('no browser on this PC: the app is not started either; a running app given by --url is not started again', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fx = fixture();
  fx.plan();
  const r = await fx.run();
  assert.equal(r.status, 3, r.out + r.err);
  assert.match(r.out, /^browser check: not done — no Edge or Chrome could start/);
  assert.equal(fx.started(), false);
  // A started app: its READY line is printed, then the rows run (the stand-in browser fails the row, never the start).
  const up = fixture({ asked: true });
  up.plan();
  assert.match((await up.run([], BROWSER)).out, /^READY http:\/\/localhost:1$/m);
  assert.equal(up.started(), true);
  const server = http.createServer((q, s) => s.end('ok'));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const own = fixture({ url });
    own.plan();
    const o = await own.run(['--url', url], BROWSER);
    assert.equal(own.started(), false);
    assert.doesNotMatch(o.out, /the app does not answer|did not start/);
  } finally { server.close(); }
});

test('no test machine and no app at the address: the line says so at once', async () => {
  const fx = fixture({ remote: false, url: 'http://127.0.0.1:9' });
  fx.plan();
  const r = await fx.run([], BROWSER);
  assert.equal(r.status, 3, r.out + r.err);
  assert.match(r.out, /^browser check: not done — the app does not answer at http:\/\/127\.0\.0\.1:9/);
  assert.equal(r.out.trim().split('\n').length, 1);
});

test('the browser check gives the test machine 60 s to open its container engine; another caller keeps its own wait', () => {
  const run = (wait) => {
    const dir = path.join(root, 'web-' + (++cases)), bin = path.join(dir, 'bin'), repo = path.join(dir, 'repo');
    for (const d of [bin, repo]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(bin, 'ssh'), '#!/usr/bin/env bash\ncase "${@: -1}" in "echo ok") echo ok ;; esac\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sync.sh'), 'echo "SYNCED pc2:C:/x 1 tree 2"\n');
    fs.writeFileSync(path.join(bin, 'preflight.sh'), 'echo "DOCKER-DOWN: waited ${PREFLIGHT_WAIT_SECONDS:-240}s"; exit 6\n');
    fs.writeFileSync(path.join(dir, 'gitconfig'), '[sanad]\n\tremoteHost = pc2\n\tremoteWebUp = START\n\tremoteWebPorts = 39433\n\tremoteAppUp = up\n');
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    askSecondPc(repo, { state: dir });   // 2026-12-11 (PR 1 item 3): the owner asked for the second PC in this task
    const env = { ...bashEnv(), GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: dir.replaceAll('\\', '/'), REMOTE_WEB_SYNC: path.join(bin, 'sync.sh'), REMOTE_WEB_PREFLIGHT: path.join(bin, 'preflight.sh') };
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    env[key] = bin + path.delimiter + env[key];
    delete env.PREFLIGHT_WAIT_SECONDS;
    if (wait) env.PREFLIGHT_WAIT_SECONDS = wait;
    try { return execFileSync(gitBash().exe, [webScript, 'start'], { cwd: repo, env, encoding: 'utf8', windowsHide: true }); } catch (e) { return String(e.stdout); }
  };
  assert.match(run(''), /DOCKER-DOWN: waited 60s/);
  assert.match(run('5'), /DOCKER-DOWN: waited 5s/);
  const preflight = fs.readFileSync(path.join(path.dirname(webScript), 'remote-preflight.sh'), 'utf8');
  assert.match(preflight, /MAX="\$\{PREFLIGHT_WAIT_SECONDS:-240\}"/, 'every other caller keeps 240 s');
});

const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'b', size: 'small', sides: [{ name: 'page', test: 'x' }] };
test('the ready step prints no app start: without a record one line and no command, with one the run alone', () => {
  const ready = STEPS.find((s) => s.id === 'ready');
  const text = (f) => ready.lines(ctx, f).map((l) => l.text).join('\n');
  // 2026-12-12 (PR 3 item 6, D8): the one line and no command only after the owner declined (asked, no record). Never
  // asked, the run line is printed: `run` says itself what it lacks.
  const none = text({ browser: { record: false, asked: true, line: 'browser check: not done — no accounts record for Shop' } });
  assert.match(none, /^browser check: not done — no accounts record for Shop/);
  assert.doesNotMatch(none, /browser-check\.mjs|browser-plan|remote-web|start the app/);
  assert.match(text({ browser: { record: false, line: 'browser check: not done — no accounts record for Shop' } }), /browser-check\.mjs run --notes \/n/);
  const some = text({ browser: { record: true, line: 'x' }, switches: { remoteHost: 'pc2' } });
  assert.match(some, /browser-check\.mjs run --notes \/n/);
  assert.doesNotMatch(some, /and start the app|remote-web\.sh start/);
});

// The result of `ready`: the line is there, it is never one of the counted items, and an old pass is no pass.
test('ready shows the browser line and its count does not change with it', async () => {
  const ready = async (fx) => {
    const keep = {};
    for (const k of ['SANAD_STATE_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) { keep[k] = process.env[k]; process.env[k] = fx.env[k]; }
    const lines = [];
    try { await main(['ready', '--repo', fx.repo], (l) => lines.push(l), { sessionNotes: () => [] }); } finally { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
    return lines.join('\n');
  };
  const begin = (fx, name) => execFileSync(process.execPath, [path.join(here, '..', 'scripts', 'sanad.mjs'), 'start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--side', name, '--fix-files', 'a.js', '--', name === 'api' ? 'dotnet' : 'node', '--test', 'a.test.mjs'], { env: fx.env, cwd: fx.repo, windowsHide: true });
  const count = (out) => (/^READY: .*?(\d+ of \d+)/m.exec(out) || [])[1];
  const fx = fixture({ record: false });
  begin(fx, 'page');
  const none = await ready(fx);
  assert.match(none, /^READY browser check: not done — no accounts record for Shop$/m, none);
  const withRecord = fixture();
  begin(withRecord, 'page');
  const before = await ready(withRecord);
  assert.match(before, /^READY browser check: not done — not run yet$/m);
  assert.ok(count(none));
  assert.equal(count(before), count(none), 'a missing record blocks nothing');
  const tree = withRecord.git('rev-parse', 'HEAD^{tree}');
  const save = (t, passed) => fs.writeFileSync(path.join(withRecord.notes, 'browser.json'), JSON.stringify({ tree: t, rows: [{ passed }] }));
  save(tree, true);
  assert.match(await ready(withRecord), /^READY browser check: 1 row\(s\), 0 failed$/m);
  save(tree, false);
  assert.match(await ready(withRecord), /^READY browser check: 1 row\(s\), 1 failed$/m);
  save('0'.repeat(40), true);
  assert.match(await ready(withRecord), /^READY browser check: not done — the last run read other code/m);
  fs.rmSync(path.join(withRecord.notes, 'browser.json'));
  fs.writeFileSync(path.join(withRecord.notes, 'browser.md'), 'browser check: not done — the app did not start: DOCKER-DOWN: x\n');
  assert.match(await ready(withRecord), /^READY browser check: not done — the app did not start: DOCKER-DOWN: x$/m);
  const server = fixture({ record: false });
  begin(server, 'api');
  assert.doesNotMatch(await ready(server), /browser check/, 'a server task has none');
});

// Review (2026-12-02).
test('review: a start that hangs ends at its limit; another address than the record, or a server error, is named at once', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const slow = fixture({ asked: true, web: 'echo "SYNCED code"; sleep 8; echo "READY http://localhost:1"' });
  slow.plan();
  assert.match((await slow.run([], { ...BROWSER, SANAD_APP_START_LIMIT_MS: '2500' })).out, /^browser check: not done — the app did not start: no answer after/);
  const moved = fixture({ asked: true, web: 'echo "READY http://localhost:4300 · ports"', url: 'http://localhost:4200' });
  moved.plan();
  assert.match((await moved.run([], BROWSER)).out, /not done — the app started at http:\/\/localhost:4300, and the accounts record names http:\/\/localhost:4200/);
  const server = http.createServer((q, s) => { s.statusCode = 503; s.end('no'); });
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  try {
    const down = fixture({ remote: false, url: `http://127.0.0.1:${server.address().port}` });
    down.plan();
    assert.match((await down.run([], BROWSER)).out, /not done — the app answers 503 at/);
  } finally { server.close(); }
});
