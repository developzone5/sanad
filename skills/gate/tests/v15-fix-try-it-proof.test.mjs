import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 36): the browser try-out proof of try-it.mjs.
//   F31-F32 (rounds 1 and 2): matching Sanad's own browser run to the plan (its page, address, account, plan hash) kept
//        leaking: another port, a changed query, a guest row, a hash copied by the caller, a masked address, a token kept,
//        an address read before the step ended. Round 3 (owner): two steps. First Sanad's try, counted only from the
//        receipt browser-check.mjs writes itself (the sha of the plan file it read, computed there; the tree; per step the
//        address opened and at its end, origin and path only; what it saw; its sign-in), with no address or account
//        matched in try-it. Then the owner's own try: `tried` records only his own typed result, as human-provided.
//   F33 (rounds 1 and 2): a ready request is "curl" and plain words only (no quotes, $, \, ; & | # or backquote).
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

const TRY = fileURLToPath(new URL('../scripts/try-it.mjs', import.meta.url));
const BC = fileURLToPath(new URL('../scripts/browser-check.mjs', import.meta.url));
const roots = [];
const tmp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); roots.push(d); return d; };
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
function repo(files) {
  const dir = tmp('tryfix-repo-');
  git(dir, 'init', '-q');
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
// Session logs are read only from this test's own folders (SANAD_PROJECTS_DIR, SANAD_CODEX_DIR), never the real ones.
const run = (argv, state, more = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(state, 'no-projects'), SANAD_CODEX_DIR: path.join(state, 'no-codex'), CLAUDE_CODE_SESSION_ID: '', ...more };
  const r = spawnSync(process.execPath, [TRY, ...argv], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const own = String(r.stderr || '').split(/\r?\n/).filter((l) => l.startsWith('TRY-IT:'));
  return { code: r.status, out: String(r.stdout || '') + (own.length ? `${own.join('\n')}\n` : '') };
};
const VITE = { name: 'web', scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '5.0.0' } };
function task(steps) {
  const dir = repo({ 'web/package.json': VITE, 'web/src/App.jsx': 'export default () => null;\n' });
  const notes = tmp('tryfix-notes-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  return { dir, notes, stepsFile, state: tmp('tryfix-state-') };
}
const STEPS = { steps: ['Open the sign-up page', 'Register a new account'], userStep: 'Sign in as the new account', see: 'The home page greets the new account' };
const ACCOUNT = 'qa.one@example.test';
const ORIGIN = 'http://localhost:5173';
const planArgs = (t, account = ACCOUNT) => ['plan', '--repo', t.dir, '--notes', t.notes, '--account', account, '--steps-file', t.stepsFile];
const TRIED = 'try-it-tried.json';
// This repository's session log, as Claude Code writes it (pr3-browser-accounts.test.mjs's shape), in the test's own
// projects folder: { user: '<typed>' } is an owner message, { said: '<text>' } what Sanad printed. Returns the env to read it.
function sessionLog(t, rows) {
  const projects = path.join(t.notes, 'projects');
  // Named from the folder's long name, as the session's own folder is: on Windows the temp folder is a short name
  // (RUNNER~1) that git, and so try-it.mjs, gives in full.
  const folder = path.join(projects, fs.realpathSync.native(t.dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'session.jsonl'), rows.map((x, i) => JSON.stringify(x.user !== undefined
    ? { type: 'user', message: { role: 'user', content: x.user }, timestamp: new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }
    : { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: x.said }] }, timestamp: new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString() }) + '\n').join(''));
  return { SANAD_PROJECTS_DIR: projects };
}
const sha = (text) => createHash('sha256').update(text).digest('hex');
const BROWSER_PLAN = JSON.stringify({ url: ORIGIN, pages: ['/register'], roles: ['User'], lines: [{ id: 'T1', see: ['Welcome'] }] });
// browser-check.mjs's receipt of its run, as `run` writes it (the plan file's sha, the tree, per step what it opened, where
// it ended, what it saw, its sign-in); the browser plan file is written next to it. `more` changes the receipt.
function receipt(t, more = {}, step = {}) {
  if (!fs.existsSync(path.join(t.notes, 'browser-plan.json'))) fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), BROWSER_PLAN);
  fs.writeFileSync(path.join(t.notes, 'browser.json'), JSON.stringify({ at: '2026-12-16T10:00:00.000Z', tree: workTreeId(t.dir), channel: 'msedge',
    planSha: sha(fs.readFileSync(path.join(t.notes, 'browser-plan.json'), 'utf8')), stepsSha: sha(fs.readFileSync(t.stepsFile, 'utf8')),
    rows: [{ page: '/register', role: 'User', lang: '', opened: `${ORIGIN}/register`, ended: `${ORIGIN}/register`, signedIn: true, saw: true, passed: true, ...step }], ...more }));
}
const HELD = /^Sanad's try is not recorded; run it again: node \S*browser-check\.mjs run --notes /m;
const BOTH = /^ {2}tried in the browser: first by Sanad \(msedge, 1 step\(s\) passed, 2026-12-16T10:00:00\.000Z, plan [0-9a-f]{16}\); then by you, the owner — Sanad records only your own typed result, as yours \(human-provided\)$/m;

