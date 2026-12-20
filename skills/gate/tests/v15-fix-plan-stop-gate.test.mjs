import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 22 — plan stop): "`plan-stop show` prints only when, on the files as they are now,
// `rests-on check --plan` and `promises check --plan` pass and plan.md has every PLAN_SHAPE heading with text under it;
// otherwise it refuses and names what is missing. steps.mjs prints those checks before it. The rests-on and promises
// stops are done only by their own ok record, never by git.changed or ahead."
// Items: E8 (show was printed before the two checks and passed with no promises.md), E9 (one untracked file or one
// commit marked both stops done), E10 (an empty or whitespace plan.md passed). Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SECTIONS } from '../scripts/plan-stop.mjs';
import * as steps from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'scripts', 'plan-stop.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-plan-stop-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (notes) => spawnSync(process.execPath, [tool, 'show', '--notes', notes], { encoding: 'utf8', windowsHide: true });
const SHORT = SECTIONS.map((s, i) => `## ${s}\n${i === 0 ? '- add the account check to sign-in\n' : ''}`).join('');
const RESTS = '# What this change rests on\n- [rests on it] the sign-in service sends the user id | checked: a real token from the test server\n';
const PROMISES = '# What this change promises\n- a locked account never signs in | test: login.test.mjs refuses the locked account\n';
const headings = () => steps.PLAN_HEADINGS || [];
const fullPlan = () => headings().map((h) => `## ${h}\n${h} — words written under it.\n`).join('\n');
let n = 0;
function notes(files) {
  const d = path.join(root, `n${++n}`);
  fs.mkdirSync(d);
  // 2026-12-19 (owner, 1.6.3 items 3 and 5): the saved size and the ticket's lines with their check lines are in every plan.
  const base = { 'size.json': JSON.stringify({ saved: 'small', why: 'behavior code with no risk signal' }), 'lines.md': 'T1. A locked account cannot sign in\n', 'check.md': '- [T1] a locked account is refused\n' };
  for (const [name, text] of Object.entries({ ...base, ...files })) if (text !== null) fs.writeFileSync(path.join(d, name), text);
  return d;
}

test('[family 22, E8] plan-stop show refuses while rests-on or promises does not pass --plan, and names it', () => {
  for (const [name, files, re] of [
    ['no promises.md', { 'rests-on.md': RESTS, 'promises.md': null }, /promises/i],
    ['no rests-on.md', { 'rests-on.md': null, 'promises.md': PROMISES }, /rests on|rests-on/i],
    ['a promise with no test', { 'rests-on.md': RESTS, 'promises.md': '# What this change promises\n- a locked account never signs in\n' }, /promises/i],
  ]) {
    const d = notes({ 'plan-short.md': SHORT, 'plan.md': fullPlan(), ...files });
    const r = run(d);
    assert.equal(r.status, 1, `${name}: ${r.stdout}`);
    assert.match(r.stdout, /^PLAN STOP: refused — /m, name);
    assert.match(r.stdout, re, name);
    assert.equal(fs.existsSync(path.join(d, 'plan-full.md')), false, name);
  }
});

test('[family 22, E10] plan.md must hold every plan heading with text under it; an empty or whitespace plan.md is refused', () => {
  assert.ok(headings().length >= 7, 'steps.mjs exports the plan headings');
  for (const [name, plan] of [['empty', ''], ['whitespace', ' \n\n  \n'], ['no headings', '1. TASK: "the words"\n'], ['one heading with no text', fullPlan().replace(/## QUESTIONS\nQUESTIONS — words written under it\.\n/, '## QUESTIONS\n\n')], ['one heading missing', fullPlan().replace(/## TASK\n[^\n]*\n/, '')]]) {
    const r = run(notes({ 'plan-short.md': SHORT, 'plan.md': plan, 'rests-on.md': RESTS, 'promises.md': PROMISES }));
    assert.equal(r.status, 1, `${name}: ${r.stdout}`);
    assert.match(r.stdout, /^PLAN STOP: refused — .*plan/m, name);
  }
  const ok = run(notes({ 'plan-short.md': SHORT, 'plan.md': fullPlan(), 'rests-on.md': RESTS, 'promises.md': PROMISES }));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^WHAT I WILL DO$/m);
});

test('[family 22, E8] the plan step prints the rests-on and promises checks before plan-stop show, and names the headings', () => {
  const size = steps.STEPS.find((s) => s.id === 'size');
  const lines = size.lines({ repo: 'C:/work/repo', notes: 'C:/work/notes', engine: 'claude' }, { plan: null, switches: {}, decisions: [], git: {}, has: {} }).map((l) => l.text);
  const at = (re) => lines.findIndex((t) => re.test(t));
  const show = at(/plan-stop\.mjs"? show --notes /);
  assert.ok(show > 0, lines.join('\n'));
  assert.ok(at(/rests-on\.mjs"? check --notes \S+ --plan$/) >= 0 && at(/rests-on\.mjs"? check --notes \S+ --plan$/) < show, 'rests-on --plan before show');
  assert.ok(at(/promises\.mjs"? check --notes \S+ --plan$/) >= 0 && at(/promises\.mjs"? check --notes \S+ --plan$/) < show, 'promises --plan before show');
  assert.ok(lines.some((t) => headings().every((h) => t.includes(`## ${h}`))), 'the plan step names every heading plan.md needs');
});

test('[family 22, E9] the rests-on and promises stops are done only by their own ok record, never by changed files or commits', () => {
  const restsOn = steps.STEPS.find((s) => s.id === 'rests-on'), promises = steps.STEPS.find((s) => s.id === 'promises');
  const bad = { restsOn: { ok: false, errors: ['missing'], blocking: [] }, promises: { ok: false, errors: ['missing'] } };
  for (const git of [{ changed: true, ahead: 0 }, { changed: false, ahead: 3 }, { changed: true, ahead: 1 }]) {
    assert.equal(restsOn.done({ ...bad, git }), false, JSON.stringify(git));
    assert.equal(promises.done({ ...bad, git }), false, JSON.stringify(git));
  }
  const good = { restsOn: { ok: true, errors: [], blocking: [] }, promises: { ok: true, errors: [] }, git: { changed: false, ahead: 0 } };
  assert.equal(restsOn.done(good), true);
  assert.equal(promises.done(good), true);
});
