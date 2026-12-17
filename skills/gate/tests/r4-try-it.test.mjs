import './safe-env.mjs';
// 2026-12-17 (round 4, Codex findings on PR 113, items 11 and 12/13): Sanad tries the path in the browser first, with a
// receipt of what it opened and saw, bound to the very steps the owner is given; then the owner tries, and only his reply
// after the newest plan given for this code is saved; ready requests (any curl request, a URL with & included) need no
// browser receipt, and their owner's result is saved too. The results history is never replaced by a read error.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workTreeId } from '../scripts/kept.mjs';
import { gitBash, bashEnv } from '../scripts/git-bash.mjs';

const TRY = fileURLToPath(new URL('../scripts/try-it.mjs', import.meta.url));
const BC = fileURLToPath(new URL('../scripts/browser-check.mjs', import.meta.url));
const roots = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); roots.push(d); return d; };
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
const sha = (text) => createHash('sha256').update(text).digest('hex');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
function repo(files) {
  const dir = tmp('r4try-repo-');
  git(dir, 'init', '-q');
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
// Session logs only from this test's own folders, never the real ~/.claude/projects or ~/.codex.
const run = (argv, state, more = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(state, 'no-projects'), SANAD_CODEX_DIR: path.join(state, 'no-codex'), CLAUDE_CODE_SESSION_ID: '', ...more };
  const r = spawnSync(process.execPath, [TRY, ...argv], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const own = String(r.stderr || '').split(/\r?\n/).filter((l) => l.startsWith('TRY-IT:'));
  return { code: r.status, out: String(r.stdout || '') + (own.length ? `${own.join('\n')}\n` : '') };
};
// This repository's session log in the test's own projects folder: { user } typed by the owner, { said } Sanad's text.
function sessionLog(t, rows) {
  const projects = path.join(t.notes, 'projects');
  const folder = path.join(projects, fs.realpathSync.native(t.dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'session.jsonl'), rows.map((x, i) => JSON.stringify(x.user !== undefined
    ? { type: 'user', message: { role: 'user', content: x.user }, timestamp: new Date(Date.UTC(2026, 11, 17, 9, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }
    : { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: x.said }] }, timestamp: new Date(Date.UTC(2026, 11, 17, 9, 0, i)).toISOString() }) + '\n').join(''));
  return { SANAD_PROJECTS_DIR: projects };
}
const VITE = { name: 'web', scripts: { dev: 'vite' }, devDependencies: { vite: '5.0.0' } };
const STEPS = { steps: ['Open the orders page'], userStep: 'Sign in as the customer and open order 1', see: 'Order 1 is shown' };
function task(files, steps) {
  const dir = repo(files);
  const notes = tmp('r4try-notes-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  return { dir, notes, stepsFile, state: tmp('r4try-state-') };
}
const planArgs = (t) => ['plan', '--repo', t.dir, '--notes', t.notes, '--account', 'customer1', '--steps-file', t.stepsFile];
const triedArgs = (t, words) => ['tried', '--repo', t.dir, '--notes', t.notes, '--words', words];
const TRIED = 'try-it-tried.json';
const results = (t) => { try { return JSON.parse(fs.readFileSync(path.join(t.notes, TRIED), 'utf8')).results; } catch { return []; } };

// A stand-in for Sanad's browser tool: the installed browser is "msedge"; the form's click signs in; "Signed in" then shows.
const FAKE_PLAYWRIGHT = `'use strict';
const fs = require('fs');
const loc = (check) => { const l = { filter: () => l, first: () => ({ isVisible: async () => check(), waitFor: async () => { if (!check()) throw new Error('not shown'); } }) }; return l; };
exports.chromium = { launch: async ({ channel }) => {
  if (channel !== 'msedge') throw new Error('no ' + channel);
  return { close: async () => {}, newContext: async () => {
    let signed = false;
    return { addInitScript: async () => {}, close: async () => {}, newPage: async () => {
      let url = '';
      return { setDefaultTimeout() {}, on() {}, url: () => url,
        async goto(u) { url = u; return { status: () => 200 }; },
        async waitForLoadState() {}, async waitForSelector() {}, async evaluate() { return []; },
        async fill() {}, async click() { signed = true; },
        getByText: () => loc(() => signed), locator: () => loc(() => false),
        async screenshot({ path }) { fs.writeFileSync(path, 'png'); } };
    } };
  } };
} };
`;
const runAsync = (args, env) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { env, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const timer = setTimeout(() => child.kill(), 60000);
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
});
// Sanad's own browser try: browser-check.mjs run, with the stand-in tool, on an address this process answers.
// `port`: the address of an earlier run, so the browser plan file is the same, word for word.
async function sanadRun(t, port = 0) {
  const server = http.createServer((q, s) => { s.writeHead(200); s.end('ok'); });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const tools = tmp('r4try-tools-');
    const pkg = path.join(tools, 'node_modules', 'playwright-core');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'playwright-core', type: 'commonjs', main: 'index.js' }));
    fs.writeFileSync(path.join(pkg, 'index.js'), FAKE_PLAYWRIGHT);
    const site = path.join(t.state, 'site.json');
    fs.writeFileSync(site, JSON.stringify({ url: base, login: { user: '#u', password: '#p', submit: '#s', signedInText: 'Signed in' }, accounts: { User: { user: 'customer1', password: 'pw-x' } } }));
    fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), JSON.stringify({ url: base, pages: ['/orders'], roles: ['User'], lines: [{ id: 'T1', see: ['Order 1'] }] }));
    return { ...await runAsync([BC, 'run', '--notes', t.notes, '--repo', t.dir, '--site', site, '--url', base], { ...process.env, SANAD_STATE_DIR: t.state, SANAD_BROWSER_TOOL_DIR: tools }), port: server.address().port };
  } finally { server.close(); }
}
const receipt = (t) => JSON.parse(fs.readFileSync(path.join(t.notes, 'browser.json'), 'utf8'));

