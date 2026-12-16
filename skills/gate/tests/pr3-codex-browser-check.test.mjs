// 2026-12-12 (Codex review PR 111, F5-F16): the browser accounts are saved outside every repository and never shown;
// the sign-in types a password only on the site's own address, into one clear sign-in form, and a row passes only when
// the saved signed-in marker is seen; a decline is saved only from the owner's whole message, one of the fixed list.
// The browser here is a stand-in object handed to runCheck: no real browser starts. Every file goes to a temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import: on code without a new part the test fails by its own assertion, not a load error.
import * as bc from '../scripts/browser-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'browser-check.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-codex-browser-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const SECRET = 'ExampleSecret-77';
let n = 0;

// A repository named Shop, a fresh state folder and an empty git config (as pr3-browser-accounts.test.mjs).
function fixture() {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'Shop'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const gitconfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(dir, 'projects') };
  delete env.CLAUDE_CODE_SESSION_ID;
  execFileSync('git', ['init', '-q', repo], { env, windowsHide: true });
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...env, ...extra } });
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, windowsHide: true });
  return { dir, repo, state, env, run, git };
}
const ACCOUNT = ['--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password', SECRET];
// Every file under a folder, with its text (the .git folder aside).
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.split(/[\\/]/).includes('.git')) : []);

test('[codex 111 F5] a folder named "..private" inside the repository is inside it: refused, nothing written', () => {
  const fx = fixture();
  const r = fx.run(['accounts', '--repo', fx.repo, '--site', './..private/site.json', ...ACCOUNT]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /would be inside the repository/);
  assert.equal(fs.existsSync(path.join(fx.repo, '..private')), false, 'no password file inside the repository');
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET));
});

test('[codex 111 F6] a link at the destination file is refused, and stays a link', () => {
  const fx = fixture();
  const outside = path.join(fx.dir, 'outside');
  fs.mkdirSync(outside);
  const target = path.join(outside, 'real.json');
  fs.writeFileSync(target, '{}\n');
  const link = path.join(fx.repo, 'site.json');
  // A file link where the system allows one; else (Windows without the right) a folder junction, which is a link too.
  let file = true;
  try { fs.symlinkSync(target, link, 'file'); } catch { file = false; fs.symlinkSync(outside, link, 'junction'); }
  const r = fx.run(['accounts', '--repo', fx.repo, '--site', './site.json', ...ACCOUNT]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /is a link/);
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is not replaced by a password file inside the repository');
  if (file) assert.equal(fs.readFileSync(target, 'utf8'), '{}\n', 'nothing written through the link either');
  assert.deepEqual(fs.readdirSync(outside), ['real.json'], 'nothing written through the link');
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET));
});

test('[codex 111 F7] a destination inside any other git work tree is refused', () => {
  const fx = fixture();
  const other = path.join(fx.dir, 'B');
  execFileSync('git', ['init', '-q', other], { env: fx.env, windowsHide: true });
  const r = fx.run(['accounts', '--repo', fx.repo, '--site', path.join(other, 'deep', 'accounts.json'), ...ACCOUNT]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /would be inside the repository .*B/);
  assert.deepEqual(filesIn(other), [], 'nothing is written in the other repository');
});

test('[codex 111 F8] an option written with "=" never shows its value in the error', () => {
  const fx = fixture();
  const a = fx.run(['accounts', '--password=' + SECRET]);
  assert.equal(a.status, 2, a.stdout + a.stderr);
  assert.doesNotMatch(a.stdout + a.stderr, new RegExp(SECRET), 'accounts: the value is not printed');
  assert.match(a.stderr, /BROWSER-CHECK: /);
  const r = fx.run(['run', '--password=' + SECRET]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET), 'run: the value is not printed');
});

