// 2026-12-12 (PR 2 FAST PATH, integration I4-I12): the joins between the six helpers' changes. Each test fails on the
// code before PR 2 (commit 988add8) and passes now.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as sanad from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { STEPS, render } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const GATE = scripts.replace(/\\/g, '/');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-join-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });
delete process.env.CLAUDE_CODE_SESSION_ID;
const slash = (p) => String(p).replace(/\\/g, '/');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';

// A repository on a task branch with one fix commit and a notes folder made by `sanad.mjs start`.
async function task({ ci = true } = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  process.env.SANAD_STATE_DIR = state;
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  // 2026-12-13 (owner, CI answer): the owner's saved answer says whether CI runs the suite (no CI file is read).
  gitIn(repo, 'config', '--local', 'sanad.suiteInCi', ci ? 'yes' : 'no');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const lines = [];
  const status = await sanad.main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => lines.push(l), {});
  assert.equal(status, 0, lines.join('\n'));
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. the list shows the due date\n');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  return { dir, repo, notes, state, tree: gitIn(repo, 'rev-parse', 'HEAD^{tree}') };
}
// A session log with one passing receipt of the focused test command on this tree.
function focusedLog(fx) {
  const file = path.join(fx.dir, 'session.jsonl');
  const rec = { runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['--test', 'a.test.mjs'], source: { treeBefore: fx.tree, treeAfter: fx.tree } };
  fs.writeFileSync(file, [
    { type: 'assistant', timestamp: '2026-11-28T10:00:00Z', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: `node ${GATE}/evidence.mjs --spec s.json` } }] } },
    { type: 'user', timestamp: '2026-11-28T10:01:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'CHECK_COMPLETED ' + JSON.stringify(rec) }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const at = slash(fx.repo);
  return { transcript: file, scan: { passingReceipts: [{ toplevel: at, treeBefore: fx.tree, treeAfter: fx.tree, cwd: at }] } };
}

test('[I4] the gate and sanad.mjs leftToCi agree on every size: a text size always, a code size with CI, an unknown size never', async () => {
  assert.equal(typeof sanad.leftToCi, 'function', 'sanad.mjs exports the one rule');
  for (const ci of [true, false]) {
    for (const size of ['tiny', 'text', 'small', 'medium', 'big', 'huge']) {
      const fx = await task({ ci });
      const cover = sanad.suiteInCi(fx.repo);
      assert.equal(cover.all, ci, cover.line);
      const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: size }, focusedLog(fx));
      const left = sanad.leftToCi(size, cover);
      assert.equal(r.tests.ok, left, `${ci ? 'with' : 'without'} CI, ${size}: ${r.tests.why || r.tests.command}`);
      if (left) assert.match(r.tests.command, new RegExp(`the full suite is left to CI: a ${size} change\\)$`));
    }
  }
});

// A repository with code the places search finds, a notes folder with ticket lines and its places list.
function siblingsFolder() {
  const dir = path.join(root, 'sib-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(notes);
  gitIn(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, 'src', 'focus.ts'), 'export function focusFirstError(errors) { return errors; }\n');
  fs.writeFileSync(path.join(repo, 'src', 'Chip.tsx'), "import { focusFirstError } from './focus';\nexport function onSaveFailed(errors) {\n  focusFirstError(errors);\n}\n");
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. Focus does not move to the field with the error after a failed save.\n');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'focusFirstError', '--out', path.join(notes, 'places.md')], { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  return { repo, notes };
}
const siblings = (args) => spawnSync(process.execPath, [path.join(scripts, 'siblings.mjs'), ...args], { encoding: 'utf8', windowsHide: true });

