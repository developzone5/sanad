// 2026-12-12 (Codex re-check of PR 111, round 2): F22 (proof-record.mjs: an empty run id, an empty test title or line 0
// counted as proof), F24 (run-steps.mjs: `end` printed the three EXPLAIN THE TASK lines without reading the task's
// results) and N7 (notes.mjs: with no session log, second-review-old.md was read as a report of the second reviewer).
// Each test runs the real code on the finding's input in its own temp folders (SANAD_STATE_DIR, an empty global git
// config, an empty projects folder for session logs). Namespace imports, so the old code fails by an assertion.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-r2-records-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'),
  SANAD_ACCOUNT_MODELS: 'fable,opus,sonnet',
});
delete process.env.CLAUDE_CODE_SESSION_ID;
fs.mkdirSync(process.env.SANAD_PROJECTS_DIR, { recursive: true });

const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function repoWith(files = { 'a.js': 'export const a = 1;\n' }) {
  const repo = path.join(root, 'repo-' + (++cases));
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'config', 'core.autocrlf', 'false');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  gitIn(repo, 'add', '--all');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  return repo;
}

// ---- F22: an empty run id, an empty test title or line 0 is no evidence ----------------------------------------------------
const pr = await import('../scripts/proof-record.mjs');
const F22 = 'src/rules.test.cjs', TITLE = '[C1] returns the correct value';
function provedRecord() {
  const repo = repoWith({ 'calc.cjs': 'module.exports = { value: () => 2 };\n', [F22]: `describe('rules', () => {\n  it('${TITLE}', () => {\n    expect(1).toBe(1);\n  });\n});\n` });
  const KEY = pr.recordKey(['node', 'check.cjs'], '');
  const B1 = { name: 'value is wrong', file: 'calc.cjs', find: '() => 2', put: '() => 3', mustFail: ['[C1]'] };
  const tree = pr.codeFingerprint(repo);
  const line = pr.declaredTests(fs.readFileSync(path.join(repo, F22), 'utf8'), F22).find((d) => d.titles.includes(TITLE)).line;
  pr.writeRunFacts(repo, KEY, { tree, run: 'run-1', green: true });
  pr.writeBreakResult(repo, KEY, B1, { state: 'caught', tree, run: 'run-1', caught: [{ file: F22, line, title: TITLE, ran: 'rules > ' + TITLE }] });
  const file = fs.readdirSync(pr.proofDir()).map((n) => path.join(pr.proofDir(), n)).find((f) => { try { return path.resolve(JSON.parse(fs.readFileSync(f, 'utf8')).top) === path.resolve(repo); } catch { return false; } });
  return { repo, KEY, B1, tree, line, file, id: pr.breakId(B1) };
}
const statesOf = (p) => pr.breakStates(p.repo, p.KEY, [p.B1]).map((s) => [s.state, s.counts]);
const edit = (p, change) => { const record = JSON.parse(fs.readFileSync(p.file, 'utf8')); change(record); fs.writeFileSync(p.file, JSON.stringify(record, null, 2)); };

test('[codex 111 F22] a result and run facts with an empty run id never count', () => {
  const p = provedRecord();
  assert.deepEqual(statesOf(p), [['proved', true]], 'the whole record counts');
  assert.equal(pr.provenTests(p.repo).size, 1);
  edit(p, (r) => { r.perBreak[p.KEY][p.id].run = ''; r.runs[p.KEY][p.tree].run = ''; });
  assert.deepEqual(statesOf(p), [['run', false]], 'run "" is no run');
  assert.equal(pr.provenTests(p.repo).size, 0);
  // The result's run id alone empty: still nothing; the facts' run id alone empty: the pass is not known, so no count.
  edit(p, (r) => { r.runs[p.KEY][p.tree].run = 'run-1'; r.perBreak[p.KEY][p.id].run = '   '; });
  assert.deepEqual(statesOf(p), [['run', false]], 'a run id of spaces is no run');
  edit(p, (r) => { r.perBreak[p.KEY][p.id].run = 'run-1'; r.runs[p.KEY][p.tree].run = ''; });
  assert.deepEqual(statesOf(p), [['proved', false]], 'facts with no run id do not say the passing run passed');
  assert.equal(pr.provenTests(p.repo).size, 0);
});

