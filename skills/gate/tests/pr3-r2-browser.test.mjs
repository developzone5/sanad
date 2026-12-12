// 2026-12-12 (Codex re-check of PR 111, round 2): the browser check's open items. An address with a login is never
// saved or printed, even one the URL reader cannot read; a text looked for is hidden like a captured one; only captured
// content is hidden, so the link and the accounts stay whole; the sign-in button is the one that signs in; a sign-in
// passes only when the chosen form is gone and a sign shows it worked; the owner's decline is read in his words, newest
// last, and a clear "do not run it" counts.
// The browser here is a stand-in object handed to runCheck: no real browser starts. Every file goes to a temp folder.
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
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-r2-browser-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const SECRET = 'RoundTwo-Secret-88';
let n = 0;

// A repository named Shop, a fresh state folder and an empty git config (as pr3-codex-browser-check.test.mjs).
function fixture() {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'Shop'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const gitconfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(dir, 'projects') };
  delete env.CLAUDE_CODE_SESSION_ID;
  execFileSync('git', ['init', '-q', repo], { env, windowsHide: true });
  const run = (args) => spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  return { dir, repo, state, env, run };
}
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String) : []);
// A session log whose owner messages are the given texts (the shape the scanner reads as typed by a human).
function sessionLog(dir, messages) {
  const file = path.join(dir, `session-${++n}.jsonl`);
  fs.writeFileSync(file, messages.map((text, i) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(Date.UTC(2026, 11, 12, 9, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
  return file;
}

// ---- a stand-in browser for runCheck --------------------------------------------------------------------------

const F = (num, tag, type, more = {}) => ({ n: num, tag, type, name: '', id: '', autocomplete: '', form: 0, visible: true, text: '', ...more });
const LOGIN_FIELDS = [F(0, 'input', 'email', { name: 'email' }), F(1, 'input', 'password', { name: 'pw' }), F(2, 'button', 'submit', { text: 'Sign in' })];
const mark = (num) => `[data-sanad-login="${num}"]`;
// o: { fields, submit (the mark number that signs in), publicPages, goTo(u) (where goto lands), landing ('home',
//      'profile' or 'same': a good sign-in moves there, or stays and sets a cookie), cookies (the context has cookies()),
//      accounts: { user: password }, visible(st, sel, signed), seen(text, signed), console(st) }
function fakeBrowser(o) {
  const log = { fills: [], clicks: [] };
  const browser = {
    close: async () => {},
    newContext: async () => {
      let signed = false;
      const jar = ['csrf'];
      const context = { addInitScript: async () => {}, close: async () => {}, newPage: async () => {
        const handlers = {};
        const st = { url: '', filled: {}, clicked: false };
        const origin = () => new URL(st.url).origin;
        return {
          setDefaultTimeout() {}, on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
          url: () => st.url,
          async goto(u) {
            if (o.goTo) { st.url = o.goTo(u); return { status: () => 200 }; }
            const t = new URL(u);
            st.url = !signed && !o.publicPages && t.pathname !== '/login' ? t.origin + '/login' : u;
            if (signed && o.console) for (const text of o.console(st)) for (const fn of handlers.console || []) fn({ type: () => 'error', text: () => text, location: () => ({ url: '' }) });
            return { status: () => 200 };
          },
          async waitForSelector() {}, async waitForURL() {}, async waitForLoadState() {},
          async evaluate() { return o.fields || LOGIN_FIELDS; },
          async fill(sel, v) { log.fills.push({ sel, v }); st.filled[sel] = v; },
          async click(sel) {
            log.clicks.push(sel);
            st.clicked = true;
            const user = st.filled[mark(0)];
            if (sel !== mark(o.submit === undefined ? 2 : o.submit)) return;
            if (o.accounts && user in o.accounts && st.filled[mark(1)] === o.accounts[user]) {
              signed = true;
              if (o.landing === 'same') jar.push('session'); else st.url = origin() + (o.landing === 'profile' ? '/profile' : '/home');
            }
          },
          locator: (sel) => ({ first: () => ({ isVisible: async () => (o.visible ? o.visible(st, sel, signed) : !signed) }) }),
          getByText: (t) => ({ first: () => ({ isVisible: async () => (o.seen ? o.seen(t, signed) : signed) }) }),
          async screenshot({ path: p }) { fs.writeFileSync(p, 'png'); },
        };
      } };
      if (o.cookies) context.cookies = async () => jar.map((name) => ({ name, value: '1' }));
      return context;
    },
  };
  return { browser, log };
}
const URL0 = 'http://localhost:3000';
const notesDir = () => fs.mkdtempSync(path.join(root, 'notes-'));
const plan1 = (more = {}) => bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher'], ...more }));
const site1 = (password = SECRET, more = {}) => bc.readSite(JSON.stringify({ url: URL0, accounts: { Teacher: { user: 't@x.test', password } }, ...more }), ['Teacher'], {});

// ---- F9 ------------------------------------------------------------------------------------------------------

test('[codex 111 F9] an address with a login that the URL reader cannot read is refused, and an old one is never printed', async () => {
  const fx = fixture();
  const bad = `http://user:${SECRET}@localhost:99999`;
  const r = fx.run(['accounts', '--repo', fx.repo, '--url', bad, '--role', 'Teacher=t@x.test', '--password-env', 'TEACHER_PASS']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(SECRET), 'the address is not printed');
  assert.deepEqual(filesIn(fx.state), [], 'nothing saved');
  // A site file, and a run's own address, with such an address: refused, never shown.
  assert.throws(() => bc.readSite(JSON.stringify({ url: bad, accounts: { T: { user: 't', password: 'p' } } }), ['T'], {}),
    (e) => /user name or password/.test(e.message) && !e.message.includes(SECRET));
  await assert.rejects(bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), url: `http://u:${SECRET}@local host:3000`, browser: fakeBrowser({}).browser }),
    (e) => !e.message.includes(SECRET));
  // An older record that holds an address with a login: the note names it, never shows it.
  const { notes } = bc.accountsRecord({ url: `http://u:${SECRET}@localhost:4000`, accounts: { Old: { user: 'o', password: 'x' } } },
    { url: URL0, roles: [{ spec: 'Teacher=t@x.test', passwordEnv: 'T_PW' }] }, { T_PW: '1' });
  assert.ok(notes.some((x) => /old record named/.test(x)), notes.join('\n'));
  assert.doesNotMatch(notes.join('\n'), new RegExp(SECRET));
});

// ---- F11 -----------------------------------------------------------------------------------------------------

test('[codex 111 F11] a text looked for and not seen is hidden in the rows, the table and FOR YOUR CHECK', async () => {
  const OTHER = 'Admin-Secret-61';
  const plan = plan1({ lines: [{ id: 'T1', see: [`token ${SECRET}`, `admin ${OTHER}`, 'Export'] }] });
  const site = bc.readSite(JSON.stringify({ url: URL0, accounts: { Teacher: { user: 't@x.test', password: SECRET }, Admin: { user: 'a@x.test', password: OTHER } } }), ['Teacher'], {});
  const { browser } = fakeBrowser({ accounts: { 't@x.test': SECRET }, seen: (t, signed) => signed && t === 'Export' });
  const rows = await bc.runCheck({ plan, site, notes: notesDir(), browser });
  assert.equal(rows[0].loaded, true, JSON.stringify(rows));
  assert.deepEqual(rows[0].lines, [{ id: 'T1', seen: false, missing: ['token [hidden]', 'admin [hidden]'] }]);
  // The saved rows are these rows, with "passed" added (browser.json).
  const all = JSON.stringify(rows) + bc.tableText(rows) + bc.handoffText({ base: URL0, plan, site, results: rows });
  assert.doesNotMatch(all, new RegExp(`${SECRET}|${OTHER}`));
});

// ---- F14, N10 ------------------------------------------------------------------------------------------------

test('[codex 111 F14] "Reset password" before "Sign in" in one form: the "Sign in" button is the one sent', async () => {
  const fields = [F(0, 'input', 'email', { name: 'email' }), F(1, 'input', 'password', { name: 'pw' }),
    F(2, 'button', '', { text: 'Reset password' }), F(3, 'button', 'submit', { text: 'Sign in' })];
  assert.deepEqual(bc.findLogin(fields), { user: 0, password: 1, submit: 3 });
  const { browser, log } = fakeBrowser({ fields, submit: 3, accounts: { 't@x.test': SECRET } });
  const [row] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser });
  assert.deepEqual(log.clicks, [mark(3)], 'only "Sign in" is clicked');
  assert.ok(bc.rowPassed(row), JSON.stringify(row));
  // A form whose only button resets the password is no sign-in form: nothing is typed or sent.
  const reset = fakeBrowser({ fields: fields.slice(0, 3), accounts: { 't@x.test': SECRET } });
  const [none] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: reset.browser });
  assert.deepEqual([reset.log.fills, reset.log.clicks], [[], []]);
  assert.equal(none.loaded, false);
});

