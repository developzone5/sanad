import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-11-17 (audits 3 and 4 + user decision): how a reviewer note may be closed.
// A: "fixed" needs a code edit and a passing check after the note's report. B: a FAIL report with no readable
// finding adds one Blocker (now: a report with no NOTES block). C: "refuted" closes a note only after a note checker's REFUTED line (a Blocker too since 2026-12-07).
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'review-notes-closure-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
const SINCE = '2026-01-01T00:00:00.000Z';
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), SINCE + '\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const repo = 'C:/repos/example';
const at = (n) => new Date(Date.UTC(2026, 10, 17, 6, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, isError = false, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }], n, toolUseResult ? { toolUseResult } : {});
const shell = (id, command, content, n, isError = false) => [call(id, 'Bash', { command }, n), result(id, content, n, isError)];
const say = (text, n) => msg('assistant', [{ type: 'text', text }], n);
const lines = (entries) => entries.map((e) => JSON.stringify(e) + '\n').join('');
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'x' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const notice = (id, n, report) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'task-notification',
  prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>completed</status>\n<summary>Agent "x" completed</summary>\n<result>' + report + '</result>\n</task-notification>' } });
const launch = (id, n, input) => [call(id + '-call', 'Agent', { description: 'x', run_in_background: true, ...input }, n),
  result(id + '-call', 'Async agent launched successfully.', n, false, { isAsync: true, status: 'async_launched', agentId: id })];
const run = (id, n, input, report) => [...launch(id, n, input), handBack(id, report, n + 1), notice(id, n + 1, report)];
const REVIEWER = { subagent_type: 'independent-reviewer', prompt: 'You are the independent reviewer (read-only). Review the diff.' };
const CHECKER = () => ({ subagent_type: 'braintrust-expert-sonnet', prompt: 'Seat: Note check. Try to refute each open note. Read-only.' });
const NB = (...rows) => ['RECOMMEND: FAIL', '', 'NOTES:', ...rows, 'END NOTES'].join('\n');
const GAP = NB('Gap | Upload.cs:9 | the error text | is not translated');
const BLOCKER = NB('Blocker | Upload.cs:9 | a teacher of school 2 | can read any file');
let k = 0;
const edit = (n) => { k++; return [call('e' + k, 'Edit', { file_path: repo + '/src/App.cs' }, n), result('e' + k, 'File updated.', n)]; };
const pass = (n) => { k++; return shell('t' + k, 'dotnet test', 'Passed!  - Failed:     0, Passed:     3', n); };
const failRun = (n) => { k++; return shell('f' + k, 'dotnet test', 'Failed!  - Failed:     1, Passed:     2', n, true); };
const FIXED = 'NOTE 1: fixed — added the AR/EN key and UploadTests.TooBig_ShowsText';
let files = 0;
function write(entries) { const f = path.join(root, 't' + (++files) + '.jsonl'); fs.writeFileSync(f, lines(entries)); return f; }
const scanOf = (entries) => scan.scanTranscript(write(entries));
function fullScan(file) {
  const saved = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = fs.mkdtempSync(path.join(root, 'fresh-'));
  fs.writeFileSync(path.join(process.env.SANAD_STATE_DIR, 'review-notes-since'), SINCE + '\n');
  try { return scan.scanTranscript(file); } finally { process.env.SANAD_STATE_DIR = saved; }
}
const outcomes = (r) => r.reviewNotes.map((n) => n.outcome);

