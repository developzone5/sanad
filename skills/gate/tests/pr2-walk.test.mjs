// 2026-12-12 (owner, PR 2 FAST PATH, item 12, D12): "Walk tests cover Small, Medium, Big, two sides, a break plan, the
// quick lane and an interrupted task that resumes." Each walk drives the real tools (sanad.mjs start/next/round/end,
// places.mjs, breaks.mjs, red-proof.mjs through the round, notes.mjs through the end, the real stop hook) on a throwaway
// git repository in a home folder of its own, the way real-walk.test.mjs does, and checks the PR 2 behaviour where it
// shows:
//   item 1 (D1)  the checks, the proof and the tests start together in one round (ROUND TOGETHER);
//   item 2 (D2)  the full suite is left to the repository's CI on every size when that CI runs every side's suite;
//   item 6 (D6)  a budget is shown, never a stop (no BUDGET REACHED, even with a budget of a few milliseconds), and no
//                round limit stops the review;
//   items 7, 9   the plan stop prints LINKED TICKETS and the background jobs to start while the owner reads the plan;
//   item 13      the end prints the TASK REPORT, with the tokens summed from the session log's message.usage.
// Review F12 (2026-12-12): the resume walk goes on in a NEW session (its own id, and a log that starts with a copy of the
// old one, as the host's resume writes it); a fix-round walk takes a reviewer note through a fix commit, the fix round's
// fast check (only the test file that reads the fix) and the note's answer, to ready.
// SANAD_WALK_TREE=<a tree> walks another copy of the plugin (the code before PR 2: commit 988add8, unpacked); every walk
// here fails there and passes on the PR 2 code. SANAD_WALK_KEEP=1 keeps the homes and prints each turn.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const from = process.env.SANAD_WALK_TREE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const slash = (p) => p.replace(/\\/g, '/');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const SID = '21111111-2222-4333-8444-555555555555';
// Review F12 (2026-12-12): a resumed task goes on in a NEW session (its own id and log), as a real resume does.
const SID_RESUMED = '31111111-2222-4333-8444-666666666666';
const homes = [];
test.after(() => { if (!process.env.SANAD_WALK_KEEP) for (const h of homes) fs.rmSync(h, { recursive: true, force: true }); });

// A small runner that prints as vitest does (real-walk.test.mjs): the proof reads the failing tests' names from it. With no
// test file named it runs every *.test.mjs under src of the folder it runs in.
// 2026-12-16 (PR 113, item 39): each test file runs in a process of its own, as vitest's default pool (forks, isolated)
// and node --test do. The load record (rerun-scope.mjs) keeps per process what it loaded; files run in one process
// would share one set, so the record could not prove that src/name.test.mjs never loads src/due.mjs.
const RUNNER = String.raw`import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const all = [];
globalThis.test = (name, fn) => all.push([name, fn]);
// A --flag (such as --maxWorkers=1, handed on macOS) is an option, as vitest takes it, never a test file.
const words = process.argv.slice(3).filter((w, i, a) => w !== '-t' && a[i - 1] !== '-t' && !w.startsWith('--'));
const files = words.length ? words : fs.readdirSync('src').filter((n) => n.endsWith('.test.mjs')).sort().map((n) => 'src/' + n);
if (process.env.WALK_ONE_FILE !== '1') {
  let bad = 0, count = 0;
  for (const file of files) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'run', file], { env: { ...process.env, WALK_ONE_FILE: '1' }, encoding: 'utf8', windowsHide: true });
    const out = String(r.stdout || '') + String(r.stderr || '');
    const m = /^WALK COUNTS (\d+) (\d+)$/m.exec(out);
    if (!m) { console.log(' FAIL  ' + file + ' [ ' + file + ' ]\nError: the test file process stopped (exit ' + r.status + ')\n' + out.trim()); bad++; continue; }
    console.log(out.replace(/^WALK COUNTS .*\r?\n?/m, '').trimEnd());
    count += Number(m[1]);
    bad += Number(m[2]);
  }
  console.log('\n Test Files  ' + (bad ? '1 failed' : '1 passed') + ' (1)\n      Tests  ' + (bad ? bad + ' failed | ' : '') + (count - bad) + ' passed (' + count + ')');
  process.exitCode = bad ? 1 : 0;
} else {
  let bad = 0;
  for (const file of files) {
    const from = all.length;
    try { await import(pathToFileURL(file).href); } catch (e) {
      const spec = (/['"]([^'"]+\.mjs)['"]/.exec(String(e.message)) || [])[1] || '?';
      console.log(' FAIL  ' + file + ' [ ' + file + ' ]\nError: Failed to resolve import "./' + spec.replace(/\\/g, '/').split('/').pop() + '" from "' + file + '". Does the file exist?');
      bad++;
      continue;
    }
    const failed = [];
    for (const [name, fn] of all.slice(from)) { try { fn(); } catch (e) { failed.push(' FAIL  ' + file + ' > ' + name + '\nAssertionError: ' + String(e.message).split('\n')[0]); } }
    console.log(failed.length ? failed.join('\n') : ' ✓ ' + file + ' (' + (all.length - from) + ' tests) 5ms');
    bad += failed.length;
  }
  // The file's counts, for the process that started it; that process prints the summary.
  console.log('WALK COUNTS ' + all.length + ' ' + bad);
}
`;
const TICKET = 'An order with no due date shows "No date".';
// The owner's go on the plan, one word in Arabic ("done"): a short reply counts everywhere one is read (PR 2 item 5, D5).
const GO = 'تم';
// Each test quotes its ticket line word for word in a comment above it.
const appTest = (line) => `import assert from 'node:assert/strict';
import { dueLabel } from './due.mjs';
import { row } from './list.mjs';
// ${line}
test('[C1] an order with no due date shows No date', () => {
  assert.equal(dueLabel(null), 'No date');
  assert.equal(row({ name: 'A', due: null }), 'A No date');
});
`;
const webTest = (line) => `import assert from 'node:assert/strict';
import { badge } from './badge.mjs';
// ${line}
test('[C1] a badge with no due date shows No date', () => {
  assert.equal(badge({ due: null }), 'No date');
});
`;

