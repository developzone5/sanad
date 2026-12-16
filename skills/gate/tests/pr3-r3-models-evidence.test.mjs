// Codex re-check of PR 111, round 3 (2026-12-13): F1 (a filtered whole pre-review call stood for the record another run
// wrote: "ready" and the gate), F2 (engines.md: a Codex host spawned named roles on their file's pinned model), F3 (the
// second look and the note check printed Claude launches in a Codex task), F4 (a Codex model refused yesterday stayed
// refused after today's fresh list named it again), F9 (a ticket that starts "# Bug report" was explained as "Bug report").
// No real model, no network and no real codex or claude: a fake codex (SANAD_CODEX_BIN), a list file
// (SANAD_CODEX_MODELS_FILE), temp state, notes, repo and Codex home folders. Nothing is written in a real session folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import * as trusted from '../scripts/trusted.mjs';
import * as models from '../scripts/models.mjs';
import * as siblings from '../scripts/siblings.mjs';
import * as noteCheck from '../scripts/note-check.mjs';
import * as runSteps from '../scripts/run-steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-r3-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state-of-this-file');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.SANAD_PROJECTS_DIR;
let n = 0;
const temp = (name) => { const d = path.join(root, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ---- F1: the fixture of the F21 test (a task, its record saved now) ----
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function fixture() {
  const dir = temp('case-');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo: fs.realpathSync.native(repo), notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}
const note = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);
async function cmd(fx, name, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await main([name, '--repo', fx.repo, ...args], (l) => lines.push(l), { sessionNotes: () => fx.notesList, trust: fx.trust });
  return { status, out: lines.join('\n') };
}
async function task(fx) {
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--engine', 'claude', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs');
  note(fx.notes, 'lines.md', 'T1. the list shows the due date\n');
  note(fx.notes, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  note(fx.notes, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx.notes, 'check.md', '[T1] the due date is shown\n');
  note(fx.notes, 'size.txt', 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T07:00:00.000Z' }));
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
  fx.record = rememberFullRun(fx.repo, { tree: fx.tree, head: fx.head, base: 'base', inputs: notesInputs(BEFORE_PROOF_FILES.map((x) => path.join(fx.notes, x))), notes: fx.notes });
  fx.savedAt = Date.now();
}
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const fwd = (p) => p.replace(/\\/g, '/');
const iso = (ms) => new Date(ms).toISOString();
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
const evidenceRun = (fx) => ({ id: 'e1', at: '2026-11-28T10:00:00Z', command: `node ${GATE}/evidence.mjs --spec s.json`,
  output: 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }) });
