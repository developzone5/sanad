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
let browser, page, began; // began: the first address that a page went to

/** Starts it once. None here: the script ends without a fault. */
async function start() {
  if (browser) return;
  const own = path.join(path.dirname(state), 'browser'),
    main = own + '/node_modules/playwright-core/index.mjs';
  fs.mkdirSync(own, { recursive: true });
  if (!fs.existsSync(main)) await lib.runToLog('npm i --prefix . --ignore-scripts playwright-core@1', { cwd: own, log: own + '/npm.log' });
  const { chromium } = await import(pathToFileURL(main)).catch(() => ({}));
  for (const channel of ['chrome', 'msedge']) browser ??= await chromium?.launch({ channel, args: ARGS }).catch(() => null);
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
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(60_000); // a development server builds the first page when it is asked for
  page.on('console', (line) => line.type() === 'error' && errors.push(`${line.text()} ${line.location().url.split('?')[0]}`));
  began = '';
  const asks = (it) => {
    const { hostname } = new URL(it.url());
    began ||= it.url();
    if (!HERE.test(hostname)) away.add(hostname);
  };
  page.on('request', asks);
  page.on('websocket', asks);
  if (role) await (await roles())[role](page, ports);
  return page;
}

/** Says why a script stopped and what its page showed. */
async function stopped(e) {
  const file = `${state.replaceAll('\\', '/')}/stopped-${path.basename(top)}.png`;
  await page?.screenshot({ path: file }).catch(() => {});
  console.log(lib.noLink(['browser: ' + e.message, 'The page then: ' + file, ...errors.slice(-5)].join('\n')));
  await close();
  process.exit(1);
}

/** Opens an address and says why a person sees nothing there, or ''. An error, bare data and an empty page are nothing. */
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

/**
 * The app counts as started when the sign-in of each role through its page worked. Only an address that was opened here is given
 * as a link. It is kept for the hand-over, with the code that it was opened on.
 */
export async function ready(ports, docs, tree) {
  const none = (why) => console.log(`No link: ${lib.noLink(why)}.`);
  lib.writeJson(portsFile, ports);
  fs.rmSync(lib.openedFile(top), { force: true });
  if (ports.page && !fs.existsSync(signInFile))
    throw new Error(`write ${signInFile}, then run this again. Its form stands in ${lib.ROOT}/README.md`);
  const names = ports.page ? Object.keys(await roles()) : [],
    links = new Set();
  for (const role of names) {
    await open(role).catch((e) => {
      none(`the sign-in as ${role} does not work`);
      return stopped(e);
    });
    links.add(began);
  }
  const at = ports.page ? ports.page + '/' : docs?.at;
  if (!at) none('the start file names no page and no docs page, and a bare server has nothing to look at');
  else if (!names.length) {
    const why = await emptyWhy('http://localhost:' + at, ports.page ? null : docs).catch((e) => e.message.split('\n')[0]);
    if (why) none(`port ${at}: ${why}`);
    else links.add('http://localhost:' + at);
  }
  await close();
  if (!links.size) return 0; // the app runs, and requests work
  lib.writeJson(lib.openedFile(top), { tree, links: [...links], accounts: names.concat((!ports.page && docs.username) || []) });
  const works = names.length ? `The sign-in as ${names.join(', ')} works. ` : '';
  console.log(`${works}For an example on a page: import { open, close } from '${import.meta.url}'`);
  for (const link of links) console.log('Open: ' + link);
  return 0;
}