test('[r4 finding 1, items 12/13] Sanad\'s receipt holds the steps file\'s hash; the owner is given only the steps Sanad tried, Sanad\'s try named first, then his own', async () => {
  const t = task({ 'web/package.json': VITE }, STEPS);
  const r = await sanadRun(t);
  assert.equal(r.code, 0, r.out);
  assert.equal(receipt(t).stepsSha, sha(fs.readFileSync(t.stepsFile, 'utf8')));
  // The steps Sanad tried: given, Sanad's try first, then the owner's, with the steps of that file.
  const given = run(planArgs(t), t.state);
  assert.equal(given.code, 0, given.out);
  assert.match(given.out, /^ {2}1\. Open the orders page\n {2}2\. Sign in as the customer and open order 1\n {2}you should see: Order 1 is shown\n {2}tried in the browser: first by Sanad \(msedge, 1 step\(s\) passed, \S+, plan [0-9a-f]{16}\); then by you, the owner/m);
  // His own try after it: saved as his, second.
  const ok = run(triedArgs(t, 'Order 1 shows.'), t.state, sessionLog(t, [{ said: given.out }, { user: 'Order 1 shows.' }]));
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(results(t).map((x) => [x.by, x.humanProvided, x.words]), [['owner', true, 'Order 1 shows.']]);
  // Other steps than the ones Sanad tried (the code and the browser plan unchanged): not given; the line to run binds them.
  fs.writeFileSync(t.stepsFile, JSON.stringify({ ...STEPS, userStep: 'Sign in as the admin and delete order 1' }));
  const other = run(planArgs(t), t.state);
  assert.equal(other.code, 1, other.out);
  // Each path is one word, bare or in single quotes: a temp folder with a ~ (Windows short names, RUNNER~1 on CI) is quoted.
  assert.match(other.out, /^Sanad's try is not recorded; run it again: node \S*browser-check\.mjs run --notes (?:[^\s']+|'[^']+') --repo (?:[^\s']+|'[^']+') --steps-file (?:[^\s']+try-it-steps\.json|'[^']+try-it-steps\.json')$/m);
  assert.match(other.out, /why: the steps file changed since the browser run/);
  assert.doesNotMatch(other.out, /delete order 1/);
});

