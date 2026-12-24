import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (owner, 1.6.5 addition): "The long proof cannot start early by hand. Today only text says so: in the trial a
// whole --breaks proof was started by hand before any review and waited on for 28 minutes. When red-proof.mjs is run with
// --breaks in a work tree that has an active Sanad task whose last review has not passed (the same facts as reviewPassed in
// steps.mjs, 'go quick' included), it runs nothing, says why in one line and prints the exact --red-check command to run
// instead. --check-plan, --red-check, a repository with no active task and Sanad's own final round work as today."
// Addition U of the same day lets it start beside the last re-check too: r165-final-checks-together.test.mjs.
// The real tools in child processes, on temp repositories, notes folders, homes and state folders of this test's own. The
// test command leaves one line in a mark file each time it runs, so "nothing ran" is read there, not from the output.
// The cases share nothing, so four run at a time.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBash } from '../scripts/git-bash.mjs';
import { proofScripts } from '../scripts/red-proof.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-early-')));
const slash = (p) => String(p).replace(/\\/g, '/');
const cases = [];
const bash = gitBash().exe;
test.after(async () => {
  await Promise.all(cases.map((t) => t.run('red-proof.mjs', '--repo', t.repo, '--drop-copies')));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const PROMISES = '# What this change promises\n- an order with no date shows No date | test: due.test.mjs, no date\n';
const testFile = (extra) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { dueLabel } from '../src/due.mjs';\nfs.appendFileSync(process.env.RUN_MARK, 'ran\\n');\ntest('a date is shown', () => { assert.equal(dueLabel('1 May'), 'Due 1 May'); });\n${extra}`;
const exec = (exe, args, opts) => new Promise((done) => {
  const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000, ...opts });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  child.on('error', (e) => done({ code: null, out, err: err + e.message }));
  child.on('close', (code) => done({ code, out, err }));
});

/** A repository with one fix commit on a branch, and (task: true) its Sanad task. The folder's name holds a space. */
let made = 0;
async function setup({ task = true } = {}) {
  const dir = path.join(root, `case ${++made}`), repo = path.join(dir, 'my shop'), notes = path.join(dir, 'notes'), home = path.join(dir, 'home');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(path.join(repo, 'test')); fs.mkdirSync(notes);
  const mark = path.join(dir, 'ran.txt');
  const env = { ...process.env, HOME: home, USERPROFILE: home, SANAD_STATE_DIR: path.join(dir, 'state'), CLAUDE_CODE_SESSION_ID: '', RUN_MARK: mark };
  for (const k of ['SANAD_PROJECTS_DIR', 'SANAD_CODEX_DIR', 'NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE', 'MSYSTEM']) delete env[k];
  fs.mkdirSync(env.SANAD_STATE_DIR);
  fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { windowsHide: true, env });
  git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'src', 'due.mjs'), 'export const dueLabel = (d) => (d ? `Due ${d}` : "");\n');
  fs.writeFileSync(path.join(repo, 'test', 'due.test.mjs'), testFile(''));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  fs.writeFileSync(path.join(repo, 'src', 'due.mjs'), 'export const dueLabel = (d) => (d ? `Due ${d}` : "No date");\n');
  fs.writeFileSync(path.join(repo, 'test', 'due.test.mjs'), testFile("test('an empty date shows No date', () => { assert.equal(dueLabel(''), 'No date'); });\n"));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'fix: no date');
  const breaks = path.join(notes, 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'no words', file: 'src/due.mjs', find: '"No date"', put: '"Nothing"', mustFail: ['an empty date shows No date'] }]));
  const start = (file, args) => exec(process.execPath, [file, ...args], { env, cwd: dir });
  const shell = (line) => exec(bash, ['-c', line], { env, cwd: dir });   // a printed command, in the shell the session types it in
  const run = (name, ...args) => start(path.join(scripts, name), args);
  const TEST = ['node', '--test', 'test/due.test.mjs'], log = path.join(notes, 'proof-tests.log');
  const proof = (...extra) => run('red-proof.mjs', '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--breaks', breaks, '--then-green', '--log', log, ...extra, '--', ...TEST);
  const ran = () => { try { return fs.readFileSync(mark, 'utf8').split('\n').length - 1; } catch { return 0; } };
  const t = { dir, repo, notes, env, git, run, start, shell, proof, ran, breaks, log, TEST, state: env.SANAD_STATE_DIR };
  cases.push(t);
  if (!task) return t;
  t.begin = async () => { const r = await run('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--base', 'main', '--engine', 'claude', '--side', 'tests', '--fix-files', 'src/due.mjs', '--', ...TEST); assert.equal(r.code, 0, r.out + r.err); };
  await t.begin();
  fs.writeFileSync(path.join(notes, 'promises.md'), PROMISES);
  /** The review of HEAD: its pin, its run in this case's own session log (with `note` left open), and the promise check. */
  t.review = ({ reported = true, note = '', promise = 'held' } = {}) => {
    const head = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}'), T = Date.now() - 60000;
    fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ commit: head, tree, kind: 'full', round: 1, seats: ['fresh eyes'], at: new Date(T).toISOString() }] }));
    fs.writeFileSync(path.join(notes, 'promise-breaker-receipt.json'), JSON.stringify({ tree, sha: crypto.createHash('sha256').update(PROMISES).digest('hex'), at: new Date().toISOString(), exit: 0, state: promise, breaks: [] }));
    const folder = path.join(home, '.claude', 'projects', fs.realpathSync.native(repo).replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    let at = T;
    const rows = [{ type: 'user', message: { role: 'user', content: 'Show "No date" for an order with no date.' }, origin: { kind: 'human' }, userType: 'external' },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { subagent_type: 'sanad:independent-reviewer', description: 'review', prompt: `You are the independent reviewer — FRESH EYES (read-only). Read ${notes}/brief-fresh.md` } }] } },
      ...(reported ? [{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: `RECOMMEND: ${note ? 'FAIL' : 'PASS'}\n\nNOTES:\n${note || 'none'}\nEND NOTES\n\nNOT VERIFIED: none` }] }, toolUseResult: { status: 'completed', agentId: 'a1', agentType: 'sanad:independent-reviewer' } }] : [])];
    fs.writeFileSync(path.join(folder, '21111111-2222-4333-8444-555555555555.jsonl'), rows.map((o) => JSON.stringify({ sessionId: 's', cwd: repo, timestamp: new Date(at += 1000).toISOString(), ...o })).join('\n') + '\n');
  };
  /** The proof lines `sanad.mjs next` prints: with breaks (the whole proof) or not. */
  t.nextOffersProof = async () => { const r = await run('sanad.mjs', 'next', '--repo', repo, '--notes', notes); assert.equal(r.code, 0, r.err); return /red-proof\.mjs\S* .*--breaks /.test(r.out); };
  return t;
}

const proofEntries = (t) => { const dir = path.join(t.state, 'proof-record'); let n = 0; const walk = (d) => { let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of list) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/red-proof|proof-r/.test(p)) n++; } }; walk(dir); walk(t.state); return n; };
// Refused: exit 2, one line that says why, the command to run instead, and red-proof's own "nothing ran" line last.
function refused(t, r, why, name = '') {
  const lines = r.out.trimEnd().split(/\r?\n/);
  assert.equal(r.code, 2, `${name}\n${r.out}${r.err}`);
  assert.match(lines[0], /^RED-PROOF: NOT STARTED — the whole proof \(--breaks\) waits for the last review of the task here: /, name);
  assert.match(lines[0], why, name);
  assert.equal(lines.at(-1), 'RED-PROOF: REFUSED — nothing ran', name);
  assert.doesNotMatch(r.out, /PROVED|GREEN|RED CHECK ✓|PLAN OK/, name);
  assert.equal(t.ran(), 0, `${name}: the test command never started`);
  return lines[1].trim();
}
const proved = (r) => { assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /^RED-PROOF: PROVED ✓/m); };
// The task record of a case: its file, the copies of damaged ones beside it, and this work tree's pointer.
const record = (t) => {
  const file = path.join(t.notes, 'task.json'), pointers = path.join(t.state, 'sanad-task');
  return { file, pointer: path.join(pointers, fs.readdirSync(pointers).find((n) => /\.json$/.test(n))), kept: () => fs.readdirSync(t.notes).filter((n) => /^task\..+\.json$/.test(n)).sort() };
};

describe('the whole proof started by hand', { concurrency: 4 }, () => {
test('before any review a --breaks proof started by hand runs nothing, writes nothing, and names the red check that then runs as printed', async () => {
  const t = await setup();
  const before = proofEntries(t), r = await t.proof('--strict-tests');
  const line = refused(t, r, /: no review has read this change yet\./);
  assert.equal(fs.existsSync(t.log), false, 'no log is written');
  assert.equal(proofEntries(t), before, 'no proof record and no run record');
  assert.equal(line, `node ${slash(path.join(scripts, 'red-proof.mjs'))} --repo '${t.repo}' --base main --old main --files src/due.mjs --log '${t.log}' --then-green --red-check -- node --test test/due.test.mjs`
    .replace(/'([^'\\ ]+)'/g, '$1'));
  // The printed command, as it is, in the shell the session types it in.
  const check = await t.shell(line);
  assert.equal(check.code, 0, check.out + check.err);
  assert.match(check.out, /^RED-PROOF: RED CHECK ✓ — the new tests fail on the old code and pass on the fix/m);
  assert.ok(t.ran() > 0, 'the tests ran');
});

test('the refusal is no passing run and no failed check for the push guard and the stop gate', async () => {
  const t = await setup();
  const r = await t.proof();
  refused(t, r, /no review has read/);
  const { scanTranscript } = require('../../../hooks/lib/transcript-scan.js');
  const log = path.join(t.dir, 'scan.jsonl');
  const at = (s) => new Date(Date.parse('2026-12-22T09:00:00.000Z') + s * 1000).toISOString();
  const command = `node ${slash(path.join(scripts, 'red-proof.mjs'))} --repo . --breaks b.json --then-green -- node --test test/due.test.mjs`;
  fs.writeFileSync(log, [
    { type: 'assistant', timestamp: at(0), cwd: t.repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: path.join(t.repo, 'src', 'due.mjs'), old_string: 'a', new_string: 'b' } }] } },
    { type: 'user', timestamp: at(1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'updated' }] }, toolUseResult: { filePath: path.join(t.repo, 'src', 'due.mjs') } },
    { type: 'assistant', timestamp: at(2), cwd: t.repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command } }] } },
    { type: 'user', timestamp: at(9), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: `Exit code 2\n${r.out}` }] }, toolUseResult: `Error: Exit code 2\n${r.out}` },
  ].map((o) => JSON.stringify({ sessionId: 's', ...o })).join('\n') + '\n');
  const s = scanTranscript(log);
  assert.deepEqual([s.unverified, s.failedChecks ? s.failedChecks.length : 0, (s.passingReceipts || []).length], [scanTranscript(log).unverified, 0, 0]);
  const without = path.join(t.dir, 'scan-without.jsonl');
  fs.writeFileSync(without, fs.readFileSync(log, 'utf8').split('\n').slice(0, 2).join('\n') + '\n');
  const w = scanTranscript(without);
  for (const k of Object.keys(w)) if (typeof w[k] === 'boolean') assert.equal(s[k], w[k], `the scan's ${k} is as if the refused proof was never typed`);
});

