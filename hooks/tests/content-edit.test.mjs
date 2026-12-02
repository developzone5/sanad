import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-02, test 7 problems 8, 15 and 16. A fix written by a script was not seen as an edit, so its note answers were
// refused; a script that wrote only the PR text made the review stale, so its result could not be saved.
// THE PROMISE: a change to a code file of the task's repository is an edit, whatever made it, told by the file's
// content; a file of the notes folder, the PR text or a scratch file never is.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Not in the temp folder: the temp folder is never the project, so there the old rule was right by luck.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), 'sanad-content-edit-'))).replace(/\\/g, '/');
const stateDir = root + '/state';
fs.mkdirSync(stateDir, { recursive: true });
process.env.SANAD_STATE_DIR = stateDir;
fs.writeFileSync(stateDir + '/review-notes-since', '2026-01-01T00:00:00.000Z\n');
const require = createRequire(import.meta.url);
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const store = require(path.join(hooks, 'lib', 'review-store.cjs'));
test.after(() => { delete process.env.SANAD_STATE_DIR; fs.rmSync(root, { recursive: true, force: true }); });

let count = 0;
function bench() {
  const dir = root + '/b' + ++count, repo = dir + '/repo', notes = dir + '/notes', other = dir + '/session';
  for (const d of [repo + '/src', notes, other]) fs.mkdirSync(d, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@e.x', '-c', 'core.autocrlf=false', ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  execFileSync('git', ['init', '-q', '-b', 'staging', repo], { windowsHide: true });
  execFileSync('git', ['init', '-q', '-b', 'main', other], { windowsHide: true });
  execFileSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '--allow-empty', '-m', 'x'], { windowsHide: true });
  git('config', 'core.autocrlf', 'false');
  const write = (f, t) => fs.writeFileSync(repo + '/' + f, t);
  write('src/App.ts', 'export const a = 1;\n'); write('README.md', 'x\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('switch', '-qc', 'feat/x');
  const tree = () => { git('add', '-A'); return git('write-tree'); };
  // The log: each entry takes its real time, so file times and the reflog fit it.
  const log = []; let id = 0;
  const stamp = () => new Date().toISOString();
  const add = (e) => log.push({ timestamp: stamp(), cwd: other, ...e });
  const t = {
    dir, repo, notes, other, git, write, tree, log,
    call(name, input, text = '', run = () => {}, isError = false) {
      const k = 'c' + ++id;
      add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: k, name, input }] } });
      const out = run();
      add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: k, content: typeof out === 'string' ? out : text, is_error: isError }] } });
    },
    bash(command, run, text) { t.call('Bash', { command }, text, run); },
    say(text) { add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }); },
    commit(msg) { t.bash(`git -C "${repo}" add src && git -C "${repo}" commit -m "${msg}"`, () => { git('add', '-A'); return git('commit', '-m', msg); }); },
    check() {
      t.bash('node ~/.claude/skills/gate/scripts/evidence.mjs --spec ' + notes + '/spec.json', () => {
        const now = tree(); git('reset', '-q');
        return 'Tests  3 passed (3)\nCHECK_COMPLETED ' + JSON.stringify({ runId: '11111111-1111-4111-8111-111111111111', cwd: repo, executable: 'npx', args: ['vitest', 'run'], status: 'passed', nativeExitCode: 0, source: { toplevel: repo, treeBefore: now, treeAfter: now } });
      });
    },
    review(report) {
      const k = 'r' + ++id;
      add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: k, name: 'Agent', input: { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.' } }] } });
      add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: k, content: report }] }, toolUseResult: { status: 'completed', agentId: 'a' + k } });
    },
    file() { const f = dir + '/log' + ++id + '.jsonl'; fs.writeFileSync(f, log.map((e) => JSON.stringify(e) + '\n').join('')); return f; },
    scan() { return scan.scanTranscript(t.file()); },
  };
  return t;
}
const report = (recommend, ...rows) => ['RECOMMEND: ' + recommend, '', 'NOTES:', ...rows, 'END NOTES', '', 'NOT VERIFIED: none'].join('\n');
const BUG = 'Bug | src/App.ts:1 | a null id | throws when the row is gone';
const script = (file, text) => `python - <<'EOF'\nimport io\np = "${file}"\nio.open(p, "w").write("""${text}""")\nEOF`;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A task up to the first review report: an edit, a check, a commit, the review.
function reviewed(rows = [BUG], verdict = 'FAIL') {
  const t = bench();
  t.call('Edit', { file_path: t.repo + '/src/App.ts' }, 'updated', () => t.write('src/App.ts', 'export const a = 2;\n'));
  t.check(); t.commit('feat: two'); pause(1700);
  t.review(report(verdict, ...rows));
  return t;
}

