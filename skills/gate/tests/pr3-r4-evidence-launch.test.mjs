// Codex re-check of PR 111, round 4 (2026-12-13): F1 (a filtered pre-review call with `cd <folder> && … --notes <relative>`
// read the relative notes folder from the repository's top folder, not the folder it ran in: "ready" and the gate took
// another ticket's lists), F8 (every call that named a notes folder read its list files, a status call too), F5 (a re-check
// that raised the note's second place again still let a change there close it), F6 (the Codex second look was told to
// follow sanad-expert.toml, whose report shape the sibling reader refuses), F7 (engines.md asked for a second model pick
// beside the launch line's own), M1 (a failed daily Codex list read brought back a refusal that a later good list undid).
// No real model, no network and no real codex: a fake codex (SANAD_CODEX_BIN), a list file (SANAD_CODEX_MODELS_FILE),
// temp state, notes, repo and Codex home folders. Nothing is written in a real session folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, filteredRunsFor } from '../scripts/sanad.mjs';
import * as notes from '../scripts/notes.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import * as models from '../scripts/models.mjs';
import * as siblings from '../scripts/siblings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-r4-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state-of-this-file');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.SANAD_PROJECTS_DIR;
let n = 0;
const temp = (name) => { const d = path.join(root, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const fwd = (p) => p.replace(/\\/g, '/');

// ---- F1 and F8: the fixture of the r3 F1 test (a task, its record saved now) ----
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
// A whole pre-review call that ran while the record was written, its output cut; `before` is what the call ran first.
const filtered = (fx, notesWord, before = '', extra = {}) => ({ id: 'p7', launchAt: iso(fx.savedAt - 60e3), at: iso(fx.savedAt + 600e3), output: '  ✓ lint\n  ✓ places\n',
  command: `${before}node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${notesWord} 2>&1 | tail -n 3`, ...extra });

// 2026-12-13 (owner, Codex re-check r3, PR 111 F1): "a result counts only when its record names this task's own notes
// folder by full path". A relative --notes no longer counts from any folder; the three cases that counted it now do not.
test('[r4 111 F1] a filtered pre-review call with a relative --notes never counts; a full path to this task\'s folder does', async () => {
  const fx = fixture();
  await task(fx);
  // Another ticket's notes folder, beside a folder `sub` a call can cd into: `../notes` from there is the other ticket's.
  const otherRoot = path.join(fx.dir, 'other');
  const other = path.join(otherRoot, 'notes');
  fs.cpSync(fx.notes, other, { recursive: true });
  note(other, 'lines.md', 'T1. the export holds the due date\n');
  assert.notEqual(notesInputs(BEFORE_PROOF_FILES.map((x) => path.join(other, x))), fx.record.inputs);
  // From the repository's top folder `../notes` is this task's notes folder: the old reading.
  assert.equal(path.resolve(fx.repo, '../notes'), path.resolve(fx.notes));
  const refused = [
    // It ran in the other ticket's folder: its relative notes are the other ticket's lists.
    ['cd into the other ticket\'s folder', filtered(fx, '../notes', `cd ${fwd(path.join(otherRoot, 'sub'))} && `)],
    ['Set-Location into the other ticket\'s folder', filtered(fx, '../notes', `Set-Location "${fwd(path.join(otherRoot, 'sub'))}"; `)],
    ['cd /d into the other ticket\'s folder', filtered(fx, '../notes', `cd /d ${fwd(path.join(otherRoot, 'sub'))} && `)],
    // The folder it ran in is not known: no cd and no session folder, a relative cd, another command first.
    ['no cd and no session folder', filtered(fx, '../notes')],
    ['a relative cd with no session folder', filtered(fx, '../notes', 'cd ../repo && ')],
    ['another command before the call', filtered(fx, '../notes', 'git status && ')],
    // A relative --notes that names this task's folder from where the call ran: no longer counted (the owner's rule).
    ['cd into a folder two below the task\'s', filtered(fx, '../../notes', `cd ${fwd(path.join(fx.dir, 'w', 'v'))} && `)],
    ['the session folder of the call', filtered(fx, '../notes', '', { cwd: fx.repo })],
    ['a relative cd from the session folder', filtered(fx, '../../notes', 'cd w/v && ', { cwd: fx.dir })],
    // A full path to another ticket's folder.
    ['a full path to the other ticket\'s folder', filtered(fx, fwd(other), '')],
  ];
  // "ready" and the gate on the first case of each list; the rule itself (filteredRunsFor, which both read) on every case.
  for (const [what, run] of refused) assert.deepEqual(filteredRunsFor([run], fx.record, fx.notes), [], what);
  trust(fx, [refused[0][1]]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/);
  assert.equal((await gateOf(fx)).lines.ok, false, 'the gate');
  const counted = [
    // A full path to this task's notes folder needs no folder of the call.
    ['an absolute --notes after another command', filtered(fx, fwd(fx.notes), 'git status && ')],
    ['an absolute --notes after a cd elsewhere', filtered(fx, fwd(fx.notes), `cd ${fwd(path.join(otherRoot, 'sub'))} && `)],
  ];
  for (const [what, run] of counted) assert.deepEqual(filteredRunsFor([run], fx.record, fx.notes), [run], what);
  trust(fx, [counted[0][1]]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  assert.equal((await gateOf(fx)).lines.ok, true, 'the gate');
});

test('[r4 111 F8] only whole pre-review calls are read, and each notes folder once per check', () => {
  const dir = temp('f8-');
  const folder = path.join(dir, 'notes');
  fs.mkdirSync(folder);
  for (const f of ['lines.md', 'check.md', 'places.md', 'siblings.md']) note(folder, f, `${f}\n`);
  note(folder, 'task.json', JSON.stringify({ version: 1 }));
  const record = { tree: 'a'.repeat(40), head: 'b'.repeat(40), base: 'c'.repeat(40), inputs: notesInputs(BEFORE_PROOF_FILES.map((x) => path.join(folder, x))), ok: true, notes: fwd(folder) };
  const inFolder = (p) => fwd(path.resolve(String(p))).toLowerCase().startsWith(fwd(path.resolve(dir)).toLowerCase() + '/');
  const real = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (p, ...rest) { if (typeof p === 'string' && inFolder(p)) reads++; return real.call(this, p, ...rest); };
  let once;
  let got;
  const status = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, at: iso(Date.now()), output: 'NEXT — size small', command: `node ${GATE}/sanad.mjs status --notes ${fwd(folder)}` }));
  const preReview = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, at: iso(Date.now()), output: '  ✓ lint\n', command: `node ${GATE}/pre-review.mjs --repo ${fwd(dir)} --notes ${fwd(folder)} 2>&1 | tail -n 3` }));
  try {
    reads = 0;
    notesInputs(BEFORE_PROOF_FILES.map((x) => path.join(folder, x)));
    once = reads;
    reads = 0;
    got = filteredRunsFor([...status, ...preReview], record, folder);
  } finally { fs.readFileSync = real; }
  assert.ok(once > 0, 'one reading of the folder reads its files');
  assert.equal(reads, once, `20 status calls and 5 pre-review calls of one folder read it once (${reads} reads, one reading is ${once})`);
  assert.deepEqual(got.map((r) => r.id), ['p0', 'p1', 'p2', 'p3', 'p4'], 'the status calls are no pre-review calls');
});

