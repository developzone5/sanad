// browser.mjs: a ready page for the scripts of the runner, in the Chrome or Edge of this PC, without a window. README.md shows how.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as lib from './lib.mjs';

const top = lib.topOf(process.cwd()),
  state = lib.stateDir(top),
  signInFile = path.join(state, 'signin.mjs'),
  portsFile = path.join(state, `ports-${path.basename(top)}.json`),
  errors = [], // of the page, such as a failed request
  away = new Set(), // what its pages asked for outside this PC
  // Only this PC has a name in this browser, whatever a page, a redirect or a saved setting asks for.
  ARGS = [
    '--no-proxy-server',
    '--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1, EXCLUDE ::1',
  ],
  HERE = /^$|(?:^|\.)localhost$|^127\.0\.0\.1$|^\[::1\]$/;
let browser, channel, page, began, refused; // began: the first address that a page went to. refused: the app said no to what a page sent it

/** Starts it once. None here: the script ends without a fault. */
async function start() {
  if (browser) return;
  const own = path.join(path.dirname(state), 'browser'),
    main = own + '/node_modules/playwright-core/index.mjs';
  fs.mkdirSync(own, { recursive: true });
  if (!fs.existsSync(main)) await lib.runToLog('npm i --prefix . --ignore-scripts playwright-core@1', { cwd: own, log: own + '/npm.log' });
  const { chromium } = await import(pathToFileURL(main)).catch(() => ({}));
  for (const name of ['chrome', 'msedge'])
    if (!browser && (browser = await chromium?.launch({ channel: name, args: ARGS }).catch(() => null))) channel = name;
  if (browser) return;
  console.log(
    `browser: ${chromium ? 'no Chrome or Edge starts' : 'no playwright-core'} here. Go on with requests only. No link: nothing was opened.`,
  );
  process.exit(0);
}
export async function close() {
  if (away.size) console.log('browser: blocked, because it is not on this PC: ' + [...away].join(', '));
  away.clear();
  await browser?.close();
}
const roles = async () => (await import(pathToFileURL(signInFile))).default;

/** A Playwright page, signed in when a role is given. Its addresses may begin with `/`. */
export async function open(role = '', options = {}) {
  await start();
  if (!page) process.on('uncaughtException', stopped);
  const ports = lib.readJson(portsFile);
  page = await browser.newPage({ baseURL: 'http://localhost:' + (ports.page ?? ''), ...options });
  const shoot = page.screenshot.bind(page); // a picture without a folder never lands in the project
  page.screenshot = (how) => shoot(how?.path ? { ...how, path: path.resolve(state, how.path) } : how);
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(60_000); // a development server builds the first page when it is asked for
  page.on('console', (line) => line.type() === 'error' && errors.push(`${line.text()} ${line.location().url.split('?')[0]}`));
  began = '';
  refused = false;
  errors.length = 0;
  const asks = (it) => {
    const { hostname } = new URL(it.url());
    began ||= it.url();
    if (!HERE.test(hostname)) away.add(hostname);
  };
  page.on('request', asks);
  page.on('websocket', asks);
  page.on('response', (r) => (refused ||= r.request().method() !== 'GET' && (r.status() > 399 || r.request().isNavigationRequest())));
  if (role) await (await roles())[role](page, ports);
  return page;
}

/** Runs in a page: only this window stays, so that nothing shows behind its round corners. Gives the styles to put back. */
const alone = (window) => {
  const old = [];
  for (let it = window; it.parentElement; it = it.parentElement)
    for (const other of [it.parentElement, ...it.parentElement.children])
      if (other !== it) {
        old.push([other, other.style.cssText]);
        other.style.cssText += other === it.parentElement ? ';background:transparent!important' : ';visibility:hidden!important';
      }
  return old;
};
/** Runs in a design: the window that it draws on its board. */
const windowOf = () => {
  const sized = [...document.querySelectorAll('body *')].map((it) => [it, it.offsetWidth * it.offsetHeight, getComputedStyle(it)]),
    board = innerWidth * innerHeight,
    own = sized.filter(
      ([, size, css]) =>
        size > board * 0.15 &&
        size < board * 0.97 &&
        (css.boxShadow !== 'none' || parseFloat(css.borderRadius) > 4) &&
        !/^(?:transparent|rgba\(.*, 0\))$/.test(css.backgroundColor),
    );
  return own.sort((a, b) => b[1] - a[1])[0]?.[0] ?? document.body;
};
/**
 * A picture of one window, cut to it. `target`: a locator, or its selector on this page; '' in a design: the largest thing with a frame of its own. `design`: the file of a design, opened alone in a
 * browser of its own that knows nothing of the app and may load only fonts. `width` and `height`: the size of the page then.
 */
