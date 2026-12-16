// 2026-12-12 (owner, PR 3 item 6, D8): the browser accounts are asked once at the plan stop and saved by
// `browser-check.mjs accounts`: under the state folder, never inside the repository; a password is never printed; a
// local test password is readable by the user only; the owner's decline (his own typed words) is saved too, so the plan
// does not ask again.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browserState, readSite, siteFile } from '../scripts/browser-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'browser-check.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-browser-accounts-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const PW = 'Pr3-Local-Secret-7781';

// A repository named Shop, a fresh state folder and an empty git config.
function fixture() {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'Shop'), state = path.join(dir, 'state'), notes = path.join(dir, 'notes');
  for (const d of [repo, notes]) fs.mkdirSync(d, { recursive: true });
  const gitconfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(dir, 'projects') };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.PR3_ADMIN_PW;
  execFileSync('git', ['init', '-q', repo], { env, windowsHide: true });
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...env, ...extra } });
  const site = siteFile(repo, '', { SANAD_STATE_DIR: state });
  // browserState reads the state folder from process.env.
  const state_ = (fn) => { const keep = { ...process.env }; Object.assign(process.env, { SANAD_STATE_DIR: state, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' }); try { return fn(); } finally { for (const k of ['SANAD_STATE_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } } };
  return { dir, repo, state, notes, env, run, site, browser: () => state_(() => browserState(repo, notes, '')) };
}
// A session log whose owner messages are the given texts (the shape the scanner reads as typed by a human).
function sessionLog(dir, messages) {
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, messages.map((text, i) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(Date.UTC(2026, 11, 12, 9, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
  return file;
}

test('accounts saves the record under the state folder: a variable name and a local password, never printed', () => {
  const fx = fixture();
  assert.deepEqual(fx.browser().asked, false, 'never asked yet');
  const r = fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000/', '--role', 'Teacher=teacher@example.test', '--password', PW, '--role', 'Admin=admin@example.test', '--password-env', 'PR3_ADMIN_PW']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(PW), 'the password is never printed');
  assert.match(r.stdout, /^BROWSER ACCOUNTS: saved for Shop — http:\/\/localhost:3000; Teacher: teacher@example\.test \(a saved test password[^)]*\); Admin: admin@example\.test \(password from the variable PR3_ADMIN_PW\)$/m);
  assert.match(r.stdout, /NOTE: the variable PR3_ADMIN_PW is empty in this shell/);
  const saved = JSON.parse(fs.readFileSync(fx.site, 'utf8'));
  assert.deepEqual(saved, { url: 'http://localhost:3000', accounts: { Teacher: { user: 'teacher@example.test', password: PW }, Admin: { user: 'admin@example.test', passwordEnv: 'PR3_ADMIN_PW' } } });
  if (process.platform !== 'win32') assert.equal(fs.statSync(fx.site).mode & 0o777, 0o600, 'readable by the user only');
  // Nothing is added inside the repository.
  assert.deepEqual(fs.readdirSync(fx.repo), ['.git']);
  // The record needs no login selectors: the run finds the form.
  const site = readSite(fs.readFileSync(fx.site, 'utf8'), ['Teacher', 'Admin'], { PR3_ADMIN_PW: 'x' });
  assert.equal(site.user('Admin'), 'admin@example.test');
  assert.equal(site.secret('Teacher'), PW);
  assert.equal(site.login, null);
  const state = fx.browser();
  assert.equal(state.record, true);
  assert.equal(state.asked, true);
  // The same address again keeps the other roles; another address drops them (they belong to their address).
  assert.equal(fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000', '--role', 'Parent=p@example.test', '--password-env', 'PR3_PARENT_PW', '--login-path', '/sign-in']).status, 0);
  const more = JSON.parse(fs.readFileSync(fx.site, 'utf8'));
  assert.deepEqual(Object.keys(more.accounts).sort(), ['Admin', 'Parent', 'Teacher']);
  assert.deepEqual(more.login, { path: '/sign-in' });
  const moved = fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:4000', '--role', 'Parent=p@example.test', '--password-env', 'PR3_PARENT_PW']);
  assert.match(moved.stdout, /the old record named http:\/\/localhost:3000: its accounts are dropped/);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(fx.site, 'utf8')).accounts), ['Parent']);
});