test('[r2 111 N10] a button "Sign in as a registered user" is a sign-in, not a sign-up', () => {
  const fields = [F(0, 'input', 'email'), F(1, 'input', 'password'), F(2, 'button', 'submit', { text: 'Sign in as a registered user' })];
  assert.deepEqual(bc.loginChoice(fields), { found: { user: 0, password: 1, submit: 2 } });
  // "Register" and "Create account" still read as a sign-up.
  for (const text of ['Register', 'Create account', 'Sign up']) assert.match(String(bc.loginChoice([...fields.slice(0, 2), F(2, 'button', 'submit', { text })]).unclear), /sign-up/, text);
});

// ---- F15, N9 -------------------------------------------------------------------------------------------------

test('[codex 111 F15] a failed sign-in whose form disappears on the same page fails, even when the page is public', async () => {
  // Wrong password; the app hides every password box after the click and stays on the page.
  const gone = fakeBrowser({ publicPages: true, cookies: true, accounts: { 't@x.test': 'the-right-one' }, visible: (st) => !st.clicked });
  const [row] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: gone.browser });
  assert.equal(bc.rowPassed(row), false, JSON.stringify(row));
  assert.deepEqual([row.loaded, row.why], [false, 'sign-in failed']);
  // The same page with the right password: the app sets a new session cookie, which shows the sign-in worked.
  const good = fakeBrowser({ publicPages: true, cookies: true, landing: 'same', accounts: { 't@x.test': SECRET }, visible: (st) => !st.clicked });
  const [ok] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: good.browser });
  assert.ok(bc.rowPassed(ok), JSON.stringify(ok));
});