const passingFor = (fx) => [{ toplevel: fwd(fx.repo), treeBefore: fx.tree, treeAfter: fx.tree, cwd: fwd(fx.repo) }];
const startRun = (fx) => ({ id: 's0', at: '2026-11-28T08:00:00Z', command: `node ${GATE}/sanad.mjs start --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)}`, output: `START: task notes ${fwd(fx.notes)} for ${fx.repo}` });
const store = (fx) => ({ identity: () => 'dir:x', load: () => [{ repo: 'dir:x', commits: [fx.head], head: fx.head, tree: fx.tree, base: 'b' }] });
const fresh = { id: 'r1', seat: 'fresh eyes', launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:10:00Z' };
class Prompts extends Map { constructor(text) { super(); this.text = text; } get(id) { return super.has(id) ? super.get(id) : this.text; } }
function trust(fx, runs) {
  fx.notesList = { known: true, all: [], reviews: [fresh], passing: passingFor(fx), transcript: '' };
  fx.trust = { size: 'small', reviewStore: store(fx), runs: [startRun(fx), evidenceRun(fx), ...runs], prompts: new Prompts(`Read the brief at ${fwd(fx.notes)}/brief-fresh.md`) };
  const file = path.join(fx.notes, 'codex-review.md');
  fs.writeFileSync(file, 'RECOMMEND: PASS\n');
  fs.utimesSync(file, new Date('2026-11-28T09:15:00Z'), new Date('2026-11-28T09:15:00Z'));
}
const item = (out, id) => (new RegExp(`^READY (done    |NOT DONE) — ${id}: (.*)$`, 'm').exec(out) || [])[0] || '';
const gateOf = (fx) => gateRecords({ repo: fx.repo, notes: fx.notes, runs: fx.trust.runs, launches: new Map(), reviewStore: store(fx) }, { transcript: '', scan: { passingReceipts: passingFor(fx) } });
// A whole pre-review call that ran while the record was written (launched before it, ended after it), its output cut.
// The window is fixed around the record's own time, so a slow machine running "ready" many times stays inside it.
const filtered = (fx, notesWord, output = '  ✓ lint\n  ✓ places\n') => ({ id: 'p7', launchAt: iso(fx.savedAt - 60e3), at: iso(fx.savedAt + 600e3), output,
  command: `node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${notesWord} 2>&1 | tail -n 3` });

test('[r3 111 F1] two overlapping pre-review runs with other ticket lists: the filtered call of one never stands for the record of the other', async () => {
  const fx = fixture();
  await task(fx);
  // The other run: the same code, another notes folder with another ticket list.
  const other = path.join(fx.dir, 'notes-other');
  fs.cpSync(fx.notes, other, { recursive: true });
  note(other, 'lines.md', 'T1. the export holds the due date\n');
  const otherRecord = { ...fx.record, inputs: notesInputs(BEFORE_PROOF_FILES.map((x) => path.join(other, x))) };
  assert.notEqual(otherRecord.inputs, fx.record.inputs);
  const cases = [
    // Its output shows the other run's record line (another id): a conflicting id.
    ['a call that printed another record\'s line', filtered(fx, fwd(other), `PRE-REVIEW: 9 of 9 checks passed\n${trusted.recordLine('pre-review', fx.tree, otherRecord)}\n`)],
    ['the same call naming this notes folder, with another record\'s line', filtered(fx, fwd(fx.notes), `${trusted.recordLine('pre-review', fx.tree, otherRecord)}\n`)],
    // No record line (the output was filtered): its own --notes folder holds other list files.
    ['a filtered call of another notes folder', filtered(fx, fwd(other))],
    // No record line and a --notes that cannot be read here.
    ['a filtered call whose --notes is a variable', filtered(fx, '"$NOTES"')],
  ];
  for (const [what, run] of cases) {
    trust(fx, [run]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/, what);
    assert.equal((await gateOf(fx)).lines.ok, false, `the gate: ${what}`);
  }
  // The filtered call of this task's own notes folder (no record line) still counts, as before, and so does one that
  // shows this record's own line.
  for (const [what, run] of [['a filtered call of this notes folder', filtered(fx, fwd(fx.notes))], ['a call that shows this record\'s line', filtered(fx, fwd(fx.notes), `${trusted.recordLine('pre-review', fx.tree, fx.record)}\n`)]]) {
    trust(fx, [run]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/, what);
    assert.equal((await gateOf(fx)).lines.ok, true, `the gate: ${what}`);
  }
});

// ---- F2: engines.md ----
test('[r3 111 F2] engines.md: on a Codex host every role is a fresh agent on the model models.mjs picks, at xhigh, never a named role on its file\'s model', () => {
  const engines = fs.readFileSync(path.resolve(here, '..', '..', 'sanad', 'reference', 'engines.md'), 'utf8');
  const codexHost = engines.split('\n').find((l) => l.startsWith('- **Codex host + Codex choice:**')) || '';
  assert.match(codexHost, /never spawn a Sanad role by its agent type/);
  assert.match(codexHost, /models\.mjs role <boss\|expert\|practical\|worker> --engine codex/);
  assert.match(codexHost, /Then spawn a fresh agent: read the role file and pass its instructions, that `model` \(no model when it is empty\), `reasoning_effort: "xhigh"` and fresh context/);
  // A host whose spawn tool takes no model: a codex exec launch with that model at xhigh, never the file's model.
  assert.match(codexHost, /`codex exec -c model_reasoning_effort="xhigh"` launch[^.]*with `-m <that model>`/);
  assert.match(codexHost, /never let the role run on its file's model instead/);
  assert.doesNotMatch(codexHost, /roles where supported/);
  assert.doesNotMatch(codexHost, /say in one line that the role runs on its file's model/);
});

// ---- F3 and F4: the Codex model seams ----
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const SEAMS = ['SANAD_ACCOUNT_MODELS', 'SANAD_ACCOUNT_CODEX_MODELS', 'SANAD_CLAUDE_BIN', 'SANAD_PROBE_TIMEOUT_MS', 'SANAD_CODEX_BIN', 'SANAD_CODEX_MODELS_FILE'];
const freshEnv = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('state-'), [PATH_KEY]: temp('bin-'), SANAD_CODEX_HOME: path.join(temp('codex-'), 'none'), ...extra };
  for (const k of SEAMS) if (!(k in extra)) delete env[k];
  return env;
};
const ALL = ['low', 'medium', 'high', 'xhigh'].map((effort) => ({ effort, description: effort }));
const entry = (slug) => ({ slug, visibility: 'list', supported_reasoning_levels: ALL });
const TODAY = { models: [entry('gpt-6.3-astra'), entry('gpt-6.2-sol'), entry('gpt-6.2-astra'), entry('gpt-6.1-sol')] };
const PINNED = { 'sanad-boss': 'gpt-6.2-astra', 'sanad-expert': 'gpt-6.2-astra', 'sanad-worker': 'gpt-6.2-sol' };
function codexHome() {
  const home = temp('codex-home-');
  fs.mkdirSync(path.join(home, 'agents'));
  for (const [role, model] of Object.entries(PINNED)) fs.writeFileSync(path.join(home, 'agents', `${role}.toml`), `name = "${role}"\nmodel = "${model}"\nmodel_reasoning_effort = "xhigh"\n`);
  return home;
}
function listFile(list) {
  const file = path.join(temp('list-'), 'models.json');
  fs.writeFileSync(file, JSON.stringify(list));
  return file;
}
// A fake codex: a node script behind a .cmd shim (Windows) or a sh script. Every call is logged.
function fakeCodex(body) {
  const dir = temp('fake-codex-');
  const log = path.join(dir, 'calls.txt');
  const js = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(js, `import fs from 'node:fs';\nconst a = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');\n${body}\n`);
  const bin = process.platform === 'win32' ? path.join(dir, 'codex.cmd') : path.join(dir, 'codex');
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0) };
}
const codexModelLines = (text) => text.split('\n').filter((l) => /^CODEX MODEL:/.test(l));

