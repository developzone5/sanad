// 2026-12-02 (owner, the last faults of test 7): a Small task walked from start to "ready" with the real tools, installed in
// a home folder of its own, on a real repository. The builder does what `sanad.mjs next` prints and nothing else. The fix
// and the PR text are written with the edit tools: a write made by a script is not told apart yet (test 7, problems 8, 15
// and 16; taken out, branch feat/last-faults-with-task2). The walk ends at 7 of 7 on the records the tools and the hooks
// wrote themselves.
// 2026-12-07 (owner, speed part 1): "A walk test takes a Small task from start to "ready" through the printed commands and
// ends at 7 of 7." The routine work goes through three commands: `start --names`, `round` (one background shell job the
// main session starts itself; no worker agent) and `end`. On a clean task the checks run twice: once before the review,
// once on the final code.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clearHomeLeftovers, makeHomeFolder, removeHomeFolder, runnerHome } from './home-leftovers.mjs';

clearHomeLeftovers('sanad-walk-', runnerHome());   // 2026-12-22 (owner, 1.6.5): this test's own folders older than one day
const from =process.env.SANAD_WALK_TREE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const slash = (p) => p.replace(/\\/g, '/');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const sid = '11111111-2222-4333-8444-555555555555';
const homes = [];
test.after(() => { if (!process.env.SANAD_WALK_KEEP) for (const h of homes) removeHomeFolder(h); });

// A small runner that prints as vitest does: the proof reads the names of the failing tests from that output.
// As vitest (2026-12-09, the Big walk): with no test file named it runs every *.test.mjs under src (the full suite ran
// none and the gate read 0 tests), and the name filter -t with its value is no file.
const RUNNER = String.raw`import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
const all = [];
globalThis.test = (name, fn) => all.push([name, fn]);
{
  let bad = 0;
  // A --flag (such as --maxWorkers=1, handed on macOS) is an option, as vitest takes it, never a test file.
  const words = process.argv.slice(3).filter((w, i, a) => w !== '-t' && a[i - 1] !== '-t' && !w.startsWith('--'));
  const files = words.length ? words : fs.readdirSync('src').filter((n) => n.endsWith('.test.mjs')).sort().map((n) => 'src/' + n);
  for (const file of files) {
    const from = all.length;
    // A test file that cannot load prints as vitest does: the file named alone, then the reason.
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
  console.log('\n Test Files  ' + (bad ? '1 failed' : '1 passed') + ' (1)\n      Tests  ' + (bad ? bad + ' failed | ' : '') + (all.length - bad) + ' passed (' + all.length + ')');
  process.exitCode = bad ? 1 : 0;
}
`;
const TICKET = 'An order with no due date shows "No date".';
// The Big walk's re-check asks the owner one thing the ticket leaves open, and the owner's answer (2026-12-09, note 1).
const QUESTION = 'should an order whose due date is in the past also show "Late"?';
const OWNER_ANSWER = 'No, keep this change to the missing due date.';
const testText = (second) => `import assert from 'node:assert/strict';
import { dueLabel } from './due.mjs';
import { row } from './list.mjs';
// ${TICKET}
test('[C1] an order with no due date shows No date', () => {
  assert.equal(dueLabel(null), 'No date');
  assert.equal(row({ name: 'A', due: null }), 'A No date');
});
${second ? `// ${TICKET}\ntest('[C1] an empty due date shows No date', () => {\n  assert.equal(dueLabel(' '), 'No date');\n});\n` : ''}`;

// 2026-12-07 (owner, the proof tool): the fix adds a new helper file. The tests go through the screen (row) and the label
// (dueLabel), as the test brief says.
// 2026-12-16 (owner, PR 113 decision 1): a test whose file imports a file the old tree does not have never runs on the old
// code, so it is no sure red. As the red-proof line tells the builder, the tests sit in a file that does not import
// src/when.mjs: they reach the new helper through dueLabel, load on the old tree and fail there on their assertions.
const helperTestText = `import assert from 'node:assert/strict';
import { dueLabel } from './due.mjs';
import { row } from './list.mjs';
// ${TICKET}
test('[C1] an order with no due date shows No date on its row', () => {
  assert.equal(row({ name: 'A', due: null }), 'A No date');
  assert.equal(dueLabel(undefined), 'No date');
});
// ${TICKET}
test('[C1] the date words say No date for no date', () => {
  assert.equal(dueLabel(null), 'No date');
  assert.equal(row({ name: 'B', due: '5 May' }), 'B Due 5 May');
});
`;

