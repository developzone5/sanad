// 2026-12-15 (owner, 1.5.0 item 43): "Code and tests are written one after the other by one worker. Rule: when the approved
// plan lists the behaviours as plain lines (each line: given, when, then), two workers start together from that same list:
// one writes the product code, one writes the tests, in separate files. They meet at the first test run; a mismatch is
// settled against the plan line, not against either worker's reading. When the plan has no such list, or a behaviour line is
// unclear, the task takes today's path with one worker. No guessing whether a plan "is clear enough": the list is there with
// all three parts on every line, or it is not."
// The owner's test: "a walk for 43 with a three-part behaviour list (two workers) and one without (one worker)."
// Each walk does what `sanad.mjs next` prints, with the real tools, on a throwaway git repository, from the start to the
// code step: the plan stop names the behaviour list and its check; the code step starts two workers from a full list, and
// takes today's one-worker path, with one line naming why, without one or with a line that lacks a part.
// Temp folders only: a home, a state folder, a temp folder and an empty git config of this test's own; no session id, and
// a Codex home that does not exist. No network, no spawn time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// The reader is loaded inside its test, so a tree without it fails an assert, never the load.
const behavioursTool = async () => { try { return await import('../scripts/behaviours.mjs'); } catch { return {}; } };

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-two-workers-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
function words(line) {
  const out = [];
  let cur = null, i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    cur ??= '';
    if (ch === "'") { const end = line.indexOf("'", i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '"') { const end = line.indexOf('"', i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '\\' && line[i + 1] === "'") { cur += "'"; i += 2; } else { cur += ch; i++; }
  }
  if (cur !== null) out.push(cur);
  return out;
}
function block(out, id) {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`STEP ${id} `));
  assert.ok(at >= 0, `STEP ${id} is printed\n${out}`);
  const rest = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('  ')) break; rest.push(l); }
  return rest;
}
const commands = (lines) => lines.filter((l) => /^ {2}(?:BACKGROUND )?\$ /.test(l)).map((l) => l.replace(/^ {2}(?:BACKGROUND )?\$ /, ''));
const TICKET = 'The order limit comes from the ORDER_LIMIT setting.';

// One throwaway task, from its start to the code step; `behaviours` is what the planner writes (null: no file).
function walkToCode(name, behaviours) {
  const home = `${root}/${name}`;
  for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${home}/${d}`, { recursive: true });
  fs.writeFileSync(`${home}/gitconfig`, '');
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
  }
  Object.assign(env, {
    HOME: `${home}/home`, USERPROFILE: `${home}/home`, TMPDIR: `${home}/tmp`, TEMP: `${home}/tmp`, TMP: `${home}/tmp`,
    GIT_CONFIG_GLOBAL: `${home}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${home}/state`, SANAD_CODEX_HOME: `${home}/no-codex-home`,
  });
  const repo = `${home}/shop`, notes = `${home}/notes/limit`;
  const tool = (script, args) => { const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true }); return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }; };
  const ok = (r, what) => { assert.equal(r.code, 0, `${what}\n${r.out}`); return r.out; };
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const runPrinted = (line, fill = {}) => {
    const w = words(line).map((x) => (x in fill ? fill[x] : x));
    assert.equal(w[0], 'node', line);
    assert.equal(slash(path.dirname(w[1])), slash(scripts), `the printed command runs this plugin's own script: ${line}`);
    return tool(path.basename(w[1]), w.slice(2));
  };
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "shop", "type": "module" }\n');
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return 10;\n}\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feat/order-limit');
  const next = () => ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next');

  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/limit.mjs', '--', 'node', '--test', 'src/limit.test.mjs']), 'start');
  write(`${notes}/ticket-text.md`, TICKET + '\n');
  write(`${notes}/design.md`, 'orderLimit reads ORDER_LIMIT from the env it is given.\nIts callers stay as they are.\nNo new file.\nNOT: a fixed number in the code — it cannot differ per server\n');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'orderLimit']), 'start --names');
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place reads the limit\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'name:orderLimit=C1']), 'places close');

  // The plan stop names the behaviour list and its printed check; the planner writes it (or does not), then the check runs.
  const plan = next();
  const size = block(plan, 'size');
  assert.ok(size.some((l) => /^ {2}write the behaviours in \S+behaviours\.md, one plain line each: "B1\. given <the state before> when <the act> then <what must be true after>"/.test(l)), size.join('\n'));
  const check = commands(size).find((c) => /behaviours\.mjs check --notes /.test(c));
  assert.ok(check, size.join('\n'));
  ok(runPrinted(commands(size).find((c) => /sanad\.mjs size /.test(c)), { 'PLANNED-FILES': 'src/limit.mjs', NAMES: 'orderLimit' }), 'size');
  write(`${notes}/rests-on.md`, '# What this change rests on\n- [rests on it] the order limit is read from the env object the caller passes | checked: src/limit.mjs line 1\n');
  write(`${notes}/promises.md`, '# What this change promises\n- an order over the limit is refused | test: src/limit.test.mjs, the over limit test\n');
  if (behaviours !== null) write(`${notes}/behaviours.md`, behaviours);
  const checked = runPrinted(check);
  return { checked, code: block(next(), 'tests-fix') };
}

