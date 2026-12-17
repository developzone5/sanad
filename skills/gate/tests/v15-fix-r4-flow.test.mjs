import './safe-env.mjs';
// 2026-12-17 (Codex review PR 113, round 4, the flow builder): the owner's push is one question and one block.
//   item 28: the block verdict --gate prints is the push and the PR only (no upstream command); Sanad sets the upstream
//            itself only for the push it handed over (push-check's receipt), also on a branch made from origin/<base>,
//            and never on a branch Sanad handed no push for.
//   item 29: the push question verdict --gate saves and the one the builder saves after it, both for push-now: the newer
//            replaces the older, so his "تم،" answers it; one-job asks the question it saves, and every printed ask-yn
//            names the notes folder.
//   family 26: the handover lists a line the owner dropped only as dropped by him.
// Every repository, remote, notes folder and session log is a fresh temp one; the remote is a bare repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r4-flow-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
Object.assign(process.env, { SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty, SANAD_CODEX_HOME: empty });
const imp = (f) => import(pathToFileURL(path.join(scripts, f)).href);
const sanad = await imp('sanad.mjs');
const git = (cwd, ...a) => cp.execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
const node = (file, args) => cp.spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env: process.env, timeout: 60000 });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

// A repository with origin (a bare one) holding staging; the feature branch as ship/SKILL.md makes it:
// `git checkout -b <branch> origin/staging`, so it tracks origin/staging.
function fixture() {
  const dir = fresh('r'), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(repo); fs.mkdirSync(bare);
  git(bare, 'init', '-q', '--bare');
  git(repo, 'init', '-q', '-b', 'staging');
  fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture only.\n');
  git(repo, 'add', '--', 'README.md'); git(repo, 'commit', '-q', '-m', 'test: baseline');
  git(repo, 'remote', 'add', 'origin', bare.replace(/\\/g, '/'));
  git(repo, 'push', '-q', 'origin', 'staging');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'config', 'sanad.integration', 'staging');
  git(repo, 'checkout', '-q', '-b', 'feature/one', 'origin/staging');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
  git(repo, 'add', '--', 'a.mjs'); git(repo, 'commit', '-q', '-m', 'feat: one route');
  return { repo, top: git(repo, 'rev-parse', '--show-toplevel').replace(/\\/g, '/') };
}
const ALLOW = { decision: 'allow', reason: '', checks: [], denied: [], asked: [] };
async function pushCheck(top) {
  const lines = [];
  const code = await sanad.pushCheck(['--repo', top, '--base', 'staging', '--session-log', path.join(root, 'none.jsonl')], (l) => lines.push(l), { guard: () => ALLOW });
  return { code, lines, text: lines.join('\n') };
}
// The checks the real push guard names for the draft PR (its dry-run marker: it writes nothing).
const prChecks = (top) => sanad.askPushGuard({ command: `cd ${top} && gh pr create --draft --base staging --title t --body b`, cwd: top, transcriptPath: '' }).checks.map((c) => c && c.kind);

test('[item 28, notes.mjs:1966] the block verdict --gate hands over is the push and the PR only: no upstream command', async () => {
  const { shipSteps } = await imp('notes.mjs');
  const { repo } = fixture();
  const lines = shipSteps({ repo, base: 'origin/staging', notes: fresh('notes') });
  const block = lines.filter((l) => /^ {5}\S/.test(l)).map((l) => l.trim().split(' ').slice(0, 4).join(' '));
  assert.equal(block.length, 2, lines.join('\n'));
  assert.match(block[0], /^git -C \S+ push$/);
  assert.match(block[1], /^gh pr create --draft$/);
  assert.ok(!lines.some((l) => /--set-upstream-to|branch -u\b/.test(l)), lines.join('\n'));
});

test('[item 28, sanad.mjs:1970] a branch made from origin/staging: after the handed push the PR guard finds its upstream, with no command of the owner', async () => {
  const { repo, top } = fixture();
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/staging', 'ship\'s own checkout tracks staging');
  const r = await pushCheck(top);
  assert.equal(r.code, 0, r.text);
  const push = (r.text.match(/^PUSH COMMAND: git -C \S+ (push .+)$/m) || [])[1];
  assert.ok(push, r.text);
  const said = r.lines.findIndex((l) => l.startsWith('UPSTREAM: '));
  assert.ok(said >= 0 && said < r.lines.findIndex((l) => l.startsWith('PUSH COMMAND: ')), r.text);
  git(repo, ...push.split(' '));                                   // the owner runs the push, then at once the PR command
  assert.equal(git(repo, 'rev-parse', '@{u}'), git(repo, 'rev-parse', 'HEAD'));
  assert.ok(!prChecks(top).includes('upstream'), 'right after the push, with no Sanad step between, the PR guard finds the upstream at HEAD');
});