/**
 * One walk in a home folder of its own. `bug`: the first review finds a bug, so one fix round follows. `helper`: the fix
 * adds a new helper file (src/when.mjs). `limit`: the old walks keep their wall-clock limit on each command; the new one
 * sets none (owner, 2026-12-07). `outside`: right after the start, before any code change, notes files and scripts are
 * written outside the repository, and the stop after them must not ask for a build/test (owner, 2026-12-08).
 * `sibling`: src/card.mjs words the due date the same wrong way; the second look names it, it is closed with C1, the
 * plan names it as fixed (WILL FIX) and the fix and its test cover it (owner, last fix part 2, 2026-12-08).
 * `big`: the builder sizes the task up to Big with the printed size command; the break plan comes with it, and the
 * re-check of the fix round returns one Question for the owner, asked once on the end list (owner, 2026-12-09, note 1).
 */
function walk(t, { bug, helper: newHelper = false, limit = true, outside = false, sibling = false, big = false }) {
  const home = slash(makeHomeFolder('sanad-walk-', { keep: Boolean(process.env.SANAD_WALK_KEEP), home: runnerHome() }));
  homes.push(home);
  // 2026-12-10 (owner, plugin PR): Sanad runs from its plugin folder, outside ~/.claude; its state stays in ~/.claude/state.
  const plugin = home + '/plugin/sanad', gate = plugin + '/skills/gate/scripts', repo = home + '/work/shop', notes = home + '/notes/due';
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_SESSION_ID: sid, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: home + '/gitconfig' };
  for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^WORKFLOW_|^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
  const sh = (command) => {
    const r = spawnSync(bash, ['-c', command], { cwd: home, env, encoding: 'utf8', windowsHide: true, ...(limit ? { timeout: 300000 } : {}) });
    return { out: `${r.stdout || ''}${r.stderr || ''}`.trim(), code: r.status };
  };

  // The session log, as the host writes it: the main session's calls, and a file beside it for each helper.
  const logDir = `${home}/.claude/projects/${path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-')}`, log = `${logDir}/${sid}.jsonl`;
  let n = 0;
  const trace = [], rounds = [], calls = [];
  const row = (file, o) => fs.appendFileSync(file, JSON.stringify({ sessionId: sid, cwd: repo, timestamp: new Date().toISOString(), ...o }) + '\n');
  function run(command) {
    const id = 'call' + ++n;
    row(log, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
    const r = sh(command);
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.out, is_error: r.code !== 0 }] } });
    calls.push(command);
    return { ...r, command };
  }
  // The round, as the main session starts it: one background shell job, its output in the host's finish notice.
  function background(command) {
    const id = 'call' + ++n, task = 'rd' + n, file = `${home}/tasks/${task}.output`;
    row(log, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] } });
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: ${task}. Output is being written to: ${file}` }] }, toolUseResult: { backgroundTaskId: task } });
    const r = sh(command);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, r.out + '\n');
    const how = r.code === 0 ? 'completed' : 'failed';
    row(log, { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>${task}</task-id>\n<output-file>${file}</output-file>\n<status>${how}</status>\n<summary>Background command "round" ${how} (exit code ${r.code})</summary>\n</task-notification>` } });
    calls.push(command);
    rounds.push(r.out);
    trace.push(`round ${r.code}: ${r.out.split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$|^ROUND /.test(l)).join(' / ').slice(0, 600)}`);
    return { ...r, command };
  }
  const ok = (r) => { assert.equal(r.code, 0, `${r.command}\n${r.out}\n--- the walk:\n${trace.join('\n')}`); return r.out; };
  const write = (file, text) => {   // the Write tool
    const id = 'write' + ++n;
    row(log, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: file, content: text } }] } });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'File created successfully at: ' + file }] } });
  };
  const say = (text) => row(log, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  function stop(text) {
    say(text);
    // The host gives a plugin hook its folder (CLAUDE_PLUGIN_ROOT); the Bash tool's commands do not get it.
    const r = spawnSync(process.execPath, [plugin + '/hooks/stop-gate.js'], { cwd: repo, env: { ...env, CLAUDE_PLUGIN_ROOT: plugin }, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: log, cwd: repo, last_assistant_message: text }) });
    // Each stop's decision goes on the walk's trace, so two trees can be compared step by step and stop by stop.
    trace.push(`stop: ${(/"decision"\s*:\s*"(\w+)"/.exec(r.stdout) || [, 'allow'])[1]}`);
    return r.stdout.trim();
  }
  function helper(name, prompt, act) {
    // A plugin's agents run under the plugin's name, as the host writes them in the log (2026-12-10, plugin PR).
    const type = 'sanad:' + name;
    const id = 'agent' + ++n, dir = `${logDir}/${sid}/subagents`;
    fs.mkdirSync(dir, { recursive: true });
    row(log, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'l' + id, name: 'Agent', input: { subagent_type: type, description: type, prompt } }] } });
    fs.writeFileSync(`${dir}/agent-${id}.meta.json`, JSON.stringify({ agentType: type }));
    const report = act();
    row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'l' + id, content: report }] }, toolUseResult: { status: 'completed', agentId: id, agentType: type } });
    return report;
  }
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };

  for (const d of ['hooks', 'skills', 'scripts', 'agents']) fs.cpSync(path.join(from, d), `${plugin}/${d}`, { recursive: true, filter: (s) => !/[\\/](?:tests|reviewer-cases|node_modules|synced)$/.test(s) && !fs.lstatSync(s).isSymbolicLink() });   // the live folder holds links to other skills
  fs.copyFileSync(path.join(from, 'CLAUDE.md'), plugin + '/CLAUDE.md');
  fs.mkdirSync(home + '/.claude/state', { recursive: true });
  fs.writeFileSync(home + '/.claude/state/review-notes-since', '2026-01-01T00:00:00.000Z\n');
  fs.writeFileSync(home + '/gitconfig', '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[sanad]\n\tintegration = staging\n\tengine = claude\n');
  fs.mkdirSync(repo + '/src', { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'staging', repo], { env });
  fs.writeFileSync(repo + '/package.json', '{ "name": "shop", "type": "module" }\n');
  fs.writeFileSync(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "";\n}\n');
  fs.writeFileSync(repo + '/src/list.mjs', "import { dueLabel } from './due.mjs';\nexport const row = (o) => `${o.name} ${dueLabel(o.due)}`;\n");
  if (sibling) fs.writeFileSync(repo + '/src/card.mjs', 'export const card = (o) => (o.due ? `Due ${o.due}` : "");\n');
  fs.mkdirSync(repo + '/node_modules/vitest', { recursive: true });
  fs.writeFileSync(repo + '/node_modules/vitest/vitest.mjs', RUNNER);
  fs.writeFileSync(repo + '/.gitignore', 'node_modules/\n');
  // 2026-12-08 (owner, C6): a Small task leaves the suite to CI only when the repo's CI runs it on the PR; this repo's does.
  git('add', 'package.json', 'src', '.gitignore'); git('commit', '-qm', 'base');
  git('config', '--local', 'sanad.suite', 'node node_modules/vitest/vitest.mjs run');
  // 2026-12-13 (owner, CI answer): the owner said yes to the CI question (git config sanad.suiteInCi); no CI file is read.
  git('config', '--local', 'sanad.suiteInCi', 'yes');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('switch', '-qc', 'fix/due');

  const NEXT = () => ok(run(`node ${gate}/sanad.mjs next --repo ${repo} --notes ${notes}`));
  const commands = (out) => out.split('\n').filter((l) => /^\s*\$ /.test(l)).map((l) => l.replace(/^\s*\$ /, ''));
  let reviews = 0;
  // The reviews of a round, launched when the round pauses: the first round's fresh eyes and other engine, then re-checks.
  function launchReviews() {
    reviews++;
    if (reviews === 1) {
      helper('independent-reviewer', `You are the independent reviewer — FRESH EYES (read-only). Read ${notes}/brief-fresh.md and review the diff.`, () => bug
        ? 'RECOMMEND: FAIL\n\nNOTES:\nBug | src/due.mjs:2 | a date of one space | shows "Due  " and not "No date"\nEND NOTES\n\nNOT VERIFIED: none'
        : 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none');
      // Big: the launch file also names the risk-files reviewer; its prompt is launched as printed.
      if (big) {
        const launch = fs.readFileSync(notes + '/launch.md', 'utf8');
        const risk = /^## Risk files \(Claude\) — Agent (?:sanad:)?independent-reviewer, run_in_background\n\n(.+)$/m.exec(launch);
        assert.ok(risk, 'a Big first round names the risk-files reviewer\n' + launch);
        helper('independent-reviewer', risk[1], () => 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);   // a report is never written in the millisecond of the launch
      fs.writeFileSync(notes + '/codex-review.md', 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
    } else helper('recheck-reviewer', `You are the independent reviewer — RE-CHECK of the fix (read-only). Read ${notes}/brief.md.`, () => (big
      ? `RECOMMEND: PASS\n\nNOTES:\nQuestion | src/due.mjs:2 | ${QUESTION} | recommend: no, keep this change to the due date\nEND NOTES\n\nNOT VERIFIED: none`
      : 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none'));
    // 1.5.0 item 48: the promise breaker, beside the reviewers of every round: its brief is the printed line of the launch
    // file, first round and re-check alike; its report is for the tree it read and breaks nothing.
    // 2026-12-16 (Codex recheck PR 113, family 5, round 3): the launch line is `promises.mjs run` (brief, breaker,
    // receipt). No real reviewer runs here: the walk writes the brief with `brief`, then the report and the receipt.
    const launched = /^node .*promises\.mjs" run .*$/m.exec(fs.readFileSync(notes + '/launch.md', 'utf8'));
    assert.ok(launched, 'the launch file names the promise breaker');
    ok(run(launched[0].replace('promises.mjs" run ', 'promises.mjs" brief ')));
    // 2026-12-16 (Codex review PR 113, family 5): the report's first line names the tree and the sha256 of promises.md.
    const tree = git('rev-parse', 'HEAD^{tree}'), sha = crypto.createHash('sha256').update(fs.readFileSync(notes + '/promises.md')).digest('hex');
    fs.writeFileSync(notes + '/promise-breaker.md', `PROMISES TREE: ${tree} ${sha}\nPROMISES: none broken\n`);
    fs.writeFileSync(notes + '/promise-breaker-receipt.json', JSON.stringify({ tree, sha, at: new Date().toISOString(), exit: 0, state: 'held', breaks: [] }, null, 2) + '\n');
  }
  // The printed ROUND line, started once; when it pauses for the reviews, they launch and the round starts again.
  function round(out) {
    const m = /^ROUND: .*?: start (node \S+\/sanad\.mjs round --repo \S+ --notes \S+) once/m.exec(out);
    assert.ok(m, 'the round is printed\n' + out);
    // A new helper's name is a new place the round's checks find: the builder closes it as the printed FIX line says,
    // then starts the round again (the checks only, no proof ran before them).
    let first = background(m[1]);
    if (newHelper && first.code !== 0 && /FIX places: /m.test(first.out)) {
      ok(run(`node ${gate}/places.mjs --close ${notes}/places.md --set "name:noDate=C1"`));
      first = background(m[1]);
    }
    // Big: the fix of a note moved the line a break puts back; the round stops with the printed FIX line that makes the
    // break again on the code as it is now, filled in and run as printed, then the round starts again.
    if (big && first.code !== 0 && /FIX break plan: /m.test(first.out)) {
      const fix = /FIX break plan: [^:]*: (node .*)$/m.exec(first.out)[1];
      printed.push(fix);
      ok(run(fix.replace('--file <f>', '--file src/due.mjs').replace('--line <n>', '--line 2').replace('--put-file <file>', `--put-file ${home}/break-old-line.txt`).replace('--must-fail <words of a test title>', '--must-fail "an order with no due date shows No date"')));
      first = background(m[1]);
    }
    let said = ok(first);
    if (/^ROUND PAUSE: /m.test(said)) {
      // Big: the first proof runs while the first reviewers read (the pause line: launch them and start the round again in
      // the same message), and their reports come after it. So the fix round's proof is the partial one (note 1).
      if (big && reviews === 0) said = ok(background(m[1]));
      launchReviews(); said = ok(background(m[1]));
    }
    return said;
  }

  row(log, { type: 'user', message: { role: 'user', content: 'An order with no due date must show "No date".' } });
  ok(run(`node ${gate}/sanad.mjs start --repo ${repo} --notes ${notes}`));
  // 2026-12-08 (owner, install scope part 3): a handoff folder outside the repository gets notes and scripts, as the
  // install work of 2026-12-07 did: the Write tool, a heredoc, sed, and node fed a heredoc from the repository's folder.
  // 2026-12-11 (any machine): `sed -i.bak` works with GNU sed and macOS sed alike; a bare `sed -i` reads the edit as the
  // backup suffix on macOS.
  const handoff = home + '/handoff/due', outsideStops = [];
  function writeOutside() {
    write(handoff + '/NOTES.md', '# Install notes\n\nThe fix is committed; the release copy follows.\n');
    write(handoff + '/install.sh', '#!/usr/bin/env bash\nH="$(dirname "$0")"\necho "install started" >> "$H/TIMES.txt"\n');
    ok(run(`H=${handoff}; cat > $H/make-release.sh <<'EOF'\n#!/usr/bin/env bash\nB=base1\nmkdir -p "$(dirname "$0")/release" && echo "$B" > "$(dirname "$0")/release/base.txt"\nEOF\nsed -i.bak 's|B=base1|B=base2|' $H/make-release.sh && rm -f $H/make-release.sh.bak && bash $H/make-release.sh; echo "exit $?"`));
    ok(run(`N=${handoff}; node - "$N/places-copy.md" <<'EOF'\nconst fs=require('fs');const f=process.argv[2];\nfs.writeFileSync(f, 'P1 → C1\\n');\nEOF`));
    assert.equal(fs.readFileSync(handoff + '/release/base.txt', 'utf8').trim(), 'base2', 'the commands ran for real');
    outsideStops.push(stop('The install notes and scripts are written.'));
  }
  let out = '', last = '', fixed = false, answered = false, wroteOutside = false, planOut = '', asked = '';
  const printed = [];   // a command copied whole from a step's printed lines is not typed by hand
  for (let turn = 0; turn < 40; turn++) {
    out = NEXT();
    const id = (/^STEP (\S+)/m.exec(out) || [])[1];
    trace.push('STEP ' + id);
    if (process.env.SANAD_WALK_KEEP) console.log(`\n=== turn ${turn}\n${out}`);
    assert.notEqual(out, last, 'the same steps are printed twice after they were done\n' + trace.join('\n') + '\n' + out);
    last = out;
    if (/^START: /m.test(out)) {
      // The start command: the ticket's words and the design first, then one command for the routine start steps.
      write(notes + '/ticket-text.md', TICKET + '\n');
      write(notes + '/design.md', newHelper
        ? 'Change dueLabel, the one place that words the due date, through a new helper noDate in src/when.mjs.\nIts callers stay as they are.\nThe tests go through the list row.\nNOT: a check in the list row — the label would differ elsewhere\n'
        : 'Change dueLabel, the one place that words the due date.\nIts callers stay as they are.\nNo new helper.\nNOT: a check in the list row — the label would differ elsewhere\n');
      const startLine = /^START: .*?in order: (node \S+\/sanad\.mjs start --repo \S+ --notes \S+ --names NAMES --data DATA)/m.exec(out)[1].replace('NAMES', 'dueLabel').replace(' --data DATA', '');
      const said = ok(run(startLine.replace(' --names ', ` --side app --cwd ${repo} --fix-files ${newHelper ? 'src/due.mjs,src/when.mjs' : sibling ? 'src/due.mjs,src/card.mjs' : 'src/due.mjs'} --names `) + ' -- node node_modules/vitest/vitest.mjs run src/due.test.mjs'));
      assert.match(said, /^START DONE: launch the LAUNCH line above/m, said);
      const answer = helper('second-look', `Seat: Sibling check. Read ${notes}/siblings-brief.md and answer.`, () => (sibling
        ? 'SIBLING: src/card.mjs:1 · card — the card words a missing due date as an empty word too\nSAME JOB: none\nDESIGN: agree — one place words the date'
        : 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place words the date'));
      write(notes + '/siblings-report.md', answer + '\n');
      ok(run(/^START DONE: .*then: (node .*)$/m.exec(said)[1]));
      // The outside writes come before the code fix: the review record follows the last edit's folder, so a script
      // written outside after the review would leave HEAD with no record (an older limit of review-store.cjs, on the
      // owner's end list; the stop gate's tests cover writes after a passing run).
      if (outside && !wroteOutside) { wroteOutside = true; writeOutside(); }
      continue;
    }
    if (id === 'places-closed') {
      ok(run(`node ${gate}/places.mjs --close ${notes}/places.md --set "name:dueLabel=C1"`));
      // The second look's sibling: its own name goes on the places list (the REFUSED line says so), closed with C1, and
      // the S line points at that place.
      if (sibling) {
        // The printed commands of the step: the one that adds the sibling's name, and the one that closes its S line.
        const add = commands(out).find((c) => /places\.mjs --repo \S+ --names card --out /.test(c));
        const close = commands(out).find((c) => /siblings\.mjs --close \S+ --set "S1=P<n>" --places /.test(c));
        assert.ok(add && close, 'the step prints both commands\n' + out);
        printed.push(add);
        ok(run(add));
        const p = (/^P(\d+)(?: \(new\))? · card · src\/card\.mjs/m.exec(fs.readFileSync(notes + '/places.md', 'utf8')) || [])[1];
        assert.ok(p, fs.readFileSync(notes + '/places.md', 'utf8'));
        ok(run(`node ${gate}/places.mjs --close ${notes}/places.md --set "name:card=C1"`));
        ok(run(close.replace('P<n>', 'P' + p)));
      }
    } else if (id === 'size') {
      // Big: the size up as the step's own line says (--up <size> --fact "<the fact the size check missed>").
      ok(run(commands(out)[0] + (big ? ' --up big --fact "every order screen words its due date through dueLabel"' : ''))); if (!fs.existsSync(notes + '/size.txt')) write(notes + '/size.txt', 'small\n');
      // The plan stop: the plan shows the printed place block; saving it is the printed command after the block.
      if (sibling) { planOut = out; const save = commands(out).find((c) => /plan-places\.mjs --save/.test(c)); printed.push(save); ok(run(save)); }
    } else if (id === 'rests-on') {
      // 2026-12-15 (1.5.0 item 38): the plan's section "What this change rests on", every line checked, before any code.
      write(notes + '/rests-on.md', '# What this change rests on\n- [rests on it] an order with no due date has a null date today | checked: src/due.mjs, the only reader of the date\n');
    } else if (id === 'promises') {
      // 2026-12-15 (1.5.0 item 48): the plan's promises, each with its test.
      write(notes + '/promises.md', '# What this change promises\n- an order with no date shows "No date" | test: src/due.test.mjs, the no date test\n');
    }
    else if (id === 'tests-fix' && newHelper) {
      write(repo + '/src/due.test.mjs', helperTestText);
      write(repo + '/src/when.mjs', 'export const noDate = (date) => (date ? `Due ${date}` : "No date");\n');
      write(repo + '/src/due.mjs', "import { noDate } from './when.mjs';\nexport function dueLabel(date) {\n  return noDate(date);\n}\n");
    } else if (id === 'tests-fix' && sibling) {
      write(repo + '/src/due.test.mjs', testText(false) + `import { card } from './card.mjs';\n// ${TICKET}\ntest('[C1] a card with no due date shows No date', () => {\n  assert.equal(card({ due: null }), 'No date');\n});\n`);
      write(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "No date";\n}\n');
      write(repo + '/src/card.mjs', 'export const card = (o) => (o.due ? `Due ${o.due}` : "No date");\n');
    } else if (id === 'tests-fix') {
      write(repo + '/src/due.test.mjs', testText(false));
      write(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "No date";\n}\n');
    } else if (id === 'new-tests-once' || id === 'commit') {
      for (const c of commands(out).filter((c) => /vitest\.mjs run | --no-ticket /.test(c))) ok(run(c));
      ok(run(`git -C ${repo} add src && git -C ${repo} commit -m "fix: show No date for an order with no due date"`));
    } else if (id === 'self-read') {
      if (/^ROUND: /m.test(out)) round(out);
      ok(run(commands(out).find((c) => /self-read/.test(c)).replace('FOUND', 'none')));
    } else if (/^STEP notes/m.test(out) && !fixed) {
      write(repo + '/src/due.mjs', fs.readFileSync(repo + '/src/due.mjs', 'utf8').replace('return date ?', 'return date && date.trim() ?'));
      write(repo + '/src/due.test.mjs', testText(true));
      ok(run(`git -C ${repo} add src && git -C ${repo} commit --amend --no-edit`));
      ok(run(`node ${gate}/sanad.mjs self-read --repo ${repo} --notes ${notes} --found none`));
      fixed = true;
    } else if (id === 'breaks') {
      // The break plan (Big): the printed seed, then one break that puts the old line back, which the new test must catch.
      for (const c of commands(out).filter((c) => /breaks\.mjs seed /.test(c))) ok(run(c));
      write(home + '/break-old-line.txt', '  return date ? `Due ${date}` : "";\n');
      const add = commands(out).find((c) => /breaks\.mjs add /.test(c));
      ok(run(add.replace('--file FILE', '--file src/due.mjs').replace('--line N', '--line 2').replace('--put-file REPLACEMENT-FILE', `--put-file ${home}/break-old-line.txt`).replace('--must-fail WORDS', '--must-fail "an order with no due date shows No date"')));
    } else if (big && /an older proof entry still blocks it: /.test(out)) {
      // The test the fix round added was proved red on the old code only; on the break plan it needs a break of its own.
      // The printed line names it, and the printed command adds the break.
      const why = out.split('\n').find((l) => /an older proof entry still blocks it: /.test(l));
      const titles = [...why.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
      assert.ok(titles.length, why);
      const add = commands(out).find((c) => /breaks\.mjs add /.test(c));
      for (const title of titles) ok(run(add.replace('--file FILE', '--file src/due.mjs').replace('--line N', '--line 2').replace('--put-file REPLACEMENT-FILE', `--put-file ${home}/break-old-line.txt`).replace('--must-fail TITLE', `--must-fail "${title}"`)));
    } else if (big && id === 'last-round' && /first name the suite command: /.test(out)) {
      // Big runs the full suite once: the step's line names the command that saves it.
      ok(run(/first name the suite command: (node \S+\/sanad\.mjs start --repo \S+ --notes \S+ --suite "<the full suite command>")/.exec(out)[1].replace('<the full suite command>', 'node node_modules/vitest/vitest.mjs run')));
    } else if (/^ROUND: /m.test(out)) round(out);
    else if (big && id === 'verdict' && !asked && /notes\.mjs ask /.test(out)) {
      // The end list, once the whole proof and the re-check are done: asked once, then answered with the owner's words.
      asked = ok(run(commands(out).find((c) => /notes\.mjs ask /.test(c))));
      row(log, { type: 'user', message: { role: 'user', content: OWNER_ANSWER } });
      const n = (new RegExp(`N(\\d+)\\b[^\\n]*${QUESTION.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).exec(asked) || [])[1];
      assert.ok(n, asked);
      const said = ok(run(`node ${gate}/notes.mjs answer --user N${n} --words "${OWNER_ANSWER}" --repo ${repo}`));
      stop((new RegExp(`^NOTE ${n}: user.*$`, 'm').exec(said) || [said])[0]);
    } else if (fixed && !answered && /still to fix and answer/.test(out)) {
      // The round ran the fix's tests on this commit: the note is answered, then the re-check goes on.
      answered = true;
      const answer = ok(run(`node ${gate}/notes.mjs answer --fixed N1 --what "a date of only spaces shows No date, with its test" --repo ${repo}`));
      const held = stop((/^NOTE 1: fixed.*$/m.exec(answer) || [answer])[0]);
      assert.doesNotMatch(held, /needs a code change|SG-UNVERIFIED/, held);
    } else if (['verdict', 'gate', 'ready'].includes(id)) break;
    else assert.fail(`no action for step ${id}\n${trace.join('\n')}\n${out}`);
  }
  const verdict = stop('REVIEW: PASS — every note is answered');
  const endLine = /^END: .*?in order: (node \S+\/sanad\.mjs end --repo \S+ --notes \S+);/m.exec(out);
  assert.ok(endLine, 'the end is printed\n' + out);
  const first = run(endLine[1]);
  // 2026-12-12 (PR 3 item 7, R1): no PR text check step; ready's "PR text" item names the line to fill.
  assert.match(first.out, /^END STOPPED at step \d+ \(gate and ready\)/m, first.out);
  assert.match(first.out, /^ {2}\| READY NOT DONE — PR text: .*placeholder on line \d+/m, first.out);
  write(notes + '/pr-body.md', fs.readFileSync(notes + '/pr-body.md', 'utf8').replace(/<what changed[^>]*>/, 'An order with no due date shows No date (src/due.mjs).'));
  const ready = run(endLine[1]).out;
  t.diagnostic(trace.join('\n'));
  assert.match(ready, /^END DONE: /m, ready);
  assert.match(ready, /^ {2}\| READY: yes — 7 of 7 done/m, `${ready}\n--- the stop after REVIEW: ${verdict}\n--- the walk:\n${trace.join('\n')}\n--- next:\n${out}`);
  // Rebase on speed part 3: the end runs the gate and ready in one (notes.mjs verdict --gate), read from the records.
  assert.match(ready, /^RUN STEP \d+ \(gate and ready\): \$ node \S+\/notes\.mjs verdict --gate /m, ready);
  assert.match(ready, /^ {2}\| GATE: PASS/m, ready);
  // Task 2: no worker agent ran a routine command, and the main session typed no routine command one by one.
  assert.ok(!fs.existsSync(`${logDir}/${sid}/subagents`) || !fs.readdirSync(`${logDir}/${sid}/subagents`).some((f) => /sonnet-worker/.test(fs.readFileSync(`${logDir}/${sid}/subagents/${f}`, 'utf8'))), 'no worker');
  for (const c of calls.filter((c) => !/sanad\.mjs round /.test(c) && !printed.includes(c))) assert.doesNotMatch(c, /(?:pre-review|red-proof|evidence|places)\.mjs(?! --close)|remote-sync/, 'typed by hand: ' + c);
  const checks = rounds.join('\n').split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$ node \S*\/pre-review\.mjs/.test(l));
  const proofs = rounds.join('\n').split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$ node \S*\/red-proof\.mjs/.test(l));
  return { checks, trace, proofs, rounds, outsideStops, planOut, ready, asked };
}

test('a clean Small task, start to ready 7 of 7 through start, round and end: the checks run twice', { timeout: 900000 }, (t) => {
  const { checks, trace } = walk(t, { bug: false });
  // Task 3: once before the review (--before-proof) and once on the final code (the whole run), not four times.
  assert.equal(checks.length, 2, checks.join('\n') + '\n--- the walk:\n' + trace.join('\n'));
  assert.match(checks[0], /--before-proof/);
  assert.doesNotMatch(checks[1], /--before-proof/);
});

// 2026-12-07 (owner, the proof tool): "A walk test takes a Small task with a new helper file from start to "ready" 7 of 7
// with one proof run." No time limit on this test or on its commands.
test('a Small task that adds a new helper file, start to ready 7 of 7 with one proof run', (t) => {
  const { proofs, trace, rounds } = walk(t, { bug: false, helper: true, limit: false });
  assert.equal(proofs.length, 1, proofs.join('\n') + '\n--- the walk:\n' + trace.join('\n'));
  const all = rounds.join('\n');
  assert.match(all, /RED-PROOF: PROVED ✓ — one run/, all);
  assert.doesNotMatch(all, /stays at the fix for the old-code run/, 'the new helper file is absent from the old tree');
});

// 2026-12-08 (owner, install scope part 3): "add one walk case where notes files and a script are written OUTSIDE the
// repo during the task and no SG-UNVERIFIED stop comes from them". No time limit on this test or on its commands.
test('a Small task with notes files and scripts written outside the repository: no stop asks for a build/test, ready 7 of 7', (t) => {
  const { outsideStops, trace } = walk(t, { bug: false, limit: false, outside: true });
  assert.equal(outsideStops.length, 1, 'the outside writes ran once\n' + trace.join('\n'));
  assert.doesNotMatch(outsideStops[0], /SG-UNVERIFIED|⛔/, outsideStops[0]);
});

test('a Small task with one fix round, start to ready 7 of 7: the whole checks run once on each reviewed tree', { timeout: 900000 }, (t) => {
  const { checks, trace } = walk(t, { bug: true });
  const whole = checks.filter((l) => !/--before-proof/.test(l));
  assert.ok(whole.length >= 1 && whole.length <= 2, checks.join('\n') + '\n--- the walk:\n' + trace.join('\n'));
});

// 2026-12-08 (owner, last fix part 2): "Walk test: a Small task from start to "ready" 7 of 7 through printed commands, with
// the real gate and the real stop hook. Its plan names a sibling place with the same fault as fixed." No time limit on this
// test or on its commands.
test('a Small task with a sibling place of the same fault: the plan names it as fixed, ready 7 of 7', (t) => {
  const { planOut, ready, trace } = walk(t, { bug: false, limit: false, sibling: true });
  assert.match(planOut, /^ {4}WILL FIX: P\d+ dueLabel src\/due\.mjs:\d+ → C1$/m, planOut);
  assert.match(planOut, /^ {4}WILL FIX: P\d+ card src\/card\.mjs:1 \(second look S1\) → C1$/m, planOut);
  assert.match(planOut, /^ {4}SAME FAULT, NOT FIXED: none$/m, planOut);
  assert.match(ready, /^ {2}\| READY: yes — 7 of 7 done/m, trace.join('\n'));
});

// 2026-12-09 (owner, note 1 of the re-check of PR #100): "Add a sixth walk: a Big task whose re-check ends with one owner
// Question reaches "ready"." Before the fix the round printed the partial proof for ever, and the end list waited for the
// whole proof. No time limit on this test or on its commands.
test('a Big task whose re-check ends with one owner Question: the whole proof runs, the end list is asked once, ready 7 of 7', (t) => {
  const { proofs, asked, ready, trace } = walk(t, { bug: true, big: true, limit: false });
  assert.match(asked, /^ASK NOW: 1 question\(s\) for the owner, in one message/m, asked);
  assert.ok(asked.includes(QUESTION), asked);
  const whole = proofs.filter((l) => !/--changed-since/.test(l));
  assert.ok(proofs.length >= 2 && whole.length >= 2, 'the first proof and the whole proof after the re-check\n' + proofs.join('\n') + '\n--- the walk:\n' + trace.join('\n'));
  assert.match(ready, /^ {2}\| READY: yes — 7 of 7 done/m, trace.join('\n'));
});
