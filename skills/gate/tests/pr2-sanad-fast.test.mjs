// 2026-12-12 (owner, PR 2 FAST PATH, items 2, 5, 6 and 8), the parts in sanad.mjs and lines.mjs:
// - item 2: the full suite is left to the repo's CI for every size when that CI runs it (2026-12-13, owner: the owner's
//   saved answer, git config sanad.suiteInCi); else it runs here once. ready and the PR text say the same.
// - item 5: a short owner reply ("go", "ok", "تم") is accepted where sanad.mjs and lines.mjs read the owner's words.
// - item 6: the budget and the round count are shown, never enforced.
// - item 8: sanad.stopRound, sanad.lateCheckLines and sanad.outsideList are retired: one still set changes nothing.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sanad from '../scripts/sanad.mjs';
import * as linesTool from '../scripts/lines.mjs';
import { waitsForOwner } from '../scripts/steps.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-fast-'));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
// `answer`: the owner's saved answer to the CI question (git config --local sanad.suiteInCi), 2026-12-13 (owner, CI answer).
async function taskFixture(answer = '', size = 'small') {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'Api'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'web', 'a.ts'), 'export const a = 1;\n');
  // 2026-12-12 (Codex re-check PR 110 N1): the suite runs in web here.
  fs.writeFileSync(path.join(repo, 'web', 'package.json'), '{}\n');
  fs.writeFileSync(path.join(repo, 'Api', 'b.cs'), 'class B {}\n');
  gitIn(repo, 'init', '-q', '-b', 'base');
  if (answer) gitIn(repo, 'config', '--local', 'sanad.suiteInCi', answer);
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  const out = [];
  const status = await sanad.main(['start', '--repo', repo, '--notes', fx.notes, '--base', 'base', '--suite', 'npx vitest run', '--side', 'page', '--cwd', 'web', '--fix-files', 'web/a.ts', '--', 'npx', 'vitest', 'run', 'a.test.ts'], (l) => out.push(l));
  assert.equal(status, 0, out.join('\n'));
  fs.writeFileSync(path.join(fx.notes, 'size.txt'), size + '\n');
  fs.writeFileSync(path.join(repo, 'web', 'a.ts'), 'export const a = 2;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix(a): two');
  return fx;
}
// The trusted reading ready and pr-body share, as the gate would hand it in: only the fields they read.
const trusted = (size, extra = {}) => ({ size, live: size, riskSignals: [], focused: null, seats: [], review: { ok: false, why: 'not reviewed in this test' },
  round: { need: 1, have: 0, missing: [] }, since: NaN, receipt: null, full: null, fullFits: false, fullSeen: false, shapes: '', override: '', retired: [], roundUnseen: '', ...extra });
const suiteItem = async (f) => (await sanad.readyItems(f)).find((i) => i.id === 'suite');
const suiteLine = (f) => sanad.evidenceBlock(f).find((l) => l.startsWith('- Suite:'));

