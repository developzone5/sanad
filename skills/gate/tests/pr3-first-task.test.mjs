// 2026-12-12 (owner, PR 3 item 5, D7): the developer's first task. While <state>/first-task.json is missing, `next` adds one
// EXPLAIN line per due step (steps.mjs render); the marker is written only when `sanad.mjs end` prints END DONE.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as stepsModule from '../scripts/steps.mjs';
import { firstTaskFile, isFirstTask, markFirstTaskDone } from '../scripts/first-task.mjs';
import { runCommand } from '../scripts/run-steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-first-task-'))).replace(/\\/g, '/');
process.env.SANAD_STATE_DIR = root + '/state';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let cases = 0;
const fresh = () => ({ SANAD_STATE_DIR: `${root}/state-${++cases}` });

// A namespace import, so the file loads on the code before PR 3 and fails there by its own assertions.
const { STEPS, render } = stepsModule;
const EXPLAIN = stepsModule.EXPLAIN || {};
const step = (id) => STEPS.find((s) => s.id === id);
// No notes folder in c: render prints the steps alone, with no round, START or END line.
const C = { gate: '/g', repo: '/r', notes: '', base: 'b', engine: 'claude', size: 'small', sides: [] };
const F = {
  lane: 'small', size: 'small', base: 'b', installs: [], switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: false, places: false, siblings: false, check: false, size: false, breaks: false }, open: { places: 0, siblings: 0 },
  git: { head: '', clean: true, ahead: 0 }, pins: [], lastPin: null, proof: { done: false }, checks: {}, suite: { done: false },
  notes: { known: true, all: [], open: [] }, decisions: [], ticket: {},
};

test('[D7] a fresh state folder is a first task: next prints one EXPLAIN line per due step, from the fixed table', () => {
  const env = fresh();
  assert.equal(firstTaskFile(env), path.join(env.SANAD_STATE_DIR, 'first-task.json'));
  assert.equal(isFirstTask(env), true);
  const steps = [step('start'), step('places')];
  const out = render(steps, C, { ...F, firstTask: isFirstTask(env) });
  const explains = out.filter((l) => /^ {2}EXPLAIN: /.test(l));
  assert.equal(explains.length, 2, out.join('\n'));
  // Each EXPLAIN line follows its own STEP line, with that step's table text.
  for (const s of steps) {
    const at = out.indexOf(`STEP ${s.id} — loop.md ${s.loop}`);
    assert.equal(out[at + 1], `  EXPLAIN: ${EXPLAIN[s.id]} (first task: say it in one plain sentence, in the developer's language)`);
  }
  // The table covers every step of the loop, in plain words.
  for (const s of STEPS) assert.ok(typeof EXPLAIN[s.id] === 'string' && EXPLAIN[s.id].length > 20, s.id);
});

test('[D7] with the marker written, next prints no EXPLAIN line', () => {
  const env = fresh();
  const before = render([step('start'), step('places')], C, { ...F, firstTask: isFirstTask(env) });
  assert.equal(before.filter((l) => /^ {2}EXPLAIN: /.test(l)).length, 2, 'before the marker: one EXPLAIN line per step\n' + before.join('\n'));
  assert.equal(markFirstTaskDone(env), true);
  assert.equal(fs.existsSync(path.join(env.SANAD_STATE_DIR, 'first-task.json')), true);
  assert.equal(isFirstTask(env), false);
  assert.equal(markFirstTaskDone(env), false, 'written once');
  const out = render([step('start'), step('places')], C, { ...F, firstTask: isFirstTask(env) });
  assert.deepEqual(out.filter((l) => /EXPLAIN/.test(l)), [], out.join('\n'));
  assert.ok(out.includes(`STEP start — loop.md ${step('start').loop}`), out.join('\n'));
});

// `end` runs the printed commands through bash: a stand-in gate folder holds a sanad.mjs and a notes.mjs that pass or fail.
function endTask(gateCode) {
  const dir = `${root}/end-${++cases}`;
  const gate = `${dir}/gate`, notes = `${dir}/notes`, top = `${dir}/repo`;
  for (const d of [gate, notes, top]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(`${gate}/sanad.mjs`, 'console.log("PR text written");\n');
  fs.writeFileSync(`${gate}/notes.mjs`, `console.log("GATE: ${gateCode ? 'INCOMPLETE' : 'PASS'}"); console.log("TASK REPORT: time — 1 min wall"); process.exit(${gateCode});\n`);
  const f = { ...F, top, notesDir: notes, pins: [], browser: null };
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ ...C, gate, repo: top, notes }) };
  return { sanad, notes, top };
}
async function end(t, env) {
  const keep = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = env.SANAD_STATE_DIR;
  const lines = [];
  try { return { code: await runCommand('end', { repo: t.top, notes: t.notes, sanad: t.sanad }, (l) => lines.push(l)), out: lines.join('\n') }; }
  finally { process.env.SANAD_STATE_DIR = keep; }
}

test('[D7] the marker is written only by END DONE: a stopped end leaves the first task open, a done end closes it', async () => {
  const env = fresh();
  const stopped = await end(endTask(1), env);
  assert.equal(stopped.code, 1, stopped.out);
  assert.match(stopped.out, /^END STOPPED at step 2 \(gate and ready\): exit 1\./m, stopped.out);
  assert.equal(isFirstTask(env), true, 'a stopped end writes no marker\n' + stopped.out);
  const done = await end(endTask(0), env);
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /^END DONE: /m, done.out);
  assert.equal(isFirstTask(env), false, 'END DONE wrote the marker\n' + done.out);
  assert.equal(fs.existsSync(path.join(env.SANAD_STATE_DIR, 'first-task.json')), true);
});