const merge = (repo, b) => cp.spawnSync('git', ['config', '--get', `branch.${b}.merge`], { cwd: repo, encoding: 'utf8' });
const nextStep = (top) => node('sanad.mjs', ['next', '--repo', top]);

test('[item 28, sanad.mjs:1972] no push handed over by Sanad: next and status set no upstream, also on a recreated branch', async () => {
  const { repo, top } = fixture();
  git(repo, 'branch', '--unset-upstream');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feature/one');   // pushed by hand, no push-check
  assert.equal(git(repo, 'rev-parse', 'refs/remotes/origin/feature/one'), git(repo, 'rev-parse', 'HEAD'));
  nextStep(top);
  assert.equal(merge(repo, 'feature/one').status, 1, 'no upstream is set');
  // Codex round 4 (sanad.mjs:1972): a push Sanad handed over for feature/x, then feature/x made again with no tracking at
  // another commit: the next step changes nothing on the new branch.
  git(repo, 'checkout', '-q', '-b', 'feature/x');
  assert.equal((await pushCheck(top)).code, 0);
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feature/x');
  git(repo, 'checkout', '-q', 'feature/one');
  git(repo, 'branch', '-q', '-D', 'feature/x');
  git(repo, 'checkout', '-q', '--no-track', '-b', 'feature/x', 'origin/staging');
  nextStep(top);
  assert.equal(merge(repo, 'feature/x').status, 1, 'the recreated branch tracks nothing');
});

test('[item 28, sanad.mjs:2115] push-check --remote fork: the upstream is the fork\'s branch, also when origin holds the same commit', async () => {
  const { repo, top } = fixture();
  const fork = path.join(path.dirname(repo), 'fork.git');
  fs.mkdirSync(fork); git(fork, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'fork', fork.replace(/\\/g, '/'));
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/feature/one');   // origin already holds the same commit
  const lines = [];
  const code = await sanad.pushCheck(['--repo', top, '--base', 'staging', '--remote', 'fork', '--session-log', path.join(root, 'none.jsonl')], (l) => lines.push(l), { guard: () => ALLOW });
  assert.equal(code, 0, lines.join('\n'));
  const push = (lines.join('\n').match(/^PUSH COMMAND: git -C \S+ (push .+)$/m) || [])[1];
  git(repo, ...push.split(' '));
  nextStep(top);
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', '@{u}'), 'fork/feature/one');
  assert.equal(git(repo, 'rev-parse', '@{u}'), git(repo, 'rev-parse', 'HEAD'));
});