test('[r2 111 N9] a good sign-in that opens a profile page with a change-password box passes', async () => {
  // The chosen password box (its mark) is gone on the new page; a change-password box is shown there.
  const visible = (st, sel, signed) => (sel.includes('data-sanad-login') ? !signed : !signed || st.url.endsWith('/profile'));
  const { browser } = fakeBrowser({ landing: 'profile', accounts: { 't@x.test': SECRET }, visible });
  const [row] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser });
  assert.notEqual(row.why, 'sign-in failed', JSON.stringify(row));
  assert.ok(bc.rowPassed(row), JSON.stringify(row));
  // A wrong password on the same sign-in page still fails.
  const bad = fakeBrowser({ landing: 'profile', accounts: { 't@x.test': 'the-right-one' }, visible });
  const [no] = await bc.runCheck({ plan: plan1(), site: site1(), notes: notesDir(), browser: bad.browser });
  assert.deepEqual([no.loaded, no.why], [false, 'sign-in failed']);
});

// ---- N11 -----------------------------------------------------------------------------------------------------

test('[r2 111 N11] a password "0" never breaks the link or the site address, and is still hidden in captured text', async () => {
  const plan = bc.readPlan(JSON.stringify({ url: URL0, pages: ['/home'], roles: ['Teacher'] }));
  const site = site1('0');
  const results = [{ page: '/home', role: 'Teacher', lang: '', loaded: false, why: 'pin 0 refused', consoleErrors: [], failedRequests: [], lines: [], screenshot: '' }];
  const text = bc.handoffText({ base: URL0, plan, site, results });
  assert.match(text, /^ {2}open: http:\/\/localhost:3000\/home$/m, text);
  assert.match(text, /^ {2}sign in as Teacher: t@x\.test — password: the saved test password$/m, text);
  assert.match(text, /pin \[hidden\] refused/, 'a one-character password is still hidden in what the run captured');
  // A row's own reason names the site's address whole; what the page logs is still hidden.
  const away = fakeBrowser({ goTo: () => 'http://elsewhere.test/login' });
  const [row] = await bc.runCheck({ plan, site, notes: notesDir(), browser: away.browser });
  assert.equal(row.why, 'the sign-in page is not on http://localhost:3000: no password typed');
  const logs = fakeBrowser({ accounts: { 't@x.test': '0' }, console: () => ['pin 0 in a log'] });
  const [row2] = await bc.runCheck({ plan, site, notes: notesDir(), browser: logs.browser });
  assert.deepEqual(row2.consoleErrors, ['pin [hidden] in a log']);
});

