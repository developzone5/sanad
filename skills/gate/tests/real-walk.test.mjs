// 2026-12-02 (owner, the last faults of test 7): a Small task walked from start to "ready" with the real tools, installed in
// a home folder of its own, on a real repository. The builder does what `sanad.mjs next` prints and nothing else. A worker
// runs the commands of its brief. One fix and the PR text are written by a script, as in test 7, whose "ready" stayed at 6
// of 7 because of it. The walk ends at 7 of 7 on the records the tools and the hooks wrote themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const from = process.env.SANAD_WALK_TREE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const slash = (p) => p.replace(/\\/g, '/');
const home = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), 'sanad-walk-'))));
test.after(() => { if (!process.env.SANAD_WALK_KEEP) fs.rmSync(home, { recursive: true, force: true }); });
const gate = home + '/.claude/skills/gate/scripts', repo = home + '/work/shop', notes = home + '/notes/due';
const sid = '11111111-2222-4333-8444-555555555555';
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_SESSION_ID: sid, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: home + '/gitconfig' };
for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^WORKFLOW_|^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const sh = (command) => {
  const r = spawnSync(bash, ['-c', command], { cwd: home, env, encoding: 'utf8', windowsHide: true, timeout: 300000 });
  return { out: `${r.stdout || ''}${r.stderr || ''}`.trim(), code: r.status };
};

// The session log, as the host writes it: the main session's calls, and a file beside it for each helper.
const logDir = `${home}/.claude/projects/${path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-')}`, log = `${logDir}/${sid}.jsonl`;
let n = 0;
const row = (file, o) => fs.appendFileSync(file, JSON.stringify({ sessionId: sid, cwd: repo, timestamp: new Date().toISOString(), ...o }) + '\n');
function call(file, command, extra = {}) {
  const id = 'call' + ++n;
  row(file, { type: 'assistant', ...extra, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const r = sh(command);
  row(file, { type: 'user', ...extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.out, is_error: r.code !== 0 }] } });
  return { ...r, command };
}
const run = (command) => call(log, command);
const ok = (r) => { assert.equal(r.code, 0, `${r.command}\n${r.out}`); return r.out; };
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
  const r = spawnSync(process.execPath, [home + '/.claude/hooks/stop-gate.js'], { cwd: repo, env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: log, cwd: repo, last_assistant_message: text }) });
  return r.stdout.trim();
}
function helper(type, prompt, act) {
  const id = 'agent' + ++n, dir = `${logDir}/${sid}/subagents`, file = `${dir}/agent-${id}.jsonl`;
  fs.mkdirSync(dir, { recursive: true });
  row(log, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'l' + id, name: 'Agent', input: { subagent_type: type, description: type, prompt } }] } });
  fs.writeFileSync(`${dir}/agent-${id}.meta.json`, JSON.stringify({ agentType: type }));
  const report = act(file);
  row(log, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'l' + id, content: report }] }, toolUseResult: { status: 'completed', agentId: id, agentType: type } });
  return report;
}
const py = (file, body) => `node - <<'EOF'\nconst fs = require('fs'); const p = '${file}';\n${body}\nEOF`;   // a script the builder wrote

const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
function setup() {
  for (const d of ['hooks', 'skills', 'scripts', 'agents']) fs.cpSync(path.join(from, d), `${home}/.claude/${d}`, { recursive: true, filter: (s) => !/[\\/](?:tests|reviewer-cases|node_modules)$/.test(s) });
  fs.copyFileSync(path.join(from, 'CLAUDE.md'), home + '/.claude/CLAUDE.md');
  fs.mkdirSync(home + '/.claude/state', { recursive: true });
  fs.writeFileSync(home + '/.claude/state/review-notes-since', '2026-01-01T00:00:00.000Z\n');
  fs.writeFileSync(home + '/gitconfig', '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[sanad]\n\tintegration = staging\n\tengine = claude\n');
  fs.mkdirSync(repo + '/src', { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'staging', repo], { env });
  fs.writeFileSync(repo + '/package.json', '{ "name": "shop", "type": "module" }\n');
  fs.writeFileSync(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "";\n}\n');
  fs.writeFileSync(repo + '/src/list.mjs', "import { dueLabel } from './due.mjs';\nexport const row = (o) => `${o.name} ${dueLabel(o.due)}`;\n");
  fs.mkdirSync(repo + '/node_modules/vitest', { recursive: true });
  fs.writeFileSync(repo + '/node_modules/vitest/vitest.mjs', RUNNER);
  fs.writeFileSync(repo + '/.gitignore', 'node_modules/\n');
  git('add', 'package.json', 'src', '.gitignore'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('switch', '-qc', 'fix/due');
}

const TICKET = 'An order with no due date shows "No date".';
const NEXT = () => ok(run(`node ${gate}/sanad.mjs next --repo ${repo} --notes ${notes}`));
const commands = (out) => out.split('\n').filter((l) => /^\s*\$ /.test(l)).map((l) => l.replace(/^\s*\$ /, ''));
const trace = [];
/** The worker's round: the printed brief, every command of it, word for word. Returns each result. */
function worker(out) {
  const w = /^WORKER: (\d+) .*?: (node \S+chores\.mjs .*?) writes/m.exec(out);
  assert.ok(w, 'the worker is named\n' + out);
  const brief = ok(run(w[2]));
  const list = fs.readFileSync(notes + '/chores.md', 'utf8').split('## Commands')[1].split('## Give back')[0].split('\n').map((l) => (/^\d+\. \([^)]*\) `(.*)`$/.exec(l) || [])[1]).filter(Boolean);
  assert.equal(list.length, Number(w[1]), fs.readFileSync(notes + '/chores.md', 'utf8'));
  const done = [];
  helper('sonnet-worker', /prompt[:=]?\s*"?([^"\n]+)/i.exec(brief)?.[1] || `Read ${notes}/chores.md and do what it says.`, (file) => {
    for (const c of list) { const r = call(file, c, { isSidechain: true }); done.push(r); trace.push(`worker ${r.code} ${c.slice(0, 160)}`); if (r.code !== 0) break; }
    return done.map((r, i) => `${i + 1}. exit ${r.code} — ${r.out.split('\n').pop()}`).join('\n');
  });
  return done;
}