test('A: a fixed line closes a note only after an edit and a passing check that follow its report', () => {
  const rep = run('rv1', 1, REVIEWER, GAP);
  const none = scanOf([...rep, say(FIXED, 5)]);
  assert.deepEqual(outcomes(none), [null]);
  assert.match(none.reviewNotes[0].problem, /needs a code change and a passing test after the note/);
  assert.deepEqual(outcomes(scanOf([...rep, ...edit(4), say(FIXED, 6)])), [null], 'an edit with no check');
  assert.deepEqual(outcomes(scanOf([...rep, ...edit(4), ...failRun(5), say(FIXED, 6)])), [null], 'a failed check');
  assert.deepEqual(outcomes(scanOf([...rep, ...pass(4), ...edit(5), say(FIXED, 6)])), [null], 'a check before the edit');
  assert.deepEqual(outcomes(scanOf([...rep, ...edit(4), ...pass(5), say(FIXED, 6)])), ['fixed']);
  assert.deepEqual(outcomes(scanOf([...edit(0), ...pass(0), ...rep, say(FIXED, 6)])), [null], 'a change before the report does not count');
  assert.deepEqual(outcomes(scanOf([say(FIXED, 0), ...rep, ...edit(4), ...pass(5)])), [null], 'fixed before its report existed');
});

test('A: the final text of the stop is judged the same way (openNotesAfter)', () => {
  const rep = run('rv1', 1, REVIEWER, GAP);
  assert.equal(scan.openNotesAfter(scanOf(rep), FIXED).length, 1);
  assert.equal(scan.openNotesAfter(scanOf([...rep, ...edit(4), ...pass(5)]), FIXED).length, 0);
});

test('B: a FAIL report with no NOTES block adds one Blocker; a PASS report adds none', () => {
  const unreadable = 'RECOMMEND: FAIL\n\n[P1] High: closure trusts any claim\nThe guard accepts it.';
  const r = scanOf(run('rv1', 1, REVIEWER, unreadable));
  assert.deepEqual(r.reviewNotes.map((n) => n.kind), ['Blocker']);
  assert.match(r.reviewNotes[0].text, /the report holds no NOTES block/);
  assert.equal(scanOf(run('rv1', 1, REVIEWER, 'RECOMMEND: PASS\n\nNOTES: none')).reviewNotes.length, 0);
  assert.deepEqual(scanOf(run('rv1', 1, REVIEWER, GAP)).reviewNotes.map((n) => n.kind), ['Gap'], 'a readable finding adds no extra Blocker');
});

test('C: refuted closes a note only after a note checker refuted it; a Blocker too (2026-12-07)', () => {
  const REF = 'NOTE 1: refuted — the checker showed the key exists at ar.json:12';
  const gap = run('rv1', 1, REVIEWER, GAP);
  const checker = run('nc1', 4, CHECKER(), 'CONFIRMED 2 — a real one\n- **REFUTED 1** — ar.json:12 already holds upload.errorTooBig, so the text is translated');
  const r = scanOf([...gap, ...checker, say(REF, 8)]);
  assert.deepEqual(outcomes(r), ['refuted']);
  assert.deepEqual(r.refutedNotes, [{ n: 1, kind: 'Gap', text: r.reviewNotes[0].text, evidence: 'ar.json:12 already holds upload.errorTooBig, so the text is translated' }]);
  assert.equal(r.reviewNotes.length, 1, 'the checker report adds no note');
  const none = scanOf([...gap, say(REF, 8)]);
  assert.deepEqual(outcomes(none), [null]);
  assert.match(none.reviewNotes[0].problem, /only a note the note check refuted/);
  assert.deepEqual(outcomes(scanOf([...gap, ...run('nc1', 4, CHECKER(), 'REFUTED 2 — something else entirely here'), say(REF, 8)])), [null], 'another number');
  assert.deepEqual(outcomes(scanOf([...gap, ...run('nc1', 4, CHECKER(), 'REFUTED 1 — short'), say(REF, 8)])), [null], 'evidence under 12 characters');
  const blocker = scanOf([...run('rv1', 1, REVIEWER, BLOCKER), ...run('nc1', 4, CHECKER(), 'REFUTED 1 — Upload.cs:9 the checker believes it is wrong here'), say(REF, 8)]);
  // 2026-12-07 (owner, test 10 problem 10): a Blocker the note check refuted closes with its refuted line.
  assert.deepEqual(outcomes(blocker), ['refuted'], 'a refuted Blocker closes');
  assert.equal(blocker.refutedNotes.length, 1);
  // A Blocker the check did not refute stays open.
  assert.deepEqual(outcomes(scanOf([...run('rv1', 1, REVIEWER, BLOCKER), ...run('nc1', 4, CHECKER(), 'CONFIRMED 1 — Upload.cs:9 the claim holds there'), say(REF, 8)])), [null], 'a confirmed Blocker stays open');
});

