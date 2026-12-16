import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-11 (owner, PR 1 item 1): "In a session that changes no code (a question, reading, writing a text) the guards and
// gates say nothing and block nothing." The stop gate ends such a session with no output, no timer mark and no record.
// A session with a code edit, a check run, a workflow line or an open Sanad task keeps the whole gate.
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr1-quiet-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';   // a real session's log folder (the timer only marks real sessions)
const work = root + '/work', state = root + '/state';
for (const d of [logs, work + '/src', state]) fs.mkdirSync(d, { recursive: true });
execFileSync('git', ['init', '-q', work], { windowsHide: true });
fs.writeFileSync(work + '/src/App.ts', 'export const a = 1;\n');
fs.writeFileSync(work + '/README.md', '# Work\n');
execFileSync('git', ['-C', work, 'add', '-A'], { windowsHide: true });
execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '-m', 'x'], { windowsHide: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const env = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: root + '/.claude' };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];

let n = 0;
const at = () => new Date().toISOString();
const typed = (text) => [{ type: 'user', cwd: work, timestamp: at(), message: { role: 'user', content: text } }];
const said = (text) => [{ type: 'assistant', cwd: work, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }];
const call = (name, input, text, is_error = false) => {
  const id = 'c' + ++n, when = at();
  return [{ type: 'assistant', cwd: work, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: work, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } }];
};
const read = () => call('Read', { file_path: work + '/src/App.ts' }, 'export const a = 1;');
const editFile = (rel) => { fs.writeFileSync(work + '/' + rel, 'changed ' + ++n + '\n'); return call('Edit', { file_path: work + '/' + rel }, 'updated'); };
const check = () => call('Bash', { command: `cd ${work} && npm test` }, '# tests 4\n# pass 4\n# fail 0');

// A task timer for the session. `sanad`: the timer Sanad's Step 0 starts (an open Sanad task); otherwise the one the
// hooks start by themselves at a code edit (no Sanad task).
function timer(sid, sanad) {
  const dir = path.join(state, 'timers', sid);
  fs.mkdirSync(dir, { recursive: true });
  const first = sanad ? "start: the user's request" : 'start (auto): first code edit — work';
  fs.writeFileSync(path.join(dir, 'timer.tsv'), `${new Date(Date.now() - 60000).toISOString()}\tstep\t${first}\n`);
  fs.writeFileSync(path.join(state, 'sanad-timer-active-' + sid), dir);
  return path.join(dir, 'timer.tsv');
}
const waits = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.split('\t')[1] === 'wait').length;
// The scanner's own files (scan-cache/, review-notes-since) are written before any rule runs, so they are left out.
function files(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'scan-cache' || e.name === 'review-notes-since') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p).map((f) => e.name + '/' + f)); else out.push(e.name + ':' + fs.statSync(p).size);
  }
  return out.sort();
}

function stop(entries, last, { sanad = false } = {}) {
  const sid = 'q' + ++n;
  const tsv = timer(sid, sanad);
  const file = path.join(logs, sid + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const before = files(state);
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: work,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: work, stop_hook_active: false, last_assistant_message: last }) });
  assert.equal(r.status, 0, r.stderr);
  const after = files(state);
  const changed = [...after.filter((f) => !before.includes(f)), ...before.filter((f) => !after.includes(f))];
  return { stdout: r.stdout, out: JSON.parse(r.stdout || '{}'), waits: waits(tsv), changed };
}

test('a question session ends with no output, no timer mark and no record; an open Sanad task keeps the gate', () => {
  const question = [typed('What does App.ts export?'), read(), said('It exports one constant, a.')];
  const quiet = stop(question, 'It exports one constant, a.');
  assert.equal(quiet.stdout, '');
  assert.equal(quiet.waits, 0, 'no wait mark: the session is no code task');
  assert.deepEqual(quiet.changed, [], 'nothing written in the state folder');
  // Control: the same session inside a task Sanad routed runs the gate, which marks the wait at the allowed stop.
  const task = stop(question, 'It exports one constant, a.', { sanad: true });
  assert.notEqual(task.out.decision, 'block');
  assert.equal(task.waits, 1, 'an open Sanad task keeps the gate (and its wait mark)');
});

test('editing a prose file is no code task; a code edit still blocks unverified', () => {
  const prose = stop([typed('Fix the typo in the README.'), editFile('README.md'), said('Fixed the typo.')], 'Fixed the typo.');
  assert.equal(prose.stdout, '');
  assert.equal(prose.waits, 0);
  // Control: a code edit with no check is held (SG-UNVERIFIED), as before.
  const code = stop([typed('Change App.ts.'), editFile('src/App.ts'), said('Changed it.')], 'Changed it.');
  assert.equal(code.out.decision, 'block', code.stdout);
  assert.match(code.out.reason, /\(SG-UNVERIFIED\)$/);
});

test('a check run or a workflow line keeps the gate; a workflow line inside a code block does not', () => {
  const fenced = stop([typed('How do I write the gate line?'), said('Like this:\n```\nGATE: PASS — all checks green\n```')],
    'Like this:\n```\nGATE: PASS — all checks green\n```');
  assert.equal(fenced.stdout, '');
  assert.equal(fenced.waits, 0, 'a line inside a code block is no workflow line');
  // Controls: a check run, and a workflow line in the final text, bring the gate back (its wait mark, or a block).
  const ran = stop([typed('Do the tests pass?'), check(), said('Yes, 4 of 4 pass.')], 'Yes, 4 of 4 pass.');
  assert.equal(ran.waits, 1, ran.stdout);
  const line = stop([typed('Is it done?'), said('GATE: PASS — all checks green')], 'GATE: PASS — all checks green');
  assert.equal(line.out.decision, 'block', 'a workflow line runs the gate');
  assert.match(line.out.reason, /\(SG-GO-ON\)$/);
  const earlier = stop([typed('Is it done?'), said('NOTE 1: fixed — the null check is in'), said('Yes.')], 'Yes.');
  assert.equal(earlier.waits, 1, 'a workflow line earlier in the transcript runs the gate');
});