test('[codex 111 F9] an address with user:password is refused before it is saved or printed', () => {
  const fx = fixture();
  const r = fx.run(['accounts', '--repo', fx.repo, '--url', `https://user:${SECRET}@localhost:3000`, '--role', 'Teacher=t@x.test', '--password-env', 'TEACHER_PASS']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET));
  assert.deepEqual(filesIn(fx.state), [], 'nothing saved');
  // A site file or a run address with one is refused too, and the error does not show it.
  assert.throws(() => bc.readSite(JSON.stringify({ url: `http://u:${SECRET}@localhost:3000`, accounts: { T: { user: 't', password: 'p' } } }), ['T'], {}),
    (e) => /user name or password/.test(e.message) && !e.message.includes(SECRET));
});

// ---- a stand-in browser for runCheck --------------------------------------------------------------------------

const F = (num, tag, type, more = {}) => ({ n: num, tag, type, name: '', id: '', autocomplete: '', form: 0, visible: true, text: '', ...more });
const LOGIN_FIELDS = [F(0, 'input', 'email', { name: 'email' }), F(1, 'input', 'password', { name: 'pw' }), F(2, 'button', 'submit', { text: 'Sign in' })];
const mark = (num) => `[data-sanad-login="${num}"]`;
// A stand-in locator with one match: first() gives it, filter() keeps it.
const L = (first) => { const l = { first, filter: () => l }; return l; };
// o: { fields, publicPages, marker, markerShown, onWait(st), onFill(st, sel), accounts: { user: password },
//      console(st): texts the page logs once signed in, pwVisible(st, sel, signed) }
function fakeBrowser(o) {
  const log = { fills: [], clicks: [] };
  const browser = {
    close: async () => {},
    newContext: async () => {
      let signed = false;
      return { addInitScript: async () => {}, close: async () => {}, newPage: async () => {
        const handlers = {};
        const st = { url: '', filled: {} };
        const origin = () => new URL(st.url).origin;
        return {
          setDefaultTimeout() {}, on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
          url: () => st.url,
          async goto(u) {
            const t = new URL(u);
            st.url = !signed && !o.publicPages && t.pathname !== '/login' ? t.origin + '/login' : u;
            if (signed && o.console) for (const text of o.console(st)) for (const fn of handlers.console || []) fn({ type: () => 'error', text: () => text, location: () => ({ url: '' }) });
            return { status: () => 200 };
          },
          async waitForSelector(sel) {
            if (o.onWait) o.onWait(st, sel);
            if (o.marker && sel === o.marker && !(signed && o.markerShown)) throw new Error('timeout');
          },
          async waitForURL() {}, async waitForLoadState() {},
          async evaluate() { return o.fields || LOGIN_FIELDS; },
          async fill(sel, v) { log.fills.push({ origin: origin(), sel, v }); st.filled[sel] = v; if (o.onFill) o.onFill(st, sel); },
          async click(sel) {
            log.clicks.push({ origin: origin(), sel });
            const user = st.filled[mark(0)];
            if (o.accounts && user in o.accounts && st.filled[mark(1)] === o.accounts[user]) { signed = true; st.user = user; st.url = origin() + '/home'; }
          },
          // The signed-in marker shows only once signed in (rule 4: a stranger never sees it here).
          // 2026-12-13 (Codex re-check r2, PR 111 F4): filter({ visible }) keeps the one copy; waitFor answers as
          // waitForSelector did here for the marker.
          locator: (sel) => L(() => ({
            isVisible: async () => (sel === '#signed-in' ? signed : o.pwVisible ? o.pwVisible(st, sel, signed) : !signed),
            waitFor: async () => { if (o.marker && sel === o.marker && !(signed && o.markerShown)) throw new Error('timeout'); },
          })),
          getByText: () => L(() => ({ isVisible: async () => signed })),
          async screenshot({ path: p }) { fs.writeFileSync(p, 'png'); },
        };
      } };
    },
  };
  return { browser, log };
}
const URL0 = 'http://localhost:3000';
const notesDir = () => fs.mkdtempSync(path.join(root, 'notes-'));
const plan1 = (more = {}) => bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher'], ...more }));
// 2026-12-13 (owner, rule 4): a sign-in is proven only by a saved marker; this stand-in shows it unless `marker` says not.
const site1 = (more = {}) => bc.readSite(JSON.stringify({ url: URL0, login: { signedIn: '#signed-in' }, accounts: { Teacher: { user: 't@x.test', password: SECRET } }, ...more }), ['Teacher'], {});