export async function shoot(target, file, { design, width = 1280, height = 900 } = {}) {
  let other,
    at = page;
  if (design) {
    await start();
    const rules = ARGS[1] + ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdnjs.cloudflare.com'].map((it) => ', EXCLUDE ' + it).join('');
    other = await browser.browserType().launch({ channel, args: [ARGS[0], rules] });
    at = await other.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await at.goto(pathToFileURL(path.resolve(design)).href);
  }
  const to = path.resolve(state, file),
    place = !target ? null : typeof target === 'string' ? at.locator(target).first() : target;
  if (place) await place.waitFor({ timeout: 10_000 });
  else await at.waitForFunction(() => document.body.innerText.trim(), null, { timeout: 10_000 });
  await at.evaluate(() => document.fonts.ready.then(() => {}));
  const one = place ? await place.elementHandle() : await at.evaluateHandle(windowOf);
  const back = await one.evaluateHandle(alone);
  await one.screenshot({ path: to, animations: 'disabled', omitBackground: true });
  await back.evaluate((all) => all.forEach(([it, css]) => (it.style.cssText = css)));
  await other?.close();
  console.log('Picture: ' + to.replaceAll('\\', '/'));
  return to;
}

/** Says why a script stopped and what its page showed. */
async function stopped(e) {
  const file = `${state.replaceAll('\\', '/')}/stopped-${path.basename(top)}.png`;
  await page?.screenshot({ path: file }).catch(() => {});
  console.log(lib.noLink(['browser: ' + e.message, 'The page then: ' + file, ...errors.slice(-5)].join('\n')));
  await close();
  process.exit(1);
}

/** Opens an address and says why a person sees nothing there, or '': an error, bare data, an empty page. */
async function emptyWhy(address, docs) {
  const { username, password } = docs ?? {};
  await open('', username ? { httpCredentials: { username, password } } : {});
  let failed = '';
  page.on('response', (r) => {
    // a docs page asks for the list of its routes
    if (docs && r.status() > 399 && /xhr|fetch/.test(r.request().resourceType())) failed ||= `${r.url()} answers ${r.status()}`;
  });
  const status = (await page.goto(address)).status(),
    words = () => (document.contentType === 'text/html' ? document.body.innerText.split(/[^\p{L}\p{N}]+/u).length : 0);
  if (status > 399) return 'it answers ' + status;
  for (const end = Date.now() + 15_000; Date.now() < end && !failed; await lib.sleep(300))
    if ((await page.evaluate(words).catch(() => 0)) > 10) return failed;
  return failed || 'it shows nothing that a person can read';
}

/** Signs in as this role, or opens a page for a visitor. Refused: again for a minute, the app may still make its accounts. */
async function enter(role) {
  for (const until = Date.now() + 60_000; ; await lib.sleep(2000)) {
    try {
      return await open(role);
    } catch (e) {
      if (refused && Date.now() < until) {
        await page.close();
        continue;
      }
      console.log(`No link: the sign-in as ${role} does not work.`);
      return stopped(e);
    }
  }
}
const textNow = () => page.evaluate(() => document.body.innerText).catch(() => ''),
  plain = (text) => text.replace(/\s+/g, ' ').toLowerCase(),
  /** Are most of its letters Latin ones? */
  isLatin = (text) => (text.match(/\p{Script=Latin}/gu)?.length ?? 0) * 2 > (text.match(/\p{L}/gu)?.length ?? 0);
/** What the page says when it has stopped changing, ten seconds at most. */
async function settled() {
  let text = await textNow();
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    await lib.sleep(700);
    const before = text;
    if ((text = await textNow()) && text === before) break;
  }
  return text;
}
/** Why this is not the page that the developer should see, or ''. `others`: other pages of this role. */
async function wrongPage({ path: at, shows }, others) {
  const answer = await page.goto(at),
    status = answer?.status() ?? 200, // none: only the part behind # is another one
    words = plain(shows),
    placeOf = (address) => {
      const { pathname, hash } = new URL(address, page.url());
      return pathname.replace(/(.)\/$/, '$1') + (/^#!?\//.test(hash) ? hash : '');
    };
  if (status > 399) return 'it answers ' + status;
  /** The lines that no other page of this role has. */
  const only = async () =>
    (await textNow())
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /\p{L}{3}/u.test(line) && line.length < 60 && !others.some((it) => plain(it.text).includes(plain(line))));
  let isOther = false; // the page speaks another language than the words
  for (const end = Date.now() + 15_000; !isOther && !plain(await textNow()).includes(words); await lib.sleep(300)) {
    const text = plain(Date.now() < end - 12_000 ? '' : await textNow()).trim(); // it may still load
    isOther = !!text && isLatin(text) !== isLatin(shows) && placeOf(page.url()) === placeOf(at) && (await only()).length > 1;
    if (isOther)
      console.log(`${at} speaks another language than "${shows}". Only this page says: ${(await only()).slice(0, 5).join(' | ')}`);
    else if (Date.now() > end) return `the words "${shows}" are not on it. ${text ? `It says: ${text.slice(0, 120)}` : 'It is empty'}`;
  }
  if (placeOf(page.url()) !== placeOf(at)) return 'it leads to ' + placeOf(page.url());
  const same = !isOther && others.find((it) => it.at !== placeOf(at) && plain(it.text).includes(words));
  if (!same) return '';
  return `the words "${shows}" stand on ${same.at} too, so they do not show that this page came. Only this page says: ${(await only()).slice(0, 5).join(' | ') || 'nothing'}`;
}