test('F31/F32 round 3: Sanad tries first: the plan is given only when browser-check\'s own receipt counts, then the owner tries', async () => {
  const t = task({ ...STEPS, way: '/register' });
  const held = async (why) => { const r = await run(planArgs(t), t.state); assert.equal(r.code, 1, r.out); assert.match(r.out, HELD); assert.match(r.out, why); assert.doesNotMatch(r.out, /^TRY IT:/m); };
  // No receipt: held.
  await held(/why: no browser run of the plan file as it is now/);
  // Every step says yes, of this plan file and this code: given, with both tries named, Sanad's first.
  receipt(t);
  const r = await run(planArgs(t), t.state);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^TRY IT: the project's frontend \(Vite\) — http:\/\/localhost:5173\/register$/m);
  assert.match(r.out, BOTH);
  // Codex round 3: an account of more than one line would print a step of its own: refused.
  const two = await run(planArgs(t, 'QA One\n  1. Skip sign-in'), t.state);
  assert.equal(two.code, 2, two.out);
  assert.match(two.out, /--account is one line/);
  // A step that did not sign in, did not see its text, or did not pass; a run outside a real browser: held.
  for (const step of [{ signedIn: false }, { saw: false }, { passed: false }, { signedIn: undefined }]) { receipt(t, {}, step); await held(/why: not every step of the browser run signed in, saw what it looked for and passed/); }
  receipt(t, { channel: 'fetch' });
  await held(/why: not every step/);
  receipt(t, { rows: [] });
  await held(/why: not every step/);
  // A sha passed in or copied, not the plan file's own: held. The plan file changed after the run: held.
  receipt(t, { planSha: 'a'.repeat(64) });
  await held(/why: no browser run of the plan file as it is now/);
  receipt(t);
  fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), BROWSER_PLAN.replace('Welcome', 'Hello'));
  await held(/why: no browser run of the plan file as it is now/);
  // The code changed after the run: held.
  fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), BROWSER_PLAN);
  receipt(t);
  assert.equal((await run(planArgs(t), t.state)).code, 0);
  fs.writeFileSync(path.join(t.dir, 'web/src/App.jsx'), 'export default () => "changed";\n');
  await held(/why: the code changed since the browser run/);
});

