import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 28, wave 2 gaps): two places still took a yes the approved rule refuses.
//   1. notes.mjs lastReply kept the assistant's question across an owner message: Sanad's "Push it now?", then the owner's
//      "wait, change the title first", then his "yes" was recorded as the yes to "Push it now?". An owner message now
//      clears the question: the message JUST before his reply must end with the saved question. The same reader serves
//      ownerAnswered (sanad.mjs ci-answer), so the CI answer follows the same rule, in a Claude log and a Codex log.
//   2. lines.mjs --drop T<n> --go "<yes word>" dropped a "background, no check" line with no session-log check. It now
//      runs the same check as the --words drop (notes.mjs shortWordsRefusal): not sure drops nothing (NOT SURE).
// Every folder, repository and session log is a fresh temp one; no real session, notes folder or git setting is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as notesModule from '../scripts/notes.mjs';
import { withoutGit } from './safe-env.mjs';
const m = new Proxy(notesModule, { get: (t, k) => { assert.ok(typeof k !== 'string' || k in t, `notes.mjs exports ${String(k)}`); return t[k]; } });

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-yes-reset-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const gitconfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitconfig, '');
process.env.SANAD_PROJECTS_DIR = empty;
process.env.SANAD_CODEX_DIR = empty;
delete process.env.CLAUDE_CODE_SESSION_ID;
const baseEnv = { ...withoutGit(process.env), GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' };
const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
const node = (file, args, env = baseEnv) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });

// Times after the question is saved (now), so the order is the real one.
let base = Date.now() + 2000;
const at = (n) => new Date(base + n * 1000).toISOString();
const say = (text, n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(n) });
const userSays = (text, n) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(n), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
let made = 0;
const writeLog = (file, entries) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join('')); return file; };
const session = (entries) => writeLog(path.join(root, `session-${++made}.jsonl`), entries);

