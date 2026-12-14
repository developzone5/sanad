// 2026-12-13 (Codex re-check r2, PR 111 F3, F4): the signed-in marker, seen only as itself and on any shown copy.
//   F3: a marker text counts only as the whole text of one element, letter for letter (spaces aside): "Signed in" is
//       not seen in "Not signed in." (a wrong password's message) nor in "Signed in as Jane".
//   F4: every element that matches the marker is checked, not only the first: a hidden copy (a closed mobile menu) before
//       a shown one neither hides a good sign-in nor a marker a stranger already sees.
// The browser is a stand-in object handed to runCheck (no real browser starts). It answers getByText and locator as
// Playwright documents them: getByText(t) matches a text inside an element, case aside; { exact: true } matches the
// element's whole text, case counting; spaces are collapsed in both. first() is the first match; filter({ visible: true })
// keeps the shown ones. Every file goes to a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// A namespace import: on code without a new part the test fails by its own assertion, not a load error.
import * as bc from '../scripts/browser-check.mjs';
import { STEPS } from '../scripts/steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-r6-browser-marker-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const FAKE_PW = 'RoundSix-Secret-61';
const URL0 = 'http://localhost:3000';
const CSS = '#account-menu';

const F = (num, tag, type, more = {}) => ({ n: num, tag, type, name: '', id: '', autocomplete: '', form: 0, visible: true, text: '', ...more });
const LOGIN_FIELDS = [F(0, 'input', 'email', { name: 'email' }), F(1, 'input', 'password', { name: 'password' }), F(2, 'button', 'submit', { text: 'Sign in' })];
const mark = (num) => `[data-sanad-login="${num}"]`;
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
// Playwright's documented text match: a substring with case aside; exact: the whole string with case counting.
const textMatch = (el, t, opts = {}) => el.text !== undefined && (t instanceof RegExp ? t.test(norm(el.text))
  : opts.exact ? norm(el.text) === norm(t) : norm(el.text).toLowerCase().includes(norm(t).toLowerCase()));
// A stand-in locator over a list of elements { text | css, visible }.
function loc(list) {
  return {
    filter: (o = {}) => loc(o.visible === true ? list.filter((e) => e.visible) : o.visible === false ? list.filter((e) => !e.visible) : list),
    first: () => ({
      isVisible: async () => Boolean(list[0] && list[0].visible),
      waitFor: async () => { if (!(list[0] && list[0].visible)) throw new Error('not shown in time'); },
    }),
  };
}
// The page's elements: o.out before a sign-in (on every page), o.in after a right password, o.bad after a wrong one.
// /login holds the sign-in form; every other page is public (a stranger stays on it).
function fakeBrowser(o) {
  const log = { fills: [], clicks: [] };
  const browser = {
    close: async () => {},
    newContext: async () => {
      let state = 'out';
      return { addInitScript: async () => {}, close: async () => {}, cookies: async () => [], newPage: async () => {
        const st = { url: '', filled: {} };
        const els = () => (state === 'in' ? o.in : state === 'bad' ? o.bad : o.out) || [];
        return {
          setDefaultTimeout() {}, on() {},
          url: () => st.url,
          async goto(u) { st.url = u; return { status: () => 200 }; },
          // Playwright's waitForSelector (not strict) waits on the first match.
          async waitForSelector(sel) { const m = els().filter((e) => e.css === sel); if (!(m[0] && m[0].visible)) throw new Error('not shown in time'); },
          async waitForURL() {}, async waitForLoadState() {},
          async evaluate() { return state === 'out' && new URL(st.url).pathname === '/login' ? LOGIN_FIELDS : []; },
          async fill(sel, v) { log.fills.push(sel); st.filled[sel] = v; },
          async click(sel) {
            log.clicks.push(sel);
            state = st.filled[mark(0)] === 't@x.test' && st.filled[mark(1)] === o.password ? 'in' : 'bad';
            st.url = new URL(st.url).origin + '/welcome';
          },
          locator: (sel) => loc(els().filter((e) => e.css === sel)),
          getByText: (t, opts) => loc(els().filter((e) => textMatch(e, t, opts))),
          async screenshot({ path: p }) { fs.writeFileSync(p, 'png'); },
        };
      } };
    },
  };
  return { browser, log };
}
const notesDir = () => fs.mkdtempSync(path.join(root, 'notes-'));
const plan1 = () => bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher'] }));
const site1 = (login) => bc.readSite(JSON.stringify({ url: URL0, login: { path: '/login', ...login }, accounts: { Teacher: { user: 't@x.test', password: FAKE_PW } } }), ['Teacher'], {});
const once = async (o, login) => {
  const fake = fakeBrowser(o);
  const [row] = await bc.runCheck({ plan: plan1(), site: site1(login), notes: notesDir(), browser: fake.browser });
  return { row, log: fake.log };
};
const T = (text, visible = true) => ({ text, visible });
const C = (visible = true) => ({ css: CSS, visible });
const NOT_SEEN = 'sign-in not proven — marker not seen';
const SHOWN_OUT = 'sign-in not proven — the marker shows without signing in';