test('the same rule as the steps: refused until the last review passed, and `next` never offers a proof that is refused', async () => {
  const t = await setup();
  fs.writeFileSync(path.join(t.notes, 'size.txt'), 'big\n');
  assert.equal((await t.run('sanad.mjs', 'self-read', '--repo', t.repo, '--notes', t.notes, '--found', 'none')).code, 0);
  const states = [
    ['the review has not reported', () => t.review({ reported: false }), /: the first review has not reported yet\./],
    ['a note is open', () => t.review({ note: 'Bug | src/due.mjs:1 | dueLabel("  ") | it shows "Due" and not "No date"' }), /: (?:a note of the last review is still open|a finished review report fails the change and its notes are not read yet)\./],
    ['the promise check failed', () => t.review({ promise: 'broken' }), /: the promise check has not passed on this commit\./],
  ];
  for (const [name, make, why] of states) {
    make();
    refused(t, await t.proof(), why, name);
    assert.equal(await t.nextOffersProof(), false, `${name}: next offers no whole proof`);
  }
  // The review passed: Sanad's own final proof, the very line `next` prints, runs.
  t.review();
  assert.equal(await t.nextOffersProof(), true);
  proved(await t.proof('--strict-tests'));
  // A commit after that review: the last review read other code.
  const ran = t.ran();
  t.git('commit', '-q', '--allow-empty', '-m', 'fix: more');
  const later = await t.proof();
  assert.equal(later.code, 2, later.out);
  assert.match(later.out, /: the last review read another commit than this one\./);
  assert.equal(t.ran(), ran, 'nothing ran after the new commit');
});

