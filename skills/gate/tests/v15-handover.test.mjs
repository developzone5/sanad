// 2026-12-15 (owner, 1.5.0 item 9): "On pause or stop of a split task, the tool writes one handover file. It holds what
// is done, what is open and not proven, the design for the PRs still to come, the end list, the owner's rules for this
// task, and every local test change with how to undo it."
// split.mjs --handover writes <notes>/handover.md from a real temp repository and notes folder; run-steps.mjs `end` writes
// it on a split task and never on a task that is one PR. Temp folders only (a temp SANAD_STATE_DIR); the end steps run
// stand-ins of sanad.mjs and notes.mjs from a temp gate folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SPLIT = path.join(here, '..', 'scripts', 'split.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-handover-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const keepState = process.env.SANAD_STATE_DIR;
process.env.SANAD_STATE_DIR = `${root}/state`;
fs.mkdirSync(process.env.SANAD_STATE_DIR);
test.after(() => { if (keepState === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keepState; });
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig` };
for (const k of Object.keys(env)) if (/^SANAD_(?!STATE_DIR)|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
const nd = await import('../scripts/notes-dir.mjs');
const runSteps = await import('../scripts/run-steps.mjs');

const LINES = [
  '# Lines (the ticket, verbatim, 2026-12-15)', '',
  'T1. An order with no due date shows "No date".',
  'T2. The order list is sorted by the due date.',
  'T3. The list keeps its order after a refresh.',
  'T4. The export holds the due date column.', '',
].join('\n');

let n = 0;
// A repository with a committed test that quotes T2, a changed tracked test and a new test file; a notes folder of a task
// split into three PRs, PR 2 the current one.
function task() {
  const dir = `${root}/task-${++n}`;
  const repo = `${dir}/shop`, notes = `${dir}/notes`;
  fs.mkdirSync(`${repo}/tests`, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(`${repo}/tests/sort.test.mjs`, "import test from 'node:test';\n// The order list is sorted by the due date.\ntest('sorted', () => {});\n");
  fs.writeFileSync(`${repo}/tests/old.test.mjs`, "import test from 'node:test';\ntest('old', () => {});\n");
  fs.writeFileSync(`${repo}/app.mjs`, 'export const x = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  fs.writeFileSync(`${repo}/tests/old.test.mjs`, "import test from 'node:test';\ntest('old, changed here', () => {});\n");
  fs.writeFileSync(`${repo}/tests/new file.test.mjs`, "import test from 'node:test';\ntest('new', () => {});\n");
  fs.writeFileSync(`${repo}/app.mjs`, 'export const x = 2;\n');
  fs.writeFileSync(`${notes}/lines.md`, LINES);
  fs.writeFileSync(`${notes}/check.md`, '- [T1] no date\n- [T2] sorted\n- [T3] kept after a refresh\n- [T4] export column\n');
  return { dir, repo, notes };
}
const split = (...a) => spawnSync(process.execPath, [SPLIT, ...a], { encoding: 'utf8', env, windowsHide: true });
const section = (text, head) => {
  const rows = text.split('\n');
  const at = rows.indexOf(`## ${head}`);
  assert.ok(at >= 0, `no section "## ${head}" in:\n${text}`);
  const next = rows.findIndex((l, i) => i > at && l.startsWith('## '));
  return rows.slice(at + 1, next < 0 ? rows.length : next).join('\n').trim();
};

