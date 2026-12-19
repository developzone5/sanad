import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-19 (owner, 1.6.3 item 1): "Sanad says 'ready' only when every reviewer and the promise check pass on the final
// code. If any still fails, it says 'not ready', lists each open point in one line, and asks me whether to fix or accept
// each. Moving a failing point to 'known limits' needs my yes." (TUW-271: one of two final reviewers and the promise check
// still failed the change; the builder said "ready" and saved two breaks as its own "known limits".)
// The real tools in child processes, on a temp repository, a temp notes folder and a session log of this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r163-points-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let cases = 0;
const BREAK = 'PROMISE BROKEN: P1 | src/due.mjs:2 | a date of two spaces shows "Due" and not "No date"';
const BREAK_2 = 'PROMISE BROKEN: P2 | src/list.mjs:1 | a deleted order still shows its date';
const NOTE = 'Bug | src/due.mjs:2 | dueLabel("  ") | it shows "Due" and not "No date"';
const BEFORE_NOW = '| Before | Now |\n|---|---|\n| no date is shown | it says No date |\n\nFiles worth reading:\n- src/due.mjs — the one place that words the date\n\nOutside the repo for deploy:\n- nothing\n';

// A finished task: one commit on main, the review of that commit reported, the promise check ran on it.
function task({ breaks = [], note = '', pinned = true, reported = true, exact = true } = {}) {
  const dir = path.join(root, 'case' + ++cases), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes'), projects = path.join(dir, 'projects');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(notes);
  const env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_PROJECTS_DIR: projects, SANAD_CODEX_DIR: path.join(dir, 'no-codex'), CLAUDE_CODE_SESSION_ID: '' };
  fs.mkdirSync(env.SANAD_STATE_DIR);
  fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { windowsHide: true, env });
  fs.writeFileSync(path.join(repo, 'src', 'due.mjs'), 'export const dueLabel = (d) => (d ? `Due ${d}` : "");\n');
  git('add', 'src'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  fs.writeFileSync(path.join(repo, 'src', 'due.mjs'), 'export const dueLabel = (d) => (d ? `Due ${d}` : "No date");\n');
  git('add', 'src'); git('commit', '-q', '-m', 'fix: no date');
  const tree = git('rev-parse', 'HEAD^{tree}'), head = git('rev-parse', 'HEAD');
  const write = (name, text) => fs.writeFileSync(path.join(notes, name), typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  const run = (name, ...args) => { const r = spawnSync(process.execPath, [path.join(scripts, name), ...args], { env, cwd: dir, encoding: 'utf8', windowsHide: true }); return { code: r.status, out: r.stdout + r.stderr }; };
  let r = run('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--base', 'main', '--engine', 'claude');
  assert.equal(r.code, 0, r.out);
  const promises = '# What this change promises\n- an order with no date shows No date | test: due.test.mjs, no date\n- a deleted order shows nothing at all | test: list.test.mjs, deleted\n';
  write('promises.md', promises); write('before-now.md', BEFORE_NOW);
  const receipt = (list, more = {}) => write('promise-breaker-receipt.json', { tree, sha: crypto.createHash('sha256').update(promises).digest('hex'), at: new Date().toISOString(), exit: 0, state: list.length || more.exact === false ? 'broken' : 'held', exact: list.length > 0, breaks: list, ...more });
  receipt(breaks, exact ? {} : { exact: false });
  const T = Date.now() - 60000;
  if (pinned) write('review-pin.json', { version: 1, pins: [{ commit: head, tree, kind: 'full', round: 1, seats: ['fresh eyes'], at: new Date(T).toISOString() }] });
  // The session log, as the host writes it.
  const folder = path.join(projects, fs.realpathSync.native(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const log = path.join(folder, '21111111-2222-4333-8444-555555555555.jsonl');
  let at = T;
  const row = (o) => fs.appendFileSync(log, JSON.stringify({ sessionId: 's', cwd: repo, timestamp: new Date(at += 1000).toISOString(), ...o }) + '\n');
  const typed = (content) => row({ type: 'user', message: { role: 'user', content }, origin: { kind: 'human' }, userType: 'external' });
  const said = (text) => row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  typed('Show "No date" for an order with no date.');
  row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { subagent_type: 'sanad:independent-reviewer', description: 'review', prompt: `You are the independent reviewer — FRESH EYES (read-only). Read ${notes}/brief-fresh.md` } }] } });
  if (reported) row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: `RECOMMEND: ${note ? 'FAIL' : 'PASS'}\n\nNOTES:\n${note || 'none'}\nEND NOTES\n\nNOT VERIFIED: none` }] }, toolUseResult: { status: 'completed', agentId: 'a1', agentType: 'sanad:independent-reviewer' } });
  const points = (cmd = 'show') => run('open-points.mjs', cmd, '--repo', repo, '--notes', notes);
  // The list as printed, sent to the owner as Sanad's own message, then his reply.
  const list = (out) => out.split('----- not ready: show from here -----\n')[1].split('\n----- not ready: to here -----')[0];
  return { dir, repo, notes, git, run, write, receipt, typed, said, points, list, tree, decisions: () => { try { return JSON.parse(fs.readFileSync(path.join(notes, 'decisions.json'), 'utf8')).decisions; } catch { return []; } }, beforeNow: () => run('before-now.mjs', 'show', '--repo', repo, '--notes', notes) };
}