test('after the owner\'s "go quick" no review is waited for, so the proof runs', async () => {
  const t = await setup();
  refused(t, await t.proof(), /no review has read/);
  fs.writeFileSync(path.join(t.notes, 'quick.json'), JSON.stringify({ words: 'go quick', at: new Date().toISOString() }));
  proved(await t.proof());
});

test('no form of the whole proof gets past it: --local, --changed-since, --show-remote, a round and a hand-made plan', async () => {
  const t = await setup();
  const round = path.join(t.dir, 'round.json'), plan = path.join(t.dir, 'plan.json');
  fs.writeFileSync(round, JSON.stringify([t.TEST]));
  fs.writeFileSync(plan, JSON.stringify({ green: true, breaks: JSON.parse(fs.readFileSync(t.breaks, 'utf8')) }));
  const base = ['--repo', t.repo, '--old', 'main', '--files', 'src/due.mjs', '--then-green'];
  const forms = [
    [[...base, '--breaks', t.breaks, '--local', '--', ...t.TEST], / --local --then-green --red-check -- node --test test\/due\.test\.mjs$/],
    [[...base, '--breaks', t.breaks, '--changed-since', 'main', '--fresh', '--', ...t.TEST], / --files src\/due\.mjs --then-green --red-check -- /],
    [[...base, '--breaks', t.breaks, '--show-remote', '--', ...t.TEST], / --files src\/due\.mjs --then-green --red-check -- /],
    [[...base, '--breaks', t.breaks, '--round', round], / --round \S.*round\.json'? --then-green --red-check$/],
    [['--repo', t.repo, '--local', '--plan', plan, '--', ...t.TEST], / --local --old main --files src\/due\.mjs --then-green --red-check -- /],
  ];
  for (const [args, line] of forms) assert.match(refused(t, await t.run('red-proof.mjs', ...args), /no review has read/, args.join(' ')), line, args.join(' '));
});

test('a proof of breaks alone gets the --old and --files the red check needs, from the task', async () => {
  const t = await setup();
  const r = await t.run('red-proof.mjs', '--repo', t.repo, '--breaks', t.breaks, '--then-green', '--', ...t.TEST);
  assert.match(refused(t, r, /no review has read/), / --old main --files src\/due\.mjs --then-green --red-check -- node --test test\/due\.test\.mjs$/);
});

test('--check-plan and --red-check work as before in a task with no review', async () => {
  const t = await setup();
  const plan = await t.proof('--check-plan');
  assert.equal(plan.code, 0, plan.out + plan.err);
  assert.match(plan.out, /PLAN OK/);
  const red = await t.run('red-proof.mjs', '--repo', t.repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--then-green', '--red-check', '--', ...t.TEST);
  assert.equal(red.code, 0, red.out + red.err);
  assert.match(red.out, /RED CHECK ✓/);
  refused({ ...t, ran: () => 0 }, await t.proof(), /no review has read/);
});

test('no active task here: a repository without one, a notes folder that is gone, another work tree\'s task, a merged task, Sanad switched off', async () => {
  proved(await (await setup({ task: false })).proof());

  const t = await setup();
  refused(t, await t.proof(), /no review has read/);
  const { file: taskFile, pointer } = record(t), saved = fs.readFileSync(pointer, 'utf8'), task = fs.readFileSync(taskFile, 'utf8');
  const quickly = async (name) => { const r = await t.proof('--fresh'); assert.equal(r.code, 0, `${name}\n${r.out}${r.err}`); assert.match(r.out, /^RED-PROOF: PROVED ✓/m, name); };
  fs.writeFileSync(pointer, saved.replace(/("notes":\s*)"[^"]*"/, `$1${JSON.stringify(path.join(t.dir, 'gone'))}`));
  await quickly('the notes folder is gone');
  fs.writeFileSync(pointer, saved);
  fs.writeFileSync(taskFile, JSON.stringify({ ...JSON.parse(task), top: '/another/work/tree', repo: '/another/work/tree' }));
  await quickly('the notes hold another work tree\'s task');
  fs.writeFileSync(taskFile, task);
  // Merged by a merge commit's history, with work of another job on top: the old task holds nothing any more.
  t.review();
  t.git('branch', '-f', 'main', 'HEAD'); t.git('switch', '-qc', 'other-work'); t.git('commit', '-q', '--allow-empty', '-m', 'chore: other work');
  const merged = await t.run('red-proof.mjs', '--repo', t.repo, '--breaks', t.breaks, '--then-green', '--', ...t.TEST);
  proved(merged);

  // The owner's typed "do not use Sanad in this project", as the hook of his message writes it.
  const off = await setup();
  refused(off, await off.proof(), /no review has read/);
  assert.equal(require('../../../hooks/lib/sanad-off.cjs').record({ cwd: off.repo, kind: 'project', env: off.env }), true);
  proved(await off.proof());
});

test('a task record that cannot be read refuses, and the printed start line makes it readable again', async () => {
  const t = await setup();
  const { file, kept } = record(t);
  fs.writeFileSync(file, '{ half written');
  const r = await t.proof();
  const line = refused(t, r, /the record of this work tree's Sanad task cannot be read \(.+\), so it is not known that its last review started\./);
  assert.match(line, / --red-check -- /);
  const again = /^RED-PROOF: to go on, write the task's record again: (node .+? start --repo .+? --notes \S.*?) — or/m.exec(r.out);
  assert.ok(again, r.out);
  const fixed = await t.shell(again[1]);
  assert.equal(fixed.code, 0, fixed.out + fixed.err);
  assert.match(fixed.out, /^RECORD: .* kept as task\.unreadable-1\.json /m);
  assert.deepEqual(kept(), ['task.unreadable-1.json']);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).base, 'main', 'the base the proof named with --base');
  refused(t, await t.proof(), /no review has read/);
});

test('start keeps each damaged task record beside the new one, touches no other file, and the round then asks for the test command', async () => {
  const t = await setup();
  const { file, kept } = record(t), at = (name) => path.join(t.notes, name);
  t.review({ reported: false });
  fs.writeFileSync(at('size.txt'), 'big\n');
  fs.writeFileSync(at('second-pc.json'), '{"version":1,"off":true}\n');
  // identity.json and project-facts.json are what every start writes again.
  const others = () => Object.fromEntries(fs.readdirSync(t.notes, { withFileTypes: true }).filter((e) => e.isFile() && !/^(?:task\..*|identity|project-facts)\.?json$/.test(e.name)).map((e) => [e.name, fs.readFileSync(at(e.name), 'utf8')]));
  const before = others();
  for (const name of ['second-pc.json', 'promises.md', 'review-pin.json', 'timer-dir.txt', 'engine.txt']) assert.ok(before[name], `${name} is there before`);
  const start = () => t.run('sanad.mjs', 'start', '--repo', t.repo, '--notes', t.notes, '--base', 'main');
  for (const [n, text] of [[1, '{"version": 1, "sides": ['], [2, '']]) {
    fs.writeFileSync(file, text);
    const r = await start();
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.out.split('\n').filter((l) => l.startsWith('RECORD: ')).length, 1, 'said in one line');
    assert.match(r.out, new RegExp(`^RECORD: .* kept as task\\.unreadable-${n}\\.json .*--side <name>`, 'm'));
    assert.match(r.out, /^ENGINE: claude — saved for this task$/m, 'the engine is not asked again');
    assert.equal(fs.readFileSync(at(`task.unreadable-${n}.json`), 'utf8'), text, 'kept as it was');
    assert.deepEqual(others(), before);
  }
  assert.deepEqual(kept(), ['task.unreadable-1.json', 'task.unreadable-2.json']);
  assert.equal(fs.readFileSync(at('task.unreadable-1.json'), 'utf8'), '{"version": 1, "sides": [', 'the earlier one is not written over');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sides, []);
  // A readable record: start changes nothing about it, as before.
  assert.doesNotMatch((await start()).out, /^RECORD: /m);
  assert.equal(kept().length, 2);
  // The side list is gone with the record: the round runs nothing and asks for it; named again, the work goes on.
  assert.match((await t.run('sanad.mjs', 'round', '--repo', t.repo, '--notes', t.notes)).out, /name the proof's test command first \(sanad\.mjs start --side\)/);
  await t.begin();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sides.map((s) => s.name), ['tests']);
});