test('[r3 111 F3] a Codex task\'s second look and note check launch the newest Astra expert at xhigh, with one CODEX MODEL line', () => {
  const env = freshEnv({ SANAD_CODEX_MODELS_FILE: listFile(TODAY), SANAD_CODEX_HOME: codexHome() });
  const want = 'CODEX MODEL: sanad-expert -> gpt-6.3-astra (newest astra in the account list, xhigh)';
  // The engine as the task saved it: task.json's engine, or engine.txt alone.
  const byTask = temp('notes-task-');
  fs.writeFileSync(path.join(byTask, 'task.json'), JSON.stringify({ version: 1, engine: 'codex' }));
  const byFile = temp('notes-engine-');
  fs.writeFileSync(path.join(byFile, 'engine.txt'), 'codex\n');
  for (const notes of [byTask, byFile]) {
    const look = siblings.launchLine(path.join(notes, 'siblings-brief.md'), { env });
    assert.match(look, /^LAUNCH: Codex fresh agent, role sanad-expert, model gpt-6\.3-astra, reasoning_effort xhigh, no earlier turns · prompt: Seat: Sibling check, before code\. Your Codex role is sanad-expert: read ~\/\.codex\/agents\/sanad-expert\.toml first and follow it\. Read and follow only the brief at /, look);
    assert.doesNotMatch(look, /Agent sanad:|claude/i, look);
    assert.deepEqual(codexModelLines(look), [want], look);
    for (const guard of [true, false]) {
      const check = noteCheck.launchLine(path.join(notes, 'note-check-brief.md'), guard, { env });
      assert.match(check, new RegExp(`^LAUNCH: Codex fresh agent, role sanad-expert, model gpt-6\\.3-astra, reasoning_effort xhigh, no earlier turns · prompt: ${guard ? 'Seat: Note check, before any fix\\.' : 'Check each K note, before any fix\\.'} Your Codex role is sanad-expert`), check);
      assert.doesNotMatch(check, /Agent sanad:|claude/i, check);
      assert.deepEqual(codexModelLines(check), [want], check);
    }
  }
  // A Codex list with no Astra: no model, Codex's default, still one model line and xhigh.
  const solOnly = freshEnv({ SANAD_CODEX_MODELS_FILE: listFile({ models: [entry('gpt-6.2-sol')] }), SANAD_CODEX_HOME: codexHome() });
  const dflt = siblings.launchLine(path.join(byTask, 'siblings-brief.md'), { env: solOnly });
  assert.match(dflt, /^LAUNCH: Codex fresh agent, role sanad-expert, reasoning_effort xhigh, no earlier turns · prompt: /, dflt);
  assert.deepEqual(codexModelLines(dflt), ['CODEX MODEL: sanad-expert -> default (Codex default: no listed astra model with xhigh in the account list)']);
  // A Claude task keeps its Claude launch lines.
  const claude = temp('notes-claude-');
  fs.writeFileSync(path.join(claude, 'task.json'), JSON.stringify({ version: 1, engine: 'claude' }));
  assert.match(siblings.launchLine(path.join(claude, 'siblings-brief.md'), { env }), /^LAUNCH: Agent sanad:second-look · prompt: Seat: Sibling check/);
  assert.match(noteCheck.launchLine(path.join(claude, 'note-check-brief.md'), true, { env }), /^LAUNCH: Agent sanad:note-checker · prompt: Seat: Note check/);
});