test('accounts refuses a site file inside the repository, and writes nothing there', () => {
  const fx = fixture();
  const inRepo = path.join(fx.repo, 'sites', 'shop.json');
  const r = fx.run(['accounts', '--repo', fx.repo, '--site', inRepo, '--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password', PW]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /would be inside the repository .*Shop: Sanad never adds its files there/);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(PW));
  assert.equal(fs.existsSync(path.join(fx.repo, 'sites')), false);
  // A state folder inside the repository is refused the same way.
  const s = fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password-env', 'T_PW'], { SANAD_STATE_DIR: path.join(fx.repo, '.state') });
  assert.equal(s.status, 2);
  assert.equal(fs.existsSync(path.join(fx.repo, '.state')), false);
});

test('accounts names a wrong call and never echoes the password in it', () => {
  const fx = fixture();
  const cases = [
    [['--url', 'http://localhost:3000', '--password', PW, '--role', 'Teacher=t@x.test'], /--password goes right after the --role it belongs to/],
    [['--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test'], /the role Teacher has no password: give --password-env <VAR> \(preferred\) or --password <value>/],
    [['--url', 'http://localhost:3000', '--role', 'Teacher', '--password', PW], /--role is "<Role>=<user name>"/],
    [['--url', 'ftp://x', '--role', 'Teacher=t@x.test', '--password', PW], /accounts needs --url <the app's address>/],
    [['--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password-env', PW + '!'], /is the name of an environment variable/],
  ];
  for (const [args, want] of cases) {
    const r = fx.run(['accounts', '--repo', fx.repo, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, want);
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(PW), 'no password in a refusal');
  }
  assert.equal(fs.existsSync(fx.site), false, 'nothing saved');
});

test('--none saves the owner\'s typed decline: asked, no record, and the run stops at once; other words are refused', () => {
  const fx = fixture();
  // 2026-12-13 (owner, rule 3): only a listed decline, as the owner's whole newest message.
  const log = sessionLog(fx.dir, ['Please add the export button to the report page.', 'Skip the browser check for this project.']);
  const refused = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', 'No browser check for this project.', '--transcript', log]);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /not saved — these words are not the owner's whole newest message/);
  assert.equal(fs.existsSync(fx.site), false);
  const r = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', 'Skip the browser check for this project.', '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^BROWSER ACCOUNTS: none — the owner declined the browser check for Shop; saved, not asked again$/m);
  const state = fx.browser();
  assert.deepEqual([state.record, state.asked], [false, true]);
  assert.equal(state.line, 'browser check: not done — the owner declined the browser check for Shop');
  fs.writeFileSync(path.join(fx.notes, 'browser-plan.json'), JSON.stringify({ pages: ['/x'], roles: ['Teacher'] }));
  const run = fx.run(['run', '--notes', fx.notes, '--repo', fx.repo], { SANAD_BROWSER_TOOL_DIR: path.join(fx.dir, 'no-tool'), SANAD_NPM: path.join(fx.dir, 'no-npm.mjs') });
  assert.equal(run.status, 3, run.stdout + run.stderr);
  assert.equal(run.stdout, 'browser check: not done — the owner declined the browser check for Shop\n');
  assert.equal(fs.existsSync(path.join(fx.dir, 'no-tool')), false, 'no tool installed after a decline');
  // --none takes no accounts; accounts given later replace the decline.
  assert.equal(fx.run(['accounts', '--repo', fx.repo, '--none', '--words', 'x y z', '--role', 'Teacher=t@x.test', '--password', PW]).status, 2);
  const later = fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password-env', 'T_PW']);
  assert.match(later.stdout, /the owner's earlier decline is replaced by these accounts/);
  assert.deepEqual([fx.browser().record, fx.browser().asked], [true, true]);
});

// Review notes 4 and 5: a site file inside another work tree of the same repository is refused, and a stray word (the
// tail of a password typed with a space) is never printed.
test('accounts refuses a site file inside another work tree of the repository, and never prints a stray word', () => {
  const fx = fixture();
  execFileSync('git', ['-C', fx.repo, 'commit', '-q', '--allow-empty', '-m', 'one'], { env: fx.env, windowsHide: true });
  const other = path.join(fx.dir, 'Shop-other');
  execFileSync('git', ['-C', fx.repo, 'worktree', 'add', '-q', '-b', 'other', other], { env: fx.env, windowsHide: true });
  const site = path.join(other, 'site.json');
  const r = fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password', PW, '--site', site]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /would be inside the repository/);
  assert.equal(fs.existsSync(site), false, 'nothing is written in the other work tree');
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(PW));
  const tail = 'Tail-Of-Secret-55';
  const s = fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password', 'Head', tail]);
  assert.equal(s.status, 2);
  assert.doesNotMatch(s.stdout + s.stderr, new RegExp(tail), 'the stray word is never printed');
  assert.match(s.stderr, /quote a value that holds a space/);
});