test('start refuses every other record it cannot read: no pointer, another folder, another version, a missing part, another work tree\'s task', async () => {
  const t = await setup();
  const { file, pointer, kept } = record(t), good = fs.readFileSync(file, 'utf8'), named = fs.readFileSync(pointer, 'utf8');
  const refuses = async (name, text, why, notes = t.notes) => {
    const at = path.join(notes, 'task.json');
    fs.writeFileSync(at, text);
    const r = await t.run('sanad.mjs', 'start', '--repo', t.repo, '--notes', notes, '--base', 'main');
    assert.equal(r.code, 3, `${name}\n${r.out}${r.err}`);
    assert.match(r.out, why, name);
    assert.doesNotMatch(r.out, /RECORD: /, name);
    assert.equal(fs.readFileSync(at, 'utf8'), text, `${name}: the file is as it was`);
    assert.deepEqual(fs.readdirSync(notes).filter((n) => /^task\..+\.json$/.test(n)), [], `${name}: nothing is kept`);
  };
  const other = path.join(t.dir, 'other notes');
  fs.mkdirSync(other);
  await refuses('the pointer names another folder', '{ half', /is not a saved record/, other);
  assert.equal(fs.readFileSync(pointer, 'utf8'), named, 'the pointer still names the task');
  await refuses('another version', JSON.stringify({ ...JSON.parse(good), version: 2 }), /is version 2/);
  await refuses('no list of sides', JSON.stringify({ ...JSON.parse(good), sides: null }), /has no sides list/);
  await refuses('another work tree\'s task', JSON.stringify({ ...JSON.parse(good), top: '/another/work/tree', repo: '/another/work/tree' }), /is the task of \/another\/work\/tree/);
  fs.rmSync(pointer);
  await refuses('no pointer', '{ half', /is not a saved record/);
  // The same file in the same folder, once this work tree's pointer names it: this task's own record.
  fs.writeFileSync(pointer, named);
  const own = await t.run('sanad.mjs', 'start', '--repo', t.repo, '--notes', t.notes, '--base', 'main');
  assert.equal(own.code, 0, own.out + own.err);
  assert.deepEqual(kept(), ['task.unreadable-1.json']);
});