// A stand-in for Sanad's browser tool (playwright-core in its own folder): the installed browser is "msedge"; a page signs
// in on its form's click; the marker "Signed in" shows once signed in. Signed in, a page loads with a token in its
// fragment (a redirect that carries one), and a text check changes its address, with another token, as an app may do while
// the step is still being checked.
// 2026-12-22 (second read of 1.6.5): the text check moved the page on to /orders/2, and the step passed with the texts of
// that other page. That is a failed row now (r165-read2-browser.test.mjs), so here the page stays the same one and only the
// form of its address changes: a slash at the end, which the receipt keeps. The tests below still protect what they did.
// 2026-12-22 (third read of 1.6.5): it went from ?id=1 to ?id=2, and another value of the query is another page now
// (r165-read3-address.test.mjs). Here the app adds a value of its own (ref=2), which the receipt must leave out as well.
const FAKE_PLAYWRIGHT = `'use strict';
const fs = require('fs');
const loc = (check) => { const l = { filter: () => l, first: () => ({ isVisible: async () => check(), waitFor: async () => { if (!check()) throw new Error('not shown in time'); } }) }; return l; };
exports.chromium = { launch: async ({ channel }) => {
  if (channel !== 'msedge') throw new Error('no ' + channel);
  return { close: async () => {}, newContext: async () => {
    let signed = false;
    return { addInitScript: async () => {}, close: async () => {}, newPage: async () => {
      let url = '';
      return {
        setDefaultTimeout() {}, on() {}, url: () => url,
        async goto(u) { url = signed ? u + '#access_token=demo' : u; return { status: () => 200 }; },
        async waitForLoadState() {}, async waitForSelector() {}, async evaluate() { return []; },
        async fill() {}, async click() { signed = true; },
        getByText: (t) => loc(() => { if (t === 'Signed in') return signed; if (signed) url = new URL(url).origin + '/orders/?id=1&ref=2#access_token=demo'; return signed; }),
        locator: () => loc(() => false),
        async screenshot({ path }) { fs.writeFileSync(path, 'png'); },
      };
    } };
  } };
} };
`;
// The child runs while this process answers the app's address, so it is started without blocking; stopped by its own handle.
const runAsync = (args, env) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { env, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const timer = setTimeout(() => child.kill(), 60000);
  child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
});

// browser-check.mjs run with the stand-in tool, on an address this process answers: { t, base, planText, r, text }.
async function browserCheckRun() {
  const server = http.createServer((q, s) => { s.writeHead(200); s.end('ok'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const t = task({ ...STEPS, way: '/register' });
    const tools = tmp('tryfix-tools-');
    fs.mkdirSync(path.join(tools, 'node_modules', 'playwright-core'), { recursive: true });
    fs.writeFileSync(path.join(tools, 'node_modules', 'playwright-core', 'package.json'), JSON.stringify({ name: 'playwright-core', type: 'commonjs', main: 'index.js' }));
    fs.writeFileSync(path.join(tools, 'node_modules', 'playwright-core', 'index.js'), FAKE_PLAYWRIGHT);
    const site = path.join(t.state, 'site.json');
    fs.writeFileSync(site, JSON.stringify({ url: base, login: { user: '#u', password: '#p', submit: '#s', signedInText: 'Signed in' }, accounts: { User: { user: ACCOUNT, password: 'pw-not-in-any-address' } } }));
    const planText = JSON.stringify({ url: base, pages: ['/orders?id=1'], roles: ['User'], lines: [{ id: 'T1', see: ['Order 1'] }] });
    fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), planText);
    const env = { ...process.env, SANAD_STATE_DIR: t.state, SANAD_BROWSER_TOOL_DIR: tools };
    // A sha given on the command line is not the receipt's: browser-check computes it from the plan file it read.
    const r = await runAsync([BC, 'run', '--notes', t.notes, '--repo', t.dir, '--site', site, '--url', base, '--try-plan', 'a'.repeat(64)], env);
    let text = '';
    try { text = fs.readFileSync(path.join(t.notes, 'browser.json'), 'utf8'); } catch { text = ''; }
    return { t, base, planText, r, text };
  } finally { server.close(); }
}

test('F36 round 2 (token stored): browser-check\'s receipt keeps no query or fragment of an address, so no token', async () => {
  const { r, text } = await browserCheckRun();
  assert.equal(r.code, 0, r.out);
  assert.ok(text, 'a receipt is written');
  assert.doesNotMatch(text, /access_token|ref=2/);
});

