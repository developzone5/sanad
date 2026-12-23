import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-22 (Codex third read of 1.6.5): a job's report counts as read only when the call certainly showed it. A `cat` after
// a print that failed and a PowerShell name set again in other letters each cleared a job nobody read; two reports shown by
// `cat a && cat b`, and a report read before the next run wrote over it, each left a job unread that was read. The session
// logs and reports here are this test's own; no Sanad tool runs.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-jobreport-'))));
const tasks = root + '/tasks', notes = root + '/notes/shop-1', oldNotes = root + '/notes/shop-0';
for (const d of [tasks, notes, oldNotes, root + '/state']) fs.mkdirSync(d, { recursive: true });
process.env.SANAD_STATE_DIR = root + '/state';
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const gate = slash(path.resolve(hooks, '..', 'skills', 'gate', 'scripts'));
const T0 = Date.now() - 3600 * 1000;   // the jobs start an hour ago
const at = (n) => new Date(T0 + n * 1000).toISOString();
let n = 0;
const call = (name, input, text, when, extra = {}, isError = false) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: root, timestamp: at(when), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: root, timestamp: at(when), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] } }];
};
const breaker = (folder) => `node "${gate}/promises.mjs" run --notes "${folder}" --repo "${root}/shop" --base "origin/main" --engine claude`;
const launch = (task, when, folder = notes) => call('Bash', { command: breaker(folder), description: 'The job', run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes.`, when, { backgroundTaskId: task });
const notice = (task, when) => [{ type: 'user', cwd: root, timestamp: at(when), message: { role: 'user', content:
  `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>t</tool-use-id>\n<output-file>${tasks}/${task}.output</output-file>\n<status>completed</status>\n<summary>Background command "The job" completed</summary>\n</task-notification>` } }];
const reportOf = (folder) => `${folder}/promise-breaker.md`;
const REPORT = reportOf(notes);
// A report as a job left it, `when` seconds after T0.
function put(when, folder = notes, text = 'PROMISES: none broken\n') {
  fs.writeFileSync(reportOf(folder), text);
  fs.utimesSync(reportOf(folder), (T0 + when * 1000) / 1000, (T0 + when * 1000) / 1000);
}
function unread(...entries) {
  const f = root + '/t' + ++n + '.jsonl';
  fs.writeFileSync(f, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f).openJobs.map((j) => j.id);
}
// 2026-12-23: a report counts as read only when the result holds a line of it, so the result shows one, as a real `cat` does.
const SHOWN = 'PROMISES: none broken\ndone';
const shell = (command, tool = 'Bash', extra = {}, isError = false) => call(tool, { command }, SHOWN, 220, { stdout: SHOWN, ...extra }, isError);
const after = (command, tool) => unread(launch('job1', 10), notice('job1', 100), shell(command, tool));

test('[read3] a report after a print that may fail was not certainly shown', () => {
  put(90);
  assert.deepEqual(after(`printf x > ${root}/gone/f && cat ${REPORT}; echo done`), ['job1'], 'printf into a folder that is gone');
  assert.deepEqual(after(`echo x > ${root}/gone/f && cat ${REPORT}; echo done`), ['job1'], 'echo into a folder that is gone');
  assert.deepEqual(after(`echo "the report:" && cat ${REPORT}; echo done`), [], 'a plain print');
});

test('[read3] PowerShell names are the same name in any letters', () => {
  put(90);
  assert.deepEqual(after(`$N = "${notes}"; $n = "${oldNotes}"; Get-Content "$N/promise-breaker.md"`, 'PowerShell'), ['job1'], 'set again');
  assert.deepEqual(after(`$Notes = "${notes}"; Get-Content "$notes/promise-breaker.md"`, 'PowerShell'), [], 'read by other letters');
  assert.deepEqual(after(`N=${notes}; n=${oldNotes}; cat "$N/promise-breaker.md"`), [], 'two names in Bash');
});

test('[read3] two reports shown by `cat a && cat b` are both read when the command ended with exit code 0', () => {
  put(90); put(90, oldNotes);
  const two = (command, extra, isError) => unread(launch('job1', 10), launch('job2', 11, oldNotes), notice('job1', 100), notice('job2', 101), shell(command, 'Bash', extra, isError));
  const cats = `cat ${REPORT} && cat ${reportOf(oldNotes)}`;
  assert.deepEqual(two(cats), [], 'both');
  assert.deepEqual(two(`${cats}; echo done`), ['job2'], 'the exit code of a later step says nothing');
  assert.deepEqual(two(cats, { returnCodeInterpretation: 'No matches found' }), ['job2'], 'another exit code that is no error');
  assert.deepEqual(two(cats, {}, true), ['job1', 'job2'], 'an error');
});

const T1 = '1'.repeat(40), T2 = '2'.repeat(40);
const words = (tree) => `PROMISES TREE: ${tree} ${'e'.repeat(64)}\nPROMISES: none broken\n`;

test('[read3] a report that was read stays read when a later run writes over it', () => {
  for (const [task, tree] of [['job1', T1], ['job2', T2]]) fs.writeFileSync(`${tasks}/${task}.output`, `PROMISE BREAKER: held on tree ${tree} (exit 0) · receipt ${notes}/promise-breaker.json\n`);
  put(190, notes, words(T2));
  const read = (tree, when) => call('Read', { file_path: REPORT }, words(tree), when, { type: 'text' });
  const first = [launch('job1', 10), notice('job1', 100)], second = [launch('job2', 110), notice('job2', 200)];
  assert.deepEqual(unread(...first, read(T1, 105), ...second), ['job2'], 'read before the second run');
  assert.deepEqual(unread(...first, read(T1, 105), ...second, read(T2, 210)), [], 'each read in its turn');
  assert.deepEqual(unread(...first, read(T2, 105), ...second), ['job1', 'job2'], 'the words of another run');
  assert.deepEqual(unread(...first, launch('job2', 110), read(T1, 120), notice('job2', 200)), ['job1', 'job2'], 'read while the second run may be writing');
  assert.deepEqual(unread(...first, ...second, read(T2, 210)), ['job1'], 'only the second one read');
});
