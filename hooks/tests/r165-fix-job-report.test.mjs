import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-22 (owner, 1.6.5): "False stop. The stop gate says 'a background job ended and its result is unread' when the
// result was read from the file the tool itself writes." `promises.mjs run` writes <notes>/promise-breaker.md, and the
// scanner knew only the files a command names with a redirect, tee or -o. Reading the report file of a known Sanad tool now
// counts as reading its job; a job whose output is really unread still holds the stop. The session logs, the reports and
// the state folder here are this test's own; no Sanad tool runs.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), 'sanad-jobreport-'))));
const logs = root + '/.claude/projects/C--work', tasks = root + '/tasks', state = root + '/state';
const notes = root + '/notes/shop-1', otherNotes = root + '/notes/shop-2';
for (const d of [logs, tasks, state, notes, otherNotes]) fs.mkdirSync(d, { recursive: true });
process.env.SANAD_STATE_DIR = state;
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const gate = slash(path.resolve(hooks, '..', 'skills', 'gate', 'scripts'));
const REPORT = 'promise-breaker.md', RECEIPT = 'promise-breaker-receipt.json';
const T0 = Date.now() - 3600 * 1000;   // the jobs start an hour ago
const at = (n) => new Date(T0 + n * 1000).toISOString();
let n = 0;
const call = (name, input, text, when, extra = {}) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: root, timestamp: at(when), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: root, timestamp: at(when), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
const launch = (task, command, tool = 'Bash') => call(tool, { command, description: 'The job', run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes.`, 10, { backgroundTaskId: task });
const notice = (task) => [{ type: 'user', cwd: root, timestamp: at(100), message: { role: 'user', content:
  `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>t</tool-use-id>\n<output-file>${tasks}/${task}.output</output-file>\n<status>completed</status>\n<summary>Background command "The job" completed (exit code 0)</summary>\n</task-notification>` }}];
const read = (file) => call('Read', { file_path: file }, '1\tPROMISES: none broken', 120, { type: 'text' });
const bash = (command) => call('Bash', { command }, 'PROMISES: none broken', 120, { stdout: 'PROMISES: none broken' });
// A file written `when` seconds after T0 (the job runs from 10 to 100).
function put(file, when = 90) {
  fs.writeFileSync(file, 'PROMISES: none broken\n');
  fs.utimesSync(file, (T0 + when * 1000) / 1000, (T0 + when * 1000) / 1000);
  return file;
}
function openJobs(entries) {
  const f = logs + '/t' + ++n + '.jsonl';
  fs.writeFileSync(f, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f).openJobs.map((j) => j.id);
}
// The job ran and ended; then `after`. The ids of the jobs still unread.
const unread = (command, after, tool) => openJobs([launch('job1', command, tool), notice('job1'), ...after]);

// The exact line promises.mjs prints for the launch file.
const breaker = (dir = notes, tool = gate + '/promises.mjs') => `node "${tool}" run --notes "${dir}" --repo "${root}/shop" --base "origin/main" --engine claude`;

test('[report] reading the report promises.mjs run wrote reads its job', () => {
  put(`${notes}/${REPORT}`); put(`${notes}/${RECEIPT}`);
  assert.deepEqual(unread(breaker(), [read(`${notes}/${REPORT}`)]), [], 'the Read tool');
  assert.deepEqual(unread(breaker(), [bash(`cat "${notes}/${REPORT}"`)]), [], 'cat');
  assert.deepEqual(unread(breaker(), [bash(`N=${notes}; cat $N/${REPORT}`)]), [], 'a variable of the reading command');
  assert.deepEqual(unread(breaker(), [bash(`cd ${notes} && cat ${REPORT}`)]), [], 'a name in the folder it moved to');
  assert.deepEqual(unread(breaker(), [read(`${notes}/${RECEIPT}`)]), [], 'its receipt');
  assert.deepEqual(unread(`cd ${root} && ${breaker()}`, [read(`${notes}/${REPORT}`)]), [], 'a cd before the tool');
});

test('[report] the stop gate lets the stop through after the report was read, and still holds it before', () => {
  put(`${notes}/${REPORT}`);
  const stop = (entries) => {
    const sid = 's' + ++n, dir = state + '/timers/' + sid, file = logs + '/' + sid + '.jsonl';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + '/timer.tsv', `${new Date().toISOString()}\tstep\tstart: the user's request — sanad\n`);
    fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
    fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
    const env = { ...process.env, SANAD_STATE_DIR: state };
    delete env.SANAD_STOP_NOTES;
    const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: root, input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: root, stop_hook_active: false, last_assistant_message: 'The promise check ended: no promise is broken.' }) });
    return JSON.parse(out.stdout || '{}');
  };
  const ran = [launch('job1', breaker()), notice('job1')];
  const held = stop(ran);
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.match(held.reason, /\(SG-WAIT\)/);
  assert.deepEqual(stop([...ran, read(`${notes}/${REPORT}`)]), {});
});