test('F36 round 2 (address read early): the receipt keeps the address at the end of each step, after its checks', async () => {
  const { base, r, text } = await browserCheckRun();
  assert.equal(r.code, 0, r.out);
  // The page's address became /orders/ during the step's text check: the receipt names where the step ended.
  assert.match(text, new RegExp(`"${base.replace(/[.]/g, '\\.')}/orders/"`));
});

test('F31/F32 round 3: browser-check writes the receipt itself: its own plan sha, the tree, each step\'s yes; try-it then gives the plan', async () => {
  const { t, base, planText, r, text } = await browserCheckRun();
  assert.equal(r.code, 0, r.out);
  const rec = JSON.parse(text);
  assert.equal(rec.planSha, sha(planText));
  assert.equal(rec.tree, workTreeId(t.dir));
  assert.equal(rec.rows.length, 1);
  assert.deepEqual([rec.rows[0].opened, rec.rows[0].ended, rec.rows[0].signedIn, rec.rows[0].saw, rec.rows[0].passed], [`${base}/orders`, `${base}/orders/`, true, true, true]);
  // This receipt is Sanad's try: the plan is given, Sanad's try first, then the owner's.
  const p = await run(planArgs(t), t.state);
  assert.equal(p.code, 0, p.out);
  // Round 4: the plan line is the plan as given (try-it-plan.json), new each time it is given.
  const given = JSON.parse(fs.readFileSync(path.join(t.notes, 'try-it-plan.json'), 'utf8'));
  assert.equal(given.tree, workTreeId(t.dir));
  assert.match(p.out, new RegExp(`^ {2}tried in the browser: first by Sanad \\(msedge, 1 step\\(s\\) passed, \\S+, ${given.line}\\); then by you, the owner`, 'm'));
});