test('[codex 111 F22] a caught result whose only test has line 0 or an empty title never counts', () => {
  const p = provedRecord();
  edit(p, (r) => { r.perBreak[p.KEY][p.id].caught[F22] = [{ line: 0, title: TITLE }]; });
  assert.deepEqual(statesOf(p), [['run', false]], 'line 0 names no test');
  assert.equal(pr.provenTests(p.repo).size, 0);
  edit(p, (r) => { r.perBreak[p.KEY][p.id].caught[F22] = [{ line: p.line, title: '' }]; });
  assert.deepEqual(statesOf(p), [['run', false]], 'an empty title names no test');
  assert.equal(pr.provenTests(p.repo).size, 0);
  // The reviewer's input: all three at once.
  edit(p, (r) => { r.perBreak[p.KEY][p.id].caught[F22] = [{ line: 0, title: '' }]; r.perBreak[p.KEY][p.id].run = ''; r.runs[p.KEY][p.tree].run = ''; });
  assert.deepEqual(statesOf(p), [['run', false]]);
  // A sound test again: counts again.
  edit(p, (r) => { r.perBreak[p.KEY][p.id].caught[F22] = [{ line: p.line, title: TITLE }]; r.perBreak[p.KEY][p.id].run = 'run-1'; r.runs[p.KEY][p.tree].run = 'run-1'; });
  assert.deepEqual(statesOf(p), [['proved', true]]);
});

test('[codex 111 F22] a proof entry proves no test with line 0 or an empty title', () => {
  const repo = repoWith({ 'calc.cjs': 'module.exports = { value: () => 2 };\n', [F22]: `it('${TITLE}', () => { expect(1).toBe(1); });\n` });
  const entry = (caught) => ({ ok: true, breaks: 1, files: pr.testFileHashes(repo, [F22]), targets: pr.testFileHashes(repo, ['calc.cjs']), caught: { [F22]: caught }, code: pr.codeFingerprint(repo) });
  pr.writeEntry(repo, 'e', entry([{ line: 1, title: TITLE }]));
  assert.deepEqual(pr.provenTests(repo).get(F22)?.map((t) => t.line), [1], 'a sound entry proves its test');
  pr.writeEntry(repo, 'e', entry([{ line: 0, title: TITLE }, { line: 1, title: '' }, { line: 1, title: '  ' }]));
  assert.equal(pr.provenTests(repo).size, 0, JSON.stringify([...pr.provenTests(repo)]));
});

// ---- F24: the three EXPLAIN THE TASK lines say the task's own results ------------------------------------------------------
const steps = await import('../scripts/run-steps.mjs');
const BODY = ['## What changed and why', '', 'An order with an empty cart is refused with a message instead of a crash.', '', '## How it was checked', '', '<!-- sanad-evidence tree=abc -->', 'tests: 3 passed', ''].join('\n');
const SAID = ['RUN STEP 2 (gate and ready): $ node /g/notes.mjs verdict --gate --notes /n', '  | GATE: PASS — tests 3✓ (receipt: npm test), checks ✓, proof ✓', '  | READY done     — PR text: clean', '  | READY: yes — 7 of 7 done for tree abc1234567'];

