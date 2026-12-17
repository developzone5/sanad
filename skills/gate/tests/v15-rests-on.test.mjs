// 2026-12-15 (owner, 1.5.0 item 38): "Before any code, the plan has a section 'What this change rests on' … Each line is
// marked 'checked' … or 'not checked' … No code is written on a 'not checked' line that the whole change rests on: check it
// first or ask. … Reviewers and the final reviewer get the section and treat a missing dependence as a finding. … The task
// report says, for each change of design after coding began, which line would have caught it. … Tests: a walk with a
// not-checked load-bearing line stops before code; a walk with all lines checked goes on; page tests that the plan, the
// reviewer brief and the review checklist say the rule."
// The tool reads the section's form only (the two marks and the one load mark), never what a line means. The walks run
// the real `sanad.mjs next` on a throwaway git repository with a home, a state folder, a temp folder and an empty git
// config of this test's own; no session id, no network, no time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readRestsOn, restsOnState, checkLines, recordDesignChange, designChangeLines } from '../scripts/rests-on.mjs';
import { restsOnBlock } from '../scripts/review-brief.mjs';
import { taskReport } from '../scripts/sanad-timer.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const plugin = path.join(here, '..', '..', '..');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-rests-on-')))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const HEAD = '# What this change rests on\n';
const LOADED = '- [rests on it] the identity provider sends the user id in the sub claim';
const OUTSIDE = '- the AUTH_AUDIENCE setting is set on each server by whoever deploys';

test('[1.5.0 38] the section is read by its form only: a missing file, a missing mark or one " | " too many is refused; a load line not checked blocks', () => {
  const dir = `${root}/unit`;
  fs.mkdirSync(dir, { recursive: true });
  let r = restsOnState(dir);
  assert.equal(r.exists, false);
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /the plan has no section "What this change rests on"/);
  write(`${dir}/rests-on.md`, `${HEAD}${LOADED} | maybe: it looks so in the docs\n`);
  r = readRestsOn(dir);
  assert.match(r.errors.join('\n'), /L1 has no mark/);
  write(`${dir}/rests-on.md`, `${HEAD}${LOADED} | checked: a | real token\n`);
  assert.match(readRestsOn(dir).errors.join('\n'), /L1 needs one " \| " before its mark/);
  write(`${dir}/rests-on.md`, `What it rests on\n${LOADED} | checked: a real token from the test tenant\n`);
  assert.match(readRestsOn(dir).errors.join('\n'), /its first line must be "# What this change rests on"/);
  write(`${dir}/rests-on.md`, `${HEAD}${LOADED} | not checked: every sign-in fails\n${OUTSIDE} | not checked: sign-in fails on that server\n`);
  r = restsOnState(dir);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.blocking.map((l) => l.n), [1], 'only the line the whole change rests on blocks');
  assert.equal(r.ok, false);
  const atPlan = checkLines(dir, { plan: true });
  assert.equal(atPlan.ok, true, 'at the plan stop the line is named for the owner, no refusal yet');
  assert.match(atPlan.out.join('\n'), /^RESTS ON NOT CHECKED: L1 — the whole change rests on it and it is not checked/m);
  assert.equal(checkLines(dir).ok, false, 'when coding starts it refuses');
  write(`${dir}/rests-on.md`, `${HEAD}${LOADED} | checked: a real token from the test tenant, docs/token-sample.json\n${OUTSIDE} | not checked: sign-in fails on that server\n`);
  r = restsOnState(dir);
  assert.equal(r.ok, true);
  assert.match(checkLines(dir).out[0], /^RESTS ON: 2 lines, 1 checked, 1 not checked; 1 the whole change rests on$/);
});

test('[1.5.0 38] the task report names, for each change of design after coding began, the line that would have caught it', () => {
  const dir = `${root}/report`;
  write(`${dir}/rests-on.md`, `${HEAD}${LOADED} | checked: a real token from the test tenant\n${OUTSIDE} | not checked: sign-in fails on that server\n`);
  assert.throws(() => recordDesignChange(dir, { what: 'the audience moved to a header', line: '7' }), /--line must be the number of a line of the section/);
  recordDesignChange(dir, { what: 'the audience is read from a second setting', line: '2' });
  recordDesignChange(dir, { what: 'the provider sends groups in a second call', line: 'none' });
  const lines = designChangeLines(dir);
  assert.deepEqual(lines, [
    'TASK REPORT: design change after coding began — the audience is read from a second setting; the section\'s line that would have caught it: L2 the AUTH_AUDIENCE setting is set on each server by whoever deploys | not checked: sign-in fails on that server',
    'TASK REPORT: design change after coding began — the provider sends groups in a second call; no line of "What this change rests on" would have caught it: the section missed this dependence',
  ]);
  const report = taskReport(dir, { now: new Date() });
  for (const l of lines) assert.ok(report.split('\n').includes(l), `the task report prints: ${l}\n${report}`);
});