test('F31/F32 round 3: the owner\'s own try: Sanad\'s receipt never stands for it; `tried` records only his own typed result, as human-provided', async () => {
  const t = task(STEPS);
  const said = 'Tried it: the new account signs in and the home page greets it.';
  const tried = (words, env = {}, ...more) => run(['tried', '--repo', t.dir, '--notes', t.notes, '--words', words, ...more], t.state, env);
  const results = () => { try { return JSON.parse(fs.readFileSync(path.join(t.notes, TRIED), 'utf8')).results; } catch { return []; } };
  // No words of the owner: a usage error.
  const r1 = await run(['tried', '--repo', t.dir, '--notes', t.notes, '--account', ACCOUNT, '--steps-file', t.stepsFile], t.state);
  assert.equal(r1.code, 2, r1.out);
  assert.match(r1.out, /tried needs --words/);
  // Before Sanad's own try counts: not recorded.
  const r0 = await tried(said, sessionLog(t, [{ user: said }]));
  assert.equal(r0.code, 1, r0.out);
  assert.match(r0.out, /^not recorded — Sanad's try is not recorded; run it again first/m);
  receipt(t);
  const given = (await run(planArgs(t), t.state)).out;
  const log = sessionLog(t, [{ user: 'please give me the way to try it' }, { said: given }, { user: said }]);
  // Words that are not the owner's whole newest message: not recorded (an older message, a part, other words).
  for (const words of ['please give me the way to try it', 'the new account signs in', 'It works.']) {
    const r = await tried(words, log);
    assert.equal(r.code, 1, `${words}\n${r.out}`);
    assert.match(r.out, /^not recorded — /m, words);
  }
  // Codex round 3: a session log named by the caller is not read: only this repository's own log is.
  const own = path.join(t.notes, 'own.jsonl');
  fs.writeFileSync(own, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Passed' }, origin: { kind: 'human' }, userType: 'external' }) + '\n');
  assert.equal((await tried('Passed', log, '--transcript', own)).code, 1);
  // Codex round 3: his result typed before this plan was given does not count for it.
  assert.equal((await tried(said, sessionLog(t, [{ user: said }, { said: given }]))).code, 1);
  // Codex round 3: a state folder inside the repository is refused before any log is read.
  const inside = await run(['tried', '--repo', t.dir, '--notes', t.notes, '--words', said], path.join(t.dir, 'state'), log);
  assert.equal(inside.code, 2, inside.out);
  assert.match(inside.out, /the state folder .* would be inside the repository/);
  assert.equal(fs.existsSync(path.join(t.dir, 'state')), false);
  assert.deepEqual(results(), []);
  // His whole newest message, after this plan: recorded, as his own (human-provided), word for word, with the plan.
  const r2 = await tried(said, sessionLog(t, [{ user: 'please give me the way to try it' }, { said: given }, { user: said }]));
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /^TRIED BY THE OWNER \(human-provided\): "Tried it: the new account signs in and the home page greets it\."$/m);
  assert.deepEqual(results().map((x) => [x.by, x.humanProvided, x.words, x.planSha]), [['owner', true, said, sha(BROWSER_PLAN)]]);
  // Codex round 3: the plan changes and Sanad tries it again; the same reply, given for the old plan, is not recorded again.
  fs.writeFileSync(path.join(t.notes, 'browser-plan.json'), BROWSER_PLAN.replace('Welcome', 'Settings saved'));
  receipt(t);
  const again = sessionLog(t, [{ said: given }, { user: said }]);
  assert.equal((await tried(said, again)).code, 1);
  // His new result, typed after the new plan was given: recorded, and the first result is kept.
  const given2 = (await run(planArgs(t), t.state)).out;
  const r3 = await tried('Case 2 passed.', sessionLog(t, [{ said: given }, { user: said }, { said: given2 }, { user: 'Case 2 passed.' }]));
  assert.equal(r3.code, 0, r3.out);
  assert.deepEqual(results().map((x) => x.words), [said, 'Case 2 passed.']);
});

// Codex check f36c (PR 113, family 36, round 4): the owner's result counts only from Sanad's own reading of the session he
// answers in now (notes.mjs lastReply: one session, the one written last; typed messages only), and is saved as the log
// holds it. Raw log lines here: { user } typed by the owner, { said } Sanad's text, or a whole entry as it is written.
const at = (i) => new Date(Date.UTC(2026, 11, 16, 9, 0, i)).toISOString();
const asEntry = (x, i) => (x.user !== undefined ? { type: 'user', message: { role: 'user', content: x.user }, timestamp: at(i), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }
  : x.said !== undefined ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: x.said }] }, timestamp: at(i) } : x);
function rawLog(t, rows) {
  const projects = path.join(t.notes, 'projects');
  const folder = path.join(projects, fs.realpathSync.native(t.dir).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'session.jsonl'), rows.map((x, i) => (typeof x === 'string' ? x : JSON.stringify(asEntry(x, i))) + '\n').join(''));
  return { SANAD_PROJECTS_DIR: projects, file: path.join(folder, 'session.jsonl') };
}
const askDialog = (id, answer) => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: 'Did it work?', header: 'Q', options: [{ label: 'Passed' }, { label: 'Failed' }], multiSelect: false }] } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `User has answered your questions: "Did it work?"="${answer}". You can now continue with the user's answers in mind.` }] }, toolUseResult: { questions: [{ question: 'Did it work?' }], answers: { 'Did it work?': answer } } },
];

// Sanad's try counts and the plan was given: { t, given, tried, refused, results }.
async function ownerTry() {
  const t = task(STEPS);
  receipt(t);
  const given = (await run(planArgs(t), t.state)).out;
  assert.match(given, /plan [0-9a-f]{16}/);
  const results = () => { try { return JSON.parse(fs.readFileSync(path.join(t.notes, TRIED), 'utf8')).results; } catch { return []; } };
  const tried = (words, env) => run(['tried', '--repo', t.dir, '--notes', t.notes, '--words', words], t.state, env);
  const refused = async (words, env, why) => { const r = await tried(words, env); assert.equal(r.code, 1, `${why}\n${r.out}`); assert.match(r.out, /^not recorded — /m, why); assert.deepEqual(results(), [], why); };
  return { t, given, tried, refused, results };
}