// ---- F3: the saved text itself, never as part of a longer text --------------------------------------------------

test('[r4 111 F3] a wrong password that shows "Not signed in." on a public page is not a sign-in with the marker "Signed in"', async () => {
  for (const bad of [[T('Not signed in.')], [T('You are not signed in')], [T('Signed in as nobody')], [T('signed in')]]) {
    const { row, log } = await once({ password: 'the-right-one', out: [T('Welcome')], bad: [T('Welcome'), ...bad] }, { signedInText: 'Signed in' });
    assert.equal(log.clicks.length, 1, 'the sign-in was sent');
    assert.equal(bc.rowPassed(row), false, `${bad[0].text}: ${JSON.stringify(row)}`);
    assert.deepEqual([row.loaded, row.why], [false, NOT_SEEN], `${bad[0].text}: ${JSON.stringify(row)}`);
  }
  // The same longer texts shown to a stranger are no marker shown without signing in: the form is still used.
  const stranger = await once({ password: FAKE_PW, out: [T('Not signed in.')], in: [T('Signed in')] }, { signedInText: 'Signed in' });
  assert.ok(bc.rowPassed(stranger.row), JSON.stringify(stranger.row));
  // A right password that shows the marker as the whole text of an element passes, spaces aside.
  for (const good of [[T('Signed in')], [T('  Signed \n in ')], [T('Not signed in.'), T('Signed in')]]) {
    const { row } = await once({ password: FAKE_PW, out: [T('Welcome')], in: good }, { signedInText: 'Signed in' });
    assert.ok(bc.rowPassed(row), `${JSON.stringify(good)}: ${JSON.stringify(row)}`);
  }
});

test('[r4 111 F3] the owner is told the rule where the marker is asked', () => {
  // The plan's question (steps.mjs) names the rule in the same words as the code.
  const facts = { lane: 'small', size: 'small', testsOnly: false, round: 0, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: false, breaks: false },
    open: { places: 0, siblings: 0 }, git: { head: '', clean: true, ahead: 0 }, pins: [], lastPin: null,
    proof: { done: false }, checks: {}, suite: { done: false }, notes: { known: true, all: [], open: [] }, decisions: [], config: {},
    browser: { record: false, asked: false, line: 'browser check: not done — no accounts record for r' } };
  const notes = path.join(root, 'plan-notes');
  fs.mkdirSync(path.join(notes, 'linked'), { recursive: true });
  const c = { gate: '/g', repo: '/r', notes, base: 'b', engine: 'claude', size: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts' }] };
  const plan = STEPS.find((s) => s.id === 'size').lines(c, facts).map((l) => l.text).join('\n');
  assert.match(String(bc.MARKER_RULE), /the whole text of one element, letter for letter/);
  assert.ok(plan.includes(bc.MARKER_RULE), plan);
});

// ---- F4: every matching element, before and after the sign-in ---------------------------------------------------

test('[r4 111 F4] a hidden copy of the marker before a shown one does not hide a good sign-in', async () => {
  for (const [login, inside] of [[{ signedInText: 'Signed in' }, [T('Signed in', false), T('Signed in')]], [{ signedIn: CSS }, [C(false), C()]]]) {
    const { row } = await once({ password: FAKE_PW, out: [T('Welcome')], in: inside }, login);
    assert.ok(bc.rowPassed(row), `${JSON.stringify(login)}: ${JSON.stringify(row)}`);
    // Only hidden copies: never seen.
    const hidden = await once({ password: FAKE_PW, out: [T('Welcome')], in: inside.map((e) => ({ ...e, visible: false })) }, login);
    assert.deepEqual([hidden.row.loaded, hidden.row.why], [false, NOT_SEEN], JSON.stringify(hidden.row));
  }
});

test('[r4 111 F4] a shown copy of the marker after a hidden one, seen by a stranger, stops the run before anything is typed', async () => {
  for (const [login, out] of [[{ signedInText: 'Signed in' }, [T('Signed in', false), T('Signed in')]], [{ signedIn: CSS }, [C(false), C()]]]) {
    const { row, log } = await once({ password: FAKE_PW, out, in: out, bad: out }, login);
    assert.equal(bc.rowPassed(row), false, JSON.stringify(row));
    assert.deepEqual([row.loaded, row.why], [false, SHOWN_OUT], `${JSON.stringify(login)}: ${JSON.stringify(row)}`);
    assert.deepEqual([log.fills, log.clicks], [[], []], 'nothing typed or sent when a stranger sees the marker');
    // Copies a stranger cannot see (all hidden) stop nothing: a right password that shows one passes.
    const ok = await once({ password: FAKE_PW, out: out.map((e) => ({ ...e, visible: false })), in: out }, login);
    assert.ok(bc.rowPassed(ok.row), JSON.stringify(ok.row));
  }
});