// ---- F5: a note that names two places ----
const tmp = (p) => fs.mkdtempSync(path.join(root, p));
function pinned(file, changedLine, report) {
  const repo = tmp('np-');
  gitIn(repo, 'init', '-q');
  fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
  const body = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(repo, file), body.join('\n') + '\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'a');
  const reviewed = gitIn(repo, 'rev-parse', 'HEAD');
  body[changedLine - 1] = 'the fix';
  fs.writeFileSync(path.join(repo, file), body.join('\n') + '\n');
  gitIn(repo, 'commit', '-q', '-am', 'b');
  const checked = gitIn(repo, 'rev-parse', 'HEAD');
  const dir = tmp('np-notes-');
  const old = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: reviewed, at: old }, { kind: 'recheck', commit: checked, at: old }] }));
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), report);
  return { repo, dir };
}
const TWO_PLACES = { n: 3, text: 'Gap (HYGIENE) | test/calc.test.js:17 | `assert.equal(add(2, 3), 5)` in [C2] repeats the same assertion at test/calc.test.js:11 in [C1] | fix cost: remove one assertion' };

test('[r4 111 F5] a re-check that raises the note\'s second place again keeps the note open, though that place changed', () => {
  const second = pinned('test/calc.test.js', 11, 'RECOMMEND: PASS\nNOTES:\n- Gap | test/calc.test.js:11 | the assertion still repeats the one in [C2]\nEND NOTES\n');
  assert.equal(notes.noBehaviorWhy(second.dir, TWO_PLACES, second.repo), 'the re-check report raises NOTE 3 (or its place) again');
  // The first place raised again: refused, as before.
  const first = pinned('test/calc.test.js', 11, 'RECOMMEND: PASS\nNOTES:\n- Gap | test/calc.test.js:17 | still repeated\nEND NOTES\n');
  assert.equal(notes.noBehaviorWhy(first.dir, TWO_PLACES, first.repo), 'the re-check report raises NOTE 3 (or its place) again');
  // A re-check that raises neither place: the change at the second place closes it, as before.
  const clean = pinned('test/calc.test.js', 11, 'RECOMMEND: PASS\nNOTES:\n- Gap | src/other.js:4 | another matter\nEND NOTES\n');
  assert.equal(notes.noBehaviorWhy(clean.dir, TWO_PLACES, clean.repo), '');
});