test('a fix written by a script is an edit: its note answer is accepted, with no hand edit', () => {
  const t = reviewed();
  t.bash(script(t.repo + '/src/App.ts', 'fixed'), () => t.write('src/App.ts', 'export const a = 3;\n'));
  t.check(); t.say('NOTE 1: fixed — a missing row answers 404, with its test');
  const r = t.scan();
  assert.equal(r.reviewNotes[0].outcome, 'fixed', r.reviewNotes[0].problem);
  assert.equal(path.basename(r.lastEditPath), 'App.ts', 'the edit names the file that changed');
  assert.ok(r.lastVerify > r.lastEdit);
});

test('a fix made by a script file run by its name is an edit too, and makes an older check stale', () => {
  const t = reviewed();
  fs.writeFileSync(t.notes + '/fix.mjs', '// writes the product file\n');
  t.bash('node ' + t.notes + '/fix.mjs', () => t.write('src/App.ts', 'export const a = 4;\n'));
  let r = t.scan();
  assert.ok(r.lastEdit > r.lastVerify, 'the check before the script does not cover its change');
  t.check(); t.say('NOTE 1: fixed — a missing row answers 404, with its test');
  r = t.scan();
  assert.equal(r.reviewNotes[0].outcome, 'fixed', r.reviewNotes[0].problem);
});

test('a script that wrote only notes is no fix: the note answer is still refused', () => {
  const t = reviewed();
  t.bash(script(t.notes + '/decisions.json', '{}'), () => fs.writeFileSync(t.notes + '/decisions.json', '{}'));
  t.check(); t.say('NOTE 1: fixed — a missing row answers 404, with its test');
  assert.match(String(t.scan().reviewNotes[0].problem), /needs a code change/);
});

test('the PR text and the check spec written by a script after the review leave the review standing, and it is saved', () => {
  const t = reviewed([], 'PASS');
  // As in test 7 (14:37:58): the folder is a shell variable and the PR text is written back over itself.
  t.bash(`N=${t.notes}; node -e "const fs=require('fs');fs.writeFileSync('$N/focused.json','{}')"
python - <<'EOF'
p=r'${t.notes}/pr-body.md'
s=open(p,encoding='utf8').read()
open(p,'w',encoding='utf8').write(s.replace('a','src/App.ts'))
EOF`, () => { fs.writeFileSync(t.notes + '/pr-body.md', 'text'); fs.writeFileSync(t.notes + '/full.spec.json', '{}'); });
  t.call('Write', { file_path: t.notes + '/extra.json', content: '{}' }, 'ok', () => fs.writeFileSync(t.notes + '/extra.json', '{}'));
  t.say('REVIEW: PASS — no open note');
  const file = t.file(), r = scan.scanTranscript(file);
  assert.ok(r.lastEdit < r.lastReviewerRun, 'no edit after the review');
  assert.equal(store.accepted(r, 'REVIEW: PASS — no open note'), true);
  store.atStop(file, r, 'REVIEW: PASS — no open note', t.other, 's');
  assert.ok(store.load().some((x) => x.head === t.git('rev-parse', 'HEAD')), 'the review record is saved for the task\'s commit');
});

test('a script that changes a product file after the review makes the review stale', () => {
  const t = reviewed([], 'PASS');
  t.bash(script(t.repo + '/src/App.ts', 'late'), () => t.write('src/App.ts', 'export const a = 9;\n'));
  t.say('REVIEW: PASS — no open note');
  assert.equal(store.accepted(t.scan(), 'REVIEW: PASS — no open note'), false);
});

