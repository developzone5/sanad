// 2026-12-13 (owner, rules 3 and 4, PR 111): the browser check's decline and sign-in, made simple.
//   Rule 3: only one of a short fixed list of clear, lasting declines, as the owner's whole message, turns the check off
//   for the project; anything else ("for now", "for 24h", a question, extra words) changes nothing and keeps the accounts.
//   Rule 4: a sign-in passes only when the signed-in marker saved with the accounts is seen; no marker, or the marker not
//   seen, is "sign-in not proven", never a pass.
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
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-r5-browser-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const FAKE_PW = 'RoundFive-Secret-53';
const URL0 = 'http://localhost:3000';
const MARKER_TEXT = 'Signed in as';
const MARKER_CSS = '#account-menu';
let n = 0;

// A repository named Shop, a fresh state folder and an empty git config (as pr3-r2-browser.test.mjs).
function fixture() {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'Shop'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  const gitconfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(dir, 'projects'), R5_PW: FAKE_PW };
  delete env.CLAUDE_CODE_SESSION_ID;
  execFileSync('git', ['init', '-q', repo], { env, windowsHide: true });
  const run = (args) => spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  const sf = bc.siteFile(repo, '', { SANAD_STATE_DIR: state });
  const save = () => assert.equal(run(['accounts', '--repo', repo, '--url', URL0, '--role', 'Teacher=t@x.test', '--password-env', 'R5_PW']).status, 0);
  return { dir, repo, state, env, run, sf, save };
}
// A session log whose owner messages are the given texts (the shape the scanner reads as typed by a human).
function sessionLog(dir, messages) {
  const file = path.join(dir, `session-${++n}.jsonl`);
  fs.writeFileSync(file, messages.map((text, i) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(Date.UTC(2026, 11, 13, 11, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
  return file;
}

// ---- a stand-in browser for runCheck --------------------------------------------------------------------------

const F = (num, tag, type, more = {}) => ({ n: num, tag, type, name: '', id: '', autocomplete: '', form: 0, visible: true, text: '', ...more });
const LOGIN_FIELDS = [F(0, 'input', 'email', { name: 'email' }), F(1, 'input', 'password', { name: 'password' }), F(2, 'button', 'submit', { text: 'Sign in' })];
const mark = (num) => `[data-sanad-login="${num}"]`;
// A stand-in locator with one match: first() gives it, filter() keeps it.
const L = (first) => { const l = { first, filter: () => l }; return l; };
// A sign-in form at /login; a stranger who opens another page is sent there unless the pages are public. A right
// password lands on o.good (default /home), a wrong one on o.bad (default /login), both form-free pages. The marker text
// and the marker element show only once signed in, or to anyone with o.publicMarker.
// o: { accounts: { user: password }, publicPages, good, bad, publicMarker }
function fakeBrowser(o) {
  const log = { fills: [], clicks: [] };
  const browser = {
    close: async () => {},
    newContext: async () => {
      let signed = false;
      return { addInitScript: async () => {}, close: async () => {}, cookies: async () => [], newPage: async () => {
        const st = { url: '', path: '', filled: {} };
        const land = (p) => { st.url = new URL(st.url).origin + p; st.path = p; };
        return {
          setDefaultTimeout() {}, on() {},
          url: () => st.url,
          async goto(u) {
            st.url = u;
            const p = new URL(u).pathname;
            land(!signed && !o.publicPages && p !== '/login' ? '/login' : p);
            return { status: () => 200 };
          },
          async waitForSelector(sel) { if (sel === MARKER_CSS && !signed && !o.publicMarker) throw new Error('not shown in time'); },
          async waitForURL() {}, async waitForLoadState() {},
          async evaluate() { return !signed && st.path === '/login' ? LOGIN_FIELDS : []; },
          async fill(sel, v) { log.fills.push(sel); st.filled[sel] = v; },
          async click(sel) {
            log.clicks.push(sel);
            const user = st.filled[mark(0)];
            if (o.accounts && user in o.accounts && st.filled[mark(1)] === o.accounts[user]) { signed = true; land(o.good || '/home'); } else land(o.bad || '/login');
          },
          // The marker element; the old guess read a password box here, shown only on the sign-in page.
          // 2026-12-13 (Codex re-check r2, PR 111 F4): filter({ visible }) keeps the one copy here.
          locator: (sel) => L(() => {
            const shown = async () => (sel === MARKER_CSS ? signed || Boolean(o.publicMarker) : !signed && st.path === '/login');
            return { isVisible: shown, waitFor: async () => { if (!(await shown())) throw new Error('not shown in time'); } };
          }),
          // The marker text shows once signed in, and to a stranger too when o.publicMarker (a public page that holds it).
          getByText: (t) => L(() => ({
            isVisible: async () => signed || (Boolean(o.publicMarker) && t === MARKER_TEXT),
            waitFor: async () => { if (!((signed || o.publicMarker) && t === MARKER_TEXT)) throw new Error('not shown in time'); },
          })),
          async screenshot({ path: p }) { fs.writeFileSync(p, 'png'); },
        };
      } };
    },
  };
  return { browser, log };
}
const notesDir = () => fs.mkdtempSync(path.join(root, 'notes-'));
const plan1 = () => bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher'] }));
const site1 = (login) => bc.readSite(JSON.stringify({ url: URL0, ...(login ? { login } : {}), accounts: { Teacher: { user: 't@x.test', password: FAKE_PW } } }), ['Teacher'], {});
const once = async (o, site) => {
  const fake = fakeBrowser(o);
  const [row] = await bc.runCheck({ plan: plan1(), site, notes: notesDir(), browser: fake.browser });
  return { row, log: fake.log };
};
const RIGHT = { 't@x.test': FAKE_PW };
const WRONG = { 't@x.test': 'the-right-one' };

// ---- rule 3: the decline --------------------------------------------------------------------------------------

test('[r5 111 browser] words that are not a listed decline, as the owner\'s whole message, change nothing: the accounts stay', () => {
  const combined = 'Skip the browser check for this project. Actually, run it for both roles.';
  const cases = [
    // [the words given, the owner's messages]
    ['Skip the browser check here for 24h.', ['Skip the browser check here for 24h.']],
    [combined, [combined]],
    ['Skip the browser check for this project.', [combined]],
    ['Skip the browser check for now.', ['Skip the browser check for now.']],
    ['Skip the browser check for this project?', ['Skip the browser check for this project?']],
    ['Skip the browser check for this project for 48 hours.', ['Skip the browser check for this project for 48 hours.']],
    ['skip the browser check', ['skip the browser check']],
  ];
  for (const [words, messages] of cases) {
    const fx = fixture();
    fx.save();
    const before = fs.readFileSync(fx.sf, 'utf8');
    const r = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', words, '--transcript', sessionLog(fx.dir, messages)]);
    assert.equal(r.status, 2, `${words}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /not saved — /, words);
    assert.equal(fs.readFileSync(fx.sf, 'utf8'), before, `${words}: the saved accounts stay`);
  }
  for (const words of ['Skip the browser check here for 24h.', combined, 'Skip the browser check for this project?', 'Skip the browser check for this project for 2d.'])
    assert.equal(bc.declines(words), false, words);
});

test('[r5 111 browser] a listed decline as the owner\'s whole message turns the check off and removes the saved accounts', () => {
  assert.ok(Array.isArray(bc.DECLINES) && bc.DECLINES.length > 0 && bc.DECLINES.length <= 8, 'one short exported list');
  assert.ok(bc.DECLINES.some((d) => /[؀-ۿ]/.test(d)), 'the list holds Arabic declines too');
  // Case, spaces, curly quotes and a final "." or "!" aside; a "?" never matches.
  for (const words of ['Skip the browser check for this project.', 'SKIP the browser check for this project!', '  no browser check for this project ',
    'Don’t run the browser check in this project.', 'لا تشغل فحص المتصفح في هذا المشروع.']) assert.equal(bc.declines(words), true, words);
  for (const words of ['Skip the browser check for this project.', 'لا تشغل فحص المتصفح في هذا المشروع']) {
    const fx = fixture();
    fx.save();
    const r = fx.run(['accounts', '--repo', fx.repo, '--none', '--words', words, '--transcript', sessionLog(fx.dir, ['Please add the export button.', words])]);
    assert.equal(r.status, 0, `${words}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /the owner declined the browser check for Shop; saved, not asked again \(the saved accounts were removed\)/);
    const saved = JSON.parse(fs.readFileSync(fx.sf, 'utf8'));
    assert.equal(saved.declined.words, words);
    assert.equal(saved.accounts, undefined);
    // Saving accounts again is the way back: it replaces the decline.
    const back = fx.run(['accounts', '--repo', fx.repo, '--url', URL0, '--role', 'Teacher=t@x.test', '--password-env', 'R5_PW', '--signed-in-text', MARKER_TEXT]);
    assert.equal(back.status, 0, back.stdout + back.stderr);
    assert.match(back.stdout, /the owner's earlier decline is replaced by these accounts/);
  }
});

// ---- rule 4: the sign-in --------------------------------------------------------------------------------------

test('[r5 111 browser] a sign-in with no saved marker is "sign-in not proven", never a pass, and nothing is typed', async () => {
  const { row, log } = await once({ accounts: RIGHT }, site1());
  assert.equal(bc.rowPassed(row), false, JSON.stringify(row));
  assert.deepEqual([row.loaded, row.why], [false, 'sign-in not proven — no marker saved'], JSON.stringify(row));
  assert.deepEqual([log.fills, log.clicks], [[], []], 'no password typed when nothing can prove the sign-in');
  // The table and FOR YOUR CHECK name it as a failed row; ready counts it failed (rowPassed false).
  assert.match(bc.tableText([row]), /BROWSER CHECK: 1 row\(s\), 1 failed/);
  assert.match(bc.handoffText({ base: URL0, plan: plan1(), site: site1(), results: [row] }), /the browser run failed here \(sign-in not proven — no marker saved\)/);
});

test('[r5 111 browser] a wrong password sent to a form-free page, with a public target, is "sign-in not proven"', async () => {
  for (const login of [{ path: '/login' }, { path: '/login', signedInText: MARKER_TEXT }, { path: '/login', signedIn: MARKER_CSS }]) {
    const { row } = await once({ accounts: WRONG, publicPages: true, bad: '/welcome' }, site1(login));
    assert.equal(bc.rowPassed(row), false, JSON.stringify(row));
    assert.equal(row.loaded, false, JSON.stringify(row));
    const marked = login.signedIn || login.signedInText;
    assert.equal(row.why, marked ? 'sign-in not proven — marker not seen' : 'sign-in not proven — no marker saved', JSON.stringify(row));
  }
});

test('[r5 111 browser] a wrong password, with the marker on the public page, never passes: nothing is typed', async () => {
  for (const login of [{ path: '/login', signedInText: MARKER_TEXT }, { signedInText: MARKER_TEXT }, { path: '/login', signedIn: MARKER_CSS }]) {
    const { row, log } = await once({ accounts: WRONG, publicPages: true, publicMarker: true, bad: '/welcome' }, site1(login));
    assert.equal(bc.rowPassed(row), false, JSON.stringify(row));
    assert.deepEqual([row.loaded, row.why], [false, 'sign-in not proven — the marker shows without signing in'], JSON.stringify(row));
    assert.deepEqual([log.fills, log.clicks], [[], []], 'nothing typed or sent when the marker proves nothing');
  }
  // A right password is no proof either while a stranger sees the marker.
  const { row } = await once({ accounts: RIGHT, publicPages: true, publicMarker: true }, site1({ path: '/login', signedInText: MARKER_TEXT }));
  assert.equal(bc.rowPassed(row), false, JSON.stringify(row));
});

test('[r5 111 browser] the marker is asked and saved with the accounts; a sign-in whose saved marker is seen passes', async () => {
  for (const [opt, value, key] of [['--signed-in-text', MARKER_TEXT, 'signedInText'], ['--signed-in', MARKER_CSS, 'signedIn']]) {
    const fx = fixture();
    const r = fx.run(['accounts', '--repo', fx.repo, '--url', URL0, '--role', 'Teacher=t@x.test', '--password-env', 'R5_PW', opt, value]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /signed in when the (text|element) /);
    assert.doesNotMatch(r.stdout, /no signed-in marker is saved/);
    const saved = JSON.parse(fs.readFileSync(fx.sf, 'utf8'));
    assert.equal(saved.login[key], value);
    const site = bc.readSite(fs.readFileSync(fx.sf, 'utf8'), ['Teacher'], { R5_PW: FAKE_PW });
    const good = await once({ accounts: RIGHT }, site);
    assert.ok(bc.rowPassed(good.row), JSON.stringify(good.row));
    const bad = await once({ accounts: WRONG }, site);
    assert.deepEqual([bad.row.loaded, bad.row.why], [false, 'sign-in not proven — marker not seen'], JSON.stringify(bad.row));
  }
  // Accounts saved with no marker: a note says every row will read "sign-in not proven".
  const fx = fixture();
  const plain = fx.run(['accounts', '--repo', fx.repo, '--url', URL0, '--role', 'Teacher=t@x.test', '--password-env', 'R5_PW']);
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /NOTE: no signed-in marker is saved: every row will read "sign-in not proven — no marker saved"/);
  // One marker only, never empty.
  assert.throws(() => site1({ signedIn: MARKER_CSS, signedInText: MARKER_TEXT }), /one signed-in marker/);
  assert.throws(() => site1({ signedInText: ' ' }), /signedInText/);
});
