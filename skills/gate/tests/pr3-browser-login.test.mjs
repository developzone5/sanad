// 2026-12-12 (owner, PR 3 item 6, D8): the accounts record needs no login selectors. The run finds the sign-in form
// itself (one shown password box, the user box before it, its submit button), signs in, and ends with FOR YOUR CHECK.
// The browser here is a stand-in playwright-core: no real browser starts and nothing is downloaded.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import: on code without these parts the test fails by its first assertion, not a load error.
import * as bc from '../scripts/browser-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'browser-check.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-browser-login-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const PW = 'Login-Secret-91';
const need = (name) => { assert.equal(typeof bc[name], 'function', `browser-check.mjs exports ${name}`); return bc[name]; };

// The page's inputs and buttons as the page describes them: a search box outside the form, a hidden token, the e-mail
// box, the password box, a "Forgot?" button and the submit button.
const F = (n, tag, type, more = {}) => ({ n, tag, type, name: '', id: '', autocomplete: '', form: 0, visible: true, text: '', ...more });
const FIELDS = [
  F(0, 'input', 'text', { form: -1, name: 'q' }),
  F(1, 'input', 'hidden', { name: 'csrf', visible: false }),
  F(2, 'input', 'email', { name: 'email', autocomplete: 'username' }),
  F(3, 'input', 'password', { name: 'pw', autocomplete: 'current-password' }),
  F(4, 'button', 'button', { text: 'Forgot?' }),
  F(5, 'button', 'submit', { text: 'Sign in' }),
];

test('findLogin: the one password box, the user box before it in its form, and that form\'s submit button', () => {
  const findLogin = need('findLogin');
  assert.deepEqual(findLogin(FIELDS), { user: 2, password: 3, submit: 5 });
  // A button with no type inside the form submits it; the last named user box wins over an unnamed one.
  assert.deepEqual(findLogin([F(0, 'input', '', { name: 'login' }), F(1, 'input', 'text'), F(2, 'input', 'password'), F(3, 'button', '')]), { user: 0, password: 2, submit: 3 });
  // A sign-up or change form (two password boxes, or a new password) is not a sign-in form.
  assert.equal(findLogin([F(0, 'input', 'email'), F(1, 'input', 'password'), F(2, 'input', 'password'), F(3, 'button', 'submit')]), null);
  assert.equal(findLogin([F(0, 'input', 'email'), F(1, 'input', 'password', { autocomplete: 'new-password' }), F(2, 'button', 'submit')]), null);
  // A hidden password box, or no user box, is no form.
  assert.equal(findLogin([F(0, 'input', 'email'), F(1, 'input', 'password', { visible: false }), F(2, 'button', 'submit')]), null);
  assert.equal(findLogin([F(0, 'input', 'password'), F(1, 'button', 'submit')]), null);
  assert.equal(findLogin(null), null);
  assert.equal(bc.markOf(3), '[data-sanad-login="3"]');
});

// A stand-in playwright-core: a sign-in page at /login (any other page sends a stranger there), the fields above, and
// pages that show PR3_TEXT. It writes each typed value to PR3_TYPED, the password as a mark only.
const FAKE = `
const fs = require('fs');
const mark = (n) => '[data-sanad-login="' + n + '"]';
const log = (x) => fs.appendFileSync(process.env.PR3_TYPED, JSON.stringify(x) + '\\n');
exports.chromium = { launch: async () => ({
  close: async () => {},
  newContext: async () => {
    let signed = false;
    return { addInitScript: async () => {}, close: async () => {}, newPage: async () => {
      let url = '', filled = {};
      const at = () => new URL(url).pathname;
      return {
        setDefaultTimeout() {}, on() {},
        async goto(u) { const t = new URL(u); url = !signed && t.pathname !== '/login' ? t.origin + '/login' : u; return { status: () => 200 }; },
        url: () => url,
        async waitForSelector(sel) { if (sel === '#signed-in' && !signed) throw new Error('timeout'); },
        async waitForURL() {}, async waitForLoadState() {},
        async evaluate() { return at() === '/login' ? JSON.parse(process.env.PR3_FIELDS) : []; },
        async fill(sel, v) { filled[sel] = v; log({ sel, value: v === process.env.PR3_PW ? '<the password>' : v }); },
        async click(sel) {
          const ok = sel === mark(5) && filled[mark(2)] === 't@x.test' && filled[mark(3)] === process.env.PR3_PW;
          const o = new URL(url).origin;
          if (ok) { signed = true; url = o + '/home'; } else url = o + '/login?bad=1';
        },
        // 2026-12-13 (Codex re-check r2, PR 111 F4): filter({ visible }) keeps the one copy; waitFor waits for the marker.
        locator: (sel) => { const l = { filter: () => l, first: () => ({ isVisible: async () => (sel === '#signed-in' ? signed : at() === '/login'), waitFor: async () => { if (sel === '#signed-in' && !signed) throw new Error('timeout'); } }) }; return l; },
        getByText: (t) => { const l = { filter: () => l, first: () => ({ isVisible: async () => signed && process.env.PR3_TEXT.includes(t) }) }; return l; },
        async screenshot({ path }) { fs.writeFileSync(path, 'png'); },
      };
    } };
  },
}) };
`;

