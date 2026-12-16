// 2026-12-15 (owner, 1.5.0 item 47): "A test that puts work on the team is an addition. ... A test that makes a future
// change by other people fail unless they update a list, a snapshot or a count is always shown to the owner before it is
// built, with one line on what it will ask of the team. ... Test: a walk where the design adds a pinned list shows the line
// at the plan stop."
// The walk: a throwaway repository whose design adds a route and, unasked, a test that pins the list of every route, so a
// later route by anyone fails the suite until it is added to that list. The builder does what `sanad.mjs next` prints, with
// the real tools: start, the second look's record, the places, then the plan stop. At the plan stop the printed plan shape
// says, in its ADDED BY ME line, that such a test is always on that list with its ASKS OF THE TEAM line, and that a test
// reading the new code itself needs none; no code step is printed before it. The filled-in plan is the builder's chat
// message, which no tool prints, so the walk checks the printed shape at the stop where the design adds the pinned list.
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

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-team-burden-walk-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
}
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`, SANAD_CODEX_HOME: `${root}/no-codex-home`,
});
const repo = `${root}/shop`, notes = `${root}/notes/routes`;

function tool(name, args) {
  const r = spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const ok = (r, what) => { assert.equal(r.code, 0, `${what}\n${r.out}`); return r.out; };
const git = (...a) => {
  const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// The lines of one printed step: its header and its indented lines.
function block(out, id) {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`STEP ${id} `));
  assert.ok(at >= 0, `STEP ${id} is printed\n${out}`);
  const rest = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('  ')) break; rest.push(l); }
  return rest;
}

test('[1.5.0 47] a walk where the design adds a pinned list of every route shows, at the plan stop, that it is an ADDED BY ME line with what it asks of the team', () => {
  // A repository on its base branch, its CI answer saved and the engine set, so nothing is asked.
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "shop", "type": "module" }\n');
  write(`${repo}/src/routes.mjs`, 'export const routes = [\n  { path: \'/orders\', handler: \'listOrders\' },\n];\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feat/refunds-route');

  const next = () => ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/routes.mjs', '--', 'node', '--test', 'src/routes.test.mjs']), 'start');
  let out = next();
  assert.match(out, /^START: /m, out);
  write(`${notes}/ticket-text.md`, 'Add a /refunds route that lists refunds.\n');
  // The design adds the route and, unasked, a test that pins the list of every route: a later route by anyone fails the
  // suite until it is added to that list.
  write(`${notes}/design.md`, 'routes gets a /refunds entry with handler listRefunds.\nA new test pins the full list of every route, so a route added later must be added to that list or the suite fails.\nNo new file beside the test.\nNOT: a test of /refunds alone — it would not catch a route removed by mistake\n');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'routes']), 'start --names');
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one list holds the routes\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  out = next();
  assert.match(out, /^STEP places-closed /m, out);
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'name:routes=C1']), 'places close');

  // THE PLAN STOP: the size step, before any code, with the plan's fixed shape.
  const plan = next();
  assert.doesNotMatch(plan, /^STEP (?:tests-fix|commit|proof|review) /m, 'the plan stop comes before any code step');
  const size = block(plan, 'size');
  assert.ok(size.some((l) => /the one stop before code, and the only place for a question to the owner; wait for the go/.test(l)), size.join('\n'));
  const added = size.filter((l) => /^ {2}3\. ADDED BY ME: /.test(l));
  assert.equal(added.length, 1, `one ADDED BY ME line at the plan stop:\n${size.join('\n')}`);
  // The line says a test or check counts, names the pinned list, and asks for the one line on what it asks of the team.
  assert.match(added[0], /Tests and checks count too: a test or check that makes a future change by other people fail unless they update a list, a snapshot or a count \(a pinned list of every route, say\) is always on this list, with one line "ASKS OF THE TEAM: <what every later change by others must update, or the suite fails>"/);
  assert.match(added[0], /; a test that covers new code by reading the code itself needs no such line$/);
  // It is the same item 1 line: built only on his yes, shown before any expert starts.
  assert.match(added[0], /A line is built only after his yes to it\. The owner sees this list before any expert starts/);
  // 2026-12-15 (owner, addition to items 5 and 6): the last plan line holds the questions, each with its recommended answer.
  const question = size.findIndex((l) => /^ {2}7\. QUESTIONS: /.test(l));
  assert.ok(question > size.indexOf(added[0]), 'the ADDED BY ME line comes before the questions');
});