// A session log: Sanad's message, then his reply; the times come after every question saved so far.
function log(sanadSays, owner) {
  const base = Date.now() + 2000;
  const rows = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: sanadSays }] }, timestamp: new Date(base).toISOString() },
    { type: 'user', message: { role: 'user', content: owner }, timestamp: new Date(base + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' }];
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  return file;
}

test('[item 29, notes.mjs:1627] the push question verdict --gate saved, then the builder\'s own: his "تم،" answers the newer one', () => {
  const notes = fresh('notes');
  const english = 'Pushing feature/one → PR base staging. Approve?';
  const arabic = 'أرفع الفرع إلى الأساس staging؟';
  // verdict --gate saves its push question for push-now (notes.mjs runVerdict), then the step saves the builder's own.
  fs.writeFileSync(path.join(notes, 'yes-no.json'), JSON.stringify({ version: 1, asked: [{ question: english, for: 'push-now', at: new Date().toISOString() }], answers: [] }));
  const asked = node('notes.mjs', ['ask-yn', '--question', arabic, '--for', 'push-now', '--notes', notes]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const said = log(`المخاطر: قليلة.\n${arabic}`, 'تم،');
  const yn = node('notes.mjs', ['yes-no', '--words', 'تم،', '--notes', notes, '--transcript', said]);
  assert.equal(yn.status, 0, yn.stdout + yn.stderr);
  assert.match(yn.stdout, /^YES\/NO: yes — the owner's answer to "أرفع الفرع إلى الأساس staging؟"/m);
  const d = node('notes.mjs', ['decide', '--kind', 'push-now', '--words', 'تم،', '--notes', notes, '--transcript', said]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  // A question saved for another action after his message before stays a conflict: not sure.
  const other = fresh('notes');
  fs.writeFileSync(path.join(other, 'yes-no.json'), JSON.stringify({ version: 1, asked: [{ question: 'Keep it as one job?', for: 'one-job', at: new Date().toISOString() }], answers: [] }));
  assert.equal(node('notes.mjs', ['ask-yn', '--question', arabic, '--for', 'push-now', '--notes', other]).status, 0);
  assert.equal(node('notes.mjs', ['yes-no', '--words', 'تم،', '--notes', other, '--transcript', log(arabic, 'تم،')]).status, 1);
});

test('[item 29, one-job.mjs:64-66] one-job asks the very question it saves, and the ask-yn line names the notes folder', async () => {
  const { verdict } = await imp('one-job.mjs');
  const text = verdict({ lines: 900, codeFiles: 40 }, '').text;
  const ask = (/END LIST: ask the user "([^"]+)"/.exec(text) || [])[1];
  const saved = (/ask-yn --question "([^"]+)"/.exec(text) || [])[1];
  assert.ok(ask && saved, text);
  assert.equal(saved, ask, text);
  assert.match(text, /ask-yn --question "[^"]+" --for one-job --notes \S+/, text);
});

test('[item 29, steps.mjs:552] the size-down ask-yn line names the notes folder', async () => {
  const dir = fresh('task'), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo); fs.mkdirSync(notes);
  git(repo, 'init', '-q', '-b', 'staging');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'feature/one');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ base: 'staging' }) + '\n');
  const f = sanad.readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }) });
  const steps = await imp('steps.mjs');
  const size = steps.STEPS.find((s) => s.id === 'size').lines(sanad.context(f), f).map((l) => l.text).join('\n');
  const line = size.split('\n').find((l) => /ask-yn --question "<the size-down question/.test(l));
  assert.ok(line, size);
  assert.match(line, /--for size-down --notes \S+/, line);
});

test('[items 12/13, steps.mjs:790-801] one browser run: try-it-steps.json is written with the browser plan and the run reads it; the tried note says when no try or a new plan is needed', async () => {
  const steps = await imp('steps.mjs');
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', size: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts' }] };
  const f = { lane: 'small', has: {}, open: {}, browser: { record: true, asked: true, line: 'browser check: not done — not run yet' }, switches: {}, config: {} };
  const ready = steps.STEPS.find((s) => s.id === 'ready').lines(c, f).map((l) => `${l.text}${l.note ? `\n${l.note}` : ''}`).join('\n');
  assert.match(ready, /write \/n\/browser-plan\.json from the ticket [^\n]*, and \/n\/try-it-steps\.json \(the try-it step below\) together with it, before the run/, ready);
  assert.match(ready, /^node \/g\/browser-check\.mjs run --notes \/n --repo \/r --steps-file \/n\/try-it-steps\.json$/m, ready);
  assert.match(ready, /try-it\.mjs tried --repo \/r --notes \/n --words "<his whole reply>"; for ready requests no browser try is needed; after a code change, give the plan again before tried;/, ready);
  assert.match(ready, /show the printed plan to the owner as it is, every line on its own line; only a plan shown in your own message counts/, ready);
});

