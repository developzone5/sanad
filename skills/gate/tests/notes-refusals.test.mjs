// 2026-12-07 (owner, speed part 2 task 4; test 9 problem 10): two refusals cost two failed calls each.
//  - `notes.mjs decide --kind mine` refused first for a missing --why, then again for --for: the first refusal names
//    every problem of the call, and the one right shape of the command.
//  - `notes.mjs answer` refused the past-five notes N4/N10 ("already closed (end-list)") though the owner had decided
//    them: a past-five note is answered with the owner's words, checked against a message the owner typed.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'notes-refusals-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (args) => {
  const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
};

let seq = 0;
const at = () => new Date(Date.UTC(2026, 11, 6, 11, 0, 0) + (++seq) * 1000).toISOString();
const msg = (role, content, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(), ...rest });
const call = (id, name, input) => msg('assistant', [{ type: 'tool_use', id, name, input }]);
const result = (id, content, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], toolUseResult ? { toolUseResult } : {});
const owner = (text) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(), origin: { kind: 'human' }, userType: 'external' });
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:';
function review(id, report) {
  return [
    call(id + '-call', 'Agent', { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.', run_in_background: true }),
    result(id + '-call', 'Async agent launched successfully.', { isAsync: true, status: 'async_launched', agentId: id }),
    { type: 'attachment', timestamp: at(), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true, origin: { kind: 'peer', from: id, senderTaskId: id, name: 'independent-reviewer' },
      prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } },
  ];
}
const gaps = (k) => Array.from({ length: k }, (_, i) => `Gap | src/a${i + 1}.ts:${i + 1} | input ${i + 1} | result ${i + 1}`);
// Seven notes under a capped block: N6 and N7 are past the five (the end list), as N4 and N10 were in test 9.
function session(...after) {
  const file = path.join(root, `s${++seq}.jsonl`);
  const entries = [owner('go'), ...review('r1', ['RECOMMEND: FAIL', '', 'NOTES (max 5):', ...gaps(7), 'END NOTES', ''].join('\n')), ...after];
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
}
const notesDir = () => { const d = path.join(root, `notes-${++seq}`); fs.mkdirSync(d, { recursive: true }); return d; };

test('decide --kind mine names every problem of the call in its first refusal, with the right shape', () => {
  const notes = notesDir();
  // Test 9's first call: no --why. Its second: --for. One call with both gets one refusal that names both.
  const r = run(['decide', '--kind', 'mine', '--words', 'one shared role helper', '--for', 'N2', '--notes', notes]);
  assert.equal(r.status, 2, r.out + r.err);
  assert.match(r.err, /needs --why "<the reason>"/);
  assert.match(r.err, /--kind mine closes no note: drop --for/);
  assert.match(r.err, /decide --kind mine --words "<the choice>" --why "<the reason>" --notes <dir>/);
  // A call with no --why alone already shows the whole right shape, so the second try is right.
  const noWhy = run(['decide', '--kind', 'mine', '--words', 'one shared role helper', '--notes', notes]);
  assert.equal(noWhy.status, 2);
  assert.match(noWhy.err, /decide --kind mine --words "<the choice>" --why "<the reason>" --notes <dir>/);
  assert.equal(fs.existsSync(path.join(notes, 'decisions.json')), false, 'nothing is written on a refusal');
  const ok = run(['decide', '--kind', 'mine', '--words', 'one shared role helper', '--why', 'one list keeps every screen the same', '--notes', notes]);
  assert.equal(ok.status, 0, ok.out + ok.err);
});

test('a past-five note the owner decided is answered with the owner\'s words', () => {
  const file = session(owner('all as recommended'));
  const r = run(['answer', '--user', 'N6,N7', '--words', 'all as recommended', '--transcript', file]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /^NOTE 6: user — "all as recommended"$/m);
  assert.match(r.out, /^NOTE 7: user — "all as recommended"$/m);
  assert.doesNotMatch(r.err, /already closed/);
});

test('a past-five note answered through the owner\'s saved decision', () => {
  const file = session(owner('accepted as done'));
  const notes = notesDir();
  const d = run(['decide', '--kind', 'note', '--for', 'N6', '--words', 'accepted as done', '--notes', notes, '--transcript', file]);
  assert.equal(d.status, 0, d.out + d.err);
  const r = run(['answer', '--user', 'N6', '--decision', 'D1', '--notes', notes, '--transcript', file]);
  assert.equal(r.status, 0, r.out + r.err);
  assert.match(r.out, /^NOTE 6: user — "accepted as done"$/m);
});

test('a past-five note is not answered with words the owner never typed, nor as fixed or refuted', () => {
  const file = session(owner('go on please'));
  const words = run(['answer', '--user', 'N6', '--words', 'all as recommended', '--transcript', file]);
  assert.equal(words.status, 1, words.out + words.err);
  assert.doesNotMatch(words.out, /NOTE 6:/);
  assert.match(words.err, /STILL OPEN: NOTE 6 — .*owner/);
  const fixed = run(['answer', '--fixed', 'N6', '--what', 'a6.ts reads the input now; a6.test.ts checks it', '--transcript', file]);
  assert.equal(fixed.status, 1);
  assert.match(fixed.err, /STILL OPEN: NOTE 6 — .*end list.*--user/);
});

// Task 3 (test 9 problem 8): a fixed note with no red run on the reviewed code gets the exact proof-tool command, never a probe.
test('answer --fixed names the red run of a fixed note that has none on the reviewed code', () => {
  const notes = notesDir();
  const report = path.join(notes, 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: FAIL', '', 'NOTES:', ...gaps(2), 'END NOTES', ''].join('\n'));
  const pin = 'a'.repeat(40);
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: pin, tree: pin, mergeBase: pin, seats: [], frozen: '', at: '2026-12-07T07:00:00.000Z', round: 1 }] }));
  const what = ['--what', 'a1.ts reads the input now; a1.test.ts checks it'];
  const r = run(['answer', '--fixed', 'N1,N2', ...what, '--reports', report, '--notes', notes]);
  // 2026-12-22 (1.6.5): one command for both.
  assert.match(r.err, /^RED RUN — NOTES 1, 2 have no red run on the reviewed code \(.*never stash or revert a fix by hand\): node \S+note-check\.mjs --red N1 --test "<the title of its test>" --red N2 --test "<the title of its test>" --notes \S+$/m);
  // 2026-12-22 (third read of 1.6.5): a run that names no round needs a time after its round began.
  fs.writeFileSync(path.join(notes, 'note-red.json'), JSON.stringify({ version: 1, runs: [{ notes: [1], pin, files: ['a1.ts'], tests: ['t'], log: 'x', at: '2026-12-07T08:00:00.000Z' }] }));
  const one = run(['answer', '--fixed', 'N1,N2', ...what, '--reports', report, '--notes', notes]);
  assert.match(one.err, /^RED RUN — NOTE 2 has no red run .*--red N2 --test /m);
  assert.doesNotMatch(one.err, /RED RUN — NOTE 1 /);
});