test('[codex 111 F10] a page that moves to another site while the form loads gets no password and no submit', async () => {
  // The redirect comes while the run waits for the password box.
  const a = fakeBrowser({ accounts: { 't@x.test': SECRET }, onWait: (st) => { st.url = 'http://evil.test/login'; } });
  const [row] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: a.browser });
  assert.deepEqual(a.log.fills, [], 'nothing typed on the other site');
  assert.deepEqual(a.log.clicks, [], 'nothing sent');
  assert.equal(row.loaded, false);
  assert.match(row.why, /not on http:\/\/localhost:3000/);
  // The redirect comes right after the user name is typed: no password, no submit.
  const b = fakeBrowser({ accounts: { 't@x.test': SECRET }, onFill: (st) => { st.url = 'http://evil.test/login'; } });
  const [row2] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: b.browser });
  assert.deepEqual(b.log.fills.filter((f) => f.v === SECRET), [], 'the password is never typed');
  assert.deepEqual(b.log.clicks, [], 'nothing sent');
  assert.equal(row2.loaded, false);
});

test('[codex 111 F11] every account\'s password is hidden in every row, the table and FOR YOUR CHECK', async () => {
  const TEACHER = 'Teacher-Secret-31', ADMIN = 'Admin-Secret-42', PARENT = 'Parent-Secret-53';
  const plan = bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher', 'Admin'] }));
  const site = bc.readSite(JSON.stringify({ url: URL0, login: { signedIn: '#signed-in' }, accounts: { Teacher: { user: 't@x.test', password: TEACHER }, Admin: { user: 'a@x.test', password: ADMIN }, Parent: { user: 'p@x.test', password: PARENT } } }), ['Teacher', 'Admin'], {});
  // The Admin's page logs the Teacher's and the Parent's passwords.
  const { browser } = fakeBrowser({ accounts: { 't@x.test': TEACHER, 'a@x.test': ADMIN }, console: (st) => (st.user === 'a@x.test' ? [`leak ${TEACHER} and ${PARENT}`] : []) });
  const rows = await bc.runCheck({ plan, site, notes: notesDir(), browser });
  assert.equal(rows.length, 2);
  assert.match(rows[1].consoleErrors.join('\n'), /leak \[hidden\] and \[hidden\]/);
  const all = JSON.stringify(rows) + bc.tableText(rows) + bc.handoffText({ base: URL0, plan, site, results: rows });
  assert.doesNotMatch(all, new RegExp(`${TEACHER}|${ADMIN}|${PARENT}`));
});

test('[codex 111 F12] the saved file is one per repository: shared by its work trees, apart for two repositories of one name', () => {
  const a = fixture(), b = fixture();
  a.git('commit', '-q', '--allow-empty', '-m', 'one');
  const wt = path.join(a.dir, 'Shop-wt');
  a.git('worktree', 'add', '-q', '-b', 'wt', wt);
  const state = path.join(root, 'shared-state');
  const of = (repo) => bc.siteFile(repo, '', { SANAD_STATE_DIR: state });
  assert.equal(path.basename(a.repo), path.basename(b.repo), 'two repositories named Shop');
  assert.notEqual(of(a.repo), of(b.repo), 'two repositories never share one accounts record');
  assert.equal(of(wt), of(a.repo), 'every work tree of a repository shares its record');
  assert.equal(path.dirname(of(a.repo)), path.join(state, 'browser-sites'));
  assert.match(path.basename(of(a.repo)), /^Shop-[0-9a-f]{12}\.json$/, 'the name still says which repository');
});

test('[codex 111 F13] a password of any length is hidden', () => {
  assert.equal(bc.redact('mock failure xy', ['xy']), 'mock failure [hidden]');
  assert.equal(bc.redact('pin 7 done', ['7']), 'pin [hidden] done');
  // A longer password is hidden whole, and a short one never cuts into the mark.
  assert.equal(bc.redact('a abcd i', ['abcd', 'i', 'd']), 'a [hidden] [hidden]');
});