test('item 2: a medium and a big task leave the full suite to the repo CI when that CI runs every side\'s suite', async () => {
  for (const size of ['medium', 'big']) {
    const fx = await taskFixture('yes', size);
    const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
    assert.equal(f.lane, size);
    assert.match(f.suite.ci, /the PR's CI checks/, `${size}: the suite step is left to CI`);
    assert.equal(f.suite.done, true, `${size}: no suite run is due here`);
    // ready: left to CI, and it asks for the focused tests' receipt, as on Small.
    f.trustedFacts = trusted(size);
    let item = await suiteItem(f);
    assert.equal(item.done, false);
    assert.match(item.why, /^left to CI: .*but the focused tests have no passing receipt on this tree/, item.why);
    f.trustedFacts = trusted(size, { focused: { runId: 'run-f' } });
    item = await suiteItem(f);
    assert.equal(item.done, true, item.why);
    assert.match(item.why, new RegExp(`^left to CI: .*the change sized now is ${size}\\); the focused tests passed on this tree \\(receipt run-f\\)`));
    // The PR text says the same.
    assert.match(suiteLine(f), /^- Suite: left to CI: /);
  }
});

test('item 2: with no CI job for a side, every code size runs the full suite here once, and ready and the PR text agree', async () => {
  for (const size of ['small', 'medium', 'big']) {
    const fx = await taskFixture('no', size);
    const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
    assert.equal(f.suite.ci, '', `${size}: not left to CI`);
    assert.equal(f.suite.done, false, `${size}: the suite step is due here`);
    f.trustedFacts = trusted(size);
    const item = await suiteItem(f);
    assert.equal(item.done, false);
    // 2026-12-13 (owner, CI answer): the one CI line, which and why.
    const line = 'CI: the full suite runs here once — the owner said no (git config sanad.suiteInCi)';
    assert.ok(item.why.endsWith(` — ${line}`), `${size}: ${item.why}`);
    assert.equal(suiteLine(f), `- Suite: NOT RUN on this tree — ${line}`, size);
    f.trustedFacts = trusted(size, { receipt: { runId: 'run-9' } });
    assert.equal((await suiteItem(f)).done, true);
    assert.equal(suiteLine(f), `- Suite: full suite: run once here (receipt run-9) — ${line}`, size);
  }
});

test('item 2: ready and the PR text read one rule for every size: left to CI in one means left to CI in the other', async () => {
  const fx = await taskFixture('no', 'small');
  const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  for (const cover of [{ all: true, line: 'CI: yes' }, { all: false, line: 'CI: no' }]) {
    f.suite.ciAnswer = cover;
    for (const size of ['tiny', 'small', 'medium', 'big', '']) {
      f.trustedFacts = trusted(size, { focused: { runId: 'run-f' } });
      const why = (await suiteItem(f)).why;
      const ready = /^left to CI/.test(why);
      const text = /^- Suite: left to CI/.test(suiteLine(f));
      assert.equal(ready, text, `size ${size || 'unknown'}, CI covers all: ${cover.all}`);
      // 2026-12-13 (Codex re-check r4, PR 110 F5): a text-only change (tiny) says in both that it runs no suite.
      assert.equal(ready, size !== 'tiny' && Boolean(size) && cover.all, `size ${size || 'unknown'}, CI covers all: ${cover.all}`);
      if (size === 'tiny') {
        assert.ok(why.startsWith(sanad.TEXT_NO_SUITE), why);
        assert.equal(suiteLine(f), `- Suite: ${sanad.TEXT_NO_SUITE}`);
      }
    }
  }
});

test('item 6: past the budget nothing is enforced: no BUDGET REACHED stop, no note sent to the end list, the time is still shown', async () => {
  const fx = await taskFixture('no','small');
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  // 2026-12-22 (1.6.5, Codex finding C2): the minutes come from the timer start saved, so its marks are written there.
  const timer = fs.readFileSync(path.join(fx.notes, sanad.TIMER_FILE), 'utf8').trim();
  assert.ok(timer.startsWith(fx.state), `the timer of this test's own state folder: ${timer}`);
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${ago(40)}\tstep\tstart: the user's request`, `${ago(30)}\twait\tthe owner reads the plan`, `${ago(20)}\tstep\tcode`, ''].join('\n'));
  const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  assert.ok(f.budget.used >= 29 && f.budget.used <= 31, `30 minutes of work counted: ${f.budget.used}`);
  const next = sanad.nextLines(f).join('\n');
  assert.doesNotMatch(next, /BUDGET REACHED/);
  assert.match(next, /^TIME: 30 of 20 min \(small, default\) — past the budget; shown only, the work goes on$/m);
  assert.equal(sanad.timeLine(f), 'time: budget 20 min (small, default), used 30 min — past the budget; shown only, the work goes on');
  // A Gap of the first round is fixed, not sent to the end list, though the budget is past.
  f.pins = [{ round: 1 }];
  f.notes = { known: true, all: [{ n: 1, kind: 'Gap', state: 'open', round: 1 }], open: [{ n: 1, kind: 'Gap', state: 'open', round: 1 }] };
  assert.deepEqual(waitsForOwner(f), []);
});

test('item 6 and item 8: no round limit: a note found in a later round is still fixed, not sent to the owner, and status names no stop round', async () => {
  const fx = await taskFixture('no','small');
  gitIn(fx.repo, 'config', 'sanad.stopRound', '2');
  for (const size of ['small', 'big']) {
    fs.writeFileSync(path.join(fx.notes, 'size.txt'), size + '\n');
    const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
    f.pins = [{ round: 1 }, { round: 2 }, { round: 3 }, { round: 4 }];
    const gap = { n: 7, kind: 'Gap', state: 'open', round: 4 };
    f.notes = { known: true, all: [gap], open: [gap] };
    assert.deepEqual(waitsForOwner(f), [], `${size}: a Gap of round 4 is fixed in the ticket`);
  }
  const out = [];
  await sanad.main(['status', '--repo', fx.repo, '--notes', fx.notes], (l) => out.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  assert.match(out.join('\n'), /^rounds: 0 \(no round limit: review goes on until every note is closed\)/m);
  assert.doesNotMatch(out.join('\n'), /before the stop rule/);
});

test('item 8: a retired key still set changes nothing: the printed steps are the same with and without it', async () => {
  const fx = await taskFixture('no','big');
  const next = async () => { const out = []; assert.equal(await sanad.main(['next', '--repo', fx.repo, '--notes', fx.notes], (l) => out.push(l)), 0); return out.join('\n'); };
  const plain = await next();
  gitIn(fx.repo, 'config', 'sanad.stopRound', '5');
  gitIn(fx.repo, 'config', 'sanad.lateCheckLines', 'false');
  gitIn(fx.repo, 'config', 'sanad.outsideList', path.join(fx.dir, 'outside.md'));
  assert.equal(await next(), plain);
  const f = sanad.readFacts({ repo: fx.repo, notes: fx.notes });
  assert.deepEqual(f.switches, { testsOnlyLane: false, designChoice: false, remoteHost: '' });
  assert.ok(!f.switchHits.some((h) => /stopround/i.test(h.key)), 'no switch line names sanad.stopRound');
  // Review F15 (2026-12-12): the unused RETIRED copy in sanad.mjs is gone; hooks/session-start.js RETIRED_KEYS is the one source.
  assert.equal(sanad.RETIRED, undefined, 'one list of retired keys: session start\'s');
  assert.ok(!f.switchHits.some((h) => /^(?:stopround|latechecklines|outsidelist)$/i.test(h.key)), 'no retired key is read as a switch');
});

test('item 5: the owner\'s short reply is accepted: a one-word size-down and a one-word dropped ticket line', async () => {
  const fx = await taskFixture('no','small');
  const say = async (...args) => { const out = []; const code = await sanad.main(['size', '--repo', fx.repo, '--notes', fx.notes, ...args], (l) => out.push(l)); return { code, out: out.join('\n') }; };
  const sized = await say('--files', 'web/a.ts,Api/b.cs', '--names', 'a');
  assert.equal(sized.code, 0, sized.out);
  const tool = JSON.parse(fs.readFileSync(path.join(fx.notes, 'size.json'), 'utf8')).tool;
  const below = ['tiny', 'small', 'medium', 'big'].slice(0, ['tiny', 'small', 'medium', 'big'].indexOf(tool));
  assert.ok(below.length, `the size check gave ${tool}: a size below it exists`);
  // Review F8: a short reply counts when it is the owner's whole newest message in the session; else it is refused.
  // 2026-12-16 (Codex review PR 113, family 28): and only as his plain yes to Sanad's own saved yes/no question, the last
  // line of Sanad's message right before it, saved before he answers. So the task's folder holds the saved question,
  // Sanad's message ends with it, and the log's times come after the save (the old log had the owner's messages alone).
  const QUESTION = `Size it down to ${below[0]}?`;
  // 2026-12-16 (owner, 1.5.0 item 29, finished): the size-down question is saved for the size-down (--for size-down).
  const asked = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', QUESTION, '--for', 'size-down', '--notes', fx.notes], { encoding: 'utf8', windowsHide: true });
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const base = Date.now() + 2000;
  const log = (...said) => {
    const file = path.join(fx.dir, `log-${++cases}.jsonl`);
    const rows = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `The change is ${tool}.\n${QUESTION}` }] }, timestamp: new Date(base).toISOString() },
      ...said.map((t, i) => ({ type: 'user', message: { role: 'user', content: t }, timestamp: new Date(base + (i + 1) * 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }))];
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
    return file;
  };
  const notTyped = await say('--files', 'web/a.ts,Api/b.cs', '--names', 'a', '--down', below[0], '--words', 'go', '--transcript', log('wait, do not go yet'));
  assert.equal(notTyped.code, 2, notTyped.out);
  assert.match(notTyped.out, /SIZE: not saved — "go" is under 8 characters: short words count only when they are the owner's whole newest message/);
  // A "go" he then overtook with another message is refused too.
  const overtaken = await say('--files', 'web/a.ts,Api/b.cs', '--names', 'a', '--down', below[0], '--words', 'go', '--transcript', log('go', 'and also the export page'));
  assert.equal(overtaken.code, 2, overtaken.out);
  const down = await say('--files', 'web/a.ts,Api/b.cs', '--names', 'a', '--down', below[0], '--words', 'go', '--transcript', log('go'));
  assert.equal(down.code, 0, down.out);
  assert.match(down.out, new RegExp(`SIZE DOWN: ${tool} → ${below[0]} — the owner's words: "go"`));
  // Still refused with no words at all.
  assert.equal((await say('--files', 'web/a.ts', '--down', 'tiny', '--words', '   ')).code, 2);

  const text = '# Lines\n\nT1. Fix the title\nT2. Show it once\n';
  assert.match(linesTool.dropLine(text, 'T2', 'ok').text, /^T2\. \[dropped by the user: "ok"\] Show it once$/m);
  assert.match(linesTool.dropLine(text, 'T1', 'تم').text, /^T1\. \[dropped by the user: "تم"\] Fix the title$/m);
  assert.throws(() => linesTool.dropLine(text, 'T1', '  '), /--drop needs --words/);
  assert.throws(() => linesTool.dropLine(text, 'T1', '--out'), /--drop needs --words/);
  // The owner's Arabic go on the plan drops a background sentence too; a "No." still does not.
  const file = path.join(fx.dir, 'lines.md');
  fs.writeFileSync(file, text);
  // 2026-12-16 (Codex review PR 113, family 28, wave 2): the go on the plan counts only as his plain yes to the plan's
  // saved question (ask-yn in the lines file's folder), right after Sanad's message that ends with it. The go alone, with
  // no session log, drops nothing (NOT SURE).
  const PLAN_Q = 'Go with this plan?';
  // 2026-12-16 (Codex review PR 113, family 28, round 2): the question is saved for the plan (--for plan).
  const plan = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', PLAN_Q, '--for', 'plan', '--notes', fx.dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  const alone = spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T2', '--go', 'تم', '--out', file], { encoding: 'utf8', windowsHide: true });
  assert.equal(alone.status, 2, alone.stdout + alone.stderr);
  assert.match(alone.stderr, /NOT SURE/);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  const planAt = Date.now() + 2000;
  const planLog = path.join(fx.dir, 'plan-log.jsonl');
  fs.writeFileSync(planLog, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `T2: background, no check\n${PLAN_Q}` }] }, timestamp: new Date(planAt).toISOString() },
    { type: 'user', message: { role: 'user', content: 'تم' }, timestamp: new Date(planAt + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'plan' },
  ].map((r) => JSON.stringify(r) + '\n').join(''));
  const go = spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T2', '--go', 'تم', '--out', file, '--transcript', planLog], { encoding: 'utf8', windowsHide: true });
  assert.equal(go.status, 0, go.stderr);
  assert.match(fs.readFileSync(file, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: تم"\] Show it once$/m);
  const no = spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T1', '--go', 'No.', '--out', file], { encoding: 'utf8', windowsHide: true });
  assert.equal(no.status, 2);
});