// 2026-12-16 (Codex review PR 113, family 28, round 2): the go takes only a question saved for the plan (ask-yn --for).
const saved = (q, forWhat) => {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const r = node('notes.mjs', ['ask-yn', '--question', q, ...(forWhat ? ['--for', forWhat] : []), '--notes', d]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  base = Date.now() + 2000;
  return d;
};
const yesNo = (d, log) => node('notes.mjs', ['yes-no', '--words', 'yes', '--notes', d, '--transcript', log]);

const PUSH = 'Push it now?';
const BRIEF = 'What changed: one route.\nRisk: low.\n' + PUSH;

test('[gap 1] an owner message between the question and his "yes": not sure, exit 1, nothing recorded', () => {
  const d = saved(PUSH);
  const r = yesNo(d, session([say(BRIEF, 1), userSays('wait, change the title first', 2), userSays('yes', 3)]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^YES\/NO: not recorded — /m);
  assert.equal(m.readYesNo(d).answers.length, 0);
  // The same three turns through the short-reply check (lines --drop, one-job --keep, size --down): refused.
  const d2 = saved(PUSH);
  assert.notEqual(m.shortWordsRefusal('yes', { notes: d2, transcript: session([say(BRIEF, 1), userSays('wait, change the title first', 2), userSays('yes', 3)]) }), '');
  assert.equal(m.readYesNo(d2).answers.length, 0);
});

test('[gap 1] the plain case still holds: the question, then his "yes" (and the question asked again after his other message)', () => {
  const d = saved(PUSH);
  const r = yesNo(d, session([say(BRIEF, 1), userSays('yes', 2)]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(m.readYesNo(d).answers.length, 1);
  assert.equal(m.readYesNo(d).answers[0].question, PUSH);
  // He asked for a change, Sanad asked again, he said yes: the message just before his yes ends with the question.
  // 2026-12-16 (Codex review PR 113, family 28, round 2): the question asked again is saved again, after his message.
  const d2 = saved(PUSH);
  const before = (e, ms) => ({ ...e, timestamp: new Date(Date.parse(m.readYesNo(d2).asked[0].at) - ms).toISOString() });
  const again = yesNo(d2, session([before(say(BRIEF, 0), 120000), before(userSays('wait, change the title first', 0), 60000), say('Title changed.\n' + PUSH, 3), userSays('yes', 4)]));
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(m.readYesNo(d2).answers.length, 1);
});

// ownerAnswered / sanad.mjs ci-answer: a git repository of its own, its session logs in the test's own folders.
const CI_QUESTION = "Does this repository's CI run the full test suite on every pull request? yes or no";
let repos = 0;
function ciRepo() {
  const dir = path.join(root, 'ci-' + (++repos));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const r = spawnSync('git', ['init', '-q', '-b', 'base'], { cwd: repo, encoding: 'utf8', windowsHide: true, env: baseEnv });
  assert.equal(r.status, 0, r.stderr);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8', windowsHide: true, env: baseEnv }).stdout.trim();
  const env = { ...baseEnv, SANAD_PROJECTS_DIR: path.join(dir, 'projects'), SANAD_CODEX_DIR: path.join(dir, 'codex') };
  return { dir, repo, top, env };
}
const claudeLog = (fx, entries) => writeLog(path.join(fx.env.SANAD_PROJECTS_DIR, path.resolve(fx.top).replace(/[^A-Za-z0-9]/g, '-'), 'session.jsonl'), entries);
const codexLog = (fx, turns) => writeLog(path.join(fx.env.SANAD_CODEX_DIR, 'sessions', '2026', '12', '16', 'rollout-2026-12-16T08-00-00-a.jsonl'), [
  { type: 'session_meta', payload: { cwd: path.resolve(fx.top), source: 'cli' } },
  ...turns.map((t) => (t.owner !== undefined
    ? { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: t.owner }] } } }
    : { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text: t.says }] } } })),
]);
const localAnswer = (fx) => spawnSync('git', ['config', '--local', '--get', 'sanad.suiteInCi'], { cwd: fx.repo, encoding: 'utf8', windowsHide: true, env: baseEnv }).stdout.trim();
const ciAnswer = (fx, words) => { const r = node('sanad.mjs', ['ci-answer', '--repo', fx.repo, '--words', words], fx.env); return { code: r.status, out: r.stdout + r.stderr }; };
// ownerAnswered read in this process, with the repository's own log folders.
function answered(fx, words) {
  const was = [process.env.SANAD_PROJECTS_DIR, process.env.SANAD_CODEX_DIR];
  process.env.SANAD_PROJECTS_DIR = fx.env.SANAD_PROJECTS_DIR;
  process.env.SANAD_CODEX_DIR = fx.env.SANAD_CODEX_DIR;
  try { return m.ownerAnswered(words, CI_QUESTION, fx.top); } finally { [process.env.SANAD_PROJECTS_DIR, process.env.SANAD_CODEX_DIR] = was; }
}

test('[gap 1] ownerAnswered and ci-answer: an owner message between the CI question and his "yes" saves nothing', () => {
  // Claude log.
  let fx = ciRepo();
  claudeLog(fx, [say(CI_QUESTION, 1), userSays('what does full suite mean here?', 2), userSays('yes', 3)]);
  assert.equal(answered(fx, 'yes'), false, 'Claude log: the yes follows his own message, not the question');
  let r = ciAnswer(fx, 'yes');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /CI ANSWER: not saved — /);
  assert.equal(localAnswer(fx), '');
  // Codex log.
  fx = ciRepo();
  codexLog(fx, [{ says: CI_QUESTION }, { owner: 'what does full suite mean here?' }, { owner: 'yes' }]);
  assert.equal(answered(fx, 'yes'), false, 'Codex log: the yes follows his own message, not the question');
  r = ciAnswer(fx, 'yes');
  assert.equal(r.code, 2, r.out);
  assert.equal(localAnswer(fx), '');
});