/**
 * The app counts as started when each sign-in through its page worked. Only a page that was opened here in its role, with the words
 * that only it shows, is given as a link. It is kept, with the code that it was opened on.
 */
export async function ready(ports, docs, tree, wanted = []) {
  const none = (why) => console.log(`No link: ${lib.noLink(why)}.`),
    pages = [];
  lib.writeJson(portsFile, ports);
  const last = lib.readJson(lib.openedFile(top)),
    isWanted = (it) =>
      wanted.some(({ role, path: at }) => it.role === role.replace(/^-$/, '') && it.link === `http://localhost:${ports.page}${at}`);
  // What an earlier call opened on the same code still counts, also beside other pages.
  if (ports.page && last?.tree === tree) pages.push(...last.pages.filter((it) => !isWanted(it)));
  else fs.rmSync(lib.openedFile(top), { force: true });
  const before = pages.length;
  if (ports.page && !fs.existsSync(signInFile))
    throw new Error(`write ${signInFile}, then run this again. Its form stands in ${lib.ROOT}/README.md`);
  const names = ports.page ? Object.keys(await roles()) : [];
  for (const it of wanted) it.role = names.find((name) => name.toLowerCase() === it.role.toLowerCase()) ?? it.role;
  const unknown = wanted.find(({ role }) => role !== '-' && !names.includes(role));
  if (unknown) throw new Error(`no role ${unknown.role}. There are: ${['-', ...names].join(', ')}`);
  if (wanted.length && !ports.page) throw new Error('the start file names no port with the name page');
  const entered = [];
  let code = 0;
  for (const role of [...names, '-']) {
    const mine = wanted.filter((it) => it.role === role);
    if (!mine.length && (role === '-' || wanted.length)) continue; // other tickets have accounts too
    await enter(role === '-' ? '' : role);
    if (role !== '-') entered.push(role);
    if (!mine.length) continue;
    const door = role === '-' ? '' : began,
      others = [];
    if (door) others.push({ at: new URL(page.url()).pathname, text: await settled() }); // where the sign-in ends
    const lost = '/sanad-no-such-page';
    // Once more when it fails: without this page, words that stand on every page would count as its own.
    await page.goto(lost).catch(() => page.goto(lost).catch(() => {}));
    others.push({ at: 'a page that does not exist', text: await settled() });
    for (const it of mine) {
      const why = await wrongPage(it, others).catch((e) => e.message.split('\n')[0]);
      if (why) none(`${it.path} as ${role === '-' ? 'a visitor' : role}: ${why}`);
      else pages.push({ role: role === '-' ? '' : role, link: `http://localhost:${ports.page}${it.path}`, door });
      if (why) code = 1;
    }
  }
  if (!ports.page && !docs) none('the start file names no page and no docs page, and a bare server has nothing to look at');
  else if (!ports.page) {
    const link = 'http://localhost:' + docs.at,
      why = await emptyWhy(link, docs).catch((e) => e.message.split('\n')[0]);
    if (why) none(`port ${docs.at}: ${why}`);
    else pages.push({ role: docs.username ?? '', link, door: '' });
  }
  await close();
  const works = entered.length ? `The sign-in as ${entered.join(', ')} works. ` : '';
  if (ports.page || pages.length) console.log(`${works}For an example on a page: import { open, close } from '${import.meta.url}'`);
  if (ports.page && !wanted.length) none('name the pages that changed: app wait <role> <path> "<words that only this page shows>"');
  if (pages.length > before && !code)
    lib.writeJson(lib.openedFile(top), {
      tree,
      links: pages.map((it) => it.link),
      accounts: pages.map((it) => it.role).filter(Boolean),
      pages,
    });
  for (const { role, link, door } of pages.slice(before))
    console.log(`Open: ${link}${role ? ` as ${role}` : ''}${door ? `, after the sign-in at ${door}` : ''}`);
  return code;
}
