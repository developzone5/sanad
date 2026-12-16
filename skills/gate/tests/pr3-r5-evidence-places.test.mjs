// Codex re-check of PR 111, round 5 (2026-12-13): F1 (a filtered pre-review call `cd A || cd B && … --notes <relative>`
// was read as if both cd's ran, so another ticket's lists could count; the owner's rule now: "a result counts only when its
// record names this task's own notes folder by full path"), F5 (a re-check naming test/calc.test.js:110, or the same file
// name in another folder, blocked a note at test/calc.test.js:11), F6 (a refused model that yesterday's list showed hidden
// or without xhigh came back as "pinned: list unreadable" when today's list read failed).
// No real model, no network and no real codex: a fake codex (SANAD_CODEX_BIN), temp state, notes, repo and Codex home
// folders. Nothing is written in a real session folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, filteredRunsFor, readFacts, context } from '../scripts/sanad.mjs';
import * as notes from '../scripts/notes.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import * as models from '../scripts/models.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-r5-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state-of-this-file');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.SANAD_PROJECTS_DIR;
let n = 0;
const temp = (name) => { const d = path.join(root, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const fwd = (p) => p.replace(/\\/g, '/');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// ---- F1: a task with its whole pre-review record saved now (the fixture of the r4 F1 test) ----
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
const filtered = (fx, notesWord, before = '', extra = {}) => ({ id: 'p7', launchAt: iso(fx.savedAt - 60e3), at: iso(fx.savedAt + 600e3), output: '  ✓ lint\n  ✓ places\n',
  command: `${before}node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${notesWord} 2>&1 | tail -n 3`, ...extra });

test('[r5 111 F1] a relative --notes never counts, whatever cd ran first; a full path to this task\'s notes folder counts', async () => {
  const fx = fixture();
  await task(fx);
  // `cd A || cd B`: A exists, so only A ran, and `../notes` from A is another folder. From B it is this task's folder.
  const a = temp('a-');
  const b = path.join(fx.dir, 'b');
  fs.mkdirSync(b);
  assert.equal(path.resolve(b, '../notes'), path.resolve(fx.notes));
  const orElse = filtered(fx, '../notes', `cd ${fwd(a)} || cd ${fwd(b)} && `);
  const relative = [
    ['cd A || cd B', orElse],
    ['cd A; cd B', filtered(fx, '../notes', `cd ${fwd(a)}; cd ${fwd(b)} && `)],
    ['a plain cd B &&', filtered(fx, '../notes', `cd ${fwd(b)} && `)],
    ['the session folder B', filtered(fx, '../notes', '', { cwd: b })],
  ];
  for (const [what, run] of relative) assert.deepEqual(filteredRunsFor([run], fx.record, fx.notes), [], what);
  trust(fx, [orElse]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/);
  assert.equal((await gateOf(fx)).lines.ok, false, 'the gate');
  // Still working: the full path of this task's folder, whatever ran before it.
  const full = filtered(fx, fwd(fx.notes), `cd ${fwd(a)} || cd ${fwd(b)} && `);
  assert.deepEqual(filteredRunsFor([full], fx.record, fx.notes), [full]);
  trust(fx, [full]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  assert.equal((await gateOf(fx)).lines.ok, true, 'the gate');
});

test('[r5 111 F1] the notes folder the steps print is a full path, though the task was named by a relative one', () => {
  const fx = fixture();
  fs.mkdirSync(fx.notes, { recursive: true });
  const rel = path.relative(process.cwd(), fx.notes);
  assert.ok(!path.isAbsolute(rel), `a relative path from the test's folder (${rel})`);
  const f = readFacts({ repo: fx.repo, notes: rel });
  assert.equal(f.notesDir, path.resolve(fx.notes));
  assert.ok(path.isAbsolute(context(f).notes), context(f).notes);
});

// ---- F5: the places a re-check raises again, compared by path and whole line ----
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
const report = (line) => `RECOMMEND: PASS\nNOTES:\n- Gap | ${line} | another matter\nEND NOTES\n`;
const RAISED = 'the re-check report raises NOTE 3 (or its place) again';

test('[r5 111 F5] another line that starts with the same digits, or the same file name in another folder, does not keep the note open; the note\'s own place, plain or in Markdown, still does', () => {
  for (const line of ['test/calc.test.js:110', 'src/calc.test.js:11', 'other/test/calc.test.js:17']) {
    const r = pinned('test/calc.test.js', 11, report(line));
    assert.equal(notes.noBehaviorWhy(r.dir, TWO_PLACES, r.repo), '', line);
  }
  // Still working: the note's own place, plain or in Markdown, bare or as a full path, keeps it open.
  const kept = ['test/calc.test.js:11', '**test/calc.test.js:11**', '`test/calc.test.js:11`', '[test/calc.test.js:11](test/calc.test.js#L11)',
    '**test/calc.test.js**:11', './test/calc.test.js:17', 'calc.test.js:11'];
  if (process.platform === 'win32' || process.platform === 'darwin') kept.push('Test/Calc.test.js:11');
  for (const line of kept) {
    const r = pinned('test/calc.test.js', 11, report(line));
    assert.equal(notes.noBehaviorWhy(r.dir, TWO_PLACES, r.repo), RAISED, line);
  }
  const abs = pinned('test/calc.test.js', 11, '');
  fs.writeFileSync(path.join(abs.dir, notes.RECHECK_REPORT), report(`${fwd(abs.repo)}/test/calc.test.js:11`));
  assert.equal(notes.noBehaviorWhy(abs.dir, TWO_PLACES, abs.repo), RAISED, 'a full path inside the repository');
  // A note written in Markdown is read the same way.
  const md = { n: 3, text: 'Gap | **test/calc.test.js:17** | repeats `test/calc.test.js:11`' };
  const r = pinned('test/calc.test.js', 11, report('test/calc.test.js:11'));
  assert.equal(notes.noBehaviorWhy(r.dir, md, r.repo), RAISED);
  const clean = pinned('test/calc.test.js', 11, report('test/calc.test.js:110'));
  assert.equal(notes.noBehaviorWhy(clean.dir, md, clean.repo), '');
});

// ---- F6: a refusal is cleared only for a model the last good list shows listed with xhigh ----
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const SEAMS = ['SANAD_ACCOUNT_MODELS', 'SANAD_ACCOUNT_CODEX_MODELS', 'SANAD_CLAUDE_BIN', 'SANAD_PROBE_TIMEOUT_MS', 'SANAD_CODEX_BIN', 'SANAD_CODEX_MODELS_FILE'];
const freshEnv = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('state-'), [PATH_KEY]: temp('bin-'), SANAD_CODEX_HOME: path.join(temp('codex-'), 'none'), ...extra };
  for (const k of SEAMS) if (!(k in extra)) delete env[k];
  return env;
};
const PINNED = { 'sanad-boss': 'gpt-6.2-astra', 'sanad-expert': 'gpt-6.2-astra', 'sanad-worker': 'gpt-6.2-sol' };
function codexHome() {
  const home = temp('codex-home-');
  fs.mkdirSync(path.join(home, 'agents'));
  for (const [role, model] of Object.entries(PINNED)) fs.writeFileSync(path.join(home, 'agents', `${role}.toml`), `name = "${role}"\nmodel = "${model}"\nmodel_reasoning_effort = "xhigh"\n`);
  return home;
}
function fakeCodex(body) {
  const dir = temp('fake-codex-');
  const js = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(js, `${body}\n`);
  const bin = process.platform === 'win32' ? path.join(dir, 'codex.cmd') : path.join(dir, 'codex');
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return bin;
}
const days = (k) => new Date(Date.now() - k * 24 * 3600e3);
const astra = (visibility, xhigh) => [{ slug: 'gpt-6.2-astra', visibility, xhigh }, { slug: 'gpt-6.2-sol', visibility: 'list', xhigh: true }];
const savedList = (k, models) => ({ date: days(k).toISOString().slice(0, 10), at: days(k).toISOString(), models });
// gpt-6.2-astra refused three days ago; the saved copy `copy`; today codex fails.
function failingToday(copy) {
  const bin = fakeCodex('process.stderr.write("network down"); process.exit(1);');
  const env = freshEnv({ SANAD_CODEX_BIN: bin, SANAD_CODEX_HOME: codexHome() });
  fs.mkdirSync(env.SANAD_STATE_DIR, { recursive: true });
  fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ codex: { have: null, gone: ['gpt-6.2-astra'], goneAt: { 'gpt-6.2-astra': days(3).toISOString() } } }));
  fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), JSON.stringify({ source: `codex debug models (${bin})`, ...copy }));
  return env;
}
const PINNED_LINE = 'CODEX MODEL: sanad-boss -> gpt-6.2-astra (pinned: list unreadable)';
const DEFAULT_LINE = 'CODEX MODEL: sanad-boss -> default (Codex default: the pinned gpt-6.2-astra is not in the account)';