test('[report] reading the log of a red-proof run reads its job', () => {
  const log = put(notes + '/proof-page.log');
  const proof = (opts) => `node "${gate}/red-proof.mjs" --repo "${root}/shop" --old origin/main --files src/a.js --then-green ${opts} -- node --test a.test.js`;
  assert.deepEqual(unread(proof(`--log "${log}"`), [read(log)]), []);
  // No certain report: the round's own verdict is in no proof's log; two logs; a log of the tested command, not of the proof.
  assert.deepEqual(unread(proof(`--round "${notes}/round.json" --log "${log}"`), [read(log)]), ['job1'], '--round');
  assert.deepEqual(unread(proof(`--log "${notes}/x.log" --log "${log}"`), [read(log)]), ['job1'], 'two --log');
  assert.deepEqual(unread(proof('') + ` --log "${log}"`, [read(log)]), ['job1'], 'a --log after the --');
});

test('[report] an ended job whose report was not read still holds the stop', () => {
  put(`${notes}/${REPORT}`); put(`${otherNotes}/${REPORT}`); put(notes + '/promises.md');
  assert.deepEqual(unread(breaker(), []), ['job1'], 'nothing read');
  assert.deepEqual(unread(breaker(), [read(notes + '/promises.md')]), ['job1'], 'another file');
  assert.deepEqual(unread(breaker(), [read(`${otherNotes}/${REPORT}`)]), ['job1'], 'the same name in another folder');
  assert.deepEqual(unread(breaker(), [bash(`cd ${otherNotes} && cat ${REPORT}`)]), ['job1'], 'the same name in the folder it moved to');
  assert.deepEqual(unread(breaker(), [bash(`ls -l "${notes}/${REPORT}"`)]), ['job1'], 'its name only');
  assert.deepEqual(unread(breaker(), [bash(`cat "${notes}/${REPORT}" > ${root}/copy.md`)]), ['job1'], 'sent to a file, never shown');
});

test('[report] a report an earlier run left, or a read before the job ended, reads nothing of this job', () => {
  put(`${notes}/${REPORT}`, 5);   // written before the launch: this run was refused, and its reason is only in its output
  assert.deepEqual(unread(breaker(), [read(`${notes}/${REPORT}`)]), ['job1'], 'an older report');
  put(`${notes}/${REPORT}`);
  assert.deepEqual(openJobs([launch('job1', breaker()), read(`${notes}/${REPORT}`), notice('job1')]), ['job1'], 'read while it ran');
});

test('[report] a command that is not plainly the tool\'s own run gets no report', () => {
  put(`${notes}/${REPORT}`);
  const seen = [read(`${notes}/${REPORT}`)];
  const stray = root + '/tools/skills/gate/scripts';
  assert.deepEqual(unread(breaker(notes, stray + '/promises.mjs'), seen), ['job1'], 'a script that only has the same name');
  assert.deepEqual(unread(breaker().replace(' run ', ' brief '), seen), ['job1'], 'another step of the tool');
  assert.deepEqual(unread(`N=${notes}; ` + breaker('$N'), seen), ['job1'], 'a folder from a variable');
  assert.deepEqual(unread(breaker('notes/shop-1'), seen), ['job1'], 'a relative folder');
  assert.deepEqual(unread(`${breaker()}; npm test`, seen), ['job1'], 'another command after it');
  assert.deepEqual(unread(`npm test; ${breaker()}`, seen), ['job1'], 'another command before it');
  assert.deepEqual(unread(`${breaker()} --notes "${otherNotes}"`, seen), ['job1'], 'two folders');
});
