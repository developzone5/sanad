// 2026-12-15 (owner, 1.5.0 checking rule): "Walk tests: a medium task, and a task split into two PRs, from the plan to
// "ready", showing items 1, 5, 8, 11 and 14 in the printed steps."
// This walk is the task split into two PRs. The builder does what `sanad.mjs next` prints, with the real tools, on a
// throwaway git repository. The ticket has two lines: T1 (the order limit comes from a setting) and T2 (the order page
// shows it). The plan puts T1 in PR 1 and T2 in PR 2.
//   item 5   the plan stop prints the plan's fixed shape, with "PR k — does" and "PR k — serves" for each PR.
//   item 8   the same stop prints the split.mjs line; split.mjs saves "this task has 2 PRs, PR 1 is the current one" and
//            sets T2 aside; check-ticket-lines asks a test for T1 only and names T2 "set aside for PR 2 of 2"; the review
//            brief the review step prints carries the SPLIT block. After "ready", `split.mjs --current 2` sets T1 aside and
//            makes T2 live: the next round's check asks a test for T2 only, and the brief of PR 2 says "this is PR 2".
//   item 14  the end-list note is shown in four plain lines by `notes.mjs ask`, never without its plain entry.
//   item 11  the ready step prints `try-it.mjs find` and `try-it.mjs plan` before `push-check`.
// Temp folders only: a home, a state folder, a temp folder and an empty git config of this test's own; no session id, and
// a Codex home that does not exist, so Codex is never "on this machine" whatever PATH holds. No network, no time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-walk-split-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
}
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`, SANAD_CODEX_HOME: `${root}/no-codex-home`,
});
const repo = `${root}/shop`, notes = `${root}/notes/limit`;

function tool(name, args) {
  const r = spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const ok = (r, what) => { assert.equal(r.code, 0, `${what}\n${r.out}`); return r.out; };
const git = (...a) => {
  const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// The words of one printed command line: plain words, '…' (the steps' own quoting, with '\'' for a quote) and "…".
function words(line) {
  const out = [];
  let cur = null, i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    cur ??= '';
    if (ch === "'") { const end = line.indexOf("'", i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '"') { const end = line.indexOf('"', i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '\\' && line[i + 1] === "'") { cur += "'"; i += 2; } else { cur += ch; i++; }
  }
  if (cur !== null) out.push(cur);
  return out;
}
// The lines of one printed step: its header and its indented lines.
function block(out, id) {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`STEP ${id} `));
  assert.ok(at >= 0, `STEP ${id} is printed\n${out}`);
  const rest = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('  ')) break; rest.push(l); }
  return rest;
}
const commands = (lines) => lines.filter((l) => /^ {2}(?:BACKGROUND )?\$ /.test(l)).map((l) => l.replace(/^ {2}(?:BACKGROUND )?\$ /, ''));
// Runs a printed command of a gate script as printed (node <script> <words>), with the placeholders the step names filled.
function runPrinted(line, fill = {}) {
  const w = words(line).map((x) => (x in fill ? fill[x] : x));
  assert.equal(w[0], 'node', line);
  const script = path.basename(w[1]);
  assert.equal(slash(path.dirname(w[1])), slash(scripts), `the printed command runs this plugin's own ${script}: ${line}`);
  return tool(script, w.slice(2));
}
const T1 = 'The order limit comes from the ORDER_LIMIT setting.';
const T2 = 'The order page shows the limit as a number of items.';
const TITLE1 = '[C1] the order limit comes from the ORDER_LIMIT setting';
const ticketLines = () => tool('check-ticket-lines.mjs', ['--lines', `${notes}/lines.md`, '--repo', repo]);