test('[r5 111 F6] a refused model the last good list showed hidden or without xhigh stays refused when today\'s read fails', () => {
  for (const [what, list] of [['hidden', astra('hide', true)], ['without xhigh', astra('list', false)]]) {
    const env = failingToday(savedList(2, list));
    assert.equal(models.codexPick('sanad-boss', { env }).line, DEFAULT_LINE, what);
    // The failure keeps the whole entries, so the next day's failure reads the same.
    const kept = JSON.parse(fs.readFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), 'utf8'));
    const next = failingToday({ date: days(1).toISOString().slice(0, 10), failed: true, why: 'x', last: kept.last });
    assert.equal(models.codexPick('sanad-boss', { env: next }).line, DEFAULT_LINE, `${what}, the day after`);
  }
  // A `last` of the earlier slug-only shape is not read: the refusal stays.
  const slugs = failingToday({ date: days(1).toISOString().slice(0, 10), failed: true, why: 'x', last: { at: days(2).toISOString(), models: ['gpt-6.2-astra'] } });
  assert.equal(models.codexPick('sanad-boss', { env: slugs }).line, DEFAULT_LINE, 'a slug-only last');
  // Still working: listed with xhigh in the last good list, the refused model comes back, the day after too.
  const env = failingToday(savedList(2, astra('list', true)));
  assert.equal(models.codexPick('sanad-boss', { env }).line, PINNED_LINE);
  const kept = JSON.parse(fs.readFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), 'utf8'));
  const next = failingToday({ date: days(1).toISOString().slice(0, 10), failed: true, why: 'x', last: kept.last });
  assert.equal(models.codexPick('sanad-boss', { env: next }).line, PINNED_LINE, 'the day after');
});
