import './safe-env.mjs';
// 2026-12-22 (second read of 1.6.5): four ways the new waits of the browser check let a row pass, or fail, on what the page
// did not show: a marker a chain of requests brings to a stranger late, a text shown only during the short network wait, a
// page sent on while its texts are looked for, and a text that comes after the row's limit.
//
// The browser is a stand-in object, as in r165-browser-waits.test.mjs (it answers as playwright-core does). The clock is the
// test's own (node:test mock timers), so a row of many seconds takes no time and every moment below is exact.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as bc from '../scripts/browser-check.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-browser-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const URL0 = 'http://localhost:3000';
const MARKER = 'Sign out';
const SHOWN_OUT = 'sign-in not proven — the marker shows without signing in';
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// o.out and o.in: the pages before and after the sign-in, { '/path': page }. Times are ms after the page's load:
//   els    [{ text, from, to }]   what the page shows, and when
//   asks   [{ from, ms, type }]   its requests; `poll`: one every so many ms, open half that time
//   moves  [{ from, to }]         where it is sent on; onLook(show, text), onShot(show): the same, in the middle of a call
function fakeBrowser(o) {
  const log = { fills: [], signedOutMs: 0 };
  const newPage = async () => {
    const on = {};
    const emit = (ev, x) => { for (const fn of on[ev] || []) fn(x); };
    let signed = false, url = '', page = {}, loaded = 0, round = 0, busy = new Set(), ended = 0, idle = false;
    const later = (ms, mine, fn) => { if (ms) setTimeout(() => { if (mine === round) fn(); }, ms); else fn(); };
    const ask = ({ ms = 0, type = 'fetch' }, mine) => {
      const q = { method: () => 'GET', url: () => `${URL0}/api`, resourceType: () => type, failure: () => null };
      if (type !== 'eventsource') busy.add(q);
      emit('request', q);
      if (ms !== Infinity) later(ms, mine, () => { if (busy.delete(q)) ended = Date.now(); emit('requestfinished', q); });
    };
    const show = (to) => {
      const mine = ++round;
      url = new URL(to, URL0).href; page = ((signed ? o.in : o.out) || {})[new URL(url).pathname] || {};
      loaded = Date.now(); busy = new Set(); ended = Date.now(); idle = false;
      for (const a of page.asks || []) later(a.from || 0, mine, () => ask(a, mine));
      for (const m of page.moves || []) later(m.from, mine, () => show(m.to));
      if (page.poll) { const again = () => { ask({ ms: page.poll / 2 }, mine); later(page.poll, mine, again); }; again(); }
    };
    const shown = (text, exact) => (page.els || []).some((e) => {
      const t = Date.now() - loaded;
      return t >= (e.from || 0) && t < (e.to ?? Infinity) && (exact ? e.text === text : e.text.includes(text));
    });
    return {
      setDefaultTimeout() {}, on(ev, fn) { (on[ev] = on[ev] || []).push(fn); },
      url: () => url,
      async goto(u) { show(u); return { status: () => 200 }; },
      async waitForSelector() {},
      async waitForLoadState(state, { timeout }) {
        assert.equal(state, 'networkidle');
        for (const start = Date.now(); !idle; await wait(10)) {
          if (!busy.size && Date.now() - ended >= 500) idle = true;
          else if (Date.now() - start >= timeout) throw new Error('Timeout exceeded');
        }
      },
      async evaluate() { return []; },
      async fill(sel, v) { if (!log.fills.length) log.signedOutMs = Date.now(); log.fills.push(v); },
      async click() { signed = true; show('/home'); },
      getByText: (text, { exact }) => {
        const it = { filter: () => it, first: () => it,
          isVisible: async () => { if (page.onLook) page.onLook(show, text); return shown(text, exact); },
          waitFor: async () => { while (!shown(text, exact)) await wait(10); } };
        return it;
      },
      async screenshot({ path: p }) { if (page.onShot) page.onShot(show); fs.writeFileSync(p, 'png'); },
    };
  };
  return { log, browser: { newContext: async () => ({ addInitScript: async () => {}, close: async () => {}, newPage }) } };
}