function fixture({ password = PW } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const repo = path.join(dir, 'Shop'), notes = path.join(dir, 'notes'), tool = path.join(dir, 'tool');
  for (const d of [repo, notes, path.join(tool, 'node_modules', 'playwright-core')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tool, 'package.json'), '{}');
  fs.writeFileSync(path.join(tool, 'node_modules', 'playwright-core', 'index.js'), FAKE);
  const gitconfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@t\n');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_BROWSER_TOOL_DIR: tool,
    PR3_FIELDS: JSON.stringify(FIELDS), PR3_TYPED: path.join(dir, 'typed.jsonl'), PR3_PW: PW, PR3_TEXT: 'Report ready · Export', PR3_LOGIN_PW: password };
  delete env.CLAUDE_CODE_SESSION_ID;
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, windowsHide: true });
  git('init', '-q'); fs.writeFileSync(path.join(repo, 'a.js'), '1;\n'); git('add', 'a.js'); git('commit', '-q', '-m', 'a');
  const typed = () => (fs.existsSync(env.PR3_TYPED) ? fs.readFileSync(env.PR3_TYPED, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, repo, notes, env, typed };
}

test('a site file with no login selectors: the run finds the form, signs in, checks the page and ends with FOR YOUR CHECK', async () => {
  const server = http.createServer((q, s) => s.end('ok'));
  await new Promise((d) => server.listen(0, '127.0.0.1', d));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const fx = fixture();
    const site = path.join(fx.dir, 'site.json');
    // 2026-12-13 (owner, rule 4): the signed-in marker, saved with the accounts, proves the sign-in.
    fs.writeFileSync(site, JSON.stringify({ url, login: { signedIn: '#signed-in' }, accounts: { Teacher: { user: 't@x.test', passwordEnv: 'PR3_LOGIN_PW' } } }));
    fs.writeFileSync(path.join(fx.notes, 'browser-plan.json'), JSON.stringify({ url, pages: ['/reports'], roles: ['Teacher'], lines: [{ id: 'T1', see: ['Export'] }] }));
    const r = await new Promise((done) => {
      const c = spawn(process.execPath, [script, 'run', '--notes', fx.notes, '--repo', fx.repo, '--site', site, '--url', url], { env: fx.env, windowsHide: true });
      let out = '', err = '';
      c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
      c.on('close', (status) => done({ status, out, err }));
    });
    assert.equal(r.status, 0, r.out + r.err);
    assert.match(r.out, /\| \/reports \| Teacher \| – \| ✓ \| 0 \| 0 \| T1 ✓ \|/);
    assert.deepEqual(fx.typed(), [{ sel: '[data-sanad-login="2"]', value: 't@x.test' }, { sel: '[data-sanad-login="3"]', value: '<the password>' }], 'the password went into the password box only');
    const block = r.out.slice(r.out.indexOf('FOR YOUR CHECK:'));
    assert.ok(r.out.includes('FOR YOUR CHECK:'), r.out);
    assert.equal(block.trim(), [
      'FOR YOUR CHECK:',
      `  open: ${url}/reports`,
      '  sign in as Teacher: t@x.test — password: the variable PR3_LOGIN_PW',
      '  1. /reports as Teacher: you see "Export" (T1)',
    ].join('\n'), 'the run ends with the block');
    assert.doesNotMatch(r.out + r.err + fs.readFileSync(path.join(fx.notes, 'browser.md'), 'utf8'), new RegExp(PW));
    assert.match(fs.readFileSync(path.join(fx.notes, 'browser.md'), 'utf8'), /FOR YOUR CHECK:\n {2}open: /);
  } finally { server.close(); }
});

test('a wrong password with a found form: the row says "sign-in not proven"', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fx = fixture();
  const keep = { ...process.env };
  Object.assign(process.env, { PR3_FIELDS: fx.env.PR3_FIELDS, PR3_TYPED: fx.env.PR3_TYPED, PR3_PW: PW, PR3_TEXT: 'x' });
  try {
    const { pw } = bc.loadPlaywright({ SANAD_BROWSER_TOOL_DIR: fx.env.SANAD_BROWSER_TOOL_DIR });
    const browser = await pw.chromium.launch();
    const url = 'http://127.0.0.1:9';
    const plan = bc.readPlan(JSON.stringify({ url, pages: ['/reports'], roles: ['Teacher'] }));
    const site = bc.readSite(JSON.stringify({ url, login: { signedIn: '#signed-in' }, accounts: { Teacher: { user: 't@x.test', password: 'wrong-one' } } }), ['Teacher'], {});
    const [row] = await bc.runCheck({ plan, site, notes: fx.notes, browser, timeoutMs: 1000 });
    assert.deepEqual([row.loaded, row.why], [false, 'sign-in not proven — marker not seen']);
    // No form on the page: named, and no password typed.
    process.env.PR3_FIELDS = '[]';
    fs.rmSync(fx.env.PR3_TYPED, { force: true });
    const [none] = await bc.runCheck({ plan, site, notes: fx.notes, browser, timeoutMs: 1000 });
    assert.match(none.why, /^no sign-in form found at \/login/);
    assert.deepEqual(fx.typed(), []);
  } finally { for (const k of ['PR3_FIELDS', 'PR3_TYPED', 'PR3_PW', 'PR3_TEXT']) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
});