test('[1.5.0 43] a plan with a three-part behaviour list: the code step starts two workers together from that same list', () => {
  const { checked, code } = walkToCode('two', '# Behaviours\nB1. given ORDER_LIMIT is 25 when the limit is read then it is 25\nB2. given ORDER_LIMIT is not set when the limit is read then the start stops with "ORDER_LIMIT is missing"\n');
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /^BEHAVIOURS: 2 line\(s\), each with given, when and then — two workers start together from this list$/m, checked.out);
  const text = code.join('\n');
  assert.ok(code.some((l) => /^ {2}TWO WORKERS: the plan lists 2 behaviour line\(s\) in \S+behaviours\.md, each with given, when and then: start both workers together, in one message, from that same list\. The code worker \(you: behaviour code is Opus's\) writes only the product code; the test worker, a sanad:sonnet-worker, writes only the tests; in separate files: no file is written by both\. The test worker's brief carries the list \(B1\.\.B2\), the ticket lines and the check lines, never the code\. They meet at the first test run \(the new tests on the new code\): a test that fails there is settled against its plan line Bn, never against either worker's reading/.test(l)), text);
  assert.ok(code.some((l) => /^ {2}the test worker of TWO WORKERS above writes the tests from the behaviour list and from the ticket lines and the check lines .*never from the fix's code/.test(l)), text);
  assert.doesNotMatch(text, /ONE WORKER:|side by side: a /, 'two workers: no one-worker line');
});

test('[1.5.0 43] a plan with no behaviour list, or with a line that lacks a part: today\'s one-worker path, with one line naming why', () => {
  const none = walkToCode('none', null);
  assert.equal(none.checked.code, 1, none.checked.out);
  assert.match(none.checked.out, /^BEHAVIOURS: one worker — the plan has no behaviour list /m, none.checked.out);
  const one = none.code.filter((l) => /^ {2}ONE WORKER: /.test(l));
  assert.equal(one.length, 1, none.code.join('\n'));
  assert.match(one[0], /^ {2}ONE WORKER: the plan has no behaviour list \(\S+behaviours\.md, one line per behaviour: B1\. given <the state before> when <the act> then <what must be true after>\); today's path below$/);
  assert.ok(none.code.some((l) => /^ {2}side by side: a sanad:sonnet-worker writes the tests from the ticket lines and the check lines/.test(l)), none.code.join('\n'));
  assert.ok(!none.code.some((l) => /TWO WORKERS/.test(l)), none.code.join('\n'));

  // One line with no "then" part: the list is not there; the tool names the line and never guesses the rest.
  const half = walkToCode('half', 'B1. given ORDER_LIMIT is 25 when the limit is read then it is 25\nB2. given ORDER_LIMIT is not set when the limit is read\n');
  assert.equal(half.checked.code, 1, half.checked.out);
  const why = half.code.filter((l) => /^ {2}ONE WORKER: /.test(l));
  assert.equal(why.length, 1, half.code.join('\n'));
  assert.match(why[0], /^ {2}ONE WORKER: the behaviour list is incomplete: B2 \(line 2\) does not have the three parts in order \(given, when, then\): no "then"; today's path below$/);
  assert.ok(!half.code.some((l) => /TWO WORKERS/.test(l)), half.code.join('\n'));
});

test('[1.5.0 43] the behaviour list is read for its form only: three literal parts on every line, none empty, or it is not there', async () => {
  const { readBehaviours } = await behavioursTool();
  assert.equal(typeof readBehaviours, 'function', 'behaviours.mjs reads the plan\'s behaviour list');
  const dir = `${root}/forms`;
  const read = (text) => { write(`${dir}/behaviours.md`, text); return readBehaviours(dir); };
  const full = read('﻿# Behaviours\r\n\r\nB1. given a cart when it is saved then it is kept\r\nB2. given no cart when it is saved then nothing is written to disk\r\n');
  assert.equal(full.ok, true, full.why);
  assert.deepEqual(full.lines.map((l) => [l.n, l.given, l.when, l.then]), [[1, 'a cart', 'it is saved', 'it is kept'], [2, 'no cart', 'it is saved', 'nothing is written to disk']]);
  const cases = [
    ['The cart is saved when the user clicks.\n', /line 1 is not a behaviour line/],
    ['B1. given a cart when it is saved then it is kept\nsome free text the planner added\n', /line 2 is not a behaviour line/],
    ['B1. given  when it is saved then it is kept\n', /B1 \(line 1\) has an empty part: given/],
    ['B1. when it is saved given a cart then it is kept\n', /B1 \(line 1\) does not have the three parts in order/],
    ['B1. Given a cart When it is saved Then it is kept\n', /B1 \(line 1\) does not have the three parts in order/],
    ['B1. given a cart when it is saved then it is kept\nB1. given b when c then d\n', /B1 \(line 2\) uses a number already used/],
    ['# Behaviours\n\n', /the list has no behaviour line/],
  ];
  for (const [text, want] of cases) {
    const r = read(text);
    assert.equal(r.ok, false, text);
    assert.match(r.why, want, `${text}\n${r.why}`);
  }
  assert.equal(readBehaviours(`${root}/no-such-folder`).exists, false);
});