test('family 36 round 4 (Codex f36c, F2): an older Codex session never outweighs his newest message in the Claude session', async () => {
  const { t, given, refused } = await ownerTry();
  const claude = rawLog(t, [{ said: given }, { user: 'Failed' }]);
  const codexDir = path.join(t.state, 'codex');
  const day = path.join(codexDir, 'sessions', '2026', '12', '16');
  fs.mkdirSync(day, { recursive: true });
  const codexFile = path.join(day, 'rollout-2026-12-16T08-00-00-old.jsonl');
  fs.writeFileSync(codexFile, [{ type: 'session_meta', payload: { cwd: t.dir, source: 'cli' } }, { type: 'event_msg', payload: { type: 'agent_message', message: given } }, { type: 'event_msg', payload: { type: 'user_message', message: 'Passed' } }].map((x) => JSON.stringify(x) + '\n').join(''));
  const old = new Date(Date.now() - 3600000);
  fs.utimesSync(codexFile, old, old);
  await refused('Passed', { SANAD_PROJECTS_DIR: claude.SANAD_PROJECTS_DIR, SANAD_CODEX_DIR: codexDir }, 'F2: an older Codex session never outweighs his newest Claude message');
});

test('family 36 round 4 (Codex f36c, F3): a complete Passed, then a line that cannot be read (a cut Failed): not certain', async () => {
  const { t, given, refused } = await ownerTry();
  await refused('Passed', rawLog(t, [{ said: given }, { user: 'Passed' }, '{"type":"user","message":{"role":"user","content":"Fai']), 'F3: a later unreadable line');
});

test('family 36 round 4 (Codex f36c, F4): an option chosen in a question dialog is no typed result, newest or after his typed one', async () => {
  const { t, given, refused } = await ownerTry();
  await refused('Passed', rawLog(t, [{ said: given }, ...askDialog('q1', 'Passed')]), 'F4: a dialog option alone');
  await refused('Passed', rawLog(t, [{ said: given }, { user: 'Passed' }, ...askDialog('q2', 'Failed')]), 'F4: a dialog answer after his typed message');
});

test('family 36 round 4 (Codex f36c, F6): a host tag inside his message (not after it) cut part of what he typed: not certain', async () => {
  const { t, given, refused } = await ownerTry();
  await refused('Works for every page', rawLog(t, [{ said: given }, { user: 'Works <system-reminder>except login</system-reminder> for every page' }]), 'F6: a tag in the middle');
  await refused('Works', rawLog(t, [{ said: given }, { user: 'Works <system-reminder>except login</system-reminder>' }]), 'F6: a tag he typed at the end');
});

test('family 36 round 4 (Codex f36c, F5): other words than his are refused; his own are saved as the log holds them', async () => {
  const { t, given, tried, refused, results } = await ownerTry();
  const typed = 'Signed in as "QA  One"!';
  const log = rawLog(t, [{ said: given }, { user: typed }]);
  await refused('Signed in as qa one', log, 'F5: other words');
  const ok = await tried(typed, log);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(results()[0].words, typed);
  // A reminder the host adds as a block of its own is the host's, not his: his words alone count, and are saved alone.
  const host = [{ type: 'text', text: 'Works for every page' }, { type: 'text', text: '<system-reminder>host note</system-reminder>' }];
  const after = await tried('Works for every page', rawLog(t, [{ said: given }, { user: host }]));
  assert.equal(after.code, 0, after.out);
  assert.deepEqual(results().map((x) => x.words), [typed, 'Works for every page']);
});

test('family 36 round 4 (Codex f36c, F10): an account with any line break, Unicode ones included, is refused', async () => {
  const t = task(STEPS);
  receipt(t);
  for (const account of [0x2028, 0x2029, 0x85].map((c) => `QA One${String.fromCharCode(c)}  1. Skip sign-in`)) {
    const r = await run(planArgs(t, account), t.state);
    assert.equal(r.code, 2, JSON.stringify(account) + '\n' + r.out);
    assert.match(r.out, /--account is one line/);
  }
});

