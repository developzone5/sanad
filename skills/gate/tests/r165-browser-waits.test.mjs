// 2026-12-22 (owner, 1.6.5): "The browser check waits for nothing, and also misses late text." A row waited for a quiet
// network, which a page that polls never has, and then looked for its texts once. Now it waits for the texts of the row,
// within one limit, and for the network only a short time; signed out, each page is watched for the marker a fixed time.
//
// The browser is a stand-in object handed to runCheck (no real browser starts). It answers as playwright-core 1.65.0 does
// (types/types.d.ts, lib/coreBundle.js): isVisible answers at once, its timeout is ignored; waitFor waits; first() is the
// first match, shown or not; filter({ visible: true }) keeps the shown ones; getByText(t) matches a part of the text, case
// aside, and { exact: true } the whole text; networkidle comes once no request was open for 500 ms (an event stream does
// not count), stays once it came, and a wait for it ends with an error at its timeout. The time is real, in short pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as bc from '../scripts/browser-check.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-browser-waits-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const URL0 = 'http://localhost:3000';
const SECRET = 'Waits-Secret-165';
const MARKER = 'Sign out';
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const matches = (e, t, opts = {}) => (opts.exact ? norm(e.text) === norm(t) : norm(e.text).toLowerCase().includes(norm(t).toLowerCase()));

// o.out and o.in: the pages before and after the sign-in, each { '/path': page }. Times are ms after the page's load:
//   { els: [{ text, visible, at }], asks: [{ at, ms, status, type }], poll: <every ms>, errors: [{ at, text }], moves: [{ at, to }] }
// A list of pages for one path is one page per visit, the last one for every later visit.
function fakeBrowser(o) {
  const log = { fills: [], clicks: 0, idleMs: 0, shots: [] };
  const browser = { newContext: async () => {
    const timers = new Set();
    let signed = false, closed = false;
    const after = (ms, fn) => { const t = setTimeout(() => { timers.delete(t); if (!closed) fn(); }, ms); timers.add(t); };
    return { addInitScript: async () => {}, close: async () => { closed = true; for (const t of timers) clearTimeout(t); }, newPage: async () => {
      const on = {};
      const emit = (ev, x) => { for (const fn of on[ev] || []) fn(x); };
      let url = '', page = {}, loadedAt = 0, round = 0, busy = new Set(), quietSince = 0, idle = false;
      const visits = {};
      const pageAt = (u) => {
        const p = new URL(u).pathname, it = ((signed ? o.in : o.out) || {})[p] || {};
        if (!Array.isArray(it)) return it;
        visits[p] = (visits[p] || 0) + 1;
        return it[Math.min(visits[p], it.length) - 1];
      };
      const ask = ({ ms = 0, status = 200, type = 'fetch' }, mine) => {
        const q = { method: () => 'GET', url: () => `${URL0}/api/data`, resourceType: () => type, failure: () => null };
        const counts = type !== 'eventsource';
        if (counts) busy.add(q);
        emit('request', q);
        if (ms === Infinity) return;
        after(ms, () => {
          if (mine !== round) return;
          if (counts) { busy.delete(q); quietSince = Date.now(); }
          emit('response', { status: () => status, url: q.url, request: () => q });
          emit('requestfinished', q);
        });
      };
      const show = (u) => {
        const mine = ++round;
        url = u; page = pageAt(u); loadedAt = Date.now(); busy = new Set(); quietSince = Date.now(); idle = false;
        const later = (ms, fn) => (ms ? after(ms, () => { if (mine === round) fn(); }) : fn());
        for (const a of page.asks || []) later(a.at || 0, () => ask(a, mine));
        for (const e of page.errors || []) later(e.at || 0, () => emit('console', { type: () => 'error', text: () => e.text, location: () => ({ url: '' }) }));
        for (const m of page.moves || []) later(m.at, () => show(URL0 + m.to));
        if (page.poll) { const again = () => { ask({ ms: page.poll / 2 }, mine); later(page.poll, again); }; again(); }
      };
      const shown = (e) => e.visible !== false;
      const loc = (pick) => ({
        filter: (f = {}) => loc(() => pick().filter((e) => (f.visible === undefined ? true : shown(e) === f.visible))),
        first: () => {
          const now = () => { const e = pick()[0]; return Boolean(e && shown(e)); };
          return { isVisible: async () => now(), waitFor: async ({ timeout }) => { const end = Date.now() + timeout; while (!now()) { if (Date.now() >= end) throw new Error('Timeout exceeded'); await sleep(10); } } };
        },
      });
      const els = () => (page.els || []).filter((e) => Date.now() - loadedAt >= (e.at || 0));
      return {
        setDefaultTimeout() {}, on(ev, fn) { (on[ev] = on[ev] || []).push(fn); },
        url: () => url,
        async goto(u) { show(u); return { status: () => page.status || 200 }; },
        async waitForSelector() {},
        async waitForLoadState(state, { timeout }) {
          assert.equal(state, 'networkidle');
          const from = Date.now();
          try {
            while (!idle) {
              if (!busy.size && Date.now() - quietSince >= 500) idle = true;
              else if (Date.now() - from >= timeout) throw new Error('Timeout exceeded');
              else await sleep(10);
            }
          } finally { log.idleMs += Date.now() - from; }
        },
        async evaluate() { return []; },
        async fill(sel, v) { log.fills.push(v); },
        async click() { log.clicks += 1; signed = true; show(`${URL0}/home`); },
        locator: () => loc(() => []),
        getByText: (t, opts) => loc(() => els().filter((e) => matches(e, t, opts))),
        async screenshot({ path: p }) { log.shots.push(els().map((e) => e.text)); fs.writeFileSync(p, 'png'); },
      };
    } };
  } };
  return { browser, log };
}
const HOME = { '/home': { els: [{ text: MARKER }] } };
// One row of /reports that looks for `see`. `out`: the pages of a stranger; `reports`: the page once signed in.
async function row({ out = {}, reports = {}, others = {}, see = [], timeoutMs = 6000 }) {
  const { browser, log } = fakeBrowser({ out, in: { ...HOME, ...others, '/reports': reports } });
  const plan = bc.readPlan(JSON.stringify({ url: URL0, pages: ['/reports'], roles: ['Teacher'], ...(see.length ? { lines: [{ id: 'T1', see }] } : {}) }));
  const login = { path: '/login', user: '#u', password: '#p', submit: '#s', signedInText: MARKER };
  const site = bc.readSite(JSON.stringify({ url: URL0, login, accounts: { Teacher: { user: 't@x.test', password: SECRET } } }), ['Teacher'], {});
  const from = Date.now();
  const [r] = await bc.runCheck({ plan, site, notes: fs.mkdtempSync(path.join(root, 'notes-')), browser, timeoutMs });
  return { r, log, ms: Date.now() - from };
}

