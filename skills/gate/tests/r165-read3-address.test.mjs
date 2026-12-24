import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5): the browser check compared only the path of an address. The text of `?tab=open`, shown for
// a moment while loading, passed the row of `?tab=closed`; and a row that had failed at its limit passed when the address
// became the page's while the screenshot was taken.
//
// The browser is a stand-in object and the clock is the test's own, as in r165-read2-browser.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as bc from '../scripts/browser-check.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-address-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const URL0 = 'http://localhost:3000', MARKER = 'Sign out';
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// The signed-in pages by their full address: { texts: [what it shows], to: [ms, address] (it is sent on), busy: true (its
// network never rests), onShot: an address it is sent to while the screenshot is taken }.
function fakeBrowser(pages) {
  const newPage = async () => {
    let signed = false, url = '', page = {}, loaded = 0, round = 0;
    const show = (to) => {
      const mine = ++round;
      url = new URL(to, URL0).href;
      page = (signed && pages[url.replace(URL0, '')]) || {};
      loaded = Date.now();
      if (page.to) setTimeout(() => { if (mine === round) show(page.to[1]); }, page.to[0]);
    };
    const shown = (text) => (page.texts || []).includes(text);
    return {
      setDefaultTimeout() {}, on() {}, url: () => url,
      async goto(u) { show(u); return { status: () => 200 }; },
      async waitForSelector() {}, async evaluate() { return []; }, async fill() {},
      async waitForLoadState() { if (page.busy || Date.now() - loaded < 500) throw new Error('Timeout exceeded'); },
      async click() { signed = true; show('/home'); },
      getByText: (text) => {
        const it = { filter: () => it, first: () => it, isVisible: async () => shown(text), waitFor: async () => { while (!shown(text)) await wait(10); } };
        return it;
      },
      async screenshot({ path: p }) { if (page.onShot) show(page.onShot); fs.writeFileSync(p, 'png'); },
    };
  };
  return { newContext: async () => ({ addInitScript: async () => {}, close: async () => {}, newPage }) };
}

// The row of `page`, which looks for `see`.
async function row(t, page, see, pages) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    const plan = bc.readPlan(JSON.stringify({ url: URL0, pages: [page], roles: ['Teacher'], ...(see.length ? { lines: [{ id: 'T1', see }] } : {}) }));
    const login = { path: '/login', user: '#u', password: '#p', submit: '#s', signedInText: MARKER };
    const site = bc.readSite(JSON.stringify({ url: URL0, login, accounts: { Teacher: { user: 't@x.test', password: 'Read3-Secret-165' } } }), ['Teacher'], {});
    let rows = null, failed = null;
    bc.runCheck({ plan, site, notes: fs.mkdtempSync(path.join(root, 'notes-')), browser: fakeBrowser({ '/home': { texts: [MARKER] }, ...pages }), timeoutMs: 6000 })
      .then((r) => { rows = r; }, (e) => { failed = e; });
    for (let ms = 0; !rows && !failed; ms += 10) {
      if (ms > 120000) throw new Error('the row did not end');
      await new Promise((done) => { setImmediate(done); });
      t.mock.timers.tick(10);
    }
    if (failed) throw failed;
    return rows[0];
  } finally { t.mock.timers.reset(); }
}

test('a text of the page before does not count after the query, or the route after #, has changed', async (t) => {
  for (const [page, other] of [['/orders?tab=closed', '/orders?tab=open'], ['/app#/closed', '/app#/open']]) {
    const last = page.includes('?') ? page + '&ready=1' : page + '?ready=1';
    const r = await row(t, page, ['Paid'], { [page]: { to: [50, other] }, [other]: { texts: ['Paid'], to: [300, last] }, [last]: {} });
    assert.deepEqual([r.why, r.lines], ['', [{ id: 'T1', seen: false, missing: ['Paid'] }]], page);
    assert.equal(bc.rowPassed(r), false, page);
  }
});

test('a row that ends on another value of its query, or on another site, is not its page', async (t) => {
  const page = '/orders?tab=closed';
  for (const [to, why] of [['/orders?tab=open', 'opened /orders with another query, not the page'], ['http://other.test:3000/orders?tab=closed', 'opened http://other.test:3000/orders, not the page']]) {
    const r = await row(t, page, ['Paid'], { [page]: { to: [50, to] }, [to]: { texts: ['Paid'] } });
    assert.deepEqual([r.loaded, r.why, bc.rowPassed(r)], [false, why, false], to);
  }
});

test('an app that adds its own query once, or takes one away that it has read, still passes', async (t) => {
  for (const [page, to] of [['/orders', '/orders?page=1'], ['/orders?tab=closed', '/orders?tab=closed&page=1'], ['/orders?welcome=1', '/orders']]) {
    const r = await row(t, page, ['Paid'], { [page]: { texts: ['Paid'], to: [300, to] }, [to]: { texts: ['Paid'] } });
    assert.ok(bc.rowPassed(r), `${page}: ${JSON.stringify(r)}`);
  }
  // The same while the screenshot is taken: the page is looked at again, and its text must be there again.
  for (const texts of [['Paid'], []]) {
    const r = await row(t, '/orders', ['Paid'], { '/orders': { texts: ['Paid'], onShot: '/orders?page=1' }, '/orders?page=1': { texts } });
    assert.deepEqual([r.loaded, bc.rowPassed(r)], [true, texts.length > 0], JSON.stringify(r));
  }
});

test('a row that failed is not made good while its screenshot is taken, at its limit or before it', async (t) => {
  for (const busy of [true, false]) {
    const r = await row(t, '/orders', [], { '/orders': { to: [50, '/dashboard'] }, '/dashboard': { busy, onShot: '/orders?back=1' } });
    assert.deepEqual([r.loaded, r.why, bc.rowPassed(r)], [false, 'opened /dashboard, not the page', false], `busy: ${busy}`);
  }
  // A page that is sent back in time is the page, as before.
  const r = await row(t, '/orders', [], { '/orders': { to: [50, '/check'] }, '/check': { busy: true, to: [900, '/orders?ok=1'] } });
  assert.ok(bc.rowPassed(r), JSON.stringify(r));
});