// ---- F6 and F7: the Codex second look and the model line ----
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const SEAMS = ['SANAD_ACCOUNT_MODELS', 'SANAD_ACCOUNT_CODEX_MODELS', 'SANAD_CLAUDE_BIN', 'SANAD_PROBE_TIMEOUT_MS', 'SANAD_CODEX_BIN', 'SANAD_CODEX_MODELS_FILE'];
const freshEnv = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('state-'), [PATH_KEY]: temp('bin-'), SANAD_CODEX_HOME: path.join(temp('codex-'), 'none'), ...extra };
  for (const k of SEAMS) if (!(k in extra)) delete env[k];
  return env;
};
const ALL = ['low', 'medium', 'high', 'xhigh'].map((effort) => ({ effort, description: effort }));
const entry = (slug) => ({ slug, visibility: 'list', supported_reasoning_levels: ALL });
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

test('[r4 111 F6] the Codex second look keeps the role\'s rules but answers in the second-look lines, not the expert report', () => {
  const env = freshEnv({ SANAD_CODEX_MODELS_FILE: listFile({ models: [entry('gpt-6.3-astra')] }), SANAD_CODEX_HOME: codexHome() });
  const notesDir = temp('notes-f6-');
  fs.writeFileSync(path.join(notesDir, 'task.json'), JSON.stringify({ version: 1, engine: 'codex' }));
  const look = siblings.launchLine(path.join(notesDir, 'siblings-brief.md'), { env });
  const prompt = look.split('\n')[0];
  assert.match(prompt, /Your Codex role is sanad-expert: read ~\/\.codex\/agents\/sanad-expert\.toml first and follow it\./);
  assert.match(prompt, /As the second look \(a prompt that starts "Seat: Sibling check"\), follow the role's rules, but not its report contract: no POSITION, RECOMMENDATIONS or other braintrust report fields and no word count; answer only in the second-look lines above, as the brief asks\.$/, prompt);
  // The answer it asks for is one the sibling reader takes; the expert report shape is not.
  assert.ok(siblings.parseReport('SIBLINGS: none\nSAME JOB: none\n'), 'the second-look lines are read');
  assert.equal(siblings.parseReport('POSITION: no sibling\nRECOMMENDATIONS: none — evidence: places.md\n'), null);
  // A Claude task's second look has its own agent and no such line.
  const claude = temp('notes-f6c-');
  fs.writeFileSync(path.join(claude, 'task.json'), JSON.stringify({ version: 1, engine: 'claude' }));
  assert.doesNotMatch(siblings.launchLine(path.join(claude, 'siblings-brief.md'), { env }), /report contract/);
});

test('[r4 111 F7] engines.md: the second look and the note check use their launch line\'s model and one CODEX MODEL line; no second pick', () => {
  const engines = fs.readFileSync(path.resolve(here, '..', '..', 'sanad', 'reference', 'engines.md'), 'utf8');
  const codexHost = engines.split('\n').find((l) => l.startsWith('- **Codex host + Codex choice:**')) || '';
  assert.match(codexHost, /The second look and the note check take it from their launch: `siblings\.mjs` and `note-check\.mjs` print a `LAUNCH: Codex fresh agent` line with the chosen model and, under it, its one `CODEX MODEL:` line; use that model, show that one line, and run no second pick for them\./);
  assert.match(codexHost, /Every other role \(boss, expert, practical expert, worker\) has no such line: before each spawn, run `node \$\{CLAUDE_PLUGIN_ROOT\}\/skills\/gate\/scripts\/models\.mjs role <boss\|expert\|practical\|worker> --engine codex`/);
  assert.doesNotMatch(codexHost, /`secondLook`, `noteCheck` for those two/);
  assert.equal((codexHost.match(/models\.mjs role/g) || []).length, 1, 'one models.mjs pick, for the roles with no launch line');
});

// ---- M1: a failed daily list read after access came back ----
function fakeCodex(body) {
  const dir = temp('fake-codex-');
  const log = path.join(dir, 'calls.txt');
  const js = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(js, `import fs from 'node:fs';\nconst a = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');\n${body}\n`);
  const bin = process.platform === 'win32' ? path.join(dir, 'codex.cmd') : path.join(dir, 'codex');
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0) };
}
const days = (k) => new Date(Date.now() - k * 24 * 3600e3);
const saved = (k, slugs) => ({ date: days(k).toISOString().slice(0, 10), at: days(k).toISOString(), models: slugs.map((slug) => ({ slug, visibility: 'list', xhigh: true })) });
// A state with the pinned gpt-6.2-astra refused `refusedDaysAgo`, and yesterday's codex-models.json `copy`; today codex fails.
function failingToday(refusedDaysAgo, copy) {
  const codex = fakeCodex('process.stderr.write("network down"); process.exit(1);');
  const env = freshEnv({ SANAD_CODEX_BIN: codex.bin, SANAD_CODEX_HOME: codexHome() });
  fs.mkdirSync(env.SANAD_STATE_DIR, { recursive: true });
  fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ codex: { have: null, gone: ['gpt-6.2-astra'], goneAt: { 'gpt-6.2-astra': days(refusedDaysAgo).toISOString() } } }));
  fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), JSON.stringify({ source: `codex debug models (${codex.bin})`, ...copy }));
  return { env, codex };
}
const PINNED_LINE = 'CODEX MODEL: sanad-boss -> gpt-6.2-astra (pinned: list unreadable)';
const DEFAULT_LINE = 'CODEX MODEL: sanad-boss -> default (Codex default: the pinned gpt-6.2-astra is not in the account)';

