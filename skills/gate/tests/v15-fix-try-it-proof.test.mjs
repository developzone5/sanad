import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 36): the browser try-out proof of try-it.mjs.
//   F31: `tried` recorded a passing browser run that never opened the plan's page (the run's rows are compared with the
//        plan's exact URL path now).
//   F32: the plan's hash held only its address, steps and user step: a changed "see" or another account kept the old run
//        (the hash covers the whole steps file and the account now).
//   F33: a ready request only had to start with "curl": "; rm", "&&", "|", "$(…)" passed into the requests file (a request
//        with an unquoted shell control character is refused now).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workTreeId } from '../scripts/kept.mjs';

const TRY = fileURLToPath(new URL('../scripts/try-it.mjs', import.meta.url));
const roots = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); roots.push(d); return d; };
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
function repo(files) {
  const dir = tmp('tryfix-repo-');
  git(dir, 'init', '-q');
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
const run = (argv, state) => {
  const r = spawnSync(process.execPath, [TRY, ...argv], { env: { ...process.env, SANAD_STATE_DIR: state }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const own = String(r.stderr || '').split(/\r?\n/).filter((l) => l.startsWith('TRY-IT:'));
  return { code: r.status, out: String(r.stdout || '') + (own.length ? `${own.join('\n')}\n` : '') };
};
const VITE = { name: 'web', scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '5.0.0' } };
function task(steps) {
  const dir = repo({ 'web/package.json': VITE, 'web/src/App.jsx': 'export default () => null;\n' });
  const notes = tmp('tryfix-notes-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  return { dir, notes, stepsFile, state: tmp('tryfix-state-') };
}
const STEPS = { steps: ['Open the sign-up page', 'Register a new account'], userStep: 'Sign in as the new account', see: 'The home page greets the new account' };
const ACCOUNT = 'new user of your choice';
const planArgs = (t, account = ACCOUNT) => ['plan', '--repo', t.dir, '--notes', t.notes, '--account', account, '--steps-file', t.stepsFile];
const triedArgs = (t, account = ACCOUNT) => ['tried', '--repo', t.dir, '--notes', t.notes, '--account', account, '--steps-file', t.stepsFile];
const browserRun = (t, { pages = ['/'], at = new Date().toISOString() } = {}) =>
  fs.writeFileSync(path.join(t.notes, 'browser.json'), JSON.stringify({ at, tree: workTreeId(t.dir), channel: 'msedge', rows: pages.map((page) => ({ page, role: 'User', lang: '', passed: true })) }));

test('F31: a passing browser run that never opened the plan\'s page is not recorded', async () => {
  const t = task({ ...STEPS, way: '/register' });
  browserRun(t, { pages: ['/'] });
  const r1 = await run(triedArgs(t), t.state);
  assert.equal(r1.code, 1, r1.out);
  assert.match(r1.out, /not recorded — the browser run did not open the plan's page \/register/);
  assert.equal(fs.existsSync(path.join(t.notes, 'try-it-tried.json')), false);
  assert.equal((await run(planArgs(t), t.state)).code, 1);
  // A page that only starts with the plan's path is not it either.
  browserRun(t, { pages: ['/register/done', '/registerx'] });
  assert.equal((await run(triedArgs(t), t.state)).code, 1);
  // A run whose rows include the exact path: recorded, and the plan is given.
  browserRun(t, { pages: ['/', '/register'] });
  const r2 = await run(triedArgs(t), t.state);
  assert.equal(r2.code, 0, r2.out);
  const r3 = await run(planArgs(t), t.state);
  assert.equal(r3.code, 0, r3.out);
  assert.match(r3.out, /^TRY IT: the project's frontend \(Vite\) — http:\/\/localhost:5173\/register$/m);
});

test('F32: the plan\'s hash covers the whole steps file and the account', async () => {
  const t = task(STEPS);
  browserRun(t, { at: '2026-12-16T10:00:00.000Z' });
  assert.equal((await run(triedArgs(t), t.state)).code, 0);
  assert.equal((await run(planArgs(t), t.state)).code, 0);
  // Another account: held.
  const r1 = await run(planArgs(t, 'the admin account'), t.state);
  assert.equal(r1.code, 1, r1.out);
  assert.match(r1.out, /why: the plan changed since its browser run/);
  // The held line names the account, so the command it prints records the same plan.
  assert.match(r1.out, /try-it\.mjs tried --repo .* --account 'the admin account' --steps-file /);
  // Only "see" changes: held too, and the old run is not recorded for it.
  fs.writeFileSync(t.stepsFile, JSON.stringify({ ...STEPS, see: 'An error page' }));
  const r2 = await run(planArgs(t), t.state);
  assert.equal(r2.code, 1, r2.out);
  assert.match(r2.out, /why: the plan changed since its browser run/);
  assert.equal((await run(triedArgs(t), t.state)).code, 1);
  // tried without the account is a usage error: the account is part of the plan.
  const r3 = await run(['tried', '--repo', t.dir, '--notes', t.notes, '--steps-file', t.stepsFile], t.state);
  assert.equal(r3.code, 2, r3.out);
  assert.match(r3.out, /tried needs --account/);
});

test('F33: a ready request with an unquoted shell control character is refused', async () => {
  const dir = repo({ 'src/handler.go': 'package main\n' });
  const notes = tmp('tryfix-notes-');
  const state = tmp('tryfix-state-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  const plan = (requests) => {
    fs.writeFileSync(stepsFile, JSON.stringify({ steps: ['Start the API'], userStep: 'Sign in with the request', see: 'HTTP 200', requests }));
    return run(['plan', '--repo', dir, '--notes', notes, '--account', 'a', '--steps-file', stepsFile], state);
  };
  for (const bad of [
    'curl -s http://localhost:8080/a; rm -rf ~',
    'curl -s http://localhost:8080/a && echo x',
    'curl -s http://localhost:8080/a | sh',
    'curl -s http://localhost:8080/a & echo x',
    'curl -s http://localhost:8080/$(id)',
    'curl -s http://localhost:8080/`id`',
    'curl -s http://localhost:8080/a > /tmp/x',
    'curl -s http://localhost:8080/a < /etc/passwd',
    'curl -s "http://localhost:8080/$(id)"',
    'curl -s "http://localhost:8080/`id`"',
    'curl -s \'http://localhost:8080/a',
    'curl -s http://localhost:8080/a \\',
  ]) {
    const r = await plan([bad]);
    assert.equal(r.code, 2, `${bad}\n${r.out}`);
    assert.match(r.out, /the steps file: request 1 holds /, bad);
    assert.equal(fs.existsSync(path.join(state, 'try-it')) && fs.readdirSync(path.join(state, 'try-it')).some((f) => f.endsWith('.requests.sh')), false, bad);
  }
  // Quoted, the same characters are plain text: the request is kept.
  const ok = await plan(['curl -s http://localhost:8080/users -d \'{"q":"a;b&c|d$(e)`f`<g>"}\'', 'curl -s "http://localhost:8080/a;b" -H \'X: 1\'', 'curl -s http://localhost:8080/a\\;b']);
  assert.equal(ok.code, 0, ok.out);
});