test('the copy the second PC runs, where the task\'s notes are not, is not asked', async () => {
  const t = await setup();
  refused(t, await t.proof(), /no review has read/, 'on the PC that holds the notes');
  // 2026-12-22 (third read of 1.6.5): this copied the files to any folder and gave --breaks, which is no copy the second PC
  // ever has: a plugin whose early-proof.mjs is lost looks just like it. The sent copy is known by its own folder and its plan.
  const copy = path.join(t.repo, '.git', 'sanad-proof'), plan = path.join(copy, 'plan.json');
  fs.mkdirSync(copy);
  const sent = proofScripts(scripts);
  assert.equal(sent.includes('early-proof.mjs'), false);
  for (const f of sent) fs.copyFileSync(path.join(scripts, f), path.join(copy, f));
  fs.writeFileSync(plan, JSON.stringify({ green: true, breaks: JSON.parse(fs.readFileSync(t.breaks, 'utf8')) }));
  proved(await t.start(path.join(copy, 'red-proof.mjs'), ['--repo', t.repo, '--plan', plan, '--local', '--', ...t.TEST]));
});

test('the printed red check quotes each word for the shell, and types /c as //c in Git Bash on Windows', async () => {
  const { redCheckOf, redCheckLine } = await import('../scripts/early-proof.mjs').catch(() => ({ redCheckOf: () => null, redCheckLine: () => '' }));
  const { q } = await import('../scripts/steps.mjs');
  const typed = ['--repo', 'D:/my shop', '--old', 'main', '--files', 'a.cs', '--breaks', 'b.json', '--strict-tests', '--parallel', '3', '--', 'cmd', '/c', "it's $HOME", 'طلب'];
  const line = (gitBashShell) => redCheckLine(redCheckOf(typed), { script: 'C:\\sanad\\red-proof.mjs', quote: q, gitBash: gitBashShell });
  assert.equal(line(false), "node C:/sanad/red-proof.mjs --repo 'D:/my shop' --old main --files a.cs --parallel 3 --then-green --red-check -- cmd /c 'it'\\''s $HOME' 'طلب'");
  assert.equal(line(true), "node C:/sanad/red-proof.mjs --repo 'D:/my shop' --old main --files a.cs --parallel 3 --then-green --red-check -- cmd //c 'it'\\''s $HOME' 'طلب'");
});
});