test('[r4 111 M1] a failed daily list read keeps the pinned model when a good list after its refusal named it', () => {
  // Refused three days ago; two days ago a good list named it again; today the read fails.
  const back = failingToday(3, saved(2, ['gpt-6.2-astra', 'gpt-6.2-sol']));
  for (let i = 0; i < 2; i++) {
    const got = models.codexPick('sanad-boss', { env: back.env });
    assert.deepEqual([got.model, got.line], ['gpt-6.2-astra', PINNED_LINE], `call ${i + 1}: ${JSON.stringify(got)}`);
  }
  assert.equal(back.codex.calls(), 1, 'today\'s list was asked for once');
  // Tomorrow it fails again: the failure kept the last good list, so it still counts.
  const kept = JSON.parse(fs.readFileSync(path.join(back.env.SANAD_STATE_DIR, 'codex-models.json'), 'utf8'));
  assert.equal(kept.failed, true);
  const next = failingToday(3, { date: days(1).toISOString().slice(0, 10), failed: true, why: 'x', last: kept.last });
  assert.equal(models.codexPick('sanad-boss', { env: next.env }).line, PINNED_LINE);
  // Refused after that good list: still refused.
  const later = failingToday(1, saved(2, ['gpt-6.2-astra']));
  assert.equal(models.codexPick('sanad-boss', { env: later.env }).line, DEFAULT_LINE);
  // The good list did not name it: still refused.
  const absent = failingToday(3, saved(2, ['gpt-6.2-sol']));
  assert.equal(models.codexPick('sanad-boss', { env: absent.env }).line, DEFAULT_LINE);
});