test('[I5][I12] sanad.lateCheckLines false is read by nothing: the second look starts with no check.md, and a later check line is a NOTE; the tests\' neutral git config no longer sets the retired switches', () => {
  const { repo, notes } = siblingsFolder();
  gitIn(repo, 'config', 'sanad.lateCheckLines', 'false');
  const brief = siblings(['--brief', '--notes', notes, '--repo', repo]);
  assert.equal(brief.status, 0, brief.stdout + brief.stderr);
  assert.match(fs.readFileSync(path.join(notes, 'siblings-brief.md'), 'utf8'), /^- none yet: the check lines are written after this look$/m);
  fs.writeFileSync(path.join(notes, 'siblings-report.md'), 'SIBLINGS: none\nSAME JOB: none\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] after a failed save the first field with an error has the focus\n');
  const rec = siblings(['--record', path.join(notes, 'siblings-report.md'), '--notes', notes]);
  assert.equal(rec.status, 0, rec.stdout + rec.stderr);
  const check = siblings(['--check', path.join(notes, 'siblings.md'), '--places', path.join(notes, 'places.md'), '--lines', path.join(notes, 'lines.md'), '--repo', repo]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /^NOTE: C1 added after the second look$/m);
  // Review I12: the tests' neutral git config no longer sets the retired switches (sanad.lateCheckLines, sanad.stopRound).
  const url = pathToFileURL(path.join(here, 'neutral-git-config.mjs')).href;
  const neutral = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)}); process.stdout.write((await import('node:fs')).readFileSync(process.env.GIT_CONFIG_GLOBAL, 'utf8'));`],
    { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig }, windowsHide: true });
  assert.equal(neutral.status, 0, neutral.stderr);
  assert.match(neutral.stdout, /^\[sanad\]$/m);
  assert.doesNotMatch(neutral.stdout, /stopRound|lateCheckLines/i);
});

test('[I6] ready holds "notes" on a place added after the go until the builder\'s default is recorded, and never says "ask"', async () => {
  const fx = await task();
  const code = path.join(fx.dir, 'code');
  fs.mkdirSync(path.join(code, 'src'), { recursive: true });
  for (const f of ['a.ts', 'b.ts', 'd.ts']) fs.writeFileSync(path.join(code, 'src', f), Array.from({ length: 30 }, (_, i) => `const v${i} = roleLabel(${i});`).join('\n') + '\n');
  const places = (lines) => fs.writeFileSync(path.join(fx.notes, 'places.md'), ['# Places that use what this change touches', '', `Repo: ${slash(code)}`, 'Names: roleLabel', 'Searched: 2026-12-08T00:00:00.000Z', '', ...lines, ''].join('\n'));
  const plan = ['P1 · roleLabel · src/a.ts · (file) · lines 12 → C1', 'P2 · roleLabel · src/b.ts · (file) · lines 5 → C2', 'P4 · roleLabel · src/d.ts · (file) · lines 3 → none: it reads the role id only'];
  places(plan);
  fs.writeFileSync(path.join(fx.notes, 'check.md'), 'C1. the role shows in Arabic\nC2. the export shows the Arabic role\n');
  const saved = spawnSync(process.execPath, [path.join(scripts, 'plan-places.mjs'), '--save', '--notes', fx.notes], { encoding: 'utf8' });
  assert.equal(saved.status, 0, saved.stderr);
  // After the go: a new check line C3 closes P4.
  fs.writeFileSync(path.join(fx.notes, 'check.md'), 'C1. the role shows in Arabic\nC2. the export shows the Arabic role\nC3. the badge shows the Arabic role\n');
  places([plan[0], plan[1], 'P4 · roleLabel · src/d.ts · (file) · lines 3 → C3']);
  const ready = async () => {
    process.env.SANAD_STATE_DIR = fx.state;
    const lines = [];
    await sanad.main(['ready', '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l), { sessionNotes: () => ({ known: true, all: [], reviews: [], transcript: '', passing: [] }) });
    return (/^READY (?:done {4}|NOT DONE) — notes: .*$/m.exec(lines.join('\n')) || [''])[0];
  };
  const held = await ready();
  assert.match(held, /^READY NOT DONE — notes: 1 place\(s\) added after the go have no recorded decision: P4 roleLabel was not in the plan you said go to/);
  assert.doesNotMatch(held, /ASK THE OWNER|not asked/);
  // The builder's own default, recorded as plan-places prints it, answers it.
  fs.writeFileSync(path.join(fx.notes, 'decisions.json'), JSON.stringify({ version: 1, decisions: [{ id: 'D1', kind: 'mine', question: '', words: "P4 roleLabel added after the go: fixed, it has the ticket's own fault", why: 'the badge shows the same role', source: 'builder' }] }));
  assert.match(await ready(), /^READY done {5}— notes: every note answered$/);
});

test('[I7] the plan\'s save line says an added place gets its safe default and is recorded, not that it is asked', () => {
  const size = STEPS.find((s) => s.id === 'size');
  const out = render([size], { gate: GATE, repo: '/r', notes: '/n', base: 'origin/staging' }, { plan: { closed: true, block: ['PLACES IN THE PLAN (copy these lines into the plan, as they are):'], asks: [] }, has: { size: false } }).join('\n');
  assert.match(out, /a place added after the go gets its safe default and is recorded, never added silently/);
  assert.doesNotMatch(out, /a place added after the go is asked/);
});

test('[I8] the end list prints the backlog command for a reviewer\'s OUTSIDE PR line; the ready step prints the learnings command', () => {
  const c = { gate: GATE, repo: '/r', notes: '/n', sides: [] };
  const verdict = STEPS.find((s) => s.id === 'verdict').lines(c, null).map((l) => l.text);
  assert.ok(verdict.includes(`node ${GATE}/backlog.mjs add --repo /r --item "<line>"`), verdict.join('\n'));
  const ready = STEPS.find((s) => s.id === 'ready').lines(c, null).map((l) => l.text);
  assert.ok(ready.includes(`node ${GATE}/learnings.mjs add --repo /r --file <path> --text "<lesson>"`), ready.join('\n'));
  // The learnings line is last, after the gate: `sanad.mjs end` runs only the PR text, its check and the gate.
  assert.match(ready[ready.length - 2], /learnings\.mjs add /);
});

test('[I9][F10] sanad.mjs end prints the TASK REPORT after END DONE, with the tokens of the session log; once, as end adds none when the gate step printed it', async () => {
  const fx = await task();
  // Each step `end` runs is `node <tool> …` through bash: a `node` first on PATH that passes stands in for them.
  const shim = path.join(fx.dir, 'shim');
  fs.mkdirSync(shim);
  fs.writeFileSync(path.join(shim, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const projects = path.join(fx.dir, 'projects');
  // The repository's real path, as `end` reads it from git: a temp folder is a link on macOS (/var → /private/var) and a
  // short name on Windows (RUNNER~1), and the project folder is named after the real path.
  const folder = path.join(projects, fs.realpathSync.native(fx.repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 's1.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), requestId: 'q1', message: { id: 'm1', usage: { input_tokens: 1200, output_tokens: 34, cache_creation_input_tokens: 5, cache_read_input_tokens: 7 } } }) + '\n');
  const keep = { PATH: process.env.PATH, SANAD_PROJECTS_DIR: process.env.SANAD_PROJECTS_DIR };
  process.env.PATH = shim + path.delimiter + process.env.PATH;
  process.env.SANAD_PROJECTS_DIR = projects;
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  try { await sanad.main(['end', '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l), {}); }
  finally { process.env.PATH = keep.PATH; if (keep.SANAD_PROJECTS_DIR === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = keep.SANAD_PROJECTS_DIR; }
  const out = lines.join('\n');
  assert.match(out, /^END DONE/m, out);
  assert.ok(out.indexOf('TASK REPORT:') > out.indexOf('END DONE'), out);
  // Review F10: every session log of the repository is read; the line names how many were read and counted.
  assert.match(out, /^TASK REPORT: usage — input 1,200 · output 34 · cache write 5 · cache read 7 tokens \(1 reply · 1 of 1 session log read had replies inside the task's time\)$/m);

  // Review F10: once. When the gate step printed the report, end adds none.
  const gx = await task();
  // The stand-in `node` prints the report for the gate step (notes.mjs verdict --gate), as the real gate does.
  const gateShim = path.join(gx.dir, 'shim');
  fs.mkdirSync(gateShim);
  fs.writeFileSync(path.join(gateShim, 'node'), '#!/bin/sh\ncase "$*" in *"verdict --gate"*) echo "TASK REPORT: time — 1 min wall"; echo "TASK REPORT: usage — input 1";; esac\nexit 0\n', { mode: 0o755 });
  const gateKeep = { PATH: process.env.PATH, SANAD_PROJECTS_DIR: process.env.SANAD_PROJECTS_DIR };
  process.env.PATH = gateShim + path.delimiter + process.env.PATH;
  process.env.SANAD_PROJECTS_DIR = path.join(gx.dir, 'projects');
  process.env.SANAD_STATE_DIR = gx.state;
  const gateLines = [];
  try { await sanad.main(['end', '--repo', gx.repo, '--notes', gx.notes], (l) => gateLines.push(l), {}); }
  finally { process.env.PATH = gateKeep.PATH; if (gateKeep.SANAD_PROJECTS_DIR === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = gateKeep.SANAD_PROJECTS_DIR; }
  const gateOut = gateLines.join('\n');
  assert.match(gateOut, /^END DONE/m, gateOut);
  assert.equal(gateLines.filter((l) => /TASK REPORT: time/.test(l)).length, 1, gateOut);
  assert.equal(gateLines.filter((l) => /TASK REPORT: usage/.test(l)).length, 1, gateOut);
});

test('[I10] on a fix after a review the fast check runs only the test files that read the changed file; the gate\'s run stays whole', () => {
  if (process.platform === 'win32') return;
  const dir = path.join(root, 'fast-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(notes);
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'lib.mjs'), 'export const x = () => 1;\n');
  fs.writeFileSync(path.join(repo, 'other.mjs'), 'export const y = () => 2;\n');
  fs.writeFileSync(path.join(repo, 'a.test.mjs'), "import test from 'node:test';\nimport { x } from './lib.mjs';\ntest('reads x', () => { x(); });\n");
  fs.writeFileSync(path.join(repo, 'b.test.mjs'), "import test from 'node:test';\nimport { y } from './other.mjs';\ntest('reads y', () => { y(); });\n");
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'reviewed');
  const pin = gitIn(repo, 'rev-parse', 'HEAD');
  // 2026-12-16 (hand-over F32, item 39): the tests come from the load record of the reviewed tree, kept by a passing run.
  const own = { ...process.env };
  delete own.NODE_TEST_CONTEXT;   // the record's own run is a test run of its own, not a child of this one
  const rec = spawnSync(process.execPath, [path.join(scripts, 'rerun-scope.mjs'), '--record', '--repo', repo, '--', process.execPath, '--test', 'a.test.mjs', 'b.test.mjs'], { cwd: repo, encoding: 'utf8', env: own });
  assert.match(rec.stdout, /^LOAD RECORD: saved/m, rec.stdout + rec.stderr);
  fs.writeFileSync(path.join(repo, 'lib.mjs'), 'export const x = () => 3;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  const command = 'node --test a.test.mjs b.test.mjs';
  const facts = (pinAtHead) => ({ notesDir: notes, top: repo, base: 'base', config: {}, task: { sides: [{ name: 'page', test: command, cwd: '' }] },
    suite: { focusSides: [{ test: command, cwd: repo }] }, lastPin: { commit: pin }, pinAtHead });
  const argsOf = (line) => { const m = /--spec '?([^']+?)'?$/.exec(line); return JSON.parse(fs.readFileSync(m[1], 'utf8')).args; };
  const f = sanad.fillSpecs(facts(false));
  assert.ok(Array.isArray(f.suite.fastRuns) && f.suite.fastRuns.length >= 1, JSON.stringify(f.suite));
  const fast = f.suite.fastRuns.flatMap(argsOf);
  assert.ok(fast.includes('a.test.mjs'), fast.join(' '));
  assert.ok(!fast.includes('b.test.mjs'), fast.join(' '));
  // The focused run the gate counts is the side's whole command, as before.
  assert.deepEqual(argsOf(f.suite.focusedRun).filter((w) => /\.test\.mjs$/.test(w)), ['a.test.mjs', 'b.test.mjs']);
  // Before any fix after the review (the pin is HEAD), there is no fast run.
  assert.deepEqual(sanad.fillSpecs(facts(true)).suite.fastRuns, []);
});
