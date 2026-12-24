// 2026-12-15 (owner, 1.5.0 checking rule): "Walk tests: a medium task, and a task split into two PRs, from the plan to
// "ready", showing items 1, 5, 8, 11 and 14 in the printed steps." Plus item 38: the plan has the section "What this change
// rests on"; here a new setting set outside the repository is one of its lines.
// This walk is the medium task. The builder does what `sanad.mjs next` prints, with the real tools, on a throwaway git
// repository: start, the second look's record, the places, the plan stop and the size (medium: the plan adds the new
// required setting ORDER_LIMIT to .env.example, a startup config file), the fix and its test, one commit, the own read, the
// break plan, the proof, the review pin, the two reviewers' report files (one Question for the owner), and on to the step
// where "ready" is printed. Every check reads the printed output of the real scripts, never their source text.
// 2026-12-19 (owner, 1.6.3): the plan starts with the size and ends with every ticket line and its cover (items 3, 5); beside
// the review only the red check runs, and the break proof once the review passed (item 2); with the end list's Question still
// open, the ready check and try-it say NOT READY and name it (item 1).
//   items 1, 5, 38  the plan stop prints the plan's fixed shape in its order: TASK in his words; per PR "does"/"serves";
//                   ADDED BY ME, each line with what breaks, built only on his yes, shown before any expert; WHAT THIS
//                   CHANGE RESTS ON (each line checked or not checked; the new setting, with who sets it); one QUESTION.
//                   The tools print the shape the builder fills in; the filled-in plan is the builder's chat message, which
//                   no tool prints, so the walk checks the printed shape at the stop where the design adds the setting.
//   item 14         at the end list, `notes.mjs ask` (the printed command) refuses to show the owner a note with no plain
//                   entry, then prints it in four plain lines from <notes>/plain-findings.json.
//   item 11         the ready step prints `try-it.mjs find` and `try-it.mjs plan` before `push-check`; both run here.
// Temp folders only: a home, a state folder, a temp folder and an empty git config of this test's own; no session id, and
// a Codex home that does not exist, so Codex is never "on this machine" whatever PATH holds. No network, no time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PLAN_HEADINGS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-walk-medium-'))));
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
const TICKET = 'The order limit comes from the ORDER_LIMIT setting.';
const CHECK = 'With ORDER_LIMIT set to 25 the limit is 25, no longer the fixed 10';
const TITLE = '[C1]the order limit comes from the ORDER_LIMIT setting';