test('C: a checker launched before the note does not count, and a checker report alone adds no note', () => {
  const REF = 'NOTE 1: refuted — Upload.cs:9 the checker believes it is wrong here';
  // the checker starts at 1, the reviewer writes the note at 2, the checker's report arrives at 6
  const early = [...launch('nc1', 1, CHECKER()), ...run('rv1', 2, REVIEWER, GAP), handBack('nc1', 'REFUTED 1 — Upload.cs:9 the checker believes it is wrong here', 6), say(REF, 8)];
  assert.deepEqual(outcomes(scanOf(early)), [null]);
  assert.deepEqual(scanOf(run('nc1', 1, CHECKER(), 'REFUTED 1 — Upload.cs:9 the checker believes it is wrong here')).reviewNotes, []);
});

const REFV = 'NOTE 1: refuted — ar.json:12 already holds the key';
const checked = (report, extra = {}) => scanOf([...run('rv1', 1, REVIEWER, GAP), ...run('nc1', 4, { ...CHECKER(), ...extra }, report), say(REFV, 8)]);

test('C: a K number is not a note number, and evidence needs a file and line', () => {
  assert.deepEqual(outcomes(checked('BRIEF 3f2a\nREFUTED K1 — ar.json:12 already holds upload.errorTooBig, so the text is translated')), [null]);
  assert.deepEqual(outcomes(checked('REFUTED 1 — ............')), [null]);
  assert.deepEqual(outcomes(checked('REFUTED 1 — I believe this is not a real issue')), [null]);
});

test('C: the answer shapes the note-check helper accepts are accepted', () => {
  for (const line of ['`REFUTED 1 - tests/roles.test.ts:88 already saves a user with two roles`', 'REFUTED: 1 — src/queue.ts:44 takes the row with a guarded UPDATE',
    'REFUTED `1` — src/queue.ts:44 takes the row with a guarded UPDATE', '### REFUTED 1 — src/queue.ts:44 takes the row']) {
    assert.deepEqual(outcomes(checked(line)), ['refuted'], line);
  }
});

test('C: a hand-written checker prompt is still a checker, whatever its agent type', () => {
  const ok = 'REFUTED 1 — ar.json:12 already holds upload.errorTooBig, so the text is translated';
  assert.deepEqual(outcomes(checked(ok, { prompt: 'Seat: Note check before any fix. Read the brief' })), ['refuted']);
  assert.deepEqual(outcomes(checked(ok, { subagent_type: 'general-purpose', prompt: 'Seat: Note check, before any fix.' })), ['refuted']);
});

test('A: a git move or a formatter run is not the code edit', () => {
  const rep = run('rv1', 1, REVIEWER, GAP);
  for (const cmd of ['git pull', 'git checkout -b fix/notes', 'git switch -c x', 'git stash', 'git merge origin/staging', 'npx prettier --write src/a.ts', 'dotnet csharpier .']) {
    k++;
    assert.deepEqual(outcomes(scanOf([...rep, ...shell('g' + k, cmd, 'ok', 4), ...pass(5), say(FIXED, 6)])), [null], cmd);
  }
});

