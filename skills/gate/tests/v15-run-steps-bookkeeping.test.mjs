// 2026-12-15 (owner, 1.5.0 item 17): "Bookkeeping is done by the tool beside the work. A missing piece of bookkeeping never
// fails a round by itself; the tool names the one command that fixes it and goes on."
// run-steps.mjs keeps a fixed list of what counts (BOOKKEEPING). A failed step that matches it prints one
// `BOOKKEEPING: <what is missing> — fix: <the one command>` line and the round goes on; every other failure stops the
// round as before. The round runs for real (its steps through bash), with a plan and a pre-review stand-in handed in, in
// temp folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.resolve(here, '..', 'scripts').replace(/\\/g, '/');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-bookkeeping-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const keepState = process.env.SANAD_STATE_DIR;
process.env.SANAD_STATE_DIR = `${root}/state`;
fs.mkdirSync(process.env.SANAD_STATE_DIR);
test.after(() => { if (keepState === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keepState; });
const m = await import('../scripts/run-steps.mjs');

// A stand-in for pre-review.mjs: prints the lines of a JSON file and exits with its code. Named pre-review.mjs, as the
// round's step names the real one.
const fake = `${root}/fake`;
fs.mkdirSync(fake);
fs.writeFileSync(`${fake}/pre-review.mjs`, "import fs from 'node:fs';\nconst i = process.argv.indexOf('--say');\nconst s = JSON.parse(fs.readFileSync(process.argv[i + 1], 'utf8'));\nfor (const l of s.lines) console.log(l);\nprocess.exitCode = s.code;\n");
fs.writeFileSync(`${fake}/tests.mjs`, fs.readFileSync(`${fake}/pre-review.mjs`, 'utf8'));
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The pre-review output of a run whose one failed check is `siblings` (pre-review.mjs resultLines and its summary).
const SIBLINGS_ONLY = [
  '  ✓ ticket lines (0.2 s)',
  '  ✓ test asserts (0.4 s)',
  '  ✗ siblings (0.1 s)',
  '      siblings.md: no such file',
  'PRE-REVIEW (before the proof): 2 of 3 checks passed · /repo',
];

let n = 0;
function task({ siblings = false, report = 'S1 none: no other place\n' } = {}) {
  const dir = `${root}/task${++n}`;
  const repo = `${dir}/repo`, notes = `${dir}/notes`;
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  if (siblings) fs.writeFileSync(`${notes}/siblings.md`, 'S1 → none: no other place\n');
  if (report !== null) fs.writeFileSync(`${notes}/siblings-report.md`, report);
  const f = { top: repo, base: 'origin/no-such-base', pins: [], notesDir: notes };
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ gate: GATE, repo, notes }), followFixFiles: () => [] };
  const say = (name, lines, code) => { const file = `${dir}/${name}.json`; fs.writeFileSync(file, JSON.stringify({ lines, code })); return file; };
  return { dir, repo, notes, sanad, say };
}
async function round(t, lines) {
  const out = [];
  const code = await m.runCommand('round', { repo: t.repo, notes: t.notes, sanad: t.sanad, roundPlan: () => ({ lines, pause: '', waits: [] }) }, (l) => out.push(l));
  return { code, out: out.join('\n') };
}
const preReviewStep = (t, lines, code, { before = true, chain = '' } = {}) => ({
  step: before ? 'checks before the proof' : 'full checks',
  text: `node ${q(`${fake}/pre-review.mjs`)}${before ? ' --before-proof' : ''} --repo ${q(t.repo)} --notes ${q(t.notes)} --say ${q(t.say(`pre-${n}-${Math.random().toString(16).slice(2)}`, lines, code))}`,
  ...(chain ? { chain } : {}),
});
const echoStep = (word, chain = '') => ({ step: 'tests', text: `echo ${word}`, ...(chain ? { chain } : {}) });
const fixFor = (t) => `node ${GATE}/siblings.mjs --record ${t.notes}/siblings-report.md --notes ${t.notes}`;

test('[1.5.0 17] a pre-review step whose only failure is the missing second-look record names the one command and the round goes on', async () => {
  const t = task();
  const r = await round(t, [preReviewStep(t, SIBLINGS_ONLY, 1), echoStep('NEXT-STEP-RAN')]);
  assert.equal(r.code, 0, r.out);
  const line = r.out.split('\n').find((l) => l.startsWith('BOOKKEEPING: '));
  assert.ok(line, r.out);
  assert.equal(line, `BOOKKEEPING: the second look's record ${t.notes}/siblings.md is missing, though its answer ${t.notes}/siblings-report.md is there — fix: ${fixFor(t)}`);
  assert.equal(r.out.split('\n').filter((l) => l.startsWith('BOOKKEEPING: ')).length, 1, 'one line');
  assert.match(r.out, /^ {2}\| NEXT-STEP-RAN$/m, 'the next step ran');
  assert.doesNotMatch(r.out, /ROUND STOPPED/);
  assert.match(r.out, /^ROUND DONE: 2 step\(s\) ran/m);
  assert.equal(fs.existsSync(`${t.notes}/siblings.md`), false, 'the round names the fix; it writes no record itself');
});