test('a new file and a deleted file made by a script are edits; a prose file is none', () => {
  for (const [act, edit] of [[(t) => t.write('src/New.ts', 'export {};\n'), true], [(t) => fs.rmSync(t.repo + '/src/App.ts'), true], [(t) => t.write('README.md', 'more\n'), false]]) {
    const t = reviewed([], 'PASS');
    t.bash('python ' + t.notes + '/gen.py', () => act(t));
    assert.equal(t.scan().lastEdit > t.scan().lastReviewerRun, edit, String(act));
  }
});

test('a script that changes code and commits it in the same call is an edit', () => {
  const t = reviewed([], 'PASS');
  t.bash(`python ${t.notes}/gen.py && git -C "${t.repo}" commit -qam late`, () => { t.write('src/App.ts', 'export const a = 7;\n'); t.git('commit', '-qam', 'late'); return ''; });
  const r = t.scan();
  assert.ok(r.lastEdit > r.lastReviewerRun);
});

test('a local change the commit left out is not blamed on a later script', () => {
  const t = bench();
  t.write('src/local.json', '{"port": 1}\n');   // a developer's own setting, never committed
  t.call('Edit', { file_path: t.repo + '/src/App.ts' }, 'updated', () => t.write('src/App.ts', 'export const a = 2;\n'));
  t.check();
  t.bash(`git -C "${t.repo}" commit -m two -- src/App.ts`, () => t.git('commit', '-m', 'two', '--', 'src/App.ts'));
  t.review(report('PASS'));
  t.bash(script(t.notes + '/pr-body.md', 'x'), () => fs.writeFileSync(t.notes + '/pr-body.md', 'x'));
  t.check();
  const r = t.scan();
  assert.ok(r.lastEdit < r.lastReviewerRun, 'last edit: ' + r.lastEditPath);
});

test('the stop gate asks for no build after a script that wrote only the notes folder, also in a session folder with its own commits', () => {
  const t = bench();
  t.write('src/App.ts', 'export const a = 5;\n'); t.git('commit', '-qam', 'own work'); pause(1700);
  for (const e of [t.other, t.repo]) {
    t.log.length = 0;
    t.bash(script(t.notes + '/plan.json', '{}'), () => fs.writeFileSync(t.notes + '/plan.json', '{}'));
    t.call('Write', { file_path: t.notes + '/timeline.mjs', content: 'x' }, 'ok', () => fs.writeFileSync(t.notes + '/timeline.mjs', 'x'));
    t.bash('node ' + t.notes + '/timeline.mjs', () => 'lines');
    for (const x of t.log) x.cwd = e;
    const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env: { ...process.env, SANAD_STATE_DIR: stateDir }, input: JSON.stringify({ session_id: 's' + t.dir, transcript_path: t.file(), cwd: e, last_assistant_message: 'The plan waits for your go.' }) });
    assert.doesNotMatch(out.stdout, /SG-UNVERIFIED/, e);
  }
});

test('the same log read in two steps gives the same answer as read once', () => {
  const t = reviewed();
  const part = t.file();
  scan.scanTranscript(part);
  t.bash(script(t.repo + '/src/App.ts', 'fixed'), () => t.write('src/App.ts', 'export const a = 3;\n'));
  t.check(); t.say('NOTE 1: fixed — a missing row answers 404, with its test');
  const whole = t.file();
  fs.copyFileSync(whole, part);
  const a = scan.scanTranscript(part), b = scan.scanTranscript(whole);
  assert.deepEqual([a.lastEdit, a.lastEditPath, a.reviewNotes], [b.lastEdit, b.lastEditPath, b.reviewNotes]);
});

