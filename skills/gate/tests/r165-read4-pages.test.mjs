import './safe-env.mjs';
// 2026-12-23 (last read of 1.6.5): three ways a page passed that should not have.
//   - the browser check never compared the route after "#", so `#/closed` that went on to `#/open` passed with the open page;
//   - when the second screenshot of a row failed, the row passed with the first one, of the address before;
//   - a call with 80 spaces between its name and its types was no call to the money reader, so a page that sends a price was Medium.
// The browser is a stand-in object and the clock is the test's own, as in r165-read3-address.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as bc from '../scripts/browser-check.mjs';
import { maySend } from '../scripts/page-money.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read4-pages-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const URL0 = 'http://localhost:3000', MARKER = 'Sign out';
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// The signed-in pages by their full address: { texts, to: [ms, address] (it is sent on), onShot: an address it goes to while
// the screenshot is taken, noShot: its screenshot fails }.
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
      async waitForLoadState() { if (Date.now() - loaded < 500) throw new Error('Timeout exceeded'); },
      async click() { signed = true; show('/home'); },
      getByText: (text) => {
        const it = { filter: () => it, first: () => it, isVisible: async () => shown(text), waitFor: async () => { while (!shown(text)) await wait(10); } };
        return it;
      },
      async screenshot({ path: p }) { if (page.noShot) throw new Error('screenshot timed out'); if (page.onShot) show(page.onShot); fs.writeFileSync(p, 'png'); },
    };
  };
  return { newContext: async () => ({ addInitScript: async () => {}, close: async () => {}, newPage }) };
}

// The row of `page`, which looks for the text "Paid".
async function row(t, page, pages) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  try {
    const plan = bc.readPlan(JSON.stringify({ url: URL0, pages: [page], roles: ['Teacher'], lines: [{ id: 'T1', see: ['Paid'] }] }));
    const login = { path: '/login', user: '#u', password: '#p', submit: '#s', signedInText: MARKER };
    const site = bc.readSite(JSON.stringify({ url: URL0, login, accounts: { Teacher: { user: 't@x.test', password: 'Read4-Secret-165' } } }), ['Teacher'], {});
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

test('[1.6.5 read 4] a row whose route after # became another one is not its page', async (t) => {
  for (const [page, to] of [['/app#/closed', '/app#/open'], ['/app#!/closed', '/app#!/open'], ['/app#/orders?tab=closed', '/app#/orders?tab=open'], ['/app#/closed', '/app']]) {
    const r = await row(t, page, { [page]: { to: [50, to] }, [to]: { texts: ['Paid'] } });
    assert.deepEqual([r.loaded, r.why, bc.rowPassed(r)], [false, 'opened /app with another route after "#", not the page', false], `${page} to ${to}`);
  }
  // Control: a route that adds its own values, and a page the plan names without a route, are the page as before.
  for (const [page, to] of [['/app#/closed', '/app#/closed?page=1'], ['/app#/closed', '/app#/closed/'], ['/app', '/app#/home']]) {
    const r = await row(t, page, { [page]: { to: [50, to] }, [to]: { texts: ['Paid'] } });
    assert.ok(bc.rowPassed(r), `${page} to ${to}: ${JSON.stringify(r)}`);
  }
});

test('[1.6.5 read 4] a row whose second screenshot fails does not pass with the first', async (t) => {
  const pages = (noShot) => ({ '/orders': { texts: ['Paid'], onShot: '/orders?page=1' }, '/orders?page=1': { texts: ['Paid'], noShot } });
  const r = await row(t, '/orders', pages(true));
  assert.deepEqual([r.screenshot, bc.rowPassed(r)], ['', false], JSON.stringify(r));
  assert.match(r.why, /screenshot timed out/);
  assert.ok(bc.rowPassed(await row(t, '/orders', pages(false))), 'control');
});

test('[1.6.5 read 4] a call is found however many spaces, line ends or comments stand inside it', () => {
  const big = (line) => maySend('web/src/pages/Order.tsx', ['export function Order({ item }) {', '  const price = item.price * item.qty;', line, '  return <b>{price}</b>;', '}', ''].join('\n'));
  const far = ' '.repeat(90), lines = '\n'.repeat(90), notes = '/* a */ '.repeat(90);
  for (const gap of [far, lines, far + '\r\n' + far, notes]) {
    assert.equal(big(`  const save = () => api.post${gap}<Reply>('/orders', { price });`), true, 'types after a gap');
    assert.equal(big(`  const save = () => post${gap}\`/orders/\${price}\`;`), true, 'a template after a gap');
    assert.equal(big(`  const sum = price${gap}\n${gap}.toFixed(2);\n  const save = () => api.post('/orders', { note: sum });`), true, 'a value that goes on after a gap');
  }
  // Control: a page that only shows its money is still that, with the same gaps.
  assert.equal(big(`  const text = price${far}.toFixed(2);${lines}  const load = () => api.get${far}('/orders');`), false);
});