test('[1.5.0 9] the handover file holds the six sections, each with the real content of the repo and the notes folder', () => {
  const t = task();
  assert.equal(split('--notes', t.notes, '--prs', '3', '--current', '1', '--lines', '1=T1;2=T2,T3;3=T4').status, 0);
  const moved = split('--notes', t.notes, '--current', '2');
  assert.equal(moved.status, 0, moved.stdout + moved.stderr);
  fs.writeFileSync(`${t.notes}/design.md`, 'Sort in the query, by due date then id.\nNOT: sort in the page — the page has only one page of rows\n');
  fs.writeFileSync(`${t.notes}/end-list.json`, JSON.stringify({ version: 1, asked: [{ at: '2026-12-15T08:00:00.000Z', notes: [{ n: 4, text: 'The CSV header is not translated' }] }], added: [{ n: 7, kind: 'note', text: 'Old orders have no due date at all', recommended: 'a separate PR', at: '2026-12-15T09:00:00.000Z' }] }));
  nd.addDecision(t.notes, { kind: 'drop-line', question: 'Keep the old banner?', words: 'drop the banner line, it is another team', source: 'chat', notes: [], at: '2026-12-15T08:30:00.000Z' });
  nd.addDecision(t.notes, { kind: 'mine', question: 'which sort', words: 'by id second', source: 'builder', notes: [], at: '2026-12-15T08:40:00.000Z' });
  const r = split('--handover', '--notes', t.notes, '--repo', t.repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // 2026-12-16 (Codex review PR 113, family 26): nothing is judged "done" here: the first section and the HANDOVER line say
  // only what the tool knows (an earlier PR's line is not checked here, a line a test quotes is not proven here).
  assert.match(r.stdout, /^HANDOVER: .*\/handover\.md · earlier PRs' lines 1 \(not checked here\), quoted by a test 1 \(not proven here\), open and not proven 1, lines of later PRs 1$/m, r.stdout);
  assert.doesNotMatch(r.stdout, / done \d/, r.stdout);
  const text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  assert.match(text, /^# Handover — split task, PR 2 of 3 \(/);
  assert.doesNotMatch(text, /^## Done$/m, 'no section says "Done"');
  const done = section(text, 'Earlier PRs and quoted lines (nothing here is proven done)');
  assert.match(done, /^- T1\. An order with no due date shows "No date"\. — PR 1 — earlier PR, not checked here$/m);
  assert.match(done, /^- T2\. The order list is sorted by the due date\. — PR 2 — a test quotes it — not proven here \(tests\/sort\.test\.mjs:2\)$/m);
  assert.equal(section(text, 'Open and not proven'), '- T3. The list keeps its order after a refresh. — PR 2, no test quotes it yet');
  const design = section(text, 'Design for the PRs still to come');
  assert.match(design, /^- PR 3: T4\. The export holds the due date column\.$/m);
  assert.match(design, /^ {4}Sort in the query, by due date then id\.$/m);
  const ends = section(text, 'End list');
  assert.match(ends, /^- \[N4\] The CSV header is not translated$/m);
  assert.match(ends, /^- \[N7\] Old orders have no due date at all$/m);
  const rules = section(text, "Owner's rules for this task");
  assert.equal(rules, '- D1 (drop-line): "drop the banner line, it is another team" — asked: Keep the old banner?', 'the builder\'s own choice (kind mine) is no owner rule');
  const changes = section(text, 'Local test changes').split('\n');
  assert.deepEqual(changes.sort(), [
    "- 'tests/new file.test.mjs' — new file: delete 'tests/new file.test.mjs' to undo",
    "- 'tests/old.test.mjs' — changed: to undo: git restore --source=HEAD -- 'tests/old.test.mjs'",
  ], 'only test files, each with how to undo it; app.mjs is product code');
});

test('[1.5.0 9] with no design saved the section says so plainly, and --design names the file it read', () => {
  const t = task();
  assert.equal(split('--notes', t.notes, '--prs', '2', '--current', '1', '--lines', '1=T1,T2;2=T3,T4').status, 0);
  assert.equal(split('--handover', '--notes', t.notes, '--repo', t.repo).status, 0);
  assert.match(section(fs.readFileSync(`${t.notes}/handover.md`, 'utf8'), 'Design for the PRs still to come'), /^Design: none saved \(no .*\/design\.md and no --design file\)$/m);
  fs.writeFileSync(`${t.dir}/later.md`, 'PR 2 adds the export column.\n');
  assert.equal(split('--handover', '--notes', t.notes, '--repo', t.repo, '--design', `${t.dir}/later.md`).status, 0);
  const text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  assert.match(section(text, 'Design for the PRs still to come'), /^ {4}PR 2 adds the export column\.$/m);
  assert.equal(section(text, 'End list'), '- none: no end list was asked in this task');
  assert.equal(section(text, "Owner's rules for this task"), "- none recorded: no decision with the owner's words in this task");
});

// The end steps (sanad.mjs pr-body, notes.mjs verdict --gate) as stand-ins in a temp gate folder: each prints and exits 0.
function fakeGate() {
  const gate = `${root}/gate-${++n}`;
  fs.mkdirSync(gate);
  fs.writeFileSync(`${gate}/sanad.mjs`, "console.log('PR TEXT: written');\n");
  fs.writeFileSync(`${gate}/notes.mjs`, "console.log('GATE: PASS'); console.log('READY: yes'); console.log('TASK REPORT: stand-in');\n");
  return gate;
}
async function end(t) {
  const f = { top: t.repo, base: 'main', pins: [], notesDir: t.notes };
  const gate = fakeGate();
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ gate, repo: t.repo, notes: t.notes, sides: [] }) };
  const out = [];
  const code = await runSteps.runCommand('end', { repo: t.repo, notes: t.notes, sanad }, (l) => out.push(l));
  return { code, out: out.join('\n') };
}

test('[1.5.0 9] end on a split task writes the handover file; end on a task that is one PR writes none', async () => {
  const one = task();
  const plain = await end(one);
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /^END DONE: /m, plain.out);
  assert.equal(fs.existsSync(`${one.notes}/handover.md`), false, 'a task that is one PR has no handover');
  assert.doesNotMatch(plain.out, /^HANDOVER:/m);
  const t = task();
  assert.equal(split('--notes', t.notes, '--prs', '2', '--current', '1', '--lines', '1=T1,T2;2=T3,T4').status, 0);
  const r = await end(t);
  assert.equal(r.code, 0, r.out);
  // 2026-12-16 (Codex review PR 113, family 26): end prints split.mjs's own HANDOVER line (h.line): no "done" count.
  assert.match(r.out, /^HANDOVER: .*\/handover\.md · earlier PRs' lines 0 \(not checked here\), quoted by a test 1 \(not proven here\), open and not proven 1, lines of later PRs 2$/m, r.out);
  assert.doesNotMatch(r.out, /^HANDOVER: .* done /m, r.out);
  const text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  const first = 'Earlier PRs and quoted lines (nothing here is proven done)';
  for (const head of [first, 'Open and not proven', 'Design for the PRs still to come', 'End list', "Owner's rules for this task", 'Local test changes']) section(text, head);
  assert.match(section(text, first), /^- T2\. The order list is sorted by the due date\. — PR 1 — a test quotes it — not proven here \(tests\/sort\.test\.mjs:2\)$/m);
});