test('"ready for your try" is not shown while the promise check is broken on the final code: the points are, one line each', () => {
  const t = task({ breaks: [BREAK, BREAK_2] });
  const r = t.beforeNow();
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /before \/ now: show from here/, r.out);
  assert.match(r.out, /^NOT READY: 2 points still fail on the final code$/m);
  assert.match(r.out, /^1\. Promise 1 is broken \(src\/due\.mjs:2\): a date of two spaces shows "Due" and not "No date"$/m);
  assert.match(r.out, /^2\. Promise 2 is broken \(src\/list\.mjs:1\): a deleted order still shows its date$/m);
  assert.match(r.out, /^For each point: do I fix it, or do you accept it as a known limit\?/m);
});

test('a reviewer who still fails the change holds "ready" too, with the note in the list', () => {
  const r = task({ note: NOTE }).beforeNow();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^1\. Review note 1 \(Bug\): .*dueLabel/m, r.out);
});

test('every reviewer and the promise check pass: the summary is shown as before', () => {
  const t = task();
  const r = t.beforeNow();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /before \/ now: show from here/);
  const p = t.points();
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /^READY: every review and the promise check pass on the final code$/m);
});

test('something still to run is no question for the owner: no review, one not reported, another commit, an inexact report', () => {
  const said = (t, re) => { const r = t.points(); assert.equal(r.code, 1, r.out); assert.match(r.out, /^NOT READY: something still has to run on the final code; do it now, the owner is not asked$/m); assert.match(r.out, re); assert.doesNotMatch(r.out, /do you accept it/); };
  said(task({ pinned: false }), /to run: no review has read this change yet/);
  said(task({ reported: false }), /to run: the last review has not finished/);
  said(task({ breaks: [BREAK], exact: false }), /to run: the promise check has no result on the final code/);
  const t = task();
  fs.writeFileSync(path.join(t.repo, 'src', 'due.mjs'), 'export const dueLabel = () => "x";\n');
  said(t, /to run: some work is not committed/);
  t.git('commit', '-qam', 'more');
  said(t, /to run: the last review read an earlier commit/);
});