test('[gap 1] ownerAnswered and ci-answer: the plain case, the CI question then his "yes", is still saved', () => {
  let fx = ciRepo();
  claudeLog(fx, [userSays('fix it', 0), say(CI_QUESTION, 1), userSays('yes', 2)]);
  assert.equal(answered(fx, 'yes'), true);
  let r = ciAnswer(fx, 'yes');
  assert.equal(r.code, 0, r.out);
  assert.equal(localAnswer(fx), 'yes');
  fx = ciRepo();
  codexLog(fx, [{ owner: 'fix it' }, { says: CI_QUESTION }, { owner: 'no' }]);
  assert.equal(answered(fx, 'no'), true);
  r = ciAnswer(fx, 'no');
  assert.equal(r.code, 0, r.out);
  assert.equal(localAnswer(fx), 'no');
});

// lines.mjs --drop T<n> --go "<yes word>": the owner's go on the plan, checked as the --words drop is.
const GO = 'Go with this plan?';
const PLAN = 'The plan:\nT2: background, no check\n' + GO;
const LINES = '# Lines\n\nT1. Fix the title\nT2. The page was made in 2020\n';
const linesOf = (d) => fs.readFileSync(path.join(d, 'lines.md'), 'utf8');
const dropGo = (d, go, log) => node('lines.mjs', ['--drop', 'T2', '--go', go, '--notes', d, ...(log ? ['--transcript', log] : [])]);

test('[gap 2] --drop --go with no session-log check is NOT SURE: nothing is dropped, one plain NOT SURE line', () => {
  const cases = {
    'no session log at all': () => { const d = saved(GO, 'plan'); return { d, log: '' }; },
    'no saved question': () => { const d = fs.mkdtempSync(path.join(root, 'notes-')); base = Date.now() + 2000; return { d, log: session([say(PLAN, 1), userSays('yes', 2)]) }; },
    'his yes came after another message of his': () => { const d = saved(GO, 'plan'); return { d, log: session([say(PLAN, 1), userSays('keep T2 for now', 2), userSays('yes', 3)]) }; },
    'his newest message is no yes': () => { const d = saved(GO, 'plan'); return { d, log: session([say(PLAN, 1), userSays('wait', 2)]) }; },
    'the question is not the last line': () => { const d = saved(GO, 'plan'); return { d, log: session([say(PLAN + '\nAlso, rename the file?', 1), userSays('yes', 2)]) }; },
  };
  for (const [name, make] of Object.entries(cases)) {
    const { d, log } = make();
    fs.writeFileSync(path.join(d, 'lines.md'), LINES);
    const r = dropGo(d, 'yes', log);
    assert.equal(r.status, 2, `${name}: ${r.stdout}${r.stderr}`);
    assert.equal(linesOf(d), LINES, `${name}: nothing is dropped`);
    assert.equal((r.stderr.match(/NOT SURE/g) || []).length, 1, `${name}: one NOT SURE line\n${r.stderr}`);
    assert.doesNotMatch(r.stdout, /dropped by the user/, name);
    assert.equal(m.readYesNo(d).answers.length, 0, name);
  }
});

test('[gap 2] --drop --go: his plain yes right after the saved plan question drops the line, as before', () => {
  const d = saved(GO, 'plan');
  fs.writeFileSync(path.join(d, 'lines.md'), LINES);
  const r = dropGo(d, 'yes', session([say(PLAN, 1), userSays('yes', 2)]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(linesOf(d), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: yes"\] The page was made in 2020$/m);
  assert.equal(m.readYesNo(d).answers[0].question, GO);
  // A go that is no plain approval is still refused before any log is read.
  const d2 = saved(GO, 'plan');
  fs.writeFileSync(path.join(d2, 'lines.md'), LINES);
  const no = dropGo(d2, 'no', session([say(PLAN, 1), userSays('no', 2)]));
  assert.equal(no.status, 2, no.stdout + no.stderr);
  assert.equal(linesOf(d2), LINES);
});
