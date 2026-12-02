// 2026-11-30 (owner, part D task 1): the strong model thinks, a fast worker does the routine. Test 6: the main session
// waited 38.8 of 64.8 minutes on its own runs of the proof, the checks and the tests. The steps name the routine
// commands for a worker (chores.mjs writes its brief), the review starts beside the proof, a worker's own evidence run
// counts as the session's (never a reviewer's), and the reviewers keep their strongest setting.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { STEPS, due, render, workerLine } from '../scripts/steps.mjs';
import { sessionRuns } from '../scripts/trusted.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'light-d-worker-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function facts(over = {}) {
  const base = {
    lane: 'small', size: 'small', testsOnly: false, last: false, round: 0, stop: 3, base: 'origin/staging',
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, reviewEarly: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { code: undefined, all: undefined, beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r/my repo', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/my repo/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };

test('a worker may run the checks, the proof, the suite and the bookkeeping; never a note answer, a brief, a commit or an install', () => {
  for (const yes of ["node /g/pre-review.mjs --before-proof --repo '/r/my repo' --was small", "node /g/red-proof.mjs --repo '/r/my repo' --old x -- npx vitest", 'node /g/evidence.mjs --spec /n/s.json',
    "node /g/breaks.mjs seed --breaks /n/breaks.json --repo '/r/my repo' --base x", "node /g/places.mjs --refresh /n/places.md --repo '/r/my repo'", "node /g/sanad.mjs pr-body --repo '/r/my repo'",
    "cd '/r/my repo/web' && npx vitest run a.test.ts"]) assert.ok(workerLine(yes), yes);
  for (const no of ["node /g/notes.mjs list --open --repo '/r/my repo'", "node /g/review-brief.mjs --pin --repo '/r/my repo'", "git -C '/r/my repo' status --short",
    "node /g/sanad.mjs size --repo '/r/my repo'", "node /g/siblings.mjs --brief --notes /n", "cd '/r/my repo/web' && npm ci", "node /g/places.mjs --close /n/places.md --set X"]) assert.equal(workerLine(no), false, no);
});

test('the printed steps name the worker once when a routine command is due, and not when only judgement is due', () => {
  const cheap = render(due(facts({ checks: { beforeProof: false } })), ctx, facts({ checks: { beforeProof: false } })).join('\n');
  assert.match(cheap, /^WORKER: \d+ routine command\(s\) of this round go to a worker, never run by you: node \/g\/chores\.mjs --repo '\/r\/my repo' --notes \/n writes its brief; launch the sonnet-worker/m);
  assert.equal(cheap.split('\nWORKER:').length, 2, 'one WORKER line');
  const pin = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const notes = facts({ pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: true }, notes: { known: true, all: [{ n: 1, kind: 'Bug', text: 'x' }], open: [{ n: 1, kind: 'Bug', text: 'x' }] } });
  assert.doesNotMatch(render(due(notes), ctx, notes).join('\n'), /^WORKER:/m, 'the notes are judged by the main session');
});

test('the review starts beside the proof once the checks before the proof passed, without waiting for the proof\'s first runs', () => {
  const ready = facts({ checks: { beforeProof: true } });
  const ids = due(ready).map((s) => s.id);
  assert.ok(ids.includes('proof') && ids.includes('review'), ids.join(','));
  assert.ok(!due(facts({ checks: { beforeProof: false } })).map((s) => s.id).includes('review'), 'not before the checks pass');
  assert.ok(!due(facts({ checks: { beforeProof: true }, selfRead: 'h1' })).map((s) => s.id).includes('review'), 'not while the proof is held');
});

test('chores.mjs writes the worker\'s brief: only the due routine commands, word for word, and the rules', async () => {
  const { choreLines, choresText, RULES } = await import('../scripts/chores.mjs');
  const f = facts({ checks: { beforeProof: false } });
  const lines = choreLines(f, ctx);
  assert.ok(lines.length > 0);
  assert.ok(lines.every((l) => workerLine(l.text)));
  assert.ok(lines.some((l) => /pre-review\.mjs --before-proof --repo '\/r\/my repo'/.test(l.text)));
  const text = choresText(f, ctx, lines);
  for (const r of RULES) assert.ok(text.includes(r));
  assert.match(text, /never write a NOTE, REVIEW, GATE or CHECK RETIRED line/);
});

// A session log, and one helper log beside it with the given agent type, whose single call is an evidence run.
const scanner = require(path.join(here, '..', '..', '..', 'hooks', 'lib', 'transcript-scan.js'));
const EVIDENCE = (process.env.HOME || os.homedir()).replace(/\\/g, '/') + '/.claude/skills/gate/scripts/evidence.mjs';
let n = 0;
function logs({ agentType, command = `node ${EVIDENCE} --spec s.json`, status = 'passed', background = false, tree = 'a'.repeat(40), text = null, isError = false, second = null }) {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const main = path.join(dir, 'session.jsonl');
  const line = (o) => JSON.stringify(o);
  fs.writeFileSync(main, [
    line({ type: 'assistant', timestamp: '2026-11-30T10:00:00Z', cwd: repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Agent', input: { subagent_type: agentType, prompt: 'Read chores.md and do what it says.' } }] } }),
    line({ type: 'user', timestamp: '2026-11-30T10:00:01Z', cwd: repo, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'agentId: abc' }] }, toolUseResult: { agentId: 'abc', status: 'completed' } }),
    line({ type: 'assistant', timestamp: '2026-11-30T10:10:00Z', cwd: repo, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } }),
  ].join('\n') + '\n');
  const sub = path.join(dir, 'session', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ agentType }));
  const rec = { runId: '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e', status, nativeExitCode: status === 'passed' ? 0 : 1, cwd: repo, executable: 'node', args: ['--test', 'a.test.mjs'], source: { toplevel: repo, treeBefore: tree, treeAfter: tree } };
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), [
    line({ type: 'assistant', isSidechain: true, timestamp: '2026-11-30T10:02:00Z', cwd: repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'Bash', input: { command, ...(background ? { run_in_background: true } : {}) } }] } }),
    line({ type: 'user', isSidechain: true, timestamp: '2026-11-30T10:05:00Z', cwd: repo, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', ...(isError ? { is_error: true } : {}), content: background ? 'Command running in background with ID: b1' : text !== null ? text : 'CHECK_COMPLETED ' + JSON.stringify(rec) }] }, toolUseResult: background ? { backgroundTaskId: 'b1' } : { exitCode: status === 'passed' ? 0 : 1 } }),
    // A second run of the same check, later, with its own status (a rerun).
    ...(second ? [
      line({ type: 'assistant', isSidechain: true, timestamp: '2026-11-30T10:06:00Z', cwd: repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h2', name: 'Bash', input: { command } }] } }),
      line({ type: 'user', isSidechain: true, timestamp: '2026-11-30T10:08:00Z', cwd: repo, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h2', is_error: second === 'failed', content: 'CHECK_COMPLETED ' + JSON.stringify({ ...rec, runId: '1f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e', status: second, nativeExitCode: second === 'passed' ? 0 : 1 }) }] }, toolUseResult: { exitCode: second === 'passed' ? 0 : 1 } }),
    ] : []),
  ].join('\n') + '\n');
  return { main, tree };
}
const passed = (r, tree) => (r.passingReceipts || []).some((c) => c.treeAfter === tree);

test('the scanner counts a worker\'s own passing evidence run as the session\'s, with its tree', () => {
  const { main, tree } = logs({ agentType: 'sonnet-worker' });
  const r = scanner.scanTranscript(main);
  assert.ok(passed(r, tree), JSON.stringify(r.passingReceipts));
  assert.ok(r.passedTrees.includes(tree));
});

test('the scanner never counts a reviewer\'s run, an echo of a receipt, or a background run; a worker\'s failure is a failure', () => {
  assert.equal(passed(scanner.scanTranscript(logs({ agentType: 'recheck-reviewer' }).main), 'a'.repeat(40)), false, 'a reviewer runs red tests on purpose');
  assert.equal(passed(scanner.scanTranscript(logs({ agentType: 'sonnet-worker', command: 'echo done' }).main), 'a'.repeat(40)), false, 'only an evidence run');
  assert.equal(passed(scanner.scanTranscript(logs({ agentType: 'sonnet-worker', background: true }).main), 'a'.repeat(40)), false);
  const failed = scanner.scanTranscript(logs({ agentType: 'sonnet-worker', status: 'failed' }).main);
  assert.equal(passed(failed, 'a'.repeat(40)), false);
  assert.notEqual(failed.lastFailedVerify, -1, 'the stop gate sees the worker\'s failed check');
});

test('ready reads a worker\'s runs beside the session\'s, in time order; a reviewer\'s runs are not read', () => {
  const w = logs({ agentType: 'sonnet-worker' });
  assert.ok(sessionRuns(w.main).some((r) => r.id === 'h1' && /CHECK_COMPLETED/.test(r.output)));
  const v = logs({ agentType: 'independent-reviewer' });
  assert.equal(sessionRuns(v.main).some((r) => r.id === 'h1'), false);
});

// Review (2026-11-30, Codex note): a rerun that failed with an error result was dropped, so ready saw only the pass.
test('a failed rerun of the same check, with an error result, is read after the pass: ready and the scanner see the failure', async () => {
  const { seenReceipts } = await import('../scripts/trusted.mjs');
  const { main, tree } = logs({ agentType: 'sonnet-worker', second: 'failed' });
  const runs = sessionRuns(main);
  assert.deepEqual(runs.map((r) => r.id), ['h1', 'h2'], 'both runs, in time order');
  const scan = scanner.scanTranscript(main);
  assert.notEqual(scan.lastFailedVerify, -1, 'the later failure stands for the stop gate');
  assert.deepEqual(seenReceipts(runs, scan.passingReceipts).filter((r) => r.source.treeAfter === tree), [], 'ready takes no pass that a later failure of the same check outranks');
});

// Review (2026-11-30, Claude note): the worker runs the printed proof; the stop gate must see it.
test('the scanner counts a worker\'s plain red-proof run that proved the fix', () => {
  const RP = EVIDENCE.replace('evidence.mjs', 'red-proof.mjs');
  const { main } = logs({ agentType: 'sonnet-worker', command: `node ${RP} --repo r --old base --files a.ts --breaks n/breaks.json --then-green --log n/proof-page.log -- npx vitest run a.test.ts`, text: 'RED-PROOF: PROVED — 2 of 2 breaks caught\nran green: exit 0' });
  assert.notEqual(scanner.scanTranscript(main).lastVerify, -1);
  const { main: other } = logs({ agentType: 'independent-reviewer', command: `node ${RP} --repo r --old base --files a.ts --breaks n/breaks.json --then-green --log n/proof-page.log -- npx vitest run a.test.ts`, text: 'RED-PROOF: PROVED — 2 of 2 breaks caught\nran green: exit 0' });
  assert.equal(scanner.scanTranscript(other).lastVerify, -1, 'never a reviewer\'s proof');
});

test('the worker line: a quoted gate path counts; ready stays with the main session; no WORKER line on a Codex host; the brief says one worker at a time', async () => {
  assert.ok(workerLine("node '/home/a b/.claude/skills/gate/scripts/pre-review.mjs' --before-proof --repo x"));
  assert.equal(workerLine("node /g/sanad.mjs ready --repo '/r/my repo'"), false);
  const f = facts({ checks: { beforeProof: false } });
  assert.doesNotMatch(render(due(f), { ...ctx, engine: 'codex' }, f).join('\n'), /^WORKER:/m);
  const { RULES } = await import('../scripts/chores.mjs');
  assert.ok(RULES.some((r) => /You are the only worker running/.test(r)));
});

test('the suite step prints its exact evidence command as a command line, so the worker\'s brief carries it', () => {
  const f = facts({ suite: { done: false, receipt: null, ci: '', mark: 'node x', run: "node /g/evidence.mjs --spec /n/specs/suite.json" } });
  const lines = STEPS.find((s) => s.id === 'gate').lines(ctx, f);
  assert.ok(lines.some((l) => !l.plain && l.text === 'node /g/evidence.mjs --spec /n/specs/suite.json' && workerLine(l.text)), JSON.stringify(lines));
});

test('the reviewers keep their strongest setting: the fresh eyes and the risk reviewer on Opus at xhigh, every Codex role at xhigh', () => {
  const top = path.join(here, '..', '..', '..');
  const front = (f) => fs.readFileSync(path.join(top, 'agents', f), 'utf8');
  assert.match(front('independent-reviewer.md'), /^model: opus$/m);
  assert.match(front('independent-reviewer.md'), /^effort: xhigh$/m);
  // The Codex roles sit in the repository's codex/agents; an installed copy (~/.claude) has no such folder, and a test
  // never reads ~/.codex (CI has none), so there the repository's check is the one that counted.
  const codex = path.join(top, 'codex', 'agents');
  if (!fs.existsSync(codex)) return;
  const roles = fs.readdirSync(codex).filter((x) => /reviewer/.test(x));
  assert.ok(roles.length >= 2, roles.join(','));
  for (const f of roles) assert.match(fs.readFileSync(path.join(codex, f), 'utf8'), /^model_reasoning_effort = "xhigh"$/m, f);
});

// The project record needs no loop.md line: `start` prints it, and prints the learn command when there is none.
test('loop.md names the worker line and the early review, under 14,000 bytes; the moved test rules live in loop-rare-cases.md', () => {
  const ref = path.join(here, '..', '..', 'sanad', 'reference');
  const loop = fs.readFileSync(path.join(ref, 'loop.md'), 'utf8');
  const rare = fs.readFileSync(path.join(ref, 'loop-rare-cases.md'), 'utf8');
  assert.ok(Buffer.byteLength(loop) < 14000, `loop.md is ${Buffer.byteLength(loop)} bytes`);
  assert.match(loop, /Its `WORKER:` line hands routine runs to a worker\./);
  assert.match(loop, /in one message; round 1 starts beside the proof\./);
  for (const moved of ['A stricter rule on an old field gets the two `OLD DATA` tests of [review-checklist.md](review-checklist.md).', 'Every wait in a test has its own bound.']) {
    assert.ok(rare.includes(moved), 'twin missing: ' + moved);
    assert.ok(!loop.includes(moved), 'still in loop.md: ' + moved);
  }
  // Review (2026-11-30, Claude note): the rules read on every task stay in loop.md.
  for (const kept of ['A data write runs on the real database provider.', 'A new or stricter rule on a field that already has rows: count the rows that break it; those rows become test data.']) assert.ok(loop.includes(kept), kept);
  assert.match(loop, /More: Tests in \[loop-rare-cases\.md\]\(loop-rare-cases\.md\)\./);
});