test('B: more FAIL verdict shapes, a side line, a BOM, and one Blocker per report', () => {
  const body = '\n\nNOTES:\nQuestion | a.ts:1 | closure trusts any claim | is that meant?\nEND NOTES';
  for (const head of ['1. RECOMMEND: FAIL', '**RECOMMEND:** FAIL', 'RECOMMEND: **FAIL**', '## RECOMMEND: FAIL', '> RECOMMEND: FAIL', '`RECOMMEND: FAIL`', '1) RECOMMEND: FAIL']) {
    assert.deepEqual(scanOf(run('rv1', 1, REVIEWER, head + body)).reviewNotes.map((n) => n.kind).filter((k) => k === 'Blocker'), ['Blocker'], head);
  }
  const side = scanOf(run('rv1', 1, REVIEWER, 'RECOMMEND: FAIL\n\nNOTES:\nEXTRA TEST | Upload.cs:9 | a 403 case for the other teacher | not covered\nEND NOTES'));
  assert.ok(side.reviewNotes.some((n) => n.kind === 'Blocker'), 'a side line does not hide the missing finding');
  const q = scanOf(run('rv1', 1, REVIEWER, 'RECOMMEND: FAIL\n\n[P1] a\n[P2] b\n\nShip with these open or not: you decide.'));
  assert.ok(q.reviewNotes.some((n) => n.kind === 'Blocker'));
  const rep = 'RECOMMEND: FAIL' + body;
  const base = run('rv1', 1, REVIEWER, 'RECOMMEND: PASS\n\nNOTES: none');
  const show = (id, text, n) => shell(id, 'cat codex-review.md', text, n);
  const bom = scanOf([...base, ...show('c1', '\uFEFFRECOMMEND: FAIL\n\nNOTES:\nBug | Upload.cs:9 | a teacher of school 2 | can read any file\nEND NOTES', 5)]);
  assert.deepEqual(bom.reviewNotes.map((n) => n.kind), ['Bug']);
  const twice = scanOf([...base, ...show('c1', rep, 5), ...show('c2', rep + '\n', 6)]);
  assert.deepEqual(twice.reviewNotes.map((n) => n.kind).filter((k) => k === 'Blocker'), ['Blocker']);
});

test('C: an incremental scan equals a from-zero scan across the closure steps', () => {
  const steps = [
    run('rv1', 1, REVIEWER, GAP),
    // 2026-11-18: the edit and the check come before the checker launch: an edit after it cancels the refutation.
    [...edit(3), ...pass(4), ...run('nc1', 5, CHECKER(), 'REFUTED 1 — ar.json:12 already holds upload.errorTooBig, so the text is translated')],
    [say('NOTE 1: refuted — ar.json:12 holds the key', 9)],
  ];
  const file = path.join(root, 'grow.jsonl');
  fs.writeFileSync(file, '');
  for (let i = 0; i < steps.length; i++) {
    fs.appendFileSync(file, lines(steps[i]));
    const inc = scan.scanTranscript(file);
    assert.deepEqual(inc, fullScan(file), 'step ' + (i + 1));
  }
  assert.deepEqual(outcomes(scan.scanTranscript(file)), ['refuted']);
  assert.equal(scan.scanTranscript(file).refutedNotes.length, 1);
});

// Retired 2026-11-30 (light path B task 1): the unread severity-tagged line Blocker (S1 tests) was a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).


// 2026-11-17 (S2): the checker's last verdict for a note wins while the note is open.
test('S2: a later CONFIRMED or UNSURE for a note withdraws its refutation (same report or a later run)', () => {
  const ev = 'ar.json:12 already holds upload.errorTooBig, so the text is translated';
  const gap = run('rv1', 1, REVIEWER, GAP);
  const take = (...answers) => scanOf([...gap, ...answers.flatMap((a, i) => run('nc' + i, 4 + i * 3, CHECKER(), a)), say(REFV, 20)]);
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev + '\nCONFIRMED 1 — Upload.cs:9 the text is still English')), [null], 'same report, CONFIRMED');
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev + '\n- UNSURE 1 — I could not open ar.json')), [null], 'same report, UNSURE');
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev, 'UNSURE 1 — the file was not readable')), [null], 'a later run');
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev, '**CONFIRMED 1** — Upload.cs:9 still English')), [null], 'a later run, bold');
  assert.match(take('REFUTED 1 — ' + ev + '\nCONFIRMED 1 — Upload.cs:9 real').reviewNotes[0].problem, /only a note the note check refuted/);
  assert.deepEqual(outcomes(take('CONFIRMED 1 — Upload.cs:9 real\nREFUTED 1 — ' + ev)), ['refuted'], 'the last verdict is REFUTED');
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev, 'CONFIRMED 1 — Upload.cs:9 real', 'REFUTED 1 — ' + ev)), ['refuted'], 'refuted again by a later run');
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev + '\nCONFIRMED 2 — Upload.cs:9 another note')), ['refuted'], 'another number does not withdraw');
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev + '\nCONFIRMED 3 files hold it')), ['refuted'], 'prose is no verdict');
});