test('[1.5.0 5, 8, 11, 14] a task split into two PRs walks from the plan stop to "ready" on PR 1 with T2 set aside, then PR 2 makes T2 live and sets T1 aside', () => {
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "shop", "type": "module" }\n');
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return 10;\n}\n');
  write(`${repo}/src/page.mjs`, "import { orderLimit } from './limit.mjs';\nexport const limitText = (env) => `Limit: ${orderLimit(env)}`;\n");
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feat/order-limit');

  const said = [];
  const next = () => { const out = ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next'); said.push(out); return out; };

  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/limit.mjs', '--', 'node', '--test', 'src/limit.test.mjs']), 'start');
  write(`${notes}/ticket-text.md`, `${T1} ${T2}\n`);
  write(`${notes}/design.md`, 'PR 1: orderLimit reads ORDER_LIMIT.\nPR 2: the order page words the limit as a number of items.\nNo new file.\nNOT: one PR — the page text waits for its own review\n');
  assert.match(ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'orderLimit']), 'start --names'), /^START DONE: /m);
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place reads the limit\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'file:src/limit.mjs=C1', '--set', 'file:src/page.mjs=none: the page only calls orderLimit and shows what it returns']), 'places close');
  assert.match(fs.readFileSync(`${notes}/lines.md`, 'utf8'), /^T1\. The order limit comes from the ORDER_LIMIT setting\.\nT2\. The order page shows the limit as a number of items\.$/m);

  // THE PLAN STOP: the fixed shape names each PR, and the split line is printed with its note (items 5, 8).
  const plan = next();
  const size = block(plan, 'size');
  assert.ok(size.some((l) => /^ {2}2\. per PR, two lines: "PR k — does: <one line>" and "PR k — serves: <which part of the task, in his words>"/.test(l)), size.join('\n'));
  assert.ok(size.some((l) => /^ {2}7\. QUESTIONS: each one with the answer I recommend, saying what happens on yes and what happens on no, so the owner can reply "yes to all"$/.test(l)), size.join('\n'));
  const splitAt = size.findIndex((l) => /^ {2}\$ node \S*split\.mjs --notes \S+ --prs <N> --current 1 --lines "1=T1,T2;2=T3"$/.test(l));
  assert.ok(splitAt > 0, size.join('\n'));
  assert.match(size[splitAt + 1], /^ {2}only when the plan has more than one PR: it saves "this task has N PRs, PR k is the current one" and sets aside the lines of the other PRs; checks, places and reviews then work on the current PR only$/);
  const splitLine = commands([size[splitAt]])[0];
  const saved = ok(runPrinted(splitLine, { '<N>': '2', '1=T1,T2;2=T3': '1=T1;2=T2' }), 'split');
  assert.match(saved, /^SPLIT: this task has 2 PRs, PR 1 is the current one$/m, saved);
  assert.match(saved, /^ {2}SET ASIDE: T2 \(PR 2\)$/m, saved);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${notes}/split.json`, 'utf8')).lines, { T1: 1, T2: 2 });
  // Before any test: the check asks a test for T1 only; T2 is set aside for PR 2, never asked and never "dropped".
  let lines = ticketLines();
  assert.equal(lines.code, 1, lines.out);
  assert.match(lines.out, /^TICKET LINES: 0 of 1 covered · 1 set aside for other PRs \(split task\)$/m, lines.out);
  assert.match(lines.out, /^ {2}✗ L1 "T1: The order limit comes from the ORDER_LIMIT setting\." — no test quotes it/m, lines.out);
  assert.match(lines.out, /^ {2}– T2 set aside for PR 2 of 2 \(split task\)$/m, lines.out);
  assert.doesNotMatch(lines.out, /✗ L2|T2 dropped/, lines.out);
  const sized = ok(runPrinted(commands(size).find((c) => /sanad\.mjs size /.test(c)), { 'PLANNED-FILES': 'src/limit.mjs', NAMES: 'orderLimit' }), 'size');
  assert.match(sized, /^SIZE SAVED: small/m, sized);
  ok(runPrinted(commands(size).find((c) => /plan-places\.mjs --save /.test(c))), 'plan places save');
  // Item 38: the plan's section "What this change rests on", every line checked.
  write(`${notes}/rests-on.md`, '# What this change rests on\n- [rests on it] the order limit is read in one place today, orderLimit | checked: src/limit.mjs line 2, the only reader\n');
  write(`${notes}/promises.md`, '# What this change promises\n- an order over the limit is refused | test: src/limit.test.mjs, the over limit test\n');

  // PR 1, after the go: the fix and its test, one commit, the own read, the proof.
  assert.match(next(), /^STEP tests-fix /m);
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return Number(env.ORDER_LIMIT);\n}\n');
  write(`${repo}/src/limit.test.mjs`, `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { orderLimit } from './limit.mjs';\n// ${T1}\ntest('${TITLE1}', () => {\n  assert.equal(orderLimit({ ORDER_LIMIT: '25' }), 25);\n});\n`);
  git('add', 'src/limit.mjs', 'src/limit.test.mjs'); git('commit', '-qm', 'feat: read the order limit from ORDER_LIMIT');
  ok(runPrinted(commands(block(next(), 'self-read')).find((c) => /sanad\.mjs self-read /.test(c)), { FOUND: 'none' }), 'self-read');
  lines = ticketLines();
  assert.equal(lines.code, 0, lines.out);
  assert.match(lines.out, /^TICKET LINES: 1 of 1 covered · 1 set aside for other PRs \(split task\)$/m, lines.out);
  assert.match(lines.out, /^ {2}– T2 set aside for PR 2 of 2 \(split task\)$/m, lines.out);
  let out = next();
  const proofLine = commands(block(out, 'proof')).find((c) => /red-proof\.mjs /.test(c));
  assert.match(ok(runPrinted(proofLine), 'proof'), /^RED-PROOF: PROVED ✓/m);

  // The review the step prints: both briefs carry the SPLIT block of PR 1.
  out = next();
  ok(runPrinted(commands(block(out, 'review')).find((c) => /review-brief\.mjs --pin /.test(c))), 'review pin');
  const SPLIT1 = 'SPLIT: this task has 2 PRs; this is PR 1. Review only these ticket lines: T1; lines of other PRs are set aside, not findings.';
  for (const f of ['brief.md', 'brief-fresh.md']) assert.ok(fs.readFileSync(`${notes}/${f}`, 'utf8').split(/\r?\n/).includes(SPLIT1), f);
  const pin = JSON.parse(fs.readFileSync(`${notes}/review-pin.json`, 'utf8')).pins[0];
  const after = new Date(Date.parse(pin.at) + 2000);
  write(`${notes}/claude-fresh.md`, 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
  write(`${notes}/second-review.md`, 'RECOMMEND: PASS\n\nNOTES:\nQuestion | src/limit.mjs:2 | should a missing ORDER_LIMIT stop the app at start instead of giving NaN? | recommend: yes, stop at start with a clear message\nEND NOTES\n\nNOT VERIFIED: none\n');
  for (const f of ['claude-fresh.md', 'second-review.md']) fs.utimesSync(`${notes}/${f}`, after, after);

  // READY on PR 1: the end list, then the ready step.
  const end = next();
  const steps = [...end.matchAll(/^STEP (\S+) /gm)].map((m) => m[1]);
  assert.ok(steps.includes('verdict') && steps.includes('ready') && steps.indexOf('verdict') < steps.indexOf('ready'), `the walk reaches ready:\n${end}`);
  const askLine = commands(block(end, 'verdict')).find((c) => /notes\.mjs ask /.test(c));
  assert.ok(askLine, end);
  const refused = ok(runPrinted(askLine), 'ask with no plain entry');
  assert.match(refused, /^PLAIN MISSING: \[N1\] — it has no plain entry/m, refused);
  assert.doesNotMatch(refused, /^What happens:/m, refused);
  // The plain entry names its note when the ask's template asks for it (the note's identity, beside its number).
  const noteId = (/"N1": \{"note": "([0-9a-f]+)"/.exec(refused) || [])[1];
  write(`${notes}/plain-findings.json`, JSON.stringify({ N1: {
    ...(noteId ? { note: noteId } : {}),
    happens: 'When a server has no limit setting, every order there is refused',
    who: 'Every customer who orders on that server',
    recommend: 'Stop the app at start with a clear message',
    why: 'a missing setting is then found at deploy, not by a customer',
    risk: 'the page of PR 2 still shows no limit until PR 2 ships',
    yes: 'I add the start check and its test in PR 1',
    no: 'The app starts, and orders fail until the setting is set',
  } }, null, 2) + '\n');
  const rows = ok(runPrinted(askLine), 'ask').split(/\r?\n/);
  const q = rows.indexOf('Question 1 of 1');
  assert.ok(q > 0, rows.join('\n'));
  assert.deepEqual(rows.slice(q + 1, q + 5), [
    'What happens: When a server has no limit setting, every order there is refused',
    'Who is affected: Every customer who orders on that server',
    'My recommendation: Stop the app at start with a clear message — because a missing setting is then found at deploy, not by a customer. It leaves this risk in place: the page of PR 2 still shows no limit until PR 2 ships.',
    'Answer: yes → I add the start check and its test in PR 1; no → The app starts, and orders fail until the setting is set',
  ], rows.join('\n'));
  const ready = block(end, 'ready');
  const at = (re) => { const i = ready.findIndex((l) => re.test(l)); assert.ok(i >= 0, `${re} in the ready step:\n${ready.join('\n')}`); return i; };
  const find = at(/^ {2}\$ node \S*try-it\.mjs find --repo \S+$/), tryPlan = at(/^ {2}\$ node \S*try-it\.mjs plan --repo \S+ --notes \S+ --account /), check = at(/^ {2}\$ node \S*sanad\.mjs push-check --repo \S+(?: --base \S+)?$/);
  assert.ok(find < tryPlan && tryPlan < check, ready.join('\n'));
  assert.match(ok(runPrinted(commands([ready[find]])[0]), 'try-it find'), /^TRY-IT WAY: /m);

  // 2026-12-15 (owner, 1.5.0 item 49): the PR text of PR 1 opens with the series block; the briefs carry it; "ready" holds
  // while the PR text lacks the block of now.
  const SERIES1 = ['<!-- sanad-series -->', '**This PR is PR 1 of 2 of one task.**', '- PR 1 of 2: this PR', '- PR 2 of 2: not opened yet',
    'Left to another PR of this task:', `- T2 → PR 2 of 2 (not opened yet): ${T2}`, '<!-- /sanad-series -->'];
  for (const f of ['brief.md', 'brief-fresh.md']) {
    const text = fs.readFileSync(`${notes}/${f}`, 'utf8').split(/\r?\n/);
    const at = text.indexOf(SERIES1[0]);
    assert.ok(at > 0 && SERIES1.every((l, i) => text[at + i] === l), `${f} carries the series block:\n${text.join('\n')}`);
    // 2026-12-16 (Codex review PR 113, family 27): the rule is the recheck on the combined code, run by the reviewer itself.
    assert.ok(text.some((l) => /^A finding that this block assigns to another PR of the series stays a note at its severity unless a recheck on the combined code/.test(l)), f);
  }
  const body = ok(tool('sanad.mjs', ['pr-body', '--repo', repo, '--notes', notes]), 'pr-body');
  assert.match(body, /^PR TEXT: the series block of now is at the top of \S+pr-body\.md \(PR text of a split task\)$/m, body);
  const prText = fs.readFileSync(`${notes}/pr-body.md`, 'utf8').split(/\r?\n/);
  assert.deepEqual(prText.slice(0, SERIES1.length), SERIES1, prText.join('\n'));
  assert.doesNotMatch(tool('sanad.mjs', ['ready', '--repo', repo, '--notes', notes]).out, /series block/);
  write(`${notes}/pr-body.md`, prText.slice(SERIES1.length).join('\n'));
  const held = tool('sanad.mjs', ['ready', '--repo', repo, '--notes', notes]).out;
  assert.match(held, /^READY NOT DONE — PR text: .*the series block at the top is missing or not the block of now \(run sanad\.mjs pr-body\)/m, held);
  ok(tool('sanad.mjs', ['pr-body', '--repo', repo, '--notes', notes]), 'pr-body again');
  assert.deepEqual(fs.readFileSync(`${notes}/pr-body.md`, 'utf8').split(/\r?\n/).slice(0, SERIES1.length), SERIES1);

  // PR 2: the saved split moves on. T1 is set aside for PR 1, T2 is live: the next round's check asks a test for T2 only.
  const moved = ok(tool('split.mjs', ['--notes', notes, '--current', '2']), 'split --current 2');
  assert.match(moved, /^SPLIT: this task has 2 PRs, PR 2 is the current one$/m, moved);
  assert.match(moved, /^ {2}SET ASIDE: T1 \(PR 1\)$/m, moved);
  assert.equal(JSON.parse(fs.readFileSync(`${notes}/split.json`, 'utf8')).current, 2);
  // 2026-12-16 (Codex review PR 113, family 25): check lines keep their numbers, so PR 1's place P1 (src/limit.mjs → C1)
  // now names a check line set aside for PR 1, which closes no place of PR 2. The builder closes it as the split says.
  assert.match(moved, /^ {2}PLACES: places\.md is not changed by the tool: close a place that only another PR changes as "none: set aside for a later part of this split task"/m, moved);
  const limitPlace = (/^(?:[-*]\s+)?P(\d+)\b.*src\/limit\.mjs.*→\s*C1\s*$/m.exec(fs.readFileSync(`${notes}/places.md`, 'utf8')) || [])[1];
  assert.ok(limitPlace, fs.readFileSync(`${notes}/places.md`, 'utf8'));
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', `P${limitPlace}=none: set aside for a later part of this split task`]), 'places close for PR 2');
  lines = ticketLines();
  assert.equal(lines.code, 1, lines.out);
  assert.match(lines.out, /^TICKET LINES: 0 of 1 covered · 1 set aside for other PRs \(split task\)$/m, lines.out);
  assert.match(lines.out, /^ {2}– T1 set aside for PR 1 of 2 \(split task\)$/m, lines.out);
  assert.match(lines.out, /^ {2}✗ L2 "T2: The order page shows the limit as a number of items\." — no test quotes it/m, lines.out);
  assert.doesNotMatch(lines.out, /✗ L1/, lines.out);
  // 2026-12-16 (Codex review PR 113, family 24): PR 2 walks its own steps from its own plan stop; PR 1's pins, seat runs
  // and records are not PR 2's. The review line is run as printed (the --recheck was taken off here before, which hid that
  // PR 1's pins made PR 2's review a re-check of PR 1's round): PR 2's first round is a full round, pinned under PR 2.
  let pr2Code = false, pr2Review = null;
  const pr2Steps = [];
  for (let i = 0; i < 12 && !pr2Review; i++) {
    const out = next();
    const ids = [...out.matchAll(/^STEP (\S+) /gm)].map((m) => m[1]);
    pr2Steps.push(ids.join(' '));
    const cmds = (id) => commands(block(out, id));
    pr2Review = ids.flatMap(cmds).find((c) => /review-brief\.mjs --(?:pin|recheck) /.test(c)) || null;
    if (pr2Review) break;
    if (ids.includes('size')) {
      ok(runPrinted(cmds('size').find((c) => /sanad\.mjs size /.test(c)), { 'PLANNED-FILES': 'src/page.mjs', NAMES: 'limitText' }), 'size of PR 2');
      const places = cmds('size').find((c) => /plan-places\.mjs --save /.test(c));
      if (places) ok(runPrinted(places), 'plan places of PR 2');
      continue;
    }
    if (ids.includes('tests-fix') && !pr2Code) {
      write(`${repo}/src/page.mjs`, "import { orderLimit } from './limit.mjs';\nexport const limitText = (env) => `Up to ${orderLimit(env)} items`;\n");
      // 2026-12-16 (Codex review PR 113, family 25): check line numbers never change, so T2's check line is C2 in PR 2 too.
      write(`${repo}/src/page.test.mjs`, `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { limitText } from './page.mjs';\n// ${T2}\ntest('[C2] the order page shows the limit as a number of items', () => {\n  assert.equal(limitText({ ORDER_LIMIT: '25' }), 'Up to 25 items');\n});\n`);
      git('add', 'src/page.mjs', 'src/page.test.mjs'); git('commit', '-qm', 'feat: the order page shows the limit');
      pr2Code = true;
      lines = ticketLines();
      assert.equal(lines.code, 0, lines.out);
      assert.match(lines.out, /^ {2}✓ L2 "T2: The order page shows the limit as a number of items\." → src\/page\.test\.mjs:4$/m, lines.out);
      assert.match(lines.out, /^ {2}– T1 set aside for PR 1 of 2 \(split task\)$/m, lines.out);
      continue;
    }
    if (ids.includes('self-read')) { ok(runPrinted(cmds('self-read').find((c) => /sanad\.mjs self-read /.test(c)), { FOUND: 'none' }), 'self-read of PR 2'); continue; }
    if (ids.includes('proof')) { assert.match(ok(runPrinted(cmds('proof').find((c) => /red-proof\.mjs /.test(c))), 'proof of PR 2'), /^RED-PROOF: PROVED ✓/m); continue; }
    break;
  }
  assert.ok(pr2Code && pr2Review, `PR 2 reaches its review with its code:\n${pr2Steps.join('\n')}\n${said[said.length - 1]}`);
  const pr2Brief = ok(runPrinted(pr2Review), 'the brief of PR 2');
  assert.match(pr2Brief, /^PIN: round \d+ /m, pr2Brief);
  const pr2Pins = JSON.parse(fs.readFileSync(`${notes}/review-pin.json`, 'utf8')).pins;
  assert.deepEqual(pr2Pins.map((p) => [p.kind, p.pr]), [['full', 1], ['full', 2]], JSON.stringify(pr2Pins));
  assert.equal(pr2Pins[1].commit, git('rev-parse', 'HEAD'));
  const SPLIT2 = 'SPLIT: this task has 2 PRs; this is PR 2. Review only these ticket lines: T2; lines of other PRs are set aside, not findings.';
  for (const f of ['brief.md', 'brief-fresh.md']) {
    const text = fs.readFileSync(`${notes}/${f}`, 'utf8').split(/\r?\n/);
    assert.ok(text.includes(SPLIT2), f);
    assert.ok(!text.includes(SPLIT1), f);
  }

  // The order of the walk: the split line at the plan stop, the code, the review, the end list, try-it, the push check.
  const all = said.join('\n');
  const first = (re) => { const i = all.search(re); assert.ok(i >= 0, String(re)); return i; };
  const order = [/split\.mjs --notes \S+ --prs <N>/, /^STEP tests-fix /m, /^STEP review /m, /notes\.mjs ask --repo /, /try-it\.mjs find /, /sanad\.mjs push-check /].map(first);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'the printed steps come in the order of the walk');
});