test('only the owner\'s own typed answer to this list accepts a break; it holds for this code, and the PR text shows it', () => {
  const t = task({ breaks: [BREAK, BREAK_2] });
  const shown = t.points();
  // No reply yet; a reply to a message that did not show the list; a "yes" that names nothing.
  assert.match(t.points('answer').out, /^NOT SURE: /m);
  t.said('Shall I go on?'); t.typed('accept all');
  assert.match(t.points('answer').out, /^NOT SURE: the message before the owner's reply did not show this list/m);
  t.said(t.list(shown.out)); t.typed('yes');
  assert.match(t.points('answer').out, /^NOT SURE: the owner's reply is not plain/m);
  assert.deepEqual(t.decisions(), []);
  t.said(t.list(shown.out)); t.typed('accept 2, fix 1');
  const r = t.points('answer');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^FIX: point 1: Promise 1 is broken/m);
  assert.match(r.out, /^KNOWN LIMIT D1: point 2: Promise 2 is broken/m);
  const [d] = t.decisions();
  assert.deepEqual([d.kind, d.words, d.point], ['known-limit', 'accept 2, fix 1', { type: 'promise', tree: t.tree, text: BREAK_2 }]);
  // The other one still holds "ready"; once it is accepted too, the summary is shown with both limits named.
  const left = t.points();
  assert.match(left.out, /^NOT READY: 1 point still fails on the final code$/m);
  t.said(t.list(left.out)); t.typed('أقبل 1');
  assert.equal(t.points('answer').code, 0);
  const ready = t.beforeNow();
  assert.equal(ready.code, 0, ready.out);
  assert.match(ready.out, /^KNOWN LIMITS the owner accepted/m);
  const body = t.run('sanad.mjs', 'pr-body', '--repo', t.repo, '--notes', t.notes);
  assert.match(body.out, /^- Known limit, accepted by the user: Promise 2 is broken .* — the user said "accept 2, fix 1"$/m, body.out);
  // Other code: the same break is open again, and the next promise check is told what he accepted.
  fs.writeFileSync(path.join(t.repo, 'src', 'due.mjs'), 'export const dueLabel = () => "No date";\n');
  t.git('commit', '-qam', 'more');
  assert.equal(t.points().code, 1);
  const brief = t.run('promises.mjs', 'brief', '--repo', t.repo, '--notes', t.notes, '--base', 'main');
  assert.equal(brief.code, 0, brief.out);
  const text = fs.readFileSync(path.join(t.notes, 'promise-breaker-brief.md'), 'utf8');
  assert.match(text, /^## Known limits the owner accepted$/m);
  assert.match(text, /^- P2 \| src\/list\.mjs:1 \| a deleted order still shows its date$/m);
});

test('an accepted review note is closed by the owner\'s words, through the printed command', () => {
  const t = task({ note: NOTE });
  t.said(t.list(t.points().out)); t.typed('accept 1 please');
  const r = t.points('answer');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^NEXT: node .*notes\.mjs decide --kind note --for N1 --words "accept 1 please" /m);
});

test('the builder cannot record a failing point as its own choice; every other choice is saved as before', () => {
  const t = task({ breaks: [BREAK] });
  const mine = (words, why) => t.run('notes.mjs', 'decide', '--kind', 'mine', '--words', words, '--why', why, '--notes', t.notes);
  for (const [words, why] of [['Known limit: a blank date', 'rare'], ['Leave the blank date', 'P1 breaks only then'], ['حد معروف: التاريخ الفارغ', 'نادر']]) {
    const r = mine(words, why);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^REFUSED: .*the owner accepts it in his own words: node .*open-points\.mjs show/m);
  }
  assert.deepEqual(t.decisions(), []);
  const r = mine('The label stays English in the export', 'the ticket names only the page');
  assert.equal(r.code, 0, r.out);
  assert.equal(t.decisions().length, 1);
});

test('the owner\'s answer is read in its plain forms only', async () => {
  const { readAnswer } = await import('../scripts/open-points.mjs');
  const yes = (text, n, want) => assert.deepEqual(readAnswer(text, n).choices, want, text);
  yes('accept 1, 3 and fix 2', 3, ['accept', 'fix', 'accept']);
  yes('Fix all.', 2, ['fix', 'fix']);
  yes('accept 1-2', 3, ['accept', 'accept', '']);
  yes('accept 2, fix the rest', 3, ['fix', 'accept', 'fix']);
  yes('accept', 1, ['accept']);
  yes('اقبل ١ و٣، أصلح الباقي', 3, ['accept', 'fix', 'accept']);
  for (const [text, n] of [['yes', 1], ['ok', 2], ['accept', 2], ['accept 4', 3], ['accept 0', 3], ['accept 1, fix 1', 2], ['do not accept 1', 2], ['accept 1 but only for now', 2], ['accept 1?', 2], ['1', 1], ['', 1], ['accept 3-1', 3], ['fix accept 1', 2]]) assert.equal(readAnswer(text, n).ok, false, text);
});