// Review (2026-12-02).
test('a generator in the background that writes after a check makes that check stale', () => {
  const t = reviewed([], 'PASS');
  const at = () => new Date().toISOString();
  t.log.push({ type: 'assistant', cwd: t.other, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'bg', name: 'Bash', input: { command: `node ${t.repo}/gen.mjs`, run_in_background: true } }] } });
  t.log.push({ type: 'user', cwd: t.other, timestamp: at(), toolUseResult: { backgroundTaskId: 'b77' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'bg', content: 'Command running in background with ID: b77' }] } });
  t.check();
  t.write('src/App.ts', 'export const a = 77;\n');
  t.log.push({ type: 'user', cwd: t.other, timestamp: at(), message: { role: 'user', content: '<task-notification>\n<task-id>b77</task-id>\n<tool-use-id>bg</tool-use-id>\n<status>completed</status>\n<summary>Background command completed (exit code 0)</summary>\n</task-notification>' } });
  const r = t.scan();
  assert.ok(r.lastEdit > r.lastVerify, `edit ${r.lastEdit}, check ${r.lastVerify}`);
});

test('a script run as a program is an edit too', () => {
  const t = reviewed([], 'PASS');
  t.bash(`cd ${t.repo} && ./generate.sh`, () => t.write('src/App.ts', 'export const a = 8;\n'));
  assert.ok(t.scan().lastEdit > t.scan().lastReviewerRun);
});

test('any program that may write is judged by content, and one that only reads is not', () => {
  for (const cmd of ['python3.12 gen.py', 'bun gen.ts', 'gofmt -w src', 'ls src/*.ts | xargs sed -i s/2/7/']) {
    const t = reviewed([], 'PASS');
    t.bash(`cd ${t.repo} && ${cmd}`, () => t.write('src/App.ts', 'export const a = 7;\n'));
    assert.ok(t.scan().lastEdit > t.scan().lastReviewerRun, cmd);
  }
  const t = reviewed([], 'PASS');
  for (const cmd of ['ls src', `S="${t.repo}"`, 'for f in a b; do echo $f; done', 'bun gen.ts']) t.bash(`cd ${t.repo} && ${cmd}`, () => 'x');
  assert.ok(t.scan().lastEdit < t.scan().lastReviewerRun);
});

test('a command that wrote a code file and then failed is an edit; one that wrote nothing is none', () => {
  for (const [act, edit] of [[(t) => t.write('src/App.ts', 'export const a = 7;\n'), true], [() => {}, false]]) {
    const t = reviewed([], 'PASS');
    t.call('Bash', { command: `cd ${t.repo} && sed -i s/2/7/ src/App.ts && grep -q nothing src/App.ts` }, 'Exit code 1', () => { act(t); }, true);
    assert.equal(t.scan().lastEdit > t.scan().lastReviewerRun, edit);
  }
});

test('another session\'s edit in the folder this session only stands in is not blamed on it', () => {
  const t = reviewed([], 'PASS');
  t.bash('node -e "console.log(1)"', () => { fs.writeFileSync(t.other + '/Foreign.ts', 'x'); return '1'; });
  const r = t.scan();
  assert.ok(r.lastEdit < r.lastReviewerRun, r.lastEditPath);
});

test('a worker\'s script that changes code after the review is an edit', () => {
  const t = reviewed([], 'PASS');
  t.bash('ls ' + t.repo, () => 'x');
  const at = new Date().toISOString();
  t.write('src/App.ts', 'export const a = 70;\n');
  pause(20);
  t.say('done');
  const f = t.file(), sub = f.replace(/\.jsonl$/, '') + '/subagents';
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(sub + '/agent-w.meta.json', '{"agentType":"sonnet-worker"}');
  const e = (type, content) => JSON.stringify({ type, cwd: t.other, timestamp: at, message: { role: type, content: [content] } }) + '\n';
  fs.writeFileSync(sub + '/agent-w.jsonl', e('assistant', { type: 'tool_use', id: 'w1', name: 'Bash', input: { command: `cd ${t.repo} && node codemod.mjs` } }) + e('user', { type: 'tool_result', tool_use_id: 'w1', content: 'ok' }));
  const r = scan.scanTranscript(f);
  assert.ok(r.lastEdit > r.lastReviewerRun);
});