// 2026-11-18 (user decision C4): this was "stays closed"; now a CONFIRMED of a newer checker launch reopens a note closed
// as refuted. A note closed by the user's words or as fixed stays closed (review-notes-refutation-binding.test.mjs).
test('S2: a note closed as refuted is reopened by a later CONFIRMED of a newer checker launch', () => {
  const ev = 'REFUTED 1 — ar.json:12 already holds upload.errorTooBig, so the text is translated';
  const r = scanOf([...run('rv1', 1, REVIEWER, GAP), ...run('nc1', 4, CHECKER(), ev), say(REFV, 8), ...run('nc2', 10, CHECKER(), 'CONFIRMED 1 — Upload.cs:9 real')]);
  assert.deepEqual(outcomes(r), [null]);
  assert.deepEqual(r.refutedNotes, []);
});

// 2026-11-17 (repair round): wider verdict spellings, the bare P tag, more tag spellings, label and count lines,
// and one verdict per checker run.
test('S2 repair: the verdict spellings the script reads also withdraw the refutation', () => {
  const ev = 'ar.json:12 already holds upload.errorTooBig, so the text is translated';
  const gap = run('rv1', 1, REVIEWER, GAP);
  const take = (...answers) => scanOf([...gap, ...answers.flatMap((a, i) => run('nc' + i, 4 + i * 3, CHECKER(), a)), say(REFV, 30)]);
  const later = ['**CONFIRMED** 1 — Upload.cs:9 the text is still English', 'CONFIRMED 1', 'CONFIRMED 1.', 'CONFIRMED 1 Upload.cs:9 the text is still English',
    'UNSURE 1 (I could not open ar.json)', 'UNSURE 1, I could not open ar.json', 'CONFIRMED 1 and 2 — both real', 'CONFIRMED 2 and 1 — both real', 'CONFIRMED 1 → Upload.cs:9 real',
    '**UNSURE**: 1 — could not open', 'UNSURE K1 — I could not open ar.json'];
  for (const l of later) {
    assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev + '\n' + l)), [null], 'same report: ' + l);
    assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev, l)), [null], 'later run: ' + l);
  }
  assert.deepEqual(outcomes(take('REFUTED 1 — ' + ev + '\nCONFIRMED 12 — Upload.cs:9 another note')), ['refuted'], 'note 12 is not note 1');
});

test('S2 repair: a second copy of an earlier checker run does not re-arm a refutation a later run withdrew', () => {
  const ev = 'REFUTED 1 — ar.json:12 already holds upload.errorTooBig, so the text is translated';
  const a = run('ncA', 4, CHECKER(), ev);
  const b = run('ncB', 8, CHECKER(), 'CONFIRMED 1 — Upload.cs:9 the text is still English');
  const r = scanOf([...run('rv1', 1, REVIEWER, GAP), a[0], a[1], a[2], ...b, a[3], say(REFV, 30)]);
  assert.deepEqual(outcomes(r), [null]);
});

// Retired 2026-11-30 (light path B task 1): severity-tag, place-line, label and count-line reading (S1 repair tests) was a free-text reading rule; only the NOTES block is read now (note-block.test.mjs).