test('[1.5.0 38] the reviewer brief carries the section and the rule: a missing dependence is a finding', () => {
  const block = restsOnBlock(`${HEAD}${LOADED} | checked: a real token from the test tenant\n`).join('\n');
  assert.match(block, /## What this change rests on/);
  assert.ok(block.includes(`${LOADED} | checked: a real token from the test tenant`), block);
  assert.match(block, /RESTS ON:/);
  assert.match(block, /Gap/);
  assert.match(block, /Blocker/);
  assert.match(restsOnBlock('').join('\n'), /plan has no section/);
  const checklist = fs.readFileSync(path.join(plugin, 'skills', 'sanad', 'reference', 'review-checklist.md'), 'utf8');
  assert.match(checklist, /- `RESTS ON:` .* A dependence missing from that section is a `Gap`/);
  const brief = fs.readFileSync(path.join(scripts, 'review-brief.mjs'), 'utf8');
  assert.match(brief, /\.\.\.restsOnBlock\(scope\.restsOn\)/, 'the scope block every reviewer and the final reviewer get ends with the section');
});

// --- the walks: the real `sanad.mjs next`, up to the step after the plan stop.
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
}
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`, SANAD_CODEX_HOME: `${root}/no-codex-home`,
});

function toPlanStop(name) {
  const repo = `${root}/${name}`, notes = `${root}/notes-${name}`;
  const tool = (script, args) => {
    const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  };
  const ok = (r, what) => { assert.equal(r.code, 0, `${what}\n${r.out}`); return r.out; };
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); };
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "login", "type": "module" }\n');
  write(`${repo}/src/user.mjs`, 'export function userId(claims) {\n  return claims.id;\n}\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'fix/user-id');
  const next = () => ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/user.mjs', '--', 'node', '--test', 'src/user.test.mjs']), 'start');
  next();
  write(`${notes}/ticket-text.md`, 'The user id comes from the sub claim.\n');
  write(`${notes}/design.md`, 'userId reads the sub claim the identity provider sends.\nIts callers stay as they are.\nNo new file.\nNOT: a second lookup — the claim already has it\n');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'userId']), 'start --names');
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place reads the id\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  assert.match(next(), /^STEP places-closed /m);
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'name:userId=C1']), 'places close');
  const plan = next();
  assert.match(plan, /^STEP size /m, plan);
  ok(tool('sanad.mjs', ['size', '--repo', repo, '--notes', notes, '--files', 'src/user.mjs', '--names', 'userId']), 'size');
  const save = plan.split(/\r?\n/).find((l) => /plan-places\.mjs --save /.test(l));
  assert.ok(save, plan);
  ok(tool('plan-places.mjs', ['--save', '--notes', notes, '--repo', repo]), 'plan places save');
  return { notes, next, tool };
}

test('[1.5.0 38] walk: a line the whole change rests on, not checked, stops the task before any code', () => {
  const { notes, next, tool } = toPlanStop('stops');
  write(`${notes}/rests-on.md`, `${HEAD}${LOADED} | not checked: every sign-in fails if it sends the id elsewhere\n${OUTSIDE} | not checked: sign-in fails on that server\n`);
  const out = next();
  assert.match(out, /^STEP rests-on /m, out);
  assert.doesNotMatch(out, /^STEP (?:tests-fix|commit|proof|review) /m, 'no code step while the line is not checked');
  assert.match(out, /STOP before any code: L1 — the whole change rests on it and it is not checked/, out);
  const check = tool('rests-on.mjs', ['check', '--notes', notes]);
  assert.equal(check.code, 1, check.out);
  assert.match(check.out, /^RESTS ON NOT CHECKED: L1 /m, check.out);
});

test('[1.5.0 38] walk: with every line the change rests on checked, the task goes on to the code', () => {
  const { notes, next, tool } = toPlanStop('goes-on');
  // No section at all: the stop names it, before any code.
  let out = next();
  assert.match(out, /^STEP rests-on /m, out);
  assert.match(out, /STOP before any code: the section "What this change rests on" is missing/, out);
  write(`${notes}/rests-on.md`, `${HEAD}${LOADED} | checked: a real token from the test tenant, its sub claim is the id\n${OUTSIDE} | not checked: sign-in fails on that server\n`);
  assert.equal(tool('rests-on.mjs', ['check', '--notes', notes]).code, 0);
  // 2026-12-15 (owner, 1.5.0 item 48): the plan's promises are written too.
  write(`${notes}/promises.md`, '# What this change promises\n- the user id is the sub claim the provider sends | test: src/user.test.mjs, the sub claim test\n');
  out = next();
  assert.match(out, /^STEP tests-fix /m, out);
  assert.doesNotMatch(out, /^STEP rests-on /m, out);
  assert.match(out, /rests-on\.mjs"? design-change --notes \S+ --what "<the change of design>" --line <n\|none>/, 'after coding starts, a change of design is recorded with its line');
});