// One row of /reports that looks for `see`, on the test's own clock.
async function row(t, { out = {}, reports = {}, others = {}, see = [], limit = 6000 }) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    const { browser, log } = fakeBrowser({ out, in: { '/home': { els: [{ text: MARKER }] }, ...others, '/reports': reports } });
    const plan = bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher'], ...(see.length ? { lines: [{ id: 'T1', see }] } : {}) }));
    const login = { path: '/login', user: '#u', password: '#p', submit: '#s', signedInText: MARKER };
    const site = bc.readSite(JSON.stringify({ url: URL0, login, accounts: { Teacher: { user: 't@x.test', password: 'Read2-Secret-165' } } }), ['Teacher'], {});
    let rows = null, failed = null;
    bc.runCheck({ plan, site, notes: fs.mkdtempSync(path.join(root, 'notes-')), browser, timeoutMs: limit }).then((r) => { rows = r; }, (e) => { failed = e; });
    for (let ms = 0; !rows && !failed; ms += 10) {
      if (ms > 120000) throw new Error('the row did not end');
      await new Promise((done) => { setImmediate(done); });
      t.mock.timers.tick(10);
    }
    if (failed) throw failed;
    return { r: rows[0], log };
  } finally { t.mock.timers.reset(); }
}
const CHAIN = [{ ms: 2200 }, { from: 2200, ms: 1000 }];

test('signed out: a marker the second of two requests in a row brings is caught, on the page and on the sign-in page', async (t) => {
  for (const at of ['/reports', '/login']) {
    const { r, log } = await row(t, { out: { [at]: { asks: CHAIN, els: [{ text: MARKER, from: 3200 }] } } });
    assert.deepEqual([r.loaded, r.why, log.fills], [false, SHOWN_OUT, []], at);
  }
});

test('signed out: a page that polls is watched as long as before 1.6.5, so a marker shown at 4 s is caught', async (t) => {
  const { r, log } = await row(t, { out: { '/reports': { poll: 200, els: [{ text: MARKER, from: 4000 }] } } });
  assert.deepEqual([r.loaded, r.why, log.fills], [false, SHOWN_OUT, []]);
});

test('signed out: a quiet page and one with an open event stream take 2 s each; requests that never end stop at 5 s', async (t) => {
  const stream = { asks: [{ ms: Infinity, type: 'eventsource' }] }, stuck = { asks: [{ ms: Infinity }] };
  for (const [page, least, most] of [[{}, 4000, 4300], [stream, 4000, 4300], [stuck, 10000, 10300]]) {
    const { r, log } = await row(t, { out: { '/reports': page, '/login': page } });
    assert.ok(bc.rowPassed(r), JSON.stringify(r));
    assert.ok(log.signedOutMs >= least && log.signedOutMs <= most, `${JSON.stringify(page)}: ${log.signedOutMs}`);
  }
});

test('a text shown only during the short network wait is seen', async (t) => {
  const { r } = await row(t, { reports: { poll: 200, els: [{ text: 'Saved', from: 100, to: 1200 }] }, see: ['Saved'] });
  assert.deepEqual(r.lines, [{ id: 'T1', seen: true, missing: [] }]);
  assert.ok(bc.rowPassed(r), JSON.stringify(r));
});

test('a quiet page sent on while its texts are looked for does not pass with the next page\'s texts', async (t) => {
  const others = { '/other': { els: [{ text: 'Reports' }, { text: 'Total' }] } };
  // Sent on at the look for the first text, and at the look for the second one, after the first was seen on the page itself.
  for (const [at, els] of [['Reports', []], ['Total', [{ text: 'Reports' }]]]) {
    const { r } = await row(t, { reports: { els, onLook: (show, text) => { if (text === at) show('/other'); } }, others, see: ['Reports', 'Total'] });
    assert.deepEqual([r.loaded, r.why], [false, 'opened /other, not the page'], at);
    assert.equal(bc.rowPassed(r), false, at);
    assert.deepEqual(r.lines, [{ id: 'T1', seen: false, missing: ['Reports', 'Total'] }], at);
  }
});

test('a page sent on while its screenshot is taken does not pass', async (t) => {
  const { r } = await row(t, { reports: { els: [{ text: 'Reports' }], onShot: (show) => show('/other') }, see: ['Reports'] });
  assert.deepEqual([r.loaded, r.why, r.ended], [false, 'opened /other, not the page', `${URL0}/other`]);
  assert.equal(bc.rowPassed(r), false);
});

test('a text that comes after the row\'s limit is not seen; one that comes just before it is', async (t) => {
  for (const [from, seen] of [[3001, false], [2850, true]]) {
    const { r } = await row(t, { reports: { els: [{ text: 'Reports', from }] }, see: ['Reports'], limit: 3000 });
    assert.deepEqual([r.loaded, r.lines[0].seen], [true, seen], String(from));
  }
});