test('[r4 finding 2, item 12] the owner\'s reply counts only after the newest plan given for this code: an old "Passed" is never saved for new code', async () => {
  const t = task({ 'web/package.json': VITE, 'web/src/App.jsx': 'export default () => null;\n' }, STEPS);
  const first = await sanadRun(t);
  assert.equal(first.code, 0, first.out);
  const planSha = receipt(t).planSha;
  const given = run(planArgs(t), t.state).out;
  // The code changes; Sanad reruns the same browser plan and steps on the new code.
  fs.writeFileSync(path.join(t.dir, 'web/src/App.jsx'), 'export default () => "changed";\n');
  assert.equal((await sanadRun(t, first.port)).code, 0);
  assert.deepEqual([receipt(t).tree, receipt(t).planSha], [workTreeId(t.dir), planSha]);
  // His "Passed" was typed after the plan for the old code: not saved for the new code.
  const old = run(triedArgs(t, 'Passed'), t.state, sessionLog(t, [{ said: given }, { user: 'Passed' }]));
  assert.equal(old.code, 1, old.out);
  assert.match(old.out, /^not recorded — /m);
  assert.deepEqual(results(t), []);
  // The plan given again for this code, then his reply: saved, with this code's tree.
  const given2 = run(planArgs(t), t.state).out;
  const before2 = run(triedArgs(t, 'Passed'), t.state, sessionLog(t, [{ said: given }, { user: 'Passed' }, { said: given2 }]));
  assert.equal(before2.code, 1, before2.out);
  const ok = run(triedArgs(t, 'Passed again'), t.state, sessionLog(t, [{ said: given }, { user: 'Passed' }, { said: given2 }, { user: 'Passed again' }]));
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(results(t).map((x) => [x.words, x.tree]), [['Passed again', workTreeId(t.dir)]]);
});

test('[r4 finding 3] a results history that cannot be read is refused, never replaced; no file is an empty history', async () => {
  const t = task({ 'web/package.json': VITE }, STEPS);
  assert.equal((await sanadRun(t)).code, 0);
  const given = run(planArgs(t), t.state).out;
  const log = sessionLog(t, [{ said: given }, { user: 'Works' }]);
  const file = path.join(t.notes, TRIED);
  for (const broken of ['{"results": [{"by": "owner", "words": "earlier"}', '{"results": "x"}']) {
    fs.writeFileSync(file, broken);
    const r = run(triedArgs(t, 'Works'), t.state, log);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^not recorded — the results file .* cannot be read/m);
    assert.equal(fs.readFileSync(file, 'utf8'), broken);
  }
  fs.rmSync(file);
  assert.equal(run(triedArgs(t, 'Works'), t.state, log).code, 0);
  assert.deepEqual(results(t).map((x) => x.words), ['Works']);
});