// ---- F16, N8 -------------------------------------------------------------------------------------------------

test('[codex 111 F16] a decline the owner took back later is not saved; the saved accounts stay', () => {
  const fx = fixture();
  assert.equal(fx.run(['accounts', '--repo', fx.repo, '--url', URL0, '--role', 'Teacher=t@x.test', '--password-env', 'T_PW']).status, 0);
  const sf = bc.siteFile(fx.repo, '', { SANAD_STATE_DIR: fx.state });
  const before = fs.readFileSync(sf, 'utf8');
  const words = 'Skip the browser check for this project.';
  const taken = sessionLog(fx.dir, [words, 'Actually, run the browser check.']);
  const r = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', words, '--transcript', taken]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /not saved — a later message/);
  assert.equal(fs.readFileSync(sf, 'utf8'), before, 'the saved accounts stay');
  // A later message about something else leaves the decline standing.
  const kept = sessionLog(fx.dir, [words, 'Thanks, go on with the plan.']);
  const ok = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', words, '--transcript', kept]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(JSON.parse(fs.readFileSync(sf, 'utf8')).declined);
});

test('[r2 111 N8] "Do not run the browser check for this project." declines it; unclear words keep the accounts', () => {
  assert.equal(typeof bc.declines, 'function', 'browser-check.mjs exports declines');
  assert.equal(bc.declines('Do not run the browser check for this project.'), true);
  assert.equal(bc.declines('Don’t run the browser check here.'), true);
  assert.equal(bc.declines('Skip the browser check for this project.'), true);
  for (const unclear of ['Do not skip the browser check.', 'Do not run the browser check yet.', 'Do not run the tests.', 'Do not run it without the browser check.'])
    assert.equal(bc.declines(unclear), false, unclear);
  const fx = fixture();
  assert.equal(fx.run(['accounts', '--repo', fx.repo, '--url', URL0, '--role', 'Teacher=t@x.test', '--password-env', 'T_PW']).status, 0);
  const sf = bc.siteFile(fx.repo, '', { SANAD_STATE_DIR: fx.state });
  const before = fs.readFileSync(sf, 'utf8');
  const unsure = 'Do not run the browser check yet.';
  const r = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', unsure, '--transcript', sessionLog(fx.dir, [unsure])]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(sf, 'utf8'), before, 'unclear words keep the accounts');
  const words = 'Do not run the browser check for this project.';
  const ok = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', words, '--transcript', sessionLog(fx.dir, [words])]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(JSON.parse(fs.readFileSync(sf, 'utf8')).declined.words, words);
});