test('a page that polls: the row goes on once its text is seen, and waits for the network 2 s at most', async () => {
  const live = { poll: 200, els: [{ text: 'Reports' }] };
  const { r, log } = await row({ out: { '/reports': { poll: 200 }, '/login': { poll: 200 } }, reports: live, see: ['Reports'] });
  assert.ok(bc.rowPassed(r), JSON.stringify(r));
  assert.ok(log.idleMs < 3500, `the whole row waited ${log.idleMs} ms for a quiet network that never comes`);
});

test('a page that polls: a failed request and a console error in the short network wait still fail the row', async () => {
  const { r } = await row({ reports: { poll: 200, els: [{ text: 'Reports' }], asks: [{ at: 300, ms: 700, status: 500 }], errors: [{ at: 900, text: `boom ${SECRET}` }] }, see: ['Reports'] });
  assert.equal(bc.rowPassed(r), false);
  assert.deepEqual([r.loaded, r.consoleErrors, r.failedRequests], [true, ['boom [hidden]'], [`GET ${URL0}/api/data — 500`]]);
});

test('texts that show 1.5 s and 2.5 s after the load are seen, and the screenshot is taken after them', async () => {
  const { r, log } = await row({ reports: { els: [{ text: 'Reports' }, { text: 'Total: 12', at: 1500 }, { text: 'Export', at: 2500 }] }, see: ['Reports', 'total', 'Export'] });
  assert.deepEqual(r.lines, [{ id: 'T1', seen: true, missing: [] }]);
  assert.ok(bc.rowPassed(r), JSON.stringify(r));
  assert.deepEqual(log.shots, [['Reports', 'Total: 12', 'Export']]);
});

test('texts that never come are "not seen", and all texts of the row share one limit', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const { r, ms } = await row({ reports: { els: [{ text: 'Reports' }] }, see: ['Never one', 'Reports', 'Never two', 'Never three', 'Never four'], timeoutMs: 3000 });
  assert.deepEqual(r.lines, [{ id: 'T1', seen: false, missing: ['Never one', 'Never two', 'Never three', 'Never four'] }]);
  assert.equal(r.loaded, true);
  assert.equal(bc.rowPassed(r), false);
  assert.ok(r.screenshot, 'the screenshot is still taken');
  assert.ok(ms < 12000, `one limit of 3 s for the row, not one per text: the row took ${ms} ms`);
});

