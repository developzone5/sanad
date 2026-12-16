// 2026-12-15 (owner, 1.5.0 item 28): "Today one push took three questions. Sanad asked "push?", I said yes, then the
// guard blocked the push because two leftover review notes needed an independent check, and it asked me again. Rule:
// every check the push needs runs before the owner is asked. The owner is asked once, with everything already checked."
// `sanad.mjs push-check` runs the push guard itself, with its dry-run marker, on the very push it prints. Here:
//  1. the dry run and the guard agree on fake states (real git, real guard processes, fake session logs);
//  2. push-check prints each missing check with its command, or "PUSH CHECK: ready — ask the owner once";
//  3. the walk: one push from "the checks are done" to "pushed", with exactly one owner question, a plain "yes", and
//     a push the guard lets through on the first try.
// Every folder is a fresh temp folder (realpath: on macOS os.tmpdir() is a /var symlink); SANAD_STATE_DIR points into
// it before anything runs, so no real session, state or lock folder is read or written. The "remote" is a bare
// repository in the same temp folder: no network.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-one-push-')));
process.env.SANAD_STATE_DIR = path.join(scratch, 'state');
fs.mkdirSync(process.env.SANAD_STATE_DIR, { recursive: true });
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.resolve(here, '..', 'scripts');
// A file URL, so Windows (a path such as C:\...) loads the module too.
const sanad = await import(pathToFileURL(path.join(SCRIPTS, 'sanad.mjs')).href);
const PUSH_READY = 'PUSH CHECK: ready — ask the owner once';
// Before item 28 these do not exist: each test then fails on its assertion, not on a TypeError.
const pushCheck = (...a) => { assert.equal(typeof sanad.pushCheck, 'function', 'sanad.mjs has the push-check command'); return sanad.pushCheck(...a); };
const askPushGuard = (...a) => { assert.equal(typeof sanad.askPushGuard, 'function', 'sanad.mjs asks the push guard for a dry run'); return sanad.askPushGuard(...a); };
const { runCommand } = await import(pathToFileURL(path.join(SCRIPTS, 'evidence.mjs')).href);
const { goApproves } = await import(pathToFileURL(path.join(SCRIPTS, 'lines.mjs')).href);