// Review round 1 (2026-12-07): the owner's words for a past-five note count only when typed after the note was given;
// and one owner reply can close a Question and a past-five note together.
const longNotes = () => ['Question | T1 | the old label on the profile page | keep it or drop it?', ...gaps(4),
  'Gap | src/a6.ts:6 | a saved role of seven on the settings page | the label shows the raw number'];
function sessionLong(before, ...after) {
  const file = path.join(root, `s${++seq}.jsonl`);
  const entries = [owner('go'), ...before, ...review('r1', ['RECOMMEND: FAIL', '', 'NOTES (max 5):', ...longNotes(), 'END NOTES', ''].join('\n')), ...after];
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
}
test('review round 1: words the owner typed before the past-five note was given do not answer it', () => {
  const early = sessionLong([owner('all as recommended')]);
  const r = run(['answer', '--user', 'N6', '--words', 'all as recommended', '--transcript', early]);
  assert.equal(r.status, 1, r.out + r.err);
  assert.doesNotMatch(r.out, /NOTE 6:/);
  const late = sessionLong([], owner('all as recommended'));
  const ok = run(['answer', '--user', 'N6', '--words', 'all as recommended', '--transcript', late]);
  assert.equal(ok.status, 0, ok.out + ok.err);
  assert.match(ok.out, /^NOTE 6: user — "all as recommended"$/m);
});
test('review round 1: one owner reply decides a Question and a past-five note together', () => {
  const file = sessionLong([], owner('drop the old label and show role names'));
  const notes = notesDir();
  const d = run(['decide', '--kind', 'note', '--for', 'N1,N6', '--words', 'drop the old label and show role names', '--notes', notes, '--transcript', file]);
  assert.equal(d.status, 0, d.out + d.err);
});