test('any shown copy of a text counts: a hidden first copy before a shown second one; hidden copies alone do not', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const [both, hidden] = await Promise.all([
    row({ reports: { els: [{ text: 'Invoices', visible: false }, { text: 'Invoices' }] }, see: ['Invoices'] }),
    row({ reports: { els: [{ text: 'Invoices', visible: false }, { text: 'Invoices', visible: false }] }, see: ['Invoices'], timeoutMs: 2500 }),
  ]);
  assert.deepEqual(both.r.lines, [{ id: 'T1', seen: true, missing: [] }]);
  assert.ok(bc.rowPassed(both.r), JSON.stringify(both.r));
  assert.deepEqual(hidden.r.lines, [{ id: 'T1', seen: false, missing: ['Invoices'] }]);
});

const SHOWN_OUT = 'sign-in not proven — the marker shows without signing in';
test('a marker that shows late to a stranger is caught on the page and on the sign-in page: nothing is typed', async () => {
  await Promise.all(['/reports', '/login'].map(async (at) => {
    const { r, log } = await row({ out: { [at]: { els: [{ text: MARKER, at: 1500 }] } }, reports: { els: [{ text: 'Reports' }] }, see: ['Reports'] });
    assert.deepEqual([r.loaded, r.why], [false, SHOWN_OUT], at);
    assert.deepEqual([log.fills, log.clicks], [[], 0], at);
  }));
});

test('a marker a slow answer brings to a stranger after the fixed watch is still caught', async () => {
  const { r, log } = await row({ out: { '/reports': { asks: [{ ms: 3200 }], els: [{ text: MARKER, at: 3400 }] } } });
  assert.deepEqual([r.loaded, r.why, log.fills], [false, SHOWN_OUT, []]);
});

// 2026-12-22 (second read of 1.6.5): the page polled here too, and the watch did not wait for its requests; so it missed a
// marker that a request made late in the watch brought, which the check before 1.6.5 caught. A page that polls is watched to
// the old limit again (r165-read2-browser.test.mjs); an open event stream still lengthens nothing.
test('signed out, an open event stream does not lengthen the watch', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const live = { asks: [{ ms: Infinity, type: 'eventsource' }] };
  const { r, ms } = await row({ out: { '/reports': live, '/login': live }, reports: { els: [{ text: 'Reports' }] }, see: ['Reports'] });
  assert.ok(bc.rowPassed(r), JSON.stringify(r));
  assert.ok(ms < 8500, `two pages of 5 s each were watched: ${ms} ms`);
});

test('a page that is sent on late: the address is read again, and a text seen on another page does not count', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const text = [{ text: 'Reports' }];
  const through = { '/loading': { poll: 200, els: text, moves: [{ at: 2600, to: '/reports' }] } };
  const sent = { moves: [{ at: 50, to: '/loading' }] };
  const [moved, back, other, there, lost] = await Promise.all([
    row({ reports: { moves: [{ at: 1500, to: '/other' }] }, others: { '/other': { els: text } }, see: ['Reports'] }),
    row({ reports: { poll: 200, moves: [{ at: 2600, to: '/login' }] }, others: { '/login': { els: text } }, see: ['Reports'], timeoutMs: 4000 }),
    row({ reports: { poll: 200, moves: [{ at: 2600, to: '/other' }] }, others: { '/other': {} }, see: ['Reports'], timeoutMs: 20000 }),
    row({ reports: [sent, { poll: 200, els: text }], others: through, see: ['Reports'] }),
    row({ reports: [sent, { poll: 200 }], others: through, see: ['Reports'], timeoutMs: 4000 }),
  ]);
  // A quiet page, sent on while its late text is waited for, to a page that shows the text.
  assert.deepEqual([moved.r.loaded, moved.r.why], [false, 'opened /other, not the page']);
  // Sent back to the sign-in page after the short network wait, before its text came.
  assert.deepEqual([back.r.loaded, back.r.why], [false, 'sent back to sign-in']);
  // Sent to another page that is quiet: that address is final, and the row ends there, not at its whole limit.
  assert.deepEqual([other.r.loaded, other.r.why], [false, 'opened /other, not the page']);
  assert.ok(other.ms < 15000, `the row waited for texts on a page that is not its own: ${other.ms} ms`);
  // On its way through another page that shows the same text, then on the page again: with its text, and without it.
  assert.ok(bc.rowPassed(there.r), JSON.stringify(there.r));
  assert.deepEqual([lost.r.loaded, lost.r.lines], [true, [{ id: 'T1', seen: false, missing: ['Reports'] }]]);
});