test('[r3 111 F4] a Codex model refused yesterday is picked again when today\'s fresh account list names it', () => {
  const codex = fakeCodex(`process.stdout.write(${JSON.stringify(JSON.stringify(TODAY))}); process.exit(0);`);
  const env = freshEnv({ SANAD_CODEX_BIN: codex.bin, SANAD_CODEX_HOME: codexHome() });
  const yesterday = new Date(Date.now() - 24 * 3600e3);
  fs.mkdirSync(env.SANAD_STATE_DIR, { recursive: true });
  // Yesterday: Astra 6.3 was refused (models.mjs drop), and yesterday's list is the saved copy.
  fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ codex: { have: null, gone: ['gpt-6.3-astra'], goneAt: { 'gpt-6.3-astra': yesterday.toISOString() } } }));
  fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), JSON.stringify({ date: yesterday.toISOString().slice(0, 10), source: `codex debug models (${codex.bin})`, models: [] }));
  const got = models.codexPick('sanad-boss', { env });
  assert.deepEqual([got.model, got.line], ['gpt-6.3-astra', 'CODEX MODEL: sanad-boss -> gpt-6.3-astra (newest astra in the account list, xhigh)'], JSON.stringify(got));
  assert.equal(codex.calls(), 1, 'today\'s list was asked for once');
  // A drop saved before this rule (no time) is older than today's list too.
  fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ codex: { have: null, gone: ['gpt-6.3-astra'] } }));
  assert.equal(models.codexPick('sanad-boss', { env }).model, 'gpt-6.3-astra');
  // Refused again today, after today's list was read: today's pick leaves it out.
  models.dropModel('codex', 'gpt-6.3-astra', { env });
  const saved = JSON.parse(fs.readFileSync(models.modelsFile({ env }), 'utf8'));
  assert.ok(Number.isFinite(Date.parse(saved.codex.goneAt['gpt-6.3-astra'])), 'the drop keeps its time');
  assert.equal(models.codexPick('sanad-boss', { env }).model, 'gpt-6.2-astra');
  assert.equal(codex.calls(), 1);
});

// ---- F9: the task's explanation ----
test('[r3 111 F9] a ticket that starts with a template heading is explained by its first meaningful line', () => {
  const notes = temp('notes-f9-').replace(/\\/g, '/');
  const first = (text) => { fs.writeFileSync(`${notes}/ticket-text.md`, text); return runSteps.explainTaskLines(notes, { said: [] })[0]; };
  const line = (s) => new RegExp(`^EXPLAIN THE TASK 1/3: what was asked or wrong — from the ticket \\(.*ticket-text\\.md\\): ${s}$`);
  assert.match(first('# Bug report\n\nThe list shows the wrong due date after a refresh.\n'), line('The list shows the wrong due date after a refresh\\.'));
  assert.match(first('## Bug Report\n### Description\n\nSaving an order with an empty cart crashes the page.\n'), line('Saving an order with an empty cart crashes the page\\.'));
  assert.match(first('**Description:**\nThe export misses the last row.\n'), line('The export misses the last row\\.'));
  // A heading with words of its own is kept as it is.
  assert.match(first('# Bug 412\n\nSaving fails.\n'), line('Bug 412'));
  assert.match(first('# Bug report: the due date is wrong\n\nmore\n'), line('Bug report: the due date is wrong'));
});