test('[1.5.0 17] in a chain (the full checks) the same: the line follows the step, the chain goes on', async () => {
  const t = task();
  const lines = SIBLINGS_ONLY.map((l) => l.replace('PRE-REVIEW (before the proof)', 'PRE-REVIEW'));
  const r = await round(t, [preReviewStep(t, lines, 1, { before: false, chain: 'full checks' }), echoStep('AFTER-IN-CHAIN', 'full checks')]);
  assert.equal(r.code, 0, r.out);
  const rows = r.out.split('\n');
  const at = rows.findIndex((l) => l.startsWith('BOOKKEEPING: '));
  assert.ok(at > 0, r.out);
  assert.match(rows[at - 1], /^RUN STEP 1 \(full checks\): exit 1 in \d+ s$/, 'the line follows its step');
  assert.match(r.out, /^ {2}\| AFTER-IN-CHAIN$/m);
  assert.doesNotMatch(r.out, /ROUND STOPPED/);
});

test('[1.5.0 17] anything else still stops the round as before: no BOOKKEEPING line', async () => {
  const cases = [
    { name: 'the record is there (the siblings check failed on its content)', t: task({ siblings: true }), step: (t) => preReviewStep(t, SIBLINGS_ONLY, 1) },
    { name: 'no second-look answer either (the look itself is owed)', t: task({ report: null }), step: (t) => preReviewStep(t, SIBLINGS_ONLY, 1) },
    { name: 'an empty answer', t: task({ report: '' }), step: (t) => preReviewStep(t, SIBLINGS_ONLY, 1) },
    { name: 'a second check failed too', t: task(), step: (t) => preReviewStep(t, ['  ✗ test asserts (0.4 s)', '      T1 has no assert', '  ✗ siblings (0.1 s)', 'PRE-REVIEW (before the proof): 1 of 3 checks passed · /repo'], 1) },
    { name: 'another check failed alone', t: task(), step: (t) => preReviewStep(t, ['  ✗ places — NOT RUN', 'PRE-REVIEW (before the proof): 2 of 3 checks passed · /repo'], 1) },
    { name: 'a usage error (exit 2)', t: task(), step: (t) => preReviewStep(t, SIBLINGS_ONLY, 2) },
    { name: 'no summary line', t: task(), step: (t) => preReviewStep(t, SIBLINGS_ONLY.slice(0, 4), 1) },
    { name: 'a failing test that prints the same lines', t: task(), step: (t) => ({ step: 'tests', text: `node ${q(`${fake}/tests.mjs`)} --say ${q(t.say('tests', SIBLINGS_ONLY, 1))}` }) },
    { name: 'an indented line from inside a check', t: task(), step: (t) => preReviewStep(t, ['  ✗ test asserts (0.4 s)', '  ✗ siblings (0.1 s)'.replace(/^ {2}/, '      '), 'PRE-REVIEW (before the proof): 2 of 3 checks passed · /repo'], 1) },
  ];
  for (const c of cases) {
    const r = await round(c.t, [c.step(c.t), echoStep('MUST-NOT-RUN')]);
    assert.equal(r.code, 1, `${c.name}: ${r.out}`);
    assert.doesNotMatch(r.out, /^BOOKKEEPING: /m, c.name);
    assert.match(r.out, /^ROUND STOPPED at step 1 \([^)]*\): exit [12]\./m, c.name);
    assert.doesNotMatch(r.out, /MUST-NOT-RUN/, c.name);
  }
});

test('[1.5.0 17] the list is fixed and plain: one entry, and bookkeepingOf answers only a failed step', () => {
  assert.ok(Array.isArray(m.BOOKKEEPING), 'run-steps.mjs exports its fixed BOOKKEEPING list');
  assert.equal(typeof m.bookkeepingOf, 'function', 'and bookkeepingOf');
  assert.deepEqual(m.BOOKKEEPING.map((b) => b.id), ['siblings record']);
  const t = task();
  const text = preReviewStep(t, SIBLINGS_ONLY, 1).text;
  assert.equal(m.bookkeepingOf({ step: 'checks before the proof', text, code: 0, lines: SIBLINGS_ONLY, notes: t.notes, gate: GATE }), '');
  assert.match(m.bookkeepingOf({ step: 'checks before the proof', text, code: 1, lines: SIBLINGS_ONLY, notes: t.notes, gate: GATE }), /^BOOKKEEPING: .* — fix: node .*siblings\.mjs --record /);
  assert.deepEqual(m.failedChecks(['  ✗ siblings (0.1 s)', '  ✗ places — NOT RUN', '  ✗ build (same code: passed at 10:01)', '      ✗ inner', '  ✓ size (0.1 s)']), ['siblings', 'places', 'build']);
});