test('[codex 111 F24] explainTaskLines fills each line from the ticket, the PR text and the GATE and READY lines', () => {
  assert.equal(typeof steps.explainTaskLines, 'function');
  const notes = path.join(root, 'notes-f24').replace(/\\/g, '/');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(`${notes}/ticket-text.md`, '# Bug 412\n\nSaving an order with an empty cart crashes the page.\n');
  fs.writeFileSync(`${notes}/pr-body.md`, BODY);
  const [asked, changed, checked] = steps.explainTaskLines(notes, { said: SAID });
  assert.match(asked, /^EXPLAIN THE TASK 1\/3: what was asked or wrong — from the ticket \(.*ticket-text\.md\): Bug 412$/, asked);
  assert.match(changed, /^EXPLAIN THE TASK 2\/3: what changed — from the PR text \(.*pr-body\.md\): An order with an empty cart is refused with a message instead of a crash\.$/, changed);
  assert.match(checked, /^EXPLAIN THE TASK 3\/3: how it was checked — from the GATE and READY lines above: GATE: PASS — tests 3✓ \(receipt: npm test\), checks ✓, proof ✓ · READY: yes — 7 of 7 done for tree abc1234567$/, checked);
  // A ticket file named by the task (c.ticket) is read in place of ticket-text.md.
  fs.writeFileSync(`${notes}/issue.txt`, 'The report page shows yesterday\'s totals.\n');
  assert.match(steps.explainTaskLines(notes, { ticket: `${notes}/issue.txt`, said: SAID })[0], /issue\.txt\): The report page shows yesterday's totals\.$/);
});

test('[codex 111 F24] a missing result is named as missing on its own line, never guessed', () => {
  assert.equal(typeof steps.explainTaskLines, 'function');
  const notes = path.join(root, 'notes-f24-missing').replace(/\\/g, '/');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(`${notes}/pr-body.md`, ['## What changed and why', '', '<what changed and why, in plain words>', '', '## How it was checked', ''].join('\n'));
  const [asked, changed, checked] = steps.explainTaskLines(notes, { said: ['  | GATE: PASS — tests 1✓'] });
  assert.match(asked, /^EXPLAIN THE TASK 1\/3: what was asked or wrong — missing — the ticket \(.*ticket-text\.md\) has no words/, asked);
  assert.match(changed, /^EXPLAIN THE TASK 2\/3: what changed — missing — the PR text \(.*pr-body\.md\) still holds the line in <…> to fill/, changed);
  assert.match(checked, /GATE: PASS — tests 1✓ · missing — no READY line was printed$/, checked);
  const none = steps.explainTaskLines(notes, { said: [] })[2];
  assert.match(none, /missing — no GATE line was printed · missing — no READY line was printed$/, none);
  // A long ticket line stays one line of at most 200 characters of words.
  fs.writeFileSync(`${notes}/ticket-text.md`, 'x'.repeat(500) + '\nsecond line\n');
  const long = steps.explainTaskLines(notes, { said: [] })[0];
  assert.ok(long.endsWith('…') && !long.includes('second line'), long);
});

test('[codex 111 F24] end prints the three lines with the task\'s real results', async () => {
  assert.equal(typeof steps.runCommand, 'function');
  const dir = path.join(root, 'f24-end').replace(/\\/g, '/');
  const gate = `${dir}/gate`, notes = `${dir}/notes`, top = `${dir}/repo`;
  for (const d of [gate, notes, top]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(`${notes}/ticket-text.md`, 'Saving an order with an empty cart crashes the page.\n');
  fs.writeFileSync(`${notes}/pr-body.md`, BODY);
  fs.writeFileSync(`${gate}/sanad.mjs`, 'console.log("PR text written");\n');
  fs.writeFileSync(`${gate}/notes.mjs`, 'console.log("GATE: PASS — tests 3✓"); console.log("READY: yes — 7 of 7 done for tree abc1234567"); console.log("TASK REPORT: time — 1 min wall");\n');
  const F = {
    lane: 'small', size: 'small', base: 'b', installs: [], switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false }, open: { places: 0, siblings: 0 },
    git: { head: 'h', clean: true, ahead: 0 }, pins: [], lastPin: null, proof: { done: false }, checks: {}, suite: { done: false },
    notes: { known: true, all: [], open: [] }, decisions: [], ticket: {}, browser: null, top, notesDir: notes,
  };
  const c = { gate, repo: top, notes, base: 'b', engine: 'claude', size: 'small', sides: [] };
  const sanad = { readFacts: () => F, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => c };
  const lines = [];
  const code = await steps.runCommand('end', { repo: top, notes, sanad }, (l) => lines.push(l));
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  const three = lines.filter((l) => /^EXPLAIN THE TASK \d\/3: /.test(l));
  assert.equal(three.length, 3, out);
  assert.match(three[0], /: Saving an order with an empty cart crashes the page\.$/, out);
  assert.match(three[1], /: An order with an empty cart is refused with a message instead of a crash\.$/, out);
  assert.match(three[2], /: GATE: PASS — tests 3✓ · READY: yes — 7 of 7 done for tree abc1234567$/, out);
});