test('[r4-tryit, notes.mjs lastReply] the plan line counts as shown only in Sanad\'s own message, never in a tool output', async () => {
  const { lastReply } = await imp('notes.mjs');
  const at = (s) => new Date(Date.now() + s * 1000).toISOString();
  const said = (text, s) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(s), origin: { kind: 'human' }, userType: 'external', promptId: `p${s}` });
  const write = (rows) => { const f = path.join(fresh('log'), 'session.jsonl'); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r) + '\n').join('')); return f; };
  const plan = 'plan 7f3a9c';
  const hidden = write([
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'node try-it.mjs plan' } }] }, timestamp: at(1) },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: `TRY IT\n${plan}` }] }, timestamp: at(2) },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Try it, then tell me.' }] }, timestamp: at(3) },
    said('works', 4)]);
  assert.equal(lastReply({ transcript: hidden, after: plan }).newest.afterSeen, false, 'a plan only in a tool output was never shown');
  const shown = write([
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Try it:\n${plan}` }] }, timestamp: at(1) },
    said('works', 2)]);
  assert.equal(lastReply({ transcript: shown, after: plan }).newest.afterSeen, true, 'a plan in Sanad\'s own message was shown');
  // Codex round 4 (notes.mjs:1557): given the printed block, only a message that shows every line of it counts; the plan's
  // id alone in a question ("Should I show plan …?") does not.
  const block = ['TRY IT: the API docs page — http://localhost:5000/docs', '  account: tester', '  1. Open the orders page', `  tried in the browser: first by Sanad (${plan}); then by you`];
  const asked = write([{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Should I show ${plan}?` }] }, timestamp: at(1) }, said('yes', 2)]);
  assert.equal(lastReply({ transcript: asked, after: block }).newest.afterSeen, false, 'the id alone is no plan shown');
  const whole = write([{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Try it:\n\`\`\`\n${block.join('\n')}\n\`\`\`\nTell me what you see.` }] }, timestamp: at(1) }, said('works', 2)]);
  assert.equal(lastReply({ transcript: whole, after: block }).newest.afterSeen, true, 'the whole block shown counts');
});

test('[Codex round 4, split.mjs:258] the review brief leaves out a ticket line the owner dropped', async () => {
  const { splitBriefLines } = await imp('split.mjs');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. One.\nT2. Two.\nT3. Three.\n');
  assert.equal(node('split.mjs', ['--notes', notes, '--prs', '2', '--current', '1', '--lines', '1=T1,T2;2=T3']).status, 0);
  const text = fs.readFileSync(path.join(notes, 'lines.md'), 'utf8').replace(/^T2\. /m, 'T2. [dropped by the user: "not needed"] ');
  fs.writeFileSync(path.join(notes, 'lines.md'), text);
  assert.match(splitBriefLines(notes).join('\n'), /this is PR 1\. Review only these ticket lines: T1;/);
});

test('[r4-records, split.mjs splitBriefLines] the brief names the PR the pin was chosen under, given by the caller', async () => {
  const { splitBriefLines } = await imp('split.mjs');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. One.\nT2. Two.\nT3. Three.\n');
  assert.equal(node('split.mjs', ['--notes', notes, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2,T3']).status, 0);
  assert.match(splitBriefLines(notes).join('\n'), /this is PR 1\. Review only these ticket lines: T1;/);
  assert.match(splitBriefLines(notes, 2).join('\n'), /this is PR 2\. Review only these ticket lines: T2, T3;/);
  assert.match(splitBriefLines(notes, 0).join('\n'), /this is PR 1\./, 'no PR given (0: no split at the pin): the split\'s own');
});

test('[family 26, split.mjs:289] a line the owner dropped after the split is listed only as dropped by the user', () => {
  const repo = fresh('shop'), notes = fresh('notes');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. The list shows the due date.\nT2. The list is sorted by the due date.\nT3. The export holds the due date column.\n');
  const saved = node('split.mjs', ['--notes', notes, '--prs', '2', '--current', '1', '--lines', '1=T1,T2;2=T3']);
  assert.equal(saved.status, 0, saved.stdout + saved.stderr);
  // The owner drops T2 (this PR) and T3 (a later PR) after the split was saved (lines.mjs --drop writes this mark).
  const text = fs.readFileSync(path.join(notes, 'lines.md'), 'utf8')
    .replace(/^T2\. /m, 'T2. [dropped by the user: "not needed"] ')
    .replace(/^T3\. \[set aside: PR 2 of 2\] /m, 'T3. [dropped by the user: "later, maybe"] ');
  fs.writeFileSync(path.join(notes, 'lines.md'), text);
  const r = node('split.mjs', ['--handover', '--notes', notes, '--repo', repo]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const hand = fs.readFileSync(path.join(notes, 'handover.md'), 'utf8');
  for (const [t, words] of [['T2', 'not needed'], ['T3', 'later, maybe']]) {
    const rows = hand.split('\n').filter((l) => l.startsWith(`- ${t}. `) || l.includes(` · ${t}. `) || l.includes(`: ${t}. `));
    assert.deepEqual(rows, [`- ${t}. ${t === 'T2' ? 'The list is sorted by the due date.' : 'The export holds the due date column.'} — dropped by the user: "${words}"`], hand);
  }
  assert.match(hand, /^- T1\. The list shows the due date\. — PR 1, no test quotes it yet$/m, hand);
});