const EVIDENCE_JS = path.join(SCRIPTS, 'evidence.mjs').replace(/\\/g, '/');
const EVIDENCE = 'node ' + (/\s/.test(EVIDENCE_JS) ? '"' + EVIDENCE_JS + '"' : EVIDENCE_JS);
const msg = (role, content) => ({ type: role, message: { role, content } });
const say = (text) => msg('assistant', [{ type: 'text', text }]);
const call = (id, command) => msg('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }]);
const result = (id, content) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }]);
let runs = 0;
// A completed independent reviewer run as the host records it (as in hooks/tests/publishing.test.mjs).
const reviewerRun = (id = 'reviewer' + (++runs)) => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: id + '-call', name: 'Agent', input: { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.' } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id + '-call', content: 'Async agent launched successfully.', is_error: false }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: id } },
  { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<status>completed</status>\n<summary>Agent "Independent review" completed</summary>\n</task-notification>' } },
];

// One fixture: a feature branch with one code change, an integration branch on the "remote", a bare remote.
const repo = path.join(scratch, 'repo');
const bare = path.join(scratch, 'origin.git');
const git = (args, cwd = repo) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
fs.mkdirSync(repo);
fs.mkdirSync(bare);
git(['init', '-q', '--bare'], bare);
git(['init', '-q']);
git(['symbolic-ref', 'HEAD', 'refs/heads/staging']);                  // old git has no --initial-branch
git(['config', 'user.name', 'developzone5']); git(['config', 'user.email', '65265330+developzone5@users.noreply.github.com']);
git(['config', 'core.autocrlf', 'false']); git(['config', 'commit.gpgsign', 'false']);
fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture only.\n');
git(['add', '--', 'README.md']); git(['commit', '-q', '-m', 'test: baseline']);
git(['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
git(['push', '-q', 'origin', 'staging']);
git(['checkout', '-q', '-b', 'feature/one']);
fs.mkdirSync(path.join(repo, 'src'));
fs.writeFileSync(path.join(repo, 'src', 'App.ts'), 'export const route = "/teacher/materials";\n');
git(['add', '--', 'src/App.ts']); git(['commit', '-q', '-m', 'feat: one change']);
const top = git(['rev-parse', '--show-toplevel']).replace(/\\/g, '/');

// The session log of each state, built from a real evidence receipt of this exact tree.
const check = await runCommand({ executable: process.execPath, args: ['--check', 'src/App.ts'], cwd: repo, outputRoot: path.join(scratch, 'checks') });
assert.equal(check.status, 'passed', JSON.stringify(check));
// The session's own edit of the file comes first (the review record names the repository of the last edit).
const edited = [msg('assistant', [{ type: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: path.join(repo, 'src', 'App.ts'), old_string: 'materials', new_string: 'materials' } }]), result('edit', 'File edited successfully.')];
const bound = [...edited, call('bound', EVIDENCE + ' --spec fixture.json'), result('bound', 'CHECK_COMPLETED ' + JSON.stringify(check))];
const STATES = {
  'nothing checked': [...edited],
  'evidence only': [...bound],
  'reviewed, no gate line': [...bound, ...reviewerRun(), say('REVIEW: PASS')],
  'every check done': [...bound, ...reviewerRun(), say('REVIEW: PASS'), say('GATE: PASS')],
};
let logs = 0;
function logOf(entries) {
  const file = path.join(scratch, 'logs', `session-${++logs}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}
// 2026-12-16 (Codex review PR 113, family 21): the handed push pushes the commit id the guard judged, then a second line
// sets the upstream the PR check reads; `push -u origin <branch>` is gone. The branch has one commit: nothing is folded.
const HEAD_ID = git(['rev-parse', 'HEAD']);
const PUSH = `git -C ${top} push origin ${HEAD_ID}:refs/heads/feature/one`;
const UPSTREAM = `git -C ${top} branch --set-upstream-to=origin/feature/one feature/one`;
// The label before a check's command: "Run" only for a command the guard marks runnable as written (hooks builder).
const LABELED = /^PUSH CHECK: .+ — .+\. (?:Run|Next|Command form \(fill in each <…> first\)|Command): .+/;
/** The guard as the host runs it: no marker. */
function hostGuard(command, transcriptPath) {
  const input = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: top, transcript_path: transcriptPath, session_id: path.basename(transcriptPath, '.jsonl'), tool_input: { command } };
  const out = cp.execFileSync(process.execPath, [path.resolve(SCRIPTS, '..', '..', '..', 'hooks', 'policy-guard.js')], { cwd: top, input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: 60000 }).trim();
  const h = out ? JSON.parse(out).hookSpecificOutput : {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}
async function runPushCheck(transcriptPath, extra = []) {
  const lines = [];
  const code = await pushCheck(['--repo', top, '--base', 'staging', '--session-log', transcriptPath, ...extra], (l) => lines.push(l));
  return { code, lines, text: lines.join('\n') };
}

// ---- 1. the dry run and the guard agree ---------------------------------------------------------------------------

for (const [name, entries] of Object.entries(STATES)) {
  test(`[item 28] ${name}: the dry run gives the guard's own answer`, () => {
    const tp = logOf(entries);
    const dry = askPushGuard({ command: PUSH, cwd: top, transcriptPath: tp });
    const host = hostGuard(PUSH, tp);
    assert.equal(dry.decision, host.decision, dry.reason + ' | ' + host.reason);
    assert.equal(dry.reason, host.reason);
    assert.equal(dry.decision, name === 'every check done' ? 'allow' : 'deny');
    if (dry.decision === 'deny') assert.ok(dry.checks.length >= 1 && dry.checks.every((c) => c.command && c.check && c.state), JSON.stringify(dry.checks));
  });
}

test('[item 28] the dry run writes no review record; the push the guard lets through still writes it', () => {
  const tp = logOf(STATES['every check done']);
  const records = path.join(process.env.SANAD_STATE_DIR, 'review-records.json');
  fs.rmSync(records, { force: true });
  assert.equal(askPushGuard({ command: PUSH, cwd: top, transcriptPath: tp }).decision, 'allow');
  assert.equal(fs.existsSync(records), false, 'a dry run records nothing');
  assert.equal(hostGuard(PUSH, tp).decision, 'allow');
  assert.equal(fs.existsSync(records), true, 'the host\'s own call records the accepted review, as before');
});

// ---- 2. what push-check prints ----------------------------------------------------------------------------------

test('[item 28] not ready: one line per missing check, each with its command; the owner is not asked', async () => {
  const { code, lines, text } = await runPushCheck(logOf(STATES['evidence only']));
  assert.equal(code, 1, text);
  assert.ok(!text.includes(PUSH_READY), text);
  assert.match(lines[1], /^PUSH CHECK: not ready — \d+ thing\(s\) left\. Run each command below yourself, then run this push-check again; ask the owner nothing until it says ready\.$/);
  const left = lines.slice(2);
  assert.ok(left.length >= 2, text);
  // 2026-12-16 (Codex review PR 113, hooks builder): each line names its command; "Run:" only for one runnable as written.
  for (const l of left) assert.match(l, LABELED);
  assert.ok(left.some((l) => /the review line `REVIEW: PASS`/.test(l) && /notes\.mjs verdict --review/.test(l)), text);
  assert.ok(left.some((l) => /the gate line `GATE: PASS`/.test(l) && /notes\.mjs verdict --gate/.test(l)), text);
  assert.ok(left.some((l) => /independent reviewer run/.test(l) && /review-brief\.mjs --pin/.test(l)), text);
});

test('[item 28] ready: the exact push and draft PR commands, and the one line that allows the owner question', async () => {
  const { code, lines, text } = await runPushCheck(logOf(STATES['every check done']));
  assert.equal(sanad.PUSH_READY, PUSH_READY, 'the ready line is the one the ship page names');
  assert.equal(code, 0, text);
  assert.ok(lines.includes(PUSH_READY), text);
  assert.ok(lines.includes('PUSH COMMAND: ' + PUSH), text);
  // 2026-12-16 (Codex review PR 113, family 21): the push, then the upstream, then the PR, in that order.
  assert.ok(lines.includes('UPSTREAM COMMAND: ' + UPSTREAM), text);
  assert.ok(lines.indexOf('PUSH COMMAND: ' + PUSH) < lines.indexOf('UPSTREAM COMMAND: ' + UPSTREAM), text);
  assert.ok(lines.includes(`PR COMMAND: cd ${top} && gh pr create --draft --base staging --title "<the PR title>" --body-file <the PR text file>`), text);
  assert.ok(lines.indexOf('UPSTREAM COMMAND: ' + UPSTREAM) < lines.findIndex((l) => l.startsWith('PR COMMAND: ')), text);
  // The task's base ref (as the step line passes it) names the same PR base.
  const ref = await runPushCheck(logOf(STATES['every check done']), ['--base', 'origin/staging']);
  assert.equal(ref.code, 0, ref.text);
  assert.ok(ref.lines.includes(`PR COMMAND: cd ${top} && gh pr create --draft --base staging --title "<the PR title>" --body-file <the PR text file>`), ref.text);
});

test('[item 28] leftover review notes are among what push-check names, with the note check command', async () => {
  // The guard's own answer for open notes is covered in hooks/tests/v15-guard-messages.test.mjs; here push-check must
  // pass every check of that answer on, so the note check runs before the owner is asked.
  const noteCheck = 'node /p/skills/gate/scripts/note-check.mjs --brief --notes /n --reports /n/review-codex.md --repo /r';
  const answer = 'node /p/skills/gate/scripts/notes.mjs answer --refuted N4 --repo /r';
  const guard = () => ({ decision: 'deny', reason: 'Blocked by policy-guard: a reviewer note has no outcome yet, so this cannot be published. Check: …', denied: ['a reviewer note has no outcome yet, so this cannot be published. Check: …'], asked: [],
    // 2026-12-16 (Codex review PR 113, hooks builder): "Run:" only for a check the guard marks run: true; else "Command:".
    checks: [{ kind: 'notes', check: 'an outcome for reviewer notes N2, N3', state: 'open', command: noteCheck, after: 'launch its LAUNCH line', run: true }, { kind: 'notes-answer', check: 'the answer line of refuted note N4', state: 'refuted by the note check, not answered yet', command: answer, after: '' }] });
  const lines = [];
  const code = await pushCheck(['--repo', top, '--session-log', logOf([])], (l) => lines.push(l), { guard });
  assert.equal(code, 1);
  assert.ok(lines.includes(`PUSH CHECK: open — an outcome for reviewer notes N2, N3. Run: ${noteCheck} (launch its LAUNCH line)`), lines.join('\n'));
  assert.ok(lines.includes(`PUSH CHECK: refuted by the note check, not answered yet — the answer line of refuted note N4. Command: ${answer}`), lines.join('\n'));
  assert.ok(!lines.includes(PUSH_READY));
});

test('[item 28] a refusal that is no check (the push target) is shown as the guard wrote it, never as ready', async () => {
  const lines = [];
  const code = await pushCheck(['--repo', top, '--session-log', logOf([])], (l) => lines.push(l), { guard: () => ({ decision: 'deny', reason: 'Blocked by policy-guard: push target `main` — never push to it.', denied: ['push target `main` — never push to it.'], asked: [], checks: [] }) });
  assert.equal(code, 1);
  assert.ok(lines.includes('PUSH CHECK: refused — push target `main` — never push to it.'), lines.join('\n'));
  const broken = [];
  assert.equal(await pushCheck(['--repo', top, '--session-log', logOf([])], (l) => broken.push(l), { guard: () => ({ decision: 'error', reason: 'the push guard could not finish (exit 1)', checks: [], denied: [], asked: [] }) }), 3);
  assert.ok(!broken.includes(PUSH_READY));
});

// ---- 3. the walk ------------------------------------------------------------------------------------------------
// One push, from "the checks are done" to "pushed", as Sanad does it: push-check; while it is not ready, run each
// command it names (here the fake of that command: the session-log lines it produces) and push-check again; then ask
// the owner ONE question, read the answer with the repository's own approval reader (lines.mjs goApproves), and run
// the printed push, which the host's guard must let through on the first try.
// To add a walk (item 29: add yours here), push one more object on WALKS: `log` the session log it starts from, `owner`
// the owner's answers in order, `fakes` [pattern of a printed command, the session-log entries that command produces].
const WALKS = [
  { id: 'every check done', log: STATES['every check done'], owner: ['yes'], fakes: [] },
  { id: 'the gate line still owed', log: STATES['reviewed, no gate line'], owner: ['yes'], fakes: [[/notes\.mjs verdict --gate/, [say('GATE: PASS')]]] },
  // 2026-12-15 (owner, 1.5.0 item 29): the push question is Sanad's own yes/no question, saved just before it is asked
  // (notes.mjs ask-yn); the owner's plain "yes", his whole newest typed message right after it, is a full answer, recorded
  // with the question (notes.mjs yes-no). `answer` runs at the owner question: it returns his words once the tool took them.
  { id: 'the push question answered by a plain "yes" through the saved yes/no question', log: STATES['every check done'], owner: ['yes'], fakes: [],
    answer: async ({ said, transcriptPath }) => {
      const notesTool = path.join(SCRIPTS, 'notes.mjs');
      const notes = fs.mkdtempSync(path.join(scratch, 'yes-no-'));
      const question = 'Pushing feature/one → PR base staging. Approve?';
      const node = (args) => cp.spawnSync(process.execPath, [notesTool, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
      const asked = node(['ask-yn', '--question', question, '--notes', notes]);
      assert.equal(asked.status, 0, asked.stdout + asked.stderr);
      const before = transcriptPath ? fs.readFileSync(transcriptPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      // 2026-12-16 (Codex review PR 113, family 28): the reply counts only when the log places it after the question was
      // saved (its timestamp), so the question and the reply carry the time they were written, as the host's log does.
      const at = new Date().toISOString();
      const log = logOf([...before, { ...say('What changed: one route.\nHow it was checked: GATE: PASS.\nRisk: low.\n' + question), timestamp: at }, { ...msg('user', said), timestamp: at }]);
      const got = node(['yes-no', '--words', said, '--notes', notes, '--transcript', log]);
      assert.equal(got.status, 0, 'the plain yes is a full answer: ' + got.stdout + got.stderr);
      assert.match(got.stdout, /^YES\/NO: yes — the owner's answer to "Pushing feature\/one → PR base staging\. Approve\?"/m);
      const record = JSON.parse(fs.readFileSync(path.join(notes, 'yes-no.json'), 'utf8'));
      assert.deepEqual(record.answers.map((a) => [a.question, a.answer, a.words]), [[question, 'yes', said]]);
      return said;
    } },
];

async function walk(w) {
  const entries = [...w.log];
  const owner = [...w.owner];
  let questions = 0, guardRefusals = 0;
  for (let round = 0; round < 5; round++) {
    const tp = logOf(entries);
    const pc = await runPushCheck(tp);
    if (pc.code === 1) {
      // 2026-12-16 (Codex review PR 113, hooks builder): every check line, whatever label its command has.
      for (const line of pc.lines.filter((l) => LABELED.test(l) && !/^PUSH CHECK: not ready/.test(l))) {
        const fake = w.fakes.find(([re]) => re.test(line));
        assert.ok(fake, 'the walk has no fake for: ' + line);
        entries.push(...fake[1]);
      }
      continue;
    }
    assert.equal(pc.code, 0, pc.text);
    assert.ok(pc.lines.includes(PUSH_READY), pc.text);
    questions++;                                                 // "Push feature/one → PR base staging?"
    const said = owner.shift();
    // 2026-12-15 (owner, 1.5.0 item 29): a walk with `answer` reads the owner's reply through the saved yes/no question.
    if (w.answer) assert.equal(await w.answer({ said, transcriptPath: tp }), said);
    assert.ok(goApproves(said), `the owner's "${said}" is a plain go`);
    const push = pc.lines.find((l) => l.startsWith('PUSH COMMAND: ')).slice('PUSH COMMAND: '.length);
    const host = hostGuard(push, tp);
    if (host.decision !== 'allow') guardRefusals++;
    assert.equal(host.decision, 'allow', 'the guard lets the push through on the first try: ' + host.reason);
    assert.equal(push, PUSH);
    // 2026-12-16 (Codex review PR 113, family 21): the printed commands, run in order: the push of the id, then the
    // upstream line (before gh pr create, whose check reads @{u}).
    const upstream = pc.lines.find((l) => l.startsWith('UPSTREAM COMMAND: ')).slice('UPSTREAM COMMAND: '.length);
    assert.equal(upstream, UPSTREAM);
    const run = (command) => { const w = command.split(' '); assert.deepEqual(w.slice(0, 3), ['git', '-C', top], command); git(w.slice(3)); };
    run(push);
    run(upstream);
    assert.equal(git(['rev-parse', '@{u}']), HEAD_ID, 'the upstream the PR check reads is the pushed commit');
    return { questions, guardRefusals, rounds: round + 1 };
  }
  assert.fail('push-check never became ready');
}

for (const w of WALKS) {
  test(`[item 28] walk — ${w.id}: one owner question, a plain "yes", and the push passes the guard on the first try`, async () => {
    // Each walk starts with the branch not on the remote yet.
    try { git(['push', '-q', 'origin', '--delete', 'feature/one']); } catch { /* not there yet */ }
    try { git(['branch', '--unset-upstream']); } catch { /* none yet */ }
    const done = await walk(w);
    assert.equal(done.questions, 1, 'the owner is asked exactly once');
    assert.equal(done.guardRefusals, 0);
    assert.equal(git(['rev-parse', 'refs/heads/feature/one'], bare), git(['rev-parse', 'HEAD']), 'pushed: the remote branch is HEAD');
  });
}