/**
 * One walk in a home folder of its own, start to "ready". `size`: the size the builder saves at the size step (small as
 * the size check says, or medium/big sized up with a fact). `web`: a second side, a web folder with its own badge and its
 * own tests, both run by the repo's CI. `quick`: the owner's setting sanad.quickUpTo = small takes the quick lane by
 * itself. `interrupt`: the walk stops after the commit; a new process finds the task through its notes folder (no
 * --notes) and goes on. `linked`: the ticket text links another ticket that names the same function.
 */
// `fixRound` (review F12): the first fresh-eyes report has a Bug note; the walk fixes it in a commit of its own, the fix
// round's fast check runs only the tests that read the fixed file, the note is answered, a fresh re-check passes.
// `promiseBreak` (1.5.0 item 48): the promise breaker's report names a broken promise; "ready" holds until it holds.
function walk(t, { size = 'small', web = false, quick = false, interrupt = false, linked = false, fixRound = false, promiseBreak = false } = {}) {
  const big = size === 'big';
  let sid = SID;
  const home = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-walk-'))));
  homes.push(home);
  const plugin = home + '/plugin/sanad', gate = plugin + '/skills/gate/scripts', repo = home + '/work/shop', notes = home + '/notes/due';
  const state = home + '/state', locks = home + '/check-locks';
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_SESSION_ID: sid, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: home + '/gitconfig' };
  for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^WORKFLOW_|^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
  Object.assign(env, { SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: locks });
  const sh = (command, cwd = home) => {
    const r = spawnSync(bash, ['-c', command], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 300000 });
    return { out: `${r.stdout || ''}${r.stderr || ''}`.trim(), code: r.status };
  };

  // The session log, as the host writes it; each reply carries its token usage, as the host's log does.
  const logDir = `${home}/.claude/projects/${path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-')}`;
  let log = `${logDir}/${sid}.jsonl`;
  let n = 0, replies = 0;
  const trace = [], rounds = [], calls = [], said = [];
  const usage = { input_tokens: 100, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 };
  const row = (file, o) => fs.appendFileSync(file, JSON.stringify({ sessionId: sid, cwd: repo, timestamp: new Date().toISOString(), ...o }) + '\n');
  const reply = (content) => { replies++; return { type: 'assistant', requestId: 'req' + replies, message: { id: 'msg' + replies, role: 'assistant', content, usage } }; };
  function run(command, cwd) {
    const id = 'call' + ++n;
    row(log, reply([{ type: 'tool_use', id, name: 'Bash', input: { command } }]));
    const r = sh(command, cwd);
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.out, is_error: r.code !== 0 }] } });
    calls.push(command);
    said.push(r.out);
    return { ...r, command };
  }
  // The round, as the main session starts it: one background shell job, its output in the host's finish notice.
  function background(command) {
    const id = 'call' + ++n, task = 'rd' + n, file = `${home}/tasks/${task}.output`;
    row(log, reply([{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }]));
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: ${task}. Output is being written to: ${file}` }] }, toolUseResult: { backgroundTaskId: task } });
    const r = sh(command);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.out + '\n');
    const how = r.code === 0 ? 'completed' : 'failed';
    row(log, { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>${task}</task-id>\n<output-file>${file}</output-file>\n<status>${how}</status>\n<summary>Background command "round" ${how} (exit code ${r.code})</summary>\n</task-notification>` } });
    calls.push(command);
    rounds.push(r.out);
    said.push(r.out);
    trace.push(`round ${r.code}: ${r.out.split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$|^ROUND /.test(l)).map((l) => l.slice(0, 120)).join(' / ').slice(0, 700)}`);
    return { ...r, command };
  }
  const ok = (r) => { assert.equal(r.code, 0, `${r.command}\n${r.out}\n--- the walk:\n${trace.join('\n')}`); return r.out; };
  const write = (file, text) => {   // the Write tool
    const id = 'write' + ++n;
    row(log, reply([{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content: text } }]));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'File created successfully at: ' + file }] } });
  };
  function stop(text) {
    row(log, reply([{ type: 'text', text }]));
    const r = spawnSync(process.execPath, [plugin + '/hooks/stop-gate.js'], { cwd: repo, env: { ...env, CLAUDE_PLUGIN_ROOT: plugin }, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: log, cwd: repo, last_assistant_message: text }) });
    trace.push(`stop: ${(/"decision"\s*:\s*"(\w+)"/.exec(r.stdout) || [, 'allow'])[1]}`);
    return r.stdout.trim();
  }
  // `meanwhile` (review F12): work done while the helper still runs, before its report comes back.
  function helper(name, prompt, act, meanwhile = null) {
    const type = 'sanad:' + name;
    const id = 'agent' + ++n, dir = `${logDir}/${sid}/subagents`;
    fs.mkdirSync(dir, { recursive: true });
    row(log, reply([{ type: 'tool_use', id: 'l' + id, name: 'Agent', input: { subagent_type: type, description: type, prompt } }]));
    fs.writeFileSync(`${dir}/agent-${id}.meta.json`, JSON.stringify({ agentType: type }));
    if (meanwhile) meanwhile();
    const report = act();
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'l' + id, content: report }] }, toolUseResult: { status: 'completed', agentId: id, agentType: type } });
    return report;
  }
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };

  // The plugin, copied as installed; the owner's settings: a budget of a few milliseconds on every size (D6: shown, never
  // a stop), and on the quick walk sanad.quickUpTo = small.
  for (const d of ['hooks', 'skills', 'scripts', 'agents']) fs.cpSync(path.join(from, d), `${plugin}/${d}`, { recursive: true, filter: (s) => !/[\\/](?:tests|reviewer-cases|node_modules|synced)$/.test(s) && !fs.lstatSync(s).isSymbolicLink() });
  fs.copyFileSync(path.join(from, 'CLAUDE.md'), plugin + '/CLAUDE.md');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(state + '/review-notes-since', '2026-01-01T00:00:00.000Z\n');
  fs.writeFileSync(home + '/gitconfig', `[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[sanad]\n\tintegration = staging\n\tengine = claude\n\tbudgetSmall = 0.0001\n\tbudgetMedium = 0.0001\n\tbudgetBig = 0.0001\n${quick ? '\tquickUpTo = small\n' : ''}`);
  fs.mkdirSync(repo + '/src', { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'staging', repo], { env });
  fs.writeFileSync(repo + '/package.json', '{ "name": "shop", "type": "module" }\n');
  fs.writeFileSync(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "";\n}\n');
  fs.writeFileSync(repo + '/src/list.mjs', "import { dueLabel } from './due.mjs';\nexport const row = (o) => `${o.name} ${dueLabel(o.due)}`;\n");
  // F12: the fix walk's side runs the whole test command, and one more test file that reads no changed file, so the fix
  // round's fast check shows that it runs only the test file that reads the fix.
  if (fixRound) {
    fs.writeFileSync(repo + '/src/name.mjs', 'export const nameOf = (o) => String(o.name || "").trim();\n');
    fs.writeFileSync(repo + '/src/name.test.mjs', "import assert from 'node:assert/strict';\nimport { nameOf } from './name.mjs';\ntest('a name is trimmed', () => { assert.equal(nameOf({ name: ' A ' }), 'A'); });\n");
  }
  fs.mkdirSync(repo + '/node_modules/vitest', { recursive: true });
  fs.writeFileSync(repo + '/node_modules/vitest/vitest.mjs', RUNNER);
  fs.writeFileSync(repo + '/.gitignore', 'node_modules/\n');
  // The repo's CI runs the suite on the PR (D2: then the full suite is left to it, whatever the size).
  if (web) {
    fs.mkdirSync(repo + '/web/src', { recursive: true });
    fs.writeFileSync(repo + '/web/package.json', '{ "name": "shop-web", "type": "module" }\n');
    fs.writeFileSync(repo + '/web/src/badge.mjs', 'export const badge = (o) => (o.due ? `Due ${o.due}` : "");\n');
  }
  git('add', 'package.json', 'src', '.gitignore', ...(web ? ['web'] : [])); git('commit', '-qm', 'base');
  git('config', '--local', 'sanad.suite', 'node node_modules/vitest/vitest.mjs run');
  // 2026-12-13 (owner, CI answer): the owner said yes to "Does this repository's CI run the full test suite on every pull
  // request?" (git config sanad.suiteInCi); no CI file is read.
  git('config', '--local', 'sanad.suiteInCi', 'yes');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('switch', '-qc', 'fix/due');

  let resumed = false;
  const NEXT = () => ok(run(resumed ? `node ${gate}/sanad.mjs next --repo ${repo}` : `node ${gate}/sanad.mjs next --repo ${repo} --notes ${notes}`));
  const commands = (out) => out.split('\n').filter((l) => /^\s*(?:BACKGROUND )?\$ /.test(l)).map((l) => l.replace(/^\s*(?:BACKGROUND )?\$ /, ''));
  let reviews = 0;
  const NOTE_BUG = 'Bug | src/due.mjs:2 | dueLabel("  ") (a blank date) | it shows "Due   " instead of "No date"';
  // `meanwhile`: the round restarted in the launch message, while the fresh-eyes reviewer still reads (F12's first round).
  function launchReviews(meanwhile = null) {
    reviews++;
    const first = fixRound && reviews === 1;
    helper('independent-reviewer', `You are the independent reviewer — FRESH EYES (read-only). Read ${notes}/brief-fresh.md and review the diff.`, () => (first ? `RECOMMEND: FAIL\n\nNOTES:\n${NOTE_BUG}\nEND NOTES\n\nNOT VERIFIED: none` : 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none'), meanwhile);
    // Big: the launch file also names the risk-files reviewer; its prompt is launched as printed.
    if (big) {
      const launch = fs.readFileSync(notes + '/launch.md', 'utf8');
      const risk = /^## Risk files \(Claude\) — Agent (?:sanad:)?independent-reviewer, run_in_background\n\n(.+)$/m.exec(launch);
      assert.ok(risk, 'a Big first round names the risk-files reviewer\n' + launch);
      helper('independent-reviewer', risk[1], () => 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none');
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);   // a report is never written in the millisecond of the launch
    fs.writeFileSync(notes + '/codex-review.md', 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
    // 1.5.0 item 48: the promise breaker, beside the reviewers: its brief is the printed line of the launch file; its report
    // is for the tree it read and breaks nothing.
    // 2026-12-16 (Codex recheck PR 113, family 5, round 3): the launch line is `promises.mjs run` (brief, breaker, receipt).
    // No real reviewer runs here: the walk writes the brief with `brief`, then the report and the receipt `run` writes.
    const launched = /^node .*promises\.mjs" run .*$/m.exec(fs.readFileSync(notes + '/launch.md', 'utf8'));
    assert.ok(launched, 'the launch file names the promise breaker');
    ok(run(launched[0].replace('promises.mjs" run ', 'promises.mjs" brief ')));
    breakerRan(promiseBreak);
  }
  // The report's first line names the tree and the sha256 of promises.md; the receipt is the one `run` writes.
  const breakerRan = (broken) => {
    const tree = git('rev-parse', 'HEAD^{tree}'), sha = crypto.createHash('sha256').update(fs.readFileSync(notes + '/promises.md')).digest('hex');
    fs.writeFileSync(notes + '/promise-breaker.md', `PROMISES TREE: ${tree} ${sha}\n${broken ? BROKEN : 'PROMISES: none broken'}\n`);
    fs.writeFileSync(notes + '/promise-breaker-receipt.json', JSON.stringify({ tree, sha, at: new Date().toISOString(), exit: 0, state: broken ? 'broken' : 'held', breaks: broken ? [BROKEN] : [] }, null, 2) + '\n');
  };
  const BROKEN = 'PROMISE BROKEN: P1 | src/due.mjs:2 | a date of two spaces shows "Due   " and not "No date"';
  // The printed ROUND line, started once; when it pauses for the reviews, they launch and the round starts again.
  function round(out) {
    const m = /^ROUND: .*?: start (node \S+\/sanad\.mjs round --repo \S+ --notes \S+) once/m.exec(out);
    assert.ok(m, 'the round is printed\n' + out);
    let first = background(m[1]);
    // A fix commit is squashed into the task's one commit, as the round asks, then the round starts again.
    const squash = /^SQUASH FIRST: .*\n\s+\$ (git -C \S+ reset --soft [0-9a-f]+ && git -C \S+ commit -m MESSAGE)$/m.exec(first.out);
    if (fixRound && squash) { ok(run(squash[1].replace('MESSAGE', '"fix: show No date for an order with no due date"'))); first = background(m[1]); }
    let said = ok(first);
    // Review F12: the fix round's fast check, the first test run after the fix commit: the command it ran, read from its spec.
    const tests = /^RUN STEP \d+ \(tests\): \$ (.*)$/m.exec(said);
    if (fixRound && fixedAt && !fastCheck && tests) {
      const spec = /--spec (\S+)/.exec(tests[1]);
      fastCheck = `${tests[1]}\n${spec && fs.existsSync(spec[1]) ? fs.readFileSync(spec[1], 'utf8') : ''}`;
    }
    if (/^ROUND PAUSE: /m.test(said)) {
      if (big && reviews === 0) said = ok(background(m[1]));
      // F12: the first round of the fix walk restarts while its reviewer still reads, so the proof and the tests start
      // together beside it (D1); the reviewer's note comes back after, and the round after that waits for its fix.
      if (fixRound && reviews === 0) { launchReviews(() => { said = ok(background(m[1])); }); said = ok(background(m[1])); }
      else { launchReviews(); said = ok(background(m[1])); }
    }
    return said;
  }

  row(log, { type: 'user', message: { role: 'user', content: 'An order with no due date must show "No date".' } });
  ok(run(`node ${gate}/sanad.mjs start --repo ${repo} --notes ${notes}`));
  if (web) ok(run(`node ${gate}/sanad.mjs start --repo ${repo} --notes ${notes} --side web --cwd ${repo}/web --fix-files web/src/badge.mjs -- node ../node_modules/vitest/vitest.mjs run src/badge.test.mjs`));
  let out = '', last = '', planOut = '', sizeOut = '', interruptedAt = '', resumeOut = '', resumeNext = '', suiteAsked = false;
  let fixedAt = '', fixed = '', fastCheck = '', resumeStart = '';
  for (let turn = 0; turn < 40; turn++) {
    out = NEXT();
    if (resumed && !resumeNext) resumeNext = out;
    const id = (/^STEP (\S+)/m.exec(out) || [])[1];
    trace.push('STEP ' + id);
    if (process.env.SANAD_WALK_KEEP) console.log(`\n=== turn ${turn}\n${out}`);
    assert.notEqual(out, last, 'the same steps are printed twice after they were done\n' + trace.join('\n') + '\n' + out);
    last = out;
    if (/^START: /m.test(out)) {
      write(notes + '/ticket-text.md', linked ? `SHOP-12 ${TICKET}\nRelated: SHOP-9 changes dueLabel for the order list.\n` : TICKET + '\n');
      write(notes + '/design.md', `Change dueLabel, the one place that words the due date${web ? ', and badge, the web side\'s word for it' : ''}.\nIts callers stay as they are.\nNo new helper.\nNOT: a check in the list row — the label would differ elsewhere\n`);
      const startLine = /^START: .*?in order: (node \S+\/sanad\.mjs start --repo \S+ --notes \S+ --names NAMES --data DATA)/m.exec(out)[1].replace('NAMES', web ? 'dueLabel,badge' : 'dueLabel').replace(' --data DATA', '');
      const said = ok(run(startLine.replace(' --names ', ` --side app --cwd ${repo} --fix-files src/due.mjs --names `) + ` -- node node_modules/vitest/vitest.mjs run${fixRound ? '' : ' src/due.test.mjs'}`));
      assert.match(said, /^START DONE: launch the LAUNCH line above/m, said);
      const answer = helper('second-look', `Seat: Sibling check. Read ${notes}/siblings-brief.md and answer.`, () => 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place words the date');
      write(notes + '/siblings-report.md', answer + '\n');
      ok(run(/^START DONE: .*then: (node .*)$/m.exec(said)[1]));
      continue;
    }
    if (id === 'places-closed') {
      ok(run(`node ${gate}/places.mjs --close ${notes}/places.md --set "name:dueLabel=C1"${web ? ' --set "name:badge=C1"' : ''}`));
    } else if (id === 'size') {
      planOut = out;
      const files = web ? 'src/due.mjs,web/src/badge.mjs' : 'src/due.mjs';
      const sizeLine = commands(out)[0].replace('PLANNED-FILES', files).replace('NAMES', web ? 'dueLabel,badge' : 'dueLabel');
      // The size check says Small here; Medium and Big are sized up as the step's own line says.
      const up = size === 'small' ? '' : ` --up ${size} --fact "every order screen words its due date through dueLabel"`;
      sizeOut = ok(run(sizeLine + up));
      assert.equal(fs.readFileSync(notes + '/size.txt', 'utf8').trim(), size, 'the size saved');
      if (linked) {
        // The ticket's link line is background: the plan shows it as "T2: background, no check", and the owner's one-word
        // go on that plan (D5: a short reply counts, Arabic too) drops it; its seeded check line goes with it.
        // 2026-12-16 (Codex review PR 113, family 28, wave 2): the go counts only as his plain yes to the plan's own saved
        // question (ask-yn), the last line of Sanad's message just before it.
        const PLAN_Q = 'Go with this plan?';
        // 2026-12-16 (Codex review PR 113, family 28, round 2): saved for the plan (--for plan).
        ok(run(`node ${gate}/notes.mjs ask-yn --question "${PLAN_Q}" --for plan --notes ${notes}`));
        row(log, reply([{ type: 'text', text: `The plan:\nT2: background, no check\n${PLAN_Q}` }]));
        row(log, { type: 'user', message: { role: 'user', content: GO } });
        ok(run(`node ${gate}/lines.mjs --drop T2 --go "${GO}" --out ${notes}/lines.md`));
        write(notes + '/check.md', fs.readFileSync(notes + '/check.md', 'utf8').split('\n').filter((l) => !/^- \[T2\]/.test(l)).join('\n'));
      }
    } else if (id === 'rests-on') {
      // 2026-12-15 (1.5.0 item 38): the plan's section "What this change rests on", every line checked, before any code.
      write(notes + '/rests-on.md', '# What this change rests on\n- [rests on it] an order with no due date has a null date today | checked: src/due.mjs, the only reader of the date\n');
    } else if (id === 'promises') {
      // 2026-12-15 (1.5.0 item 48): the plan's promises, each with its test.
      write(notes + '/promises.md', '# What this change promises\n- an order with no date shows "No date" | test: src/due.test.mjs, the no date test\n');
    } else if (id === 'tests-fix') {
      const line = linked ? `SHOP-12 ${TICKET}` : TICKET;
      write(repo + '/src/due.test.mjs', appTest(line));
      write(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "No date";\n}\n');
      if (web) {
        write(repo + '/web/src/badge.test.mjs', webTest(line));
        write(repo + '/web/src/badge.mjs', 'export const badge = (o) => (o.due ? `Due ${o.due}` : "No date");\n');
      }
    } else if (id === 'new-tests-once' || id === 'commit') {
      for (const c of commands(out).filter((c) => /vitest\.mjs run | --no-ticket /.test(c))) ok(run(c));
      ok(run(`git -C ${repo} add src${web ? ' web' : ''} && git -C ${repo} commit -m "fix: show No date for an order with no due date${linked ? ' (SHOP-12)' : ''}"`));
      if (interrupt && !interruptedAt) {
        // The interruption: the session ends here. A new process, in another folder, is given the repository only; it
        // finds the task through the notes folder start saved, and prints the step the walk stopped at.
        interruptedAt = id;
        resumed = true;
        // Review F12: the resume is a new session, with its own id and its own log in the repository's project folder. As
        // the host's resume does, the new log starts with a copy of the old one (the same replies, the same ids).
        sid = SID_RESUMED;
        const before = log;
        log = `${logDir}/${sid}.jsonl`;
        fs.copyFileSync(before, log);
        env.CLAUDE_CODE_SESSION_ID = sid;
        row(log, { type: 'user', message: { role: 'user', content: 'Go on with the due date task.' } });
        resumeOut = ok(run(`node ${gate}/sanad.mjs status --repo ${repo}`, repo));
        // The timer pointer is per session: the new session starts the task again on its notes folder, as
        // loop-rare-cases.md says ("A task resumed in a new session"); the task and its timer folder are kept.
        resumeStart = ok(run(`node ${gate}/sanad.mjs start --repo ${repo} --notes ${notes}`, repo));
      }
    } else if (id === 'self-read') {
      if (/^ROUND: /m.test(out)) round(out);
      ok(run(commands(out).find((c) => /self-read/.test(c)).replace('FOUND', 'none')));
    } else if (id === 'breaks') {
      // The break plan: the printed seed, then one break that puts the old line back, which the new test must catch.
      for (const c of commands(out).filter((c) => /breaks\.mjs seed /.test(c))) ok(run(c));
      write(home + '/break-old-line.txt', '  return date ? `Due ${date}` : "";\n');
      const add = commands(out).find((c) => /breaks\.mjs add /.test(c));
      assert.ok(add, 'the break plan step prints the add command\n' + out);
      ok(run(add.replace('--file FILE', '--file src/due.mjs').replace('--line N', '--line 2').replace('--put-file REPLACEMENT-FILE', `--put-file ${home}/break-old-line.txt`).replace('--must-fail WORDS', '--must-fail "an order with no due date shows No date"')));
    } else if (fixRound && /^STEP notes /m.test(out) && !fixedAt) {
      // Review F12: the reviewer's note, fixed test first, in a commit of its own.
      fixedAt = id;
      const listed = ok(run(commands(out).find((c) => /notes\.mjs list --open/.test(c))));
      assert.match(listed, /^N1 · Bug · open · /m, listed);
      write(repo + '/src/due.test.mjs', appTest(TICKET).replace("  assert.equal(row({ name: 'A', due: null }), 'A No date');", "  assert.equal(row({ name: 'A', due: null }), 'A No date');\n  assert.equal(dueLabel('  '), 'No date');"));
      write(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date && String(date).trim() ? `Due ${date}` : "No date";\n}\n');
      ok(run(`git -C ${repo} add src && git -C ${repo} commit -m "fix: show No date for a blank due date"`));
    } else if (fixRound && id === 'fix-round' && !fixed && /still to fix and answer[^\n]*NOTE 1/.test(out)) {
      // The round runs the fix's fast check; once it passed, the note is answered as fixed, its line sent alone, as the
      // notes step says.
      if (/^ROUND: /m.test(out)) round(out);
      assert.ok(fastCheck, `the fix round runs its fast check before the note is answered\n${trace.join('\n')}\n--- next:\n${out}`);
      fixed = ok(run(`node ${gate}/notes.mjs answer --repo ${repo} --fixed N1 --what "dueLabel trims a blank date; src/due.test.mjs asserts dueLabel('  ') is No date"`));
      stop(fixed.split('\n').filter((l) => /^NOTE \d+:/.test(l)).join('\n'));
    } else if (id === 'last-round' && /first name the suite command: /.test(out)) {
      // The code before PR 2 ran the full suite of a Big task here; it is asked for, so it is named as printed.
      suiteAsked = true;
      ok(run(/first name the suite command: (node \S+\/sanad\.mjs start --repo \S+ --notes \S+ --suite "<the full suite command>")/.exec(out)[1].replace('<the full suite command>', 'node node_modules/vitest/vitest.mjs run')));
    } else if (/^ROUND: /m.test(out)) round(out);
    else if (['verdict', 'gate', 'ready'].includes(id)) break;
    else assert.fail(`no action for step ${id}\n${trace.join('\n')}\n${out}`);
  }
  const verdict = stop(quick ? 'The quick lane: no review ran, the gate reads the checks.' : 'REVIEW: PASS — every note is answered');
  const endLine = /^END: .*?in order: (node \S+\/sanad\.mjs end --repo \S+ --notes \S+);/m.exec(out);
  assert.ok(endLine, 'the end is printed\n' + out);
  const first = run(endLine[1]);
  // 2026-12-12 (PR 3 item 7, R1): no PR text check step; ready's "PR text" item names the line to fill.
  assert.match(first.out, /^END STOPPED at step \d+ \(gate and ready\)/m, first.out);
  assert.match(first.out, /^ {2}\| READY NOT DONE — PR text: .*placeholder on line \d+/m, first.out);
  let breakHeld = '';
  if (promiseBreak) {
    // Item 48: the broken promise holds "ready" on the review item, named with the place and how; the gate does not pass.
    breakHeld = first.out;
    // Round 3: the receipt of the breaker's run says broken, with its break; the rerun line is `promises.mjs run`.
    assert.match(first.out, /^ {2}\| READY NOT DONE — review: the promise breaker's run on this tree counts as broken \(PROMISE BROKEN: P1 \| src\/due\.mjs:2 \| a date of two spaces shows "Due {3}" and not "No date"\): fix each break with a test, commit, and run it again: node \S+promises\.mjs" run /m, first.out);
    assert.doesNotMatch(first.out, /^ {2}\| READY: yes/m, first.out);
    // The breaker runs again on the final commit and holds every promise: "ready" counts it.
    breakerRan(false);
  }
  write(notes + '/pr-body.md', fs.readFileSync(notes + '/pr-body.md', 'utf8').replace(/<what changed[^>]*>/, 'An order with no due date shows No date (src/due.mjs).'));
  const ready = run(endLine[1]).out;
  t.diagnostic(trace.join('\n'));
  assert.match(ready, /^END DONE: /m, ready);
  // The quick lane has no review and no notes item on its list: 5 of 5.
  const all = quick ? 5 : 7;
  assert.match(ready, new RegExp(`^ {2}\\| READY: yes — ${all} of ${all} done`, 'm'), `${ready}\n--- the stop after the verdict: ${verdict}\n--- the walk:\n${trace.join('\n')}\n--- next:\n${out}`);
  return { trace, rounds, ready, planOut, sizeOut, breakHeld, all: said.join('\n'), interruptedAt, resumeOut, resumeNext, notes, suiteAsked, replies, calls, fixed, fastCheck, resumeStart, sessions: [...new Set([SID, sid])] };
}

// What every walk shows of PR 2, whatever its size.
function pr2Everywhere(w, { sides = 1, sideIsSuite = false, breaks = false } = {}) {
  const why = '\n--- the walk:\n' + w.trace.join('\n');
  // D1: the proof starts in one round together with the other checks, never on its own after them.
  // 2026-12-19 (owner, 1.6.3 item 2): with a break plan, its red check starts there in the proof's place (the new tests on
  // the old code and on the fix, no break); the whole proof waits for the last review.
  const together = w.rounds.join('\n').split('\n').filter((l) => /^ROUND TOGETHER: \d+ steps start at once: /.test(l));
  // 2026-12-20 (1.6.3 item 2): a side whose own command is the whole suite is proved with the whole suite, a full run: its
  // proof waits for the last review. An earlier round says the wait, and no round that still waits for a review runs it.
  if (sideIsSuite) {
    const proof = w.rounds.map((r, i) => (/^RUN STEP \d+ \([^)]*\): \$ node \S+\/red-proof\.mjs [^\n]*--log /m.test(r) ? i : -1)).filter((i) => i >= 0);
    const waited = w.rounds.findIndex((r) => /the whole suite/.test(r) && /last review/.test(r));
    assert.ok(waited >= 0 && proof.length && proof[0] > waited, `the whole-suite proof waits for the last review (said in round ${waited}, proof in ${proof.join(', ')})\n` + w.rounds.join('\n=====\n') + why);
    assert.doesNotMatch(w.rounds[proof[0]], /ROUND PAUSE/, 'the proof round is after the review\n' + w.rounds[proof[0]]);
  } else assert.ok(together.some((l) => (breaks ? /\(red check\)/ : /\(proof\)/).test(l)), `the ${breaks ? 'red check' : 'proof'} starts together with the other checks in one round\n` + together.join('\n') + why);
  if (breaks) assert.ok(!together.some((l) => /\(proof\)/.test(l)), 'no break proof beside the first checks\n' + together.join('\n') + why);
  // D6: the budget (a few milliseconds here) is shown, never a stop; no round limit stops the review.
  assert.doesNotMatch(w.all, /BUDGET REACHED|ROUND LIMIT|past the owner's stop round/, 'no budget stop and no round limit' + why);
  // D2: the full suite is left to the repo's CI, which runs every side's suite; it never runs on this PC.
  // 2026-12-13 (CI rule r5): when the side's own test command is the set suite command (the fix-round walk runs every test
  // file), its passing receipt on this tree is the suite's: ready says so, and still no extra full-suite run is made.
  if (sideIsSuite) assert.match(w.ready, /^ {2}\| READY done +— suite: passed on this tree: `node node_modules\/vitest\/vitest\.mjs run`/m, 'the side\'s run of the suite command passed here\n' + w.ready);
  else assert.match(w.ready, /^ {2}\| READY done +— suite: left to CI: /m, 'the full suite is left to CI\n' + w.ready);
  assert.ok(!w.suiteAsked, 'no step asks for the full suite command' + why);
  assert.doesNotMatch(w.rounds.join('\n'), /^RUN STEP \d+ \(full suite\)/m, 'the round runs no full suite' + why);
  // D7 + D9: the plan stop names the linked tickets and the jobs to start in the background while the owner reads it.
  assert.match(w.planOut, /^ {2}LINKED TICKETS: /m, w.planOut);
  assert.match(w.planOut, /^ {2}while the owner reads the plan, start these in the background, in the message that shows it; nothing waits on them:$/m, w.planOut);
  const warm = w.planOut.split('\n').filter((l) => /^ {2}BACKGROUND \$ node \S+\/red-proof\.mjs --repo \S+ --warm /.test(l));
  assert.equal(warm.length, sides, `one warm line for each side\n${w.planOut}`);
  assert.match(w.planOut, /^ {2}write the test brief now, for the .* save it as \S+\/test-brief\.md$/m, w.planOut);
  // Item 13: the end prints the TASK REPORT, the tokens summed from the session log's message.usage.
  // Review F10 (2026-12-12): printed once — the gate step's own lines (`  | TASK REPORT:`), and `end` adds none after it.
  assert.equal((w.ready.match(/^(?: {2}\| )?TASK REPORT: time — /gm) || []).length, 1, 'the TASK REPORT is printed once\n' + w.ready);
  assert.match(w.ready, /^(?: {2}\| )?TASK REPORT: time — [\d.]+ min wall/m, w.ready);
  const used = /^(?: {2}\| )?TASK REPORT: usage — input ([\d,]+) · output ([\d,]+) · cache write [\d,]+ · cache read ([\d,]+) tokens \((\d+) repl/m.exec(w.ready);
  assert.ok(used, 'the usage line\n' + w.ready);
  const [input, output, read, count] = used.slice(1).map((x) => Number(x.replace(/,/g, '')));
  assert.ok(count > 0 && count <= w.replies, `${count} replies of ${w.replies}`);
  assert.deepEqual([input, output, read], [100 * count, 10 * count, 1000 * count], used[0]);
}

test('[D12.1] a Small task walks start to ready 7 of 7: checks together, suite left to CI, no budget stop, linked tickets and background at the plan, task report', (t) => {
  const w = walk(t, { size: 'small' });
  pr2Everywhere(w);
  assert.match(w.planOut, /^ {2}LINKED TICKETS: none$/m, w.planOut);
  assert.ok(!w.trace.includes('STEP breaks'), 'no break plan on Small');
});

test('[D12.2] a Medium task with two sides walks to ready 7 of 7: each side warmed, both suites left to CI, a linked ticket that names the same place is a clash', (t) => {
  const w = walk(t, { size: 'medium', web: true, linked: true });
  pr2Everywhere(w, { sides: 2 });
  assert.match(w.planOut, /^ {2}LINKED TICKETS: SHOP-9 \(this task: SHOP-12\)$/m, w.planOut);
  assert.match(w.planOut, /^ {4}CLASH: SHOP-9 names dueLabel, place P\d+ of this task \(src\/due\.mjs\) — say it in the plan, before the go$/m, w.planOut);
  // Both sides are proved and tested in the rounds, each in its own folder.
  const ran = w.rounds.join('\n').split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$ /.test(l)).join('\n');
  for (const side of ['app', 'web']) assert.match(ran, new RegExp(`red-proof\\.mjs [^\\n]*--log \\S+/proof-${side}\\.log`), `the proof of the side ${side}\n${ran}`);
  for (const side of ['app', 'web']) assert.match(ran, new RegExp(`evidence\\.mjs --spec \\S+/auto-tests-${side}\\.json`), `the tests of the side ${side}\n${ran}`);
  assert.match(w.planOut, /--warm --cwd \S+\/work\/shop\/web -- node \.\.\/node_modules\/vitest\/vitest\.mjs run src\/badge\.test\.mjs$/m, w.planOut);
});

test('[D12.3] a Big task with a break plan walks to ready 7 of 7: the breaks prove the test, the suite is still left to CI', (t) => {
  const w = walk(t, { size: 'big' });
  pr2Everywhere(w, { breaks: true });
  assert.ok(w.trace.includes('STEP breaks'), 'the break plan step\n' + w.trace.join('\n'));
  assert.match(w.rounds.join('\n'), /^RUN STEP \d+ \([^)]*\): \$ node \S+\/red-proof\.mjs [^\n]*--breaks \S+\/breaks\.json/m, 'the proof runs the break plan');
  // 2026-12-19 (owner, 1.6.3 item 2): the red check runs beside the review; the break proof only in a later round, once the
  // review of the final commit reported with no note open, and once.
  const red = w.rounds.findIndex((r) => /^RUN STEP \d+ \(red check\): \$ node \S+\/red-proof\.mjs [^\n]*--then-green --red-check /m.test(r));
  const whole = w.rounds.map((r, i) => (/^RUN STEP \d+ \([^)]*\): \$ node \S+\/red-proof\.mjs [^\n]*--breaks /m.test(r) ? i : -1)).filter((i) => i >= 0);
  assert.ok(red >= 0, 'the red check ran\n' + w.rounds.join('\n'));
  assert.equal(whole.length, 1, 'the break proof ran in one round only\n' + w.rounds.join('\n'));
  assert.ok(whole[0] > red, 'the break proof came after the red check\n' + w.rounds.join('\n'));
  assert.doesNotMatch(w.rounds[whole[0]], /\(red check\)|ROUND PAUSE/, 'the break proof round is after the review\n' + w.rounds[whole[0]]);
});

// 2026-12-15 (owner, 1.5.0 item 48): "a walk where the promise-breaker finds a break blocks 'ready'".
test('[1.5.0 48] walk: the promise breaker finds a break, and "ready" holds until its report on the final commit holds every promise', (t) => {
  const w = walk(t, { size: 'small', promiseBreak: true });
  assert.match(w.breakHeld, /^ {2}\| READY NOT DONE — review: the promise breaker's run on this tree counts as broken/m, w.breakHeld);
  assert.match(w.ready, /^ {2}\| READY: yes — 7 of 7 done/m, w.ready);
});

test('[D12.4] the quick lane (sanad.quickUpTo = small) walks to ready 5 of 5 with no reviewer, and the end still prints the task report', (t) => {
  const w = walk(t, { size: 'small', quick: true });
  pr2Everywhere(w);
  assert.match(w.sizeOut, /^LANE: the quick lane, taken by your setting sanad\.quickUpTo = small/m, w.sizeOut);
  assert.doesNotMatch(w.calls.join('\n'), /review-brief\.mjs --pin/, 'no review is pinned on the quick lane');
  assert.match(w.ready, /NOT REVIEWED \(quick lane: the owner's setting/, w.ready);
});

test('[D12.5] an interrupted task resumes: a new process finds it through the notes folder and next goes on from the step it stopped at, to ready 7 of 7', (t) => {
  const w = walk(t, { size: 'small', interrupt: true });
  pr2Everywhere(w);
  assert.ok(w.interruptedAt, 'the walk was interrupted\n' + w.trace.join('\n'));
  // The step after the interruption is the next one in order, not a step done before it.
  const at = w.trace.indexOf('STEP ' + w.interruptedAt);
  const after = w.trace.slice(at + 1).filter((l) => /^STEP /.test(l));
  assert.equal(after[0], 'STEP self-read', w.trace.join('\n'));
  for (const done of ['STEP start', 'STEP places-closed', 'STEP size', 'STEP tests-fix']) assert.ok(!after.includes(done), `${done} is not printed again after the resume\n${w.trace.join('\n')}`);
  // The new process was given the repository only: its status and its next steps come from the task's own notes folder.
  assert.match(w.resumeOut, /^STATUS — size small · tree [0-9a-f]{10} · 1 commit\(s\) on origin\/staging$/m, w.resumeOut);
  assert.match(w.resumeOut, /^rounds: 0 \(no round limit: review goes on until every note is closed\)$/m, w.resumeOut);
  assert.match(w.resumeNext, /^STEP self-read /m, w.resumeNext);
  assert.ok(w.resumeNext.includes(`--notes ${w.notes} --found FOUND`), 'the resumed steps name the same notes folder\n' + w.resumeNext);
  // Review F12 + F10: the resume ran in a new session with its own log; the task report sums both sessions' logs.
  assert.match(w.ready, /^(?: {2}\| )?TASK REPORT: usage — .* · 2 of 2 session logs read had replies inside the task's time\)$/m, w.ready);
  assert.deepEqual(w.sessions, ['21111111-2222-4333-8444-555555555555', '31111111-2222-4333-8444-666666666666'], 'the resume ran in a new session');
  assert.match(w.resumeStart, /^START: task notes \S+\/notes\/due for /m, 'start again in the new session keeps the task\n' + w.resumeStart);
});

test('[D12.6][F12] a fix round: a reviewer note, a fix commit, the fast check runs only the tests that read the fixed file, the note is answered and closed, to ready 7 of 7', (t) => {
  const w = walk(t, { size: 'small', fixRound: true });
  pr2Everywhere(w, { sideIsSuite: true });
  const why = '\n--- the walk:\n' + w.trace.join('\n');
  assert.ok(w.fixed, 'the note was answered as fixed' + why);
  assert.match(w.fixed, /^NOTE 1: fixed — /m, w.fixed);
  assert.ok(w.trace.includes('STEP fix-round'), 'the fix round step ran' + why);
  // The fix round's fast check: only the test file that reads the fixed file, never the whole suite.
  assert.ok(w.fastCheck, 'the fix round ran its fast check' + why);
  const spec = JSON.parse(w.fastCheck.slice(w.fastCheck.indexOf('\n') + 1));
  assert.deepEqual(spec.args, ['node_modules/vitest/vitest.mjs', 'run', 'src/due.test.mjs'], 'the side runs every test file; the fast check runs only the one that reads src/due.mjs\n' + w.fastCheck);
  assert.ok(w.trace.some((l) => /^STEP fix-round$/.test(l)) && w.trace.filter((l) => /^stop: /.test(l)).length >= 2, 'the note answer was sent alone, then the verdict' + why);
  assert.match(w.ready, /^ {2}\| READY done +— notes: every note answered/m, w.ready);
  assert.match(w.ready, /^ {2}\| - Notes: 1 fixed, 0 decided by the user, 0 refuted, 0 open$/m, w.ready);
});