// ---- N7: with no session log only the second reviewer's own report names are read ------------------------------------------
test('[r2 111 N7] no session log: second-review-old.md with an earlier Bug is not read; second-review.md and second-bigfix-<r>.md are', async () => {
  const notesMod = await import('../scripts/notes.mjs');
  const { main } = await import('../scripts/sanad.mjs');
  const repo = repoWith();
  const notes = path.join(root, 'notes-n7');
  const said = [];
  const status = await main(['start', '--repo', repo, '--notes', notes, '--engine', 'claude'], (l) => said.push(l));
  assert.equal(status, 0, said.join('\n'));
  fs.writeFileSync(path.join(notes, 'claude-fresh.md'), 'RECOMMEND: PASS\n\nNOTES: none\n');
  fs.writeFileSync(path.join(notes, 'second-review.md'), 'RECOMMEND: PASS\n\nNOTES: none\n');
  fs.writeFileSync(path.join(notes, 'second-review-old.md'), ['RECOMMEND: FAIL', '', 'NOTES:', 'Bug | a.js:1 | the value is never checked | a wrong value is saved', 'END NOTES', ''].join('\n'));
  fs.writeFileSync(path.join(notes, 'second-notes.md'), ['RECOMMEND: FAIL', '', 'NOTES:', 'Bug | a.js:3 | a hand-made file | none', 'END NOTES', ''].join('\n'));
  fs.writeFileSync(path.join(notes, 'second-bigfix-x.md'), ['RECOMMEND: FAIL', '', 'NOTES:', 'Bug | a.js:4 | no round number | none', 'END NOTES', ''].join('\n'));
  assert.deepEqual(notesMod.reportFilesOf(notes).map((f) => path.basename(f)).sort(), ['claude-fresh.md', 'second-review.md']);
  const list = notesMod.sessionNotes({ notes });
  assert.equal(list.source, 'reports');
  assert.deepEqual([...list].filter((n) => n.kind === 'Bug' && n.state === 'open').map((n) => `${n.seat} ${n.place}`), [], JSON.stringify([...list]));
  // The numbered read of a large fix is still the second reviewer's own report, and its Bug is open.
  fs.writeFileSync(path.join(notes, 'second-bigfix-2.md'), ['RECOMMEND: FAIL', '', 'NOTES:', 'Bug | a.js:2 | the fix skips the empty list | an empty list is saved', 'END NOTES', ''].join('\n'));
  assert.deepEqual(notesMod.reportFilesOf(notes).map((f) => path.basename(f)).sort(), ['claude-fresh.md', 'second-bigfix-2.md', 'second-review.md']);
  const again = notesMod.sessionNotes({ notes });
  assert.deepEqual([...again].filter((n) => n.kind === 'Bug' && n.state === 'open').map((n) => `${n.seat} ${n.place}`), ['second-bigfix-2.md a.js:2'], JSON.stringify([...again]));
});
