// 2026-12-12 (owner, PR 3 items 5 and 7):
//   D7: every task's `end` prints EXPLAIN THE TASK (three plain lines: what was asked or wrong, what changed, how it was
//       checked), and the ship brief opens with them;
//   D9 R1: the PR text check ran twice (its own step, and the gate's ready item "PR text"). The step is gone: `end` runs
//       the PR text and the gate with ready, and the ready step's lines hold no check-pr-body line.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STEPS, render } from '../scripts/steps.mjs';
import { runCommand } from '../scripts/run-steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-end-explain-'))).replace(/\\/g, '/');
process.env.SANAD_STATE_DIR = root + '/state';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const F = {
  lane: 'small', size: 'small', base: 'b', installs: [], switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false }, open: { places: 0, siblings: 0 },
  git: { head: 'h', clean: true, ahead: 0 }, pins: [], lastPin: null, proof: { done: false }, checks: {}, suite: { done: false },
  notes: { known: true, all: [], open: [] }, decisions: [], ticket: {}, browser: null,
};
const shown = (ls) => ls.map((l) => (l.plain ? `  ${l.text}` : `  $ ${l.text}`)).join('\n');

test('[D7][R1] end prints EXPLAIN THE TASK after END DONE and runs no PR text check step', async () => {
  const dir = `${root}/task`;
  const gate = `${dir}/gate`, notes = `${dir}/notes`, top = `${dir}/repo`;
  for (const d of [gate, notes, top]) fs.mkdirSync(d, { recursive: true });
  // Stand-ins for the commands `end` runs through bash. A check-pr-body.mjs is there too, so a step that ran it would pass
  // and show in the RUN STEP lines.
  fs.writeFileSync(`${gate}/sanad.mjs`, 'console.log("PR text written");\n');
  fs.writeFileSync(`${gate}/check-pr-body.mjs`, 'console.log("PR TEXT: ok");\n');
  fs.writeFileSync(`${gate}/notes.mjs`, 'console.log("GATE: PASS"); console.log("TASK REPORT: time — 1 min wall");\n');
  const f = { ...F, top, notesDir: notes };
  const c = { gate, repo: top, notes, base: 'b', engine: 'claude', size: 'small', sides: [] };
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => c };
  const lines = [];
  const code = await runCommand('end', { repo: top, notes, sanad }, (l) => lines.push(l));
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  const steps = lines.filter((l) => /^RUN STEP \d+ \([^)]*\): \$ /.test(l));
  assert.deepEqual(steps.map((l) => /^RUN STEP \d+ \(([^)]*)\)/.exec(l)[1]), ['PR text', 'gate and ready'], out);
  assert.doesNotMatch(out, /check-pr-body|PR text check/, out);
  const done = lines.findIndex((l) => /^END DONE: /.test(l));
  assert.ok(done >= 0, out);
  assert.match(lines[done], /the ship brief \(it opens with the three EXPLAIN THE TASK lines\)/);
  assert.equal(lines[done + 1], 'EXPLAIN THE TASK: three plain lines — what was asked or wrong, what changed, how it was checked', out);
});

test('[R1] the ready step\'s lines and the printed END line name no PR text check', () => {
  const c = { gate: '/g', repo: '/r', notes: root + '/n', base: 'b', engine: 'claude', size: 'small', sides: [] };
  fs.mkdirSync(c.notes + '/linked', { recursive: true });
  const ready = shown(STEPS.find((s) => s.id === 'ready').lines(c, F));
  assert.match(ready, /^ {2}\$ node \/g\/sanad\.mjs pr-body --repo \/r$/m, ready);
  assert.match(ready, /^ {2}\$ node \/g\/notes\.mjs verdict --gate --repo \/r --notes /m, ready);
  assert.doesNotMatch(ready, /check-pr-body/, ready);
  const out = render([STEPS.find((s) => s.id === 'ready')], c, F).join('\n');
  assert.match(out, /^END: one command writes the PR text and runs the gate with ready, in order: node \/g\/sanad\.mjs end --repo \/r --notes \S+; when ready's PR text item names lines to fill, fill them in \S+\/pr-body\.md with your words and run it again$/m, out);
  assert.doesNotMatch(out, /check-pr-body|checks it/, out);
});

test('[D7] the ship brief the gate prints opens with the three EXPLAIN THE TASK lines', async () => {
  const { shipSteps } = await import('../scripts/notes.mjs');
  const repo = `${root}/ship-repo`;
  fs.mkdirSync(repo, { recursive: true });
  const brief = shipSteps({ repo, base: 'origin/staging', notes: `${root}/ship-notes` }).find((l) => /The ship brief/.test(l));
  assert.ok(brief, 'shipSteps prints the ship brief step');
  const explain = brief.indexOf('EXPLAIN THE TASK');
  assert.ok(explain > 0, brief);
  assert.match(brief, /what was asked or wrong · what changed and why · how it was checked/, brief);
  assert.ok(explain < brief.indexOf('Risk'), 'the three lines come before Risk: ' + brief);
  assert.match(brief, /in the developer's language/, brief);
});