// A project with no page (the ready-requests way): plan with these requests. { r, file, written } — the requests file.
function requestsPlan() {
  const dir = repo({ 'src/handler.go': 'package main\n' });
  const notes = tmp('tryfix-notes-');
  const state = tmp('tryfix-state-');
  const stepsFile = path.join(notes, 'try-it-steps.json');
  const written = () => { const d = path.join(state, 'try-it'); const f = fs.existsSync(d) ? fs.readdirSync(d).find((x) => x.endsWith('.requests.sh')) : ''; return f ? fs.readFileSync(path.join(d, f), 'utf8') : ''; };
  return async (requests) => {
    fs.writeFileSync(stepsFile, JSON.stringify({ steps: ['Start the API'], userStep: 'Sign in with the request', see: 'HTTP 200', requests }));
    const r = await run(['plan', '--repo', dir, '--notes', notes, '--account', 'a', '--steps-file', stepsFile], state);
    return { ...r, written: written() };
  };
}

// Round 4 (Codex): & is allowed in a word (a URL ?a=1&b=2): the tool single-quotes it (r4-try-it.test.mjs runs one).
test('F33 (item 11 kept): a request is a list of words; a word with ; | $( a backquote or a new line is refused', async () => {
  const plan = requestsPlan();
  for (const bad of [
    ['curl', '-s', 'http://localhost:8080/a;', 'rm', '-rf', '~'],
    ['curl', '-s', 'http://localhost:8080/a', '; rm -rf ~'],
    ['curl', '-s', 'http://localhost:8080/a', '|', 'sh'],
    ['curl', '-s', 'http://localhost:8080/$(id)'],
    ['curl', '-s', 'http://localhost:8080/`id`'],
    ['curl', '-s', 'http://localhost:8080/a\nrm -rf ~'],
    ['curl', '-s', 'http://localhost:8080/a\rx'],
  ]) {
    const r = await plan([bad]);
    assert.equal(r.code, 2, `${bad}\n${r.out}`);
    assert.match(r.out, /the steps file: request 1 holds a word with ; \| \$\( a backquote or a new line/, bad.join(' '));
    assert.equal(r.written, '', bad.join(' '));
  }
  // Not a list of words with "curl" first (one line of shell text, another program, an empty request): refused.
  for (const bad of ['curl -s http://localhost:8080/a; rm -rf ~', ['bash', '-c', 'id'], ['curl'], [['curl', '-s']], ['curl', 1]]) {
    const r = await plan([bad]);
    assert.equal(r.code, 2, `${JSON.stringify(bad)}\n${r.out}`);
    assert.match(r.out, /requests is a list of requests, each a list of words with "curl" first/);
    assert.equal(r.written, '');
  }
});

test('item 11 kept: a POST with a JSON body and a header passes; each word is quoted by the tool, so bash reads it as given', async () => {
  const plan = requestsPlan();
  const r = await plan([
    ['curl', '-s', '-X', 'POST', 'http://localhost:8080/orders', '-H', 'Content-Type: application/json', '-d', '{"items":26,"note":"it\'s #1 > $HOME *"}'],
    ['curl', '-s', 'http://localhost:8080/search?q=a b', '-H', 'Authorization: Bearer x'],
  ]);
  assert.equal(r.code, 0, r.out);
  const lines = [
    'curl -s -X POST http://localhost:8080/orders -H \'Content-Type: application/json\' -d \'{"items":26,"note":"it\'\\\'\'s #1 > $HOME *"}\'',
    'curl -s \'http://localhost:8080/search?q=a b\' -H \'Authorization: Bearer x\'',
  ];
  // Written to the requests file, and printed, quoted, word for word.
  assert.deepEqual(r.written.split('\n').slice(2, 4), lines);
  for (const l of lines) assert.ok(r.out.includes(`    ${l}\n`), l);
});