test('[codex 111 F14] two sign-in forms, or a sign-up button, are refused: nothing typed, nothing sent', async () => {
  const signUpFirst = [
    F(0, 'input', 'email', { form: 0 }), F(1, 'input', 'password', { form: 0 }), F(2, 'button', 'submit', { form: 0, text: 'Create account' }),
    F(3, 'input', 'email', { form: 1 }), F(4, 'input', 'password', { form: 1 }), F(5, 'button', 'submit', { form: 1, text: 'Sign in' }),
  ];
  assert.equal(bc.findLogin(signUpFirst), null, 'two candidate forms: no choice');
  const a = fakeBrowser({ fields: signUpFirst, accounts: { 't@x.test': SECRET } });
  const [row] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: a.browser });
  assert.deepEqual([a.log.fills, a.log.clicks], [[], []]);
  assert.match(row.why, /not clear/);
  // One form whose only button reads "Register": a sign-up form, never submitted.
  const register = [F(0, 'input', 'email'), F(1, 'input', 'password'), F(2, 'button', 'submit', { text: 'Register' })];
  assert.equal(bc.findLogin(register), null);
  const b = fakeBrowser({ fields: register, accounts: { 't@x.test': SECRET } });
  const [row2] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: b.browser });
  assert.deepEqual([b.log.fills, b.log.clicks], [[], []]);
  assert.equal(row2.loaded, false);
});

// 2026-12-13 (owner, rule 4): the guess from a shown password box is gone; the saved marker alone decides.
test('[codex 111 F15] a row passes only when the saved signed-in marker is seen', async () => {
  // The signed-in marker decides: absent, the row is "sign-in not proven"; shown, it passes.
  const marked = site1({ login: { path: '/login', signedIn: '#signed-in' } });
  const absent = fakeBrowser({ accounts: { 't@x.test': SECRET }, marker: '#signed-in', markerShown: false });
  const [row2] = await bc.runCheck({ plan: plan1(), site: marked, notes: notesDir(), browser: absent.browser });
  assert.deepEqual([row2.loaded, row2.why], [false, 'sign-in not proven — marker not seen']);
  const shown = fakeBrowser({ accounts: { 't@x.test': SECRET }, marker: '#signed-in', markerShown: true });
  const [row3] = await bc.runCheck({ plan: plan1(), site: marked, notes: notesDir(), browser: shown.browser });
  assert.ok(bc.rowPassed(row3), JSON.stringify(row3));
  assert.throws(() => site1({ login: { path: '/login', signedIn: '' } }), /signedIn/);
});

// A session log whose owner messages are the given texts (the shape the scanner reads as typed by a human).
function sessionLog(dir, messages) {
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, messages.map((text, i) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(Date.UTC(2026, 11, 12, 9, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
  return file;
}

test('[codex 111 F16] a decline is saved only from the owner\'s whole words, never from part of a negated sentence', () => {
  const fx = fixture();
  assert.equal(fx.run(['accounts', '--repo', fx.repo, '--url', 'http://localhost:3000', '--role', 'Teacher=t@x.test', '--password-env', 'T_PW']).status, 0);
  const sf = bc.siteFile(fx.repo, '', { SANAD_STATE_DIR: fx.state });
  const before = fs.readFileSync(sf, 'utf8');
  const log = sessionLog(fx.dir, ['Do not skip the browser check.']);
  for (const words of ['skip the browser check', 'Do not skip the browser check.']) {
    const r = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', words, '--transcript', log]);
    assert.equal(r.status, 2, `${words}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /not saved/);
    assert.equal(fs.readFileSync(sf, 'utf8'), before, `${words}: the saved accounts stay`);
  }
  // The owner's whole decline still counts.
  const yes = sessionLog(fx.dir, ['Skip the browser check for this project.']);
  const ok = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', 'Skip the browser check for this project.', '--transcript', yes]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(JSON.parse(fs.readFileSync(sf, 'utf8')).declined);
});