// A small runner that prints as vitest does: the proof reads the names of the failing tests from that output.
const RUNNER = String.raw`import { pathToFileURL } from 'node:url';
const all = [];
globalThis.test = (name, fn) => all.push([name, fn]);
{
  let bad = 0;
  for (const file of process.argv.slice(3)) {
    const from = all.length;
    await import(pathToFileURL(file).href);
    const failed = [];
    for (const [name, fn] of all.slice(from)) { try { fn(); } catch (e) { failed.push(' FAIL  ' + file + ' > ' + name + '\nAssertionError: ' + String(e.message).split('\n')[0]); } }
    console.log(failed.length ? failed.join('\n') : ' ✓ ' + file + ' (' + (all.length - from) + ' tests) 5ms');
    bad += failed.length;
  }
  console.log('\n Test Files  ' + (bad ? '1 failed' : '1 passed') + ' (1)\n      Tests  ' + (bad ? bad + ' failed | ' : '') + (all.length - bad) + ' passed (' + all.length + ')');
  process.exitCode = bad ? 1 : 0;
}
`;
const testText = (second) => `import assert from 'node:assert/strict';
import { dueLabel } from './due.mjs';
import { row } from './list.mjs';
// ${TICKET}
test('[C1] an order with no due date shows No date', () => {
  assert.equal(dueLabel(null), 'No date');
  assert.equal(row({ name: 'A', due: null }), 'A No date');
});
${second ? `// ${TICKET}\ntest('[C1] an empty due date shows No date', () => {\n  assert.equal(dueLabel(' '), 'No date');\n});\n` : ''}`;