test('[1.5.0 1, 5, 11, 14, 38] a medium task walks from the plan stop to "ready": the plan\'s fixed shape with ADDED BY ME, WHAT THIS CHANGE RESTS ON and the one QUESTION, the end-list note in four plain lines, and try-it before the push check', () => {
  // A repository on its base branch, its CI answer saved (the owner said yes) and the engine set, so nothing is asked.
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "shop", "type": "module" }\n');
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return 10;\n}\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feat/order-limit');

  const said = [];   // every printed output of the walk, in order
  const next = () => { const out = ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next'); said.push(out); return out; };

  // The start: the task's side and its test command, then the ticket's words and the design, then the printed START line.
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/limit.mjs', '--', 'node', '--test', 'src/limit.test.mjs']), 'start');
  let out = next();
  assert.match(out, /^START: one command runs the lines, the places search, the check lines and the second look's brief/m, out);
  write(`${notes}/ticket-text.md`, TICKET + '\n');
  // The design adds a new required setting: ORDER_LIMIT, set on each server, outside the repository.
  write(`${notes}/design.md`, 'orderLimit reads the new required setting ORDER_LIMIT; .env.example names it.\nIts callers stay as they are.\nNo new file.\nNOT: a fixed number in the code — it cannot differ per server\n');
  const startDone = ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'orderLimit']), 'start --names');
  assert.match(startDone, /^START DONE: /m, startDone);
  // The start seeds each check line with the ticket's own words; the plan is refused until the line says the result that
  // proves it (2026-12-20, Codex attack on PR 117).
  const checks = fs.readFileSync(`${notes}/check.md`, 'utf8');
  assert.ok(checks.includes(TICKET), checks);
  write(`${notes}/check.md`, checks.replace(TICKET, CHECK));
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place reads the limit\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  out = next();
  assert.match(out, /^STEP places-closed /m, out);
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'name:orderLimit=C1']), 'places close');

  // THE PLAN STOP (items 1, 5, 38): the size step, before any code, with the plan's fixed shape in its order.
  const plan = next();
  const size = block(plan, 'size');
  assert.doesNotMatch(plan, /^STEP (?:tests-fix|commit|proof|review) /m, 'the plan stop comes before any code step');
  assert.ok(size.some((l) => /the one stop before code, and the only place for a question to the owner; wait for the go/.test(l)), size.join('\n'));
  const shape = [
    /^ {2}PLAN SHAPE \(fixed, in this order; plain words, every term explained in a few words; in the owner's language\):$/,
    /^ {2}1\. TASK: the owner's task in his own words, quoted as he wrote it, never retold$/,
    /^ {2}2\. per PR, two lines: "PR k — does: <one line>" and "PR k — serves: <which part of the task, in his words>"; a task of one PR has one pair$/,
    /^ {2}3\. ADDED BY ME: each change the owner did not ask for, one line each with what breaks if it is left out \(or: none\)\. A line is built only after his yes to it\. The owner sees this list before any expert starts/,
    /^ {2}4\. WHAT THIS CHANGE RESTS ON: one line for each thing the change depends on and does not itself create: .*what must happen outside the repository for the change to work \(a setting or secret, a server or database step, another team's change\), with who does it; .*Each line is "checked", with the real sample or file it was checked on, or "not checked", with what breaks if it is wrong\. Before proposing anything new outside the repository, say what already exists that could serve\. No code is written on a "not checked" line that the whole change rests on: check it first, or ask in this plan$/,
    /^ {2}5\. WHAT THIS CHANGE PROMISES: each promise as a plain line .*a path with no test is named "not tested" at the plan stop\. .*a broken promise blocks "ready"$/,
    /^ {2}6\. a design choice, when there is one, is asked here, never later/,
    /^ {2}7\. QUESTIONS: each one with the answer I recommend, saying what happens on yes and what happens on no, so the owner can reply "yes to all"$/,
  ].map((re) => { const i = size.findIndex((l) => re.test(l)); assert.ok(i >= 0, `${re} at the plan stop:\n${size.join('\n')}`); return i; });
  assert.deepEqual([...shape].sort((a, b) => a - b), shape, 'the plan shape is printed in its order');
  assert.equal(shape[7] - shape[0], 7, 'the seven lines of the shape follow its heading, one after another');
  // The printed size command, then the plan's place block and its save command.
  const sizeLine = commands(size).find((c) => /sanad\.mjs size /.test(c));
  assert.ok(sizeLine && / --files PLANNED-FILES --names NAMES$/.test(sizeLine), size.join('\n'));
  assert.ok(size.some((l) => /^ {4}WILL FIX: P1 orderLimit src\/limit\.mjs:1 → C1$/.test(l)), size.join('\n'));
  // The plan names src/limit.mjs and .env.example, where the new setting is named: the size check says medium, a startup
  // config file. The plan's first line is the LANE line.
  const sized = ok(runPrinted(sizeLine, { 'PLANNED-FILES': 'src/limit.mjs,.env.example', NAMES: 'orderLimit' }), 'size');
  assert.match(sized, /^SIZE SAVED: medium — the size check's own answer/m, sized);
  assert.match(sized, /^LANE: I recommend "go" \(the full lane\) — risk signal: infrastructure or startup config/m, sized);
  const saved = JSON.parse(fs.readFileSync(`${notes}/size.json`, 'utf8'));
  assert.equal(saved.saved, 'medium');
  assert.deepEqual(saved.risk, ['infra']);
  ok(runPrinted(commands(size).find((c) => /plan-places\.mjs --save /.test(c))), 'plan places save');
  // Item 38: the section "What this change rests on", written by the planner; the printed --plan check reads it. The new
  // setting is set outside the repository, by whoever deploys: a line that is not checked, which the whole change does not
  // rest on (the code is right with or without it), so the code may start.
  write(`${notes}/rests-on.md`, '# What this change rests on\n- [rests on it] the order limit is read in one place today, orderLimit | checked: src/limit.mjs line 2, the only reader\n- ORDER_LIMIT is set on each server by whoever deploys | not checked: a server without it refuses every order\n');
  const restsLine = commands(size).find((c) => /rests-on\.mjs check --notes \S+ --plan$/.test(c));
  assert.ok(restsLine, size.join('\n'));
  const rested = ok(runPrinted(restsLine), 'rests-on check --plan');
  assert.match(rested, /^RESTS ON: 2 lines, 1 checked, 1 not checked; 1 the whole change rests on$/m, rested);
  // Item 48: the change's promises, each with its test; the printed --plan check reads them.
  write(`${notes}/promises.md`, '# What this change promises\n- an order over the setting\'s limit is refused | test: src/limit.test.mjs, the limit test\n');
  const promLine = commands(size).find((c) => /promises\.mjs check --notes \S+ --plan$/.test(c));
  assert.ok(promLine, size.join('\n'));
  assert.match(ok(runPrinted(promLine), 'promises check --plan'), /^PROMISES: 1 promise/m);
  // Items 5 and 6 (addition): the full plan goes to plan.md; the chat shows the short plan the printed command prints,
  // with at most two lines per section, the reply line and the full plan file's path last.
  // 2026-12-16 (Codex review PR 113, family 22): plan.md holds each of the seven headings once, with text under it.
  write(`${notes}/plan.md`, PLAN_HEADINGS.map((h) => `## ${h}\n${h === 'TASK' ? '"The order limit comes from the ORDER_LIMIT setting."' : `${h.toLowerCase()} in plain words`}\n`).join('\n'));
  write(`${notes}/plan-short.md`, '## WHAT I WILL DO\n- read the order limit from the server setting\n## WHAT CAN STOP IT\n## WHAT BREAKS ON DEPLOY\n- a server without the setting refuses every order\n## NOT CHECKED\n- who sets the setting on each server\n- whether the old limit is still used\n- whether a test server has it\n## ADDED BY ME (NEEDS YOUR YES)\n## MY RECOMMENDATIONS\n- add the setting to the example file? I recommend yes\n');
  const shortLine = commands(size).find((c) => /plan-stop\.mjs show --notes \S+$/.test(c));
  assert.ok(shortLine, size.join('\n'));
  const shortPlan = ok(runPrinted(shortLine), 'plan-stop show').trimEnd().split('\n');
  // 2026-12-16 (owner, 1.5.0 item 29): the plan question, saved for the plan, is the last line, after the path.
  assert.equal(shortPlan.pop(), 'Go with this plan?');
  // 2026-12-19 (owner, 1.6.3 items 3 and 5): the size with its one-line reason first; every ticket line with its cover last.
  // 1.6.5 item 10: a blank line before each heading, the ticket block and the reply line; "- " before each line under a heading.
  assert.deepEqual(shortPlan.slice(0, -1), ['▸ size: medium — infrastructure or startup config',
    '', 'WHAT I WILL DO', '- read the order limit from the server setting', '', 'WHAT CAN STOP IT', '- nothing',
    // Family 22, round 3 (plan-stop.mjs:149): the tool's own line on the unchecked dependency comes first under NOT CHECKED.
    '', 'WHAT BREAKS ON DEPLOY', '- a server without the setting refuses every order', '', 'NOT CHECKED', '- 1 thing the change depends on is not checked',
    '- who sets the setting on each server (+2 more in the full plan)', '', 'ADDED BY ME (NEEDS YOUR YES)', '- nothing',
    '', 'MY RECOMMENDATIONS', '- add the setting to the example file? I recommend yes',
    '', 'EVERY LINE OF THE TICKET, AND HOW IT IS COVERED', `- T1. ${TICKET} → ${CHECK}`,
    '', 'Reply yes to all, or name the section to change']);
  assert.equal(slash(shortPlan[shortPlan.length - 1]), slash(path.resolve(`${notes}/plan-full.md`)));
  assert.match(fs.readFileSync(`${notes}/plan-full.md`, 'utf8'), /- whether a test server has it/);

  // After the go: the code. The plan is not printed again.
  out = next();
  assert.match(out, /^STEP tests-fix /m, out);
  assert.doesNotMatch(out, /PLAN SHAPE|^ {2}3\. ADDED BY ME|WHAT THIS CHANGE RESTS ON/m, 'after the go the plan is not printed again');
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return Number(env.ORDER_LIMIT);\n}\n');
  write(`${repo}/.env.example`, 'ORDER_LIMIT=25\n');
  write(`${repo}/src/limit.test.mjs`, `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { orderLimit } from './limit.mjs';\n// ${TICKET}\ntest('${TITLE}', () => {\n  assert.equal(orderLimit({ ORDER_LIMIT: '25' }), 25);\n});\n`);
  out = next();
  assert.match(out, /^STEP commit /m, out);
  git('add', 'src/limit.mjs', 'src/limit.test.mjs', '.env.example');
  git('commit', '-qm', 'feat: read the order limit from ORDER_LIMIT');
  out = next();
  const read = commands(block(out, 'self-read')).find((c) => /sanad\.mjs self-read /.test(c));
  ok(runPrinted(read, { FOUND: 'none' }), 'self-read');

  // The checks, the break plan (medium with a risk signal) and the review start together; the break plan first.
  out = next();
  const breaks = commands(block(out, 'breaks'));
  ok(runPrinted(breaks.find((c) => /breaks\.mjs seed /.test(c))), 'breaks seed');
  write(`${root}/old-line.txt`, '  return 10;\n');
  ok(runPrinted(breaks.find((c) => /breaks\.mjs add /.test(c)), { FILE: 'src/limit.mjs', N: '2', 'REPLACEMENT-FILE': `${root}/old-line.txt`, WORDS: TITLE }), 'breaks add');
  // 2026-12-19 (owner, 1.6.3 item 2): beside the review only the red check (the new test on the old code and on the fix, no
  // break); the break proof waits for the last review.
  out = next();
  const proofStep = block(out, 'proof');
  const redLine = commands(proofStep).find((c) => /red-proof\.mjs /.test(c));
  assert.match(redLine, / --then-green --red-check /, redLine);
  assert.doesNotMatch(redLine, /--breaks/, redLine);
  assert.ok(proofStep.some((l) => /the whole proof and the full suite wait for the last review/.test(l)), proofStep.join('\n'));
  const redChecked = ok(runPrinted(redLine), 'red check');
  assert.match(redChecked, /^RED-PROOF: RED CHECK ✓/m, redChecked);
  assert.doesNotMatch(redChecked, /PROVED/, redChecked);

  // The review: the printed pin, then the two reviewers' finished reports (the second one asks the owner one Question).
  out = next();
  const pinLine = commands(block(out, 'review')).find((c) => /review-brief\.mjs --pin /.test(c));
  ok(runPrinted(pinLine), 'review pin');
  const pin = JSON.parse(fs.readFileSync(`${notes}/review-pin.json`, 'utf8')).pins[0];
  assert.deepEqual(pin.seats, ['fresh eyes', 'other engine']);
  const after = new Date(Date.parse(pin.at) + 2000);
  write(`${notes}/claude-fresh.md`, 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
  write(`${notes}/second-review.md`, 'RECOMMEND: PASS\n\nNOTES:\nQuestion | src/limit.mjs:2 | should a missing ORDER_LIMIT stop the app at start instead of giving NaN? | recommend: yes, stop at start with a clear message\nEND NOTES\n\nNOT VERIFIED: none\n');
  for (const f of ['claude-fresh.md', 'second-review.md']) fs.utimesSync(`${notes}/${f}`, after, after);
  // Item 48: the promise breaker, beside the reviewers: the printed run line of the launch file, then its report for this tree.
  // 2026-12-16 (Codex recheck PR 113, family 5, round 3): the launch line is `promises.mjs run` (brief, breaker, receipt).
  // No real reviewer runs here: the walk writes the brief with `brief`, then the report and the receipt `run` writes.
  const breakerRun = /^node .*promises\.mjs" run .*$/m.exec(fs.readFileSync(`${notes}/launch.md`, 'utf8'));
  assert.ok(breakerRun, 'the launch file names the promise breaker');
  assert.match(ok(runPrinted(breakerRun[0].replace('promises.mjs" run ', 'promises.mjs" brief ')), 'promise breaker brief'), /promise-breaker-brief\.md/);
  const breakerTree = git('rev-parse', 'HEAD^{tree}'), breakerSha = crypto.createHash('sha256').update(fs.readFileSync(`${notes}/promises.md`)).digest('hex');
  write(`${notes}/promise-breaker.md`, `PROMISES TREE: ${breakerTree} ${breakerSha}\nPROMISES: none broken\n`);
  write(`${notes}/promise-breaker-receipt.json`, JSON.stringify({ tree: breakerTree, sha: breakerSha, at: new Date().toISOString(), exit: 0, state: 'held', breaks: [] }, null, 2) + '\n');

  // 2026-12-19 (owner, 1.6.3 item 2): the review reported with no note a fix could close (the Question waits for the owner's
  // end list) and the promise check holds: now the whole proof runs, once, on the final commit.
  out = next();
  const proofLine = commands(block(out, 'proof')).find((c) => /red-proof\.mjs /.test(c));
  assert.match(proofLine || '', / --breaks \S+breaks\.json --then-green --strict-tests /, out);
  const proved = ok(runPrinted(proofLine), 'proof');
  assert.match(proved, /^RED-PROOF: PROVED ✓/m, proved);

  // READY: the end list (the verdict step), the gate and the ready step are printed together.
  const end = next();
  const steps = [...end.matchAll(/^STEP (\S+) /gm)].map((m) => m[1]);
  assert.ok(steps.includes('verdict') && steps.includes('ready') && steps.indexOf('verdict') < steps.indexOf('ready'), `the walk reaches ready:\n${end}`);
  const verdict = block(end, 'verdict');
  const askLine = commands(verdict).find((c) => /notes\.mjs ask /.test(c));
  assert.ok(askLine, verdict.join('\n'));
  assert.ok(verdict.some((l) => /^ {2}ASK THE END LIST, once, in one message: the 1 note\(s\) above, each in the four plain lines notes\.mjs ask prints/.test(l)), verdict.join('\n'));

  // Item 14: no plain entry, no owner lines; then the four plain lines.
  const refused = ok(runPrinted(askLine), 'ask with no plain entry');
  assert.match(refused, /^OWNER LINES: not ready — 1 of 1 question\(s\) have no plain lines yet; send the owner nothing until ask prints them all/m, refused);
  assert.match(refused, /^PLAIN MISSING: \[N1\] — it has no plain entry\. Write it in .*plain-findings\.json/m, refused);
  assert.doesNotMatch(refused, /^(?:What happens|Who is affected|My recommendation|Answer):/m, 'nothing for the owner without the plain entry');
  // 2026-12-16 (Codex review PR 113, family 29): the plain entry names the note it is for ("note": its key, as the
  // PLAIN MISSING line prints it); an entry without it is not read for the note.
  const key = (/^PLAIN MISSING: \[N1\] .*"note": "([0-9a-f]{16})"/m.exec(refused) || [])[1];
  assert.ok(key, refused);
  write(`${notes}/plain-findings.json`, JSON.stringify({ N1: { note: key,
    happens: 'When a server has no limit setting, every order there is refused',
    who: 'Every customer who orders on that server',
    recommend: 'Stop the app at start with a clear message',
    why: 'a missing setting is then found at deploy, not by a customer',
    risk: 'none',
    yes: 'I add the start check and its test in this PR',
    no: 'The app starts, and orders fail until the setting is set',
  } }, null, 2) + '\n');
  const asked = ok(runPrinted(askLine), 'ask');
  const rows = asked.split(/\r?\n/);
  const q = rows.indexOf('Question 1 of 1');
  assert.ok(q > 0 && /^OWNER LINES: send the owner these lines, in one message/.test(rows.find((l) => l.startsWith('OWNER LINES:'))), asked);
  assert.deepEqual(rows.slice(q + 1, q + 6), [
    'What happens: When a server has no limit setting, every order there is refused',
    'Who is affected: Every customer who orders on that server',
    'My recommendation: Stop the app at start with a clear message — because a missing setting is then found at deploy, not by a customer. It leaves no risk in place.',
    'Answer: yes → I add the start check and its test in this PR; no → The app starts, and orders fail until the setting is set',
    'MACHINE: question 1 = [N1]',
  ], asked);
  // Item 11: the ready step gives the owner a way to try the change, before the push check.
  // 2026-12-19 (owner, 1.6.3 item 1): first the ready check of the final code, before every text that says ready.
  const ready = block(end, 'ready');
  const at = (re) => { const i = ready.findIndex((l) => re.test(l)); assert.ok(i >= 0, `${re} in the ready step:\n${ready.join('\n')}`); return i; };
  const points = at(/^ {2}\$ node \S*open-points\.mjs show --repo \S+ --notes \S+$/);
  const find = at(/^ {2}\$ node \S*try-it\.mjs find --repo \S+$/), tryPlan = at(/^ {2}\$ node \S*try-it\.mjs plan --repo \S+ --notes \S+ --account "<the test account: user name, never a password>" --steps-file \S+try-it-steps\.json$/);
  // 2026-12-16 (Codex review PR 113, family 21): the push-check line passes the task's own base.
  const check = at(/^ {2}\$ node \S*sanad\.mjs push-check --repo \S+ --base base$/), yn = at(/notes\.mjs ask-yn --question /);
  assert.ok(points < find && find < tryPlan && tryPlan < check && check < yn, ready.join('\n'));
  const way = ok(runPrinted(commands([ready[find]])[0]), 'try-it find');
  assert.match(way, /^TRY-IT WAY: ready requests/m, way);
  // The owner has not answered the end list's Question yet (this walk has no session log, so no typed words of his can close
  // it): the note is still open on the final code, so the ready check says NOT READY and names it, and try-it gives no way
  // to try it; the walk stops where a real task waits for his answer.
  const shown = runPrinted(commands([ready[points]])[0]);
  assert.equal(shown.code, 1, shown.out);
  assert.match(shown.out, /^NOT READY: 1 point still fails on the final code$/m, shown.out);
  assert.match(shown.out, /^Not ready: 1 open point \(list [0-9a-f]{8}\)\n1\. Review note 1 \(Question\): src\/limit\.mjs:2 — should a missing ORDER_LIMIT stop the app at start/m, shown.out);
  write(`${notes}/try-it-steps.json`, JSON.stringify({ steps: ['start the app with ORDER_LIMIT=25'], userStep: 'place an order of 26 items as a customer', see: 'the order is refused at 25 items', requests: [['curl', '-s', '-X', 'POST', 'http://localhost:3000/orders', '-d', 'items=26']] }) + '\n');
  const tried = runPrinted(commands([ready[tryPlan]])[0], { '<the test account: user name, never a password>': 'customer1' });
  assert.notEqual(tried.code, 0, tried.out);
  assert.match(tried.out, /^TRY IT: not given, the change is not ready$/m, tried.out);
  assert.match(tried.out, /^1\. Review note 1 \(Question\)/m, tried.out);
  assert.doesNotMatch(tried.out, /you should see:/, tried.out);

  // The order of the whole walk: the plan's lists at the plan stop, the code, the review, the end list, then try-it.
  const all = said.join('\n');
  const first = (re) => { const i = all.search(re); assert.ok(i >= 0, String(re)); return i; };
  // The end steps are printed already beside the whole proof (1.6.3 item 2), so try-it is placed by the output that ran it.
  const last = (re) => { const i = said.length - 1 - [...said].reverse().findIndex((s) => re.test(s)); assert.ok(i < said.length, String(re)); return said.slice(0, i).join('\n').length + 1 + said[i].search(re); };
  const order = [/^ {2}3\. ADDED BY ME: /m, /^ {2}4\. WHAT THIS CHANGE RESTS ON: /m, /^ {2}5\. WHAT THIS CHANGE PROMISES: /m, /^ {2}7\. QUESTIONS: /m, /plan-stop\.mjs show /, /^STEP tests-fix /m, /^STEP review /m, /notes\.mjs ask --repo /].map(first)
    .concat([/try-it\.mjs find /, /sanad\.mjs push-check /].map(last));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'the printed steps come in the order of the walk');
});