// A project with no page: the ready-requests way. A curl that prints each word it gets, so the requests file runs here.
const API = { 'src/handler.go': 'package main\n' };
function runRequests(file) {
  const r = spawnSync(gitBash().exe, ['-c', 'curl() { for a in "$@"; do printf "<%s>\\n" "$a"; done; }; . "$1"', 'requests', file.replace(/\\/g, '/')], { env: bashEnv(process.env), encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

test('[r4 finding 5, item 11] a request word holding & (a URL with ?a=1&b=2) is given and runs as written; a quote inside is quoted; a new line is refused', async () => {
  const url = 'http://localhost:8080/orders?a=1&b=2';
  const body = 'it\'s & "x"';
  const t = task(API, { steps: ['Start the API'], userStep: 'Ask for the orders', see: 'HTTP 200', requests: [['curl', '-s', url, '-d', body]] });
  const r = run(planArgs(t), t.state);
  assert.equal(r.code, 0, r.out);
  const file = /^ {2}requests: (.+)$/m.exec(r.out)[1];
  const ran = runRequests(file);
  assert.equal(ran.code, 0, ran.err);
  assert.equal(ran.out, ['-s', url, '-d', body].map((w) => `<${w}>\n`).join(''));
  for (const bad of [`${url}\nrm -rf ~`, `${url}\rx`]) {
    fs.writeFileSync(t.stepsFile, JSON.stringify({ steps: ['Start the API'], userStep: 'Ask for the orders', see: 'HTTP 200', requests: [['curl', bad]] }));
    const no = run(planArgs(t), t.state);
    assert.equal(no.code, 2, no.out);
    assert.match(no.out, /request 1 holds a word with/);
  }
});

test('[r4 finding 4, item 11] the ready-requests way needs no browser receipt: the owner\'s own result after the plan is saved as his', async () => {
  const t = task(API, { steps: ['Start the API'], userStep: 'Ask for order 1', see: 'HTTP 200 and order 1', requests: [['curl', '-s', 'http://localhost:8080/orders/1']] });
  const said = 'The request gives order 1.';
  // No plan given yet: not saved.
  const none = run(triedArgs(t, said), t.state, sessionLog(t, [{ user: said }]));
  assert.equal(none.code, 1, none.out);
  const given = run(planArgs(t), t.state);
  assert.equal(given.code, 0, given.out);
  assert.match(given.out, /tried in a browser: no — this project has no page to open/);
  assert.equal(fs.existsSync(path.join(t.notes, 'browser.json')), false);
  // Typed before the plan: not saved. After it: saved, as his (human-provided), with no browser receipt.
  assert.equal(run(triedArgs(t, said), t.state, sessionLog(t, [{ user: said }, { said: given.out }])).code, 1);
  const ok = run(triedArgs(t, said), t.state, sessionLog(t, [{ said: given.out }, { user: said }]));
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /^TRIED BY THE OWNER \(human-provided\): "The request gives order 1\."$/m);
  assert.deepEqual(results(t).map((x) => [x.by, x.humanProvided, x.words, x.tree]), [['owner', true, said, workTreeId(t.dir)]]);
  // The code changes after the plan: his older reply is not saved for the new code.
  fs.writeFileSync(path.join(t.dir, 'src/handler.go'), 'package main\n// changed\n');
  const later = run(triedArgs(t, said), t.state, sessionLog(t, [{ said: given.out }, { user: said }]));
  assert.equal(later.code, 1, later.out);
  assert.equal(results(t).length, 1);
});

// Codex check of round 4 (log-tryit.txt).
const REQ = (n) => ({ steps: ['Start the API'], userStep: `Ask for order ${n}`, see: 'HTTP 200', requests: [['curl', '-s', `http://localhost:8080/orders/${n}`]] });

test('[r4 check 4] a plan record that is not well formed (a line any log row holds) never lets a reply count', () => {
  const t = task(API, REQ(1));
  assert.equal(run(planArgs(t), t.state).code, 0);
  const file = path.join(t.notes, 'try-it-plan.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), line: 'type' }));
  const r = run(triedArgs(t, 'Works'), t.state, sessionLog(t, [{ said: 'hello' }, { user: 'Works' }]));
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(results(t), []);
});

test('[r4 check 5] two tasks of one repository keep their own ready-requests script', () => {
  const a = task(API, REQ(1));
  const b = { ...a, notes: tmp('r4try-notes-') };
  b.stepsFile = path.join(b.notes, 'try-it-steps.json');
  fs.writeFileSync(b.stepsFile, JSON.stringify(REQ(2)));
  const ra = run(planArgs(a), a.state), rb = run(planArgs(b), b.state);
  assert.equal(ra.code + rb.code, 0, ra.out + rb.out);
  const fa = /^ {2}requests: (.+)$/m.exec(ra.out)[1], fb = /^ {2}requests: (.+)$/m.exec(rb.out)[1];
  assert.notEqual(fa, fb);
  assert.match(fs.readFileSync(fa, 'utf8'), /orders\/1$/m);
  assert.match(fs.readFileSync(fb, 'utf8'), /orders\/2$/m);
});

test('[r4 flow NEEDS] only a message of Sanad holding the whole plan as printed counts as the plan shown; its id alone does not', () => {
  const t = task(API, REQ(1));
  const given = run(planArgs(t), t.state).out;
  const id = /plan [0-9a-f]{16}/.exec(given)[0];
  const no = run(triedArgs(t, 'yes'), t.state, sessionLog(t, [{ said: given.replace(/^ {2}you should see: .*$/m, '') }, { said: `Did ${id} work for you?` }, { user: 'yes' }]));
  assert.equal(no.code, 1, no.out);
  assert.deepEqual(results(t), []);
  const ok = run(triedArgs(t, 'yes'), t.state, sessionLog(t, [{ said: `Here is the way to try it:\n${given}` }, { user: 'yes' }]));
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(results(t).map((x) => x.words), ['yes']);
});

test('[r4 check 6] a results history with bytes that are not UTF-8 is refused and kept byte for byte', () => {
  const t = task(API, REQ(1));
  const given = run(planArgs(t), t.state).out;
  const file = path.join(t.notes, TRIED);
  const bytes = Buffer.concat([Buffer.from('{"results":[{"by":"owner","words":"caf'), Buffer.from([0xc3]), Buffer.from('"}]}')]);
  fs.writeFileSync(file, bytes);
  const r = run(triedArgs(t, 'Works'), t.state, sessionLog(t, [{ said: given }, { user: 'Works' }]));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /cannot be read \(not valid UTF-8\)/);
  assert.ok(fs.readFileSync(file).equals(bytes));
});