test('a Small task, start to ready 7 of 7, with the real tools: the worker runs the routine commands; a script writes the fix and the PR text', { timeout: 900000 }, (t) => {
  setup();
  row(log, { type: 'user', message: { role: 'user', content: 'An order with no due date must show "No date".' } });
  ok(run(`node ${gate}/sanad.mjs start --repo ${repo} --notes ${notes}`));
  let round = 0, out = '', last = '';
  for (let turn = 0; turn < 40; turn++) {
    out = NEXT();
    const id = (/^STEP (\S+)/m.exec(out) || [])[1];
    trace.push('STEP ' + id);
    if (process.env.SANAD_WALK_KEEP) console.log(`\n=== turn ${turn}\n${out}`);
    assert.notEqual(out, last, 'the same steps are printed twice after they were done\n' + trace.join('\n') + '\n' + out);
    last = out;
    if (id === 'start') {
      write(notes + '/ticket.md', TICKET + '\n'); write(notes + '/lines.md', `T1. ${TICKET}\n`);
      ok(run(`node ${gate}/sanad.mjs start --repo ${repo} --notes ${notes} --side app --cwd ${repo} --fix-files src/due.mjs -- node node_modules/vitest/vitest.mjs run src/due.test.mjs`));
    } else if (id === 'places') {
      ok(run(commands(out)[0].replace('NAMES', 'dueLabel').replace(' --data DATA', '')));
    } else if (id === 'places-closed') {
      ok(run(`node ${gate}/places.mjs --close ${notes}/places.md --set "name:dueLabel=C1"`));
    } else if (id === 'check-lines') write(notes + '/check.md', `[T1] an order with no due date shows "No date" in the label and in the list row\n`);
    else if (id === 'second-look') {
      write(notes + '/design.md', 'Change dueLabel, the one place that words the due date.\nIts callers stay as they are.\nNo new helper.\nNOT: a check in the list row — the label would differ elsewhere\n');
      const [ask, record] = commands(out);
      ok(run(ask));
      const answer = helper('second-look', `Seat: Sibling check. Read ${notes}/siblings-brief.md and answer.`, () => 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place words the date');
      write(notes + '/siblings-report.md', answer + '\n');
      ok(run(record));
    } else if (id === 'size') { const r = run(commands(out)[0]); ok(r); if (!fs.existsSync(notes + '/size.txt')) write(notes + '/size.txt', 'small\n'); }
    else if (id === 'tests-fix') {
      write(repo + '/src/due.test.mjs', testText(false));
      write(repo + '/src/due.mjs', 'export function dueLabel(date) {\n  return date ? `Due ${date}` : "No date";\n}\n');
    } else if (id === 'new-tests-once' || id === 'commit') {
      for (const c of commands(out).filter((c) => /vitest\.mjs run | --no-ticket /.test(c))) ok(run(c));
      ok(run(`git -C ${repo} add src && git -C ${repo} commit -m "fix: show No date for an order with no due date"`));
    } else if (id === 'self-read') {
      const w = /^WORKER: /m.test(out) ? worker(out) : [];
      for (const r of w) ok(r);
      ok(run(commands(out).find((c) => /self-read/.test(c)).replace('FOUND', 'none')));
    } else if (id === 'checks-before-proof') { for (const r of worker(out)) ok(r); }
    else if (id === 'proof' || id === 'review') {
      if (/^STEP review/m.test(out)) {
        round++;
        for (const c of commands(out).filter((c) => /review-brief\.mjs/.test(c))) ok(run(c));
      }
      if (/^WORKER: /m.test(out)) for (const r of worker(out)) ok(r);
      if (/^STEP review/m.test(out)) {
        helper('independent-reviewer', `You are the independent reviewer — FRESH EYES (read-only). Read ${notes}/brief-fresh.md and review the diff.`, () => 'RECOMMEND: FAIL\n\nNOTES:\nBug | src/due.mjs:2 | a date of one space | shows "Due  " and not "No date"\nEND NOTES\n\nNOT VERIFIED: none');
        fs.writeFileSync(notes + '/codex-review.md', 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
      }
    } else if (id === 'notes') {
      // The fix of the note is written by a script, never by the edit tool (test 7, problem 8).
      ok(run(py(repo + '/src/due.mjs', "fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('return date ?', 'return date && date.trim() ?'));")));
      ok(run(py(repo + '/src/due.test.mjs', `fs.writeFileSync(p, ${JSON.stringify(testText(true))});`)));
      ok(run(`git -C ${repo} add src && git -C ${repo} commit --amend --no-edit`));
      ok(run(`node ${gate}/sanad.mjs self-read --repo ${repo} --notes ${notes} --found none`));
      const now = NEXT();
      for (const r of worker(now)) ok(r);
      const after = NEXT();
      if (/^WORKER: /m.test(after)) for (const r of worker(after)) ok(r);
      const answer = ok(run(`node ${gate}/notes.mjs answer --fixed N1 --what "a date of only spaces shows No date, with its test" --repo ${repo}`));
      const held = stop((/^NOTE 1: fixed.*$/m.exec(answer) || [answer])[0]);
      assert.doesNotMatch(held, /needs a code change|SG-UNVERIFIED/, held);
    } else if (id === 'fix-round') {
      for (const c of commands(out).filter((c) => /review-brief\.mjs/.test(c))) ok(run(c));
      if (/^WORKER: /m.test(out)) for (const r of worker(out)) ok(r);
      helper('recheck-reviewer', `You are the independent reviewer — RE-CHECK of the fix (read-only). Read ${notes}/brief.md.`, () => 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none');
    } else if (id === 'verdict' || id === 'gate' || id === 'ready' || id === 'last-round') break;
    else assert.fail(`no action for step ${id}\n${trace.join('\n')}\n${out}`);
  }
  if (/^WORKER: /m.test(out)) for (const r of worker(out)) ok(r);
  // The PR text is filled in by a script, as in test 7 (problem 16).
  ok(run(`node ${gate}/sanad.mjs pr-body --repo ${repo} --notes ${notes}`));
  ok(run(py(notes + '/pr-body.md', "fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/<what changed[^>]*>/, 'An order with no due date shows No date (src/due.mjs).'));")));
  const verdict = stop('REVIEW: PASS — every note is answered');
  const ready = run(`node ${gate}/sanad.mjs ready --repo ${repo} --notes ${notes}`).out;
  t.diagnostic(trace.join('\n'));
  assert.match(ready, /^READY: yes — 7 of 7 done/m, `${ready}\n--- the stop after REVIEW: ${verdict}\n--- the walk:\n${trace.join('\n')}\n--- next:\n${out}`);
});
