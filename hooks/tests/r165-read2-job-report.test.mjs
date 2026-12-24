import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-22 (Codex second read of 1.6.5): reading a tool's own report clears its background job only for a plain, certain
// read of that job's own report. A second job on the same notes folder, a `cat` the shell skipped, a pipe that dropped the
// report and a folder name set again later each cleared a job nobody read. In doubt the job stays unread, which costs one
// more read. The session logs and reports here are this test's own; no Sanad tool runs.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-jobreport-'))));
const tasks = root + '/tasks', notes = root + '/notes/shop-1', oldNotes = root + '/notes/shop-0';
for (const d of [tasks, notes, oldNotes, root + '/state']) fs.mkdirSync(d, { recursive: true });
process.env.SANAD_STATE_DIR = root + '/state';
const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const gate = slash(path.resolve(hooks, '..', 'skills', 'gate', 'scripts'));
const T0 = Date.now() - 3600 * 1000;   // the jobs start an hour ago
const at = (n) => new Date(T0 + n * 1000).toISOString();
let n = 0;
const call = (name, input, text, when, extra = {}) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: root, timestamp: at(when), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: root, timestamp: at(when), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
const breaker = `node "${gate}/promises.mjs" run --notes "${notes}" --repo "${root}/shop" --base "origin/main" --engine claude`;
const launch = (task, when) => call('Bash', { command: breaker, description: 'The job', run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes.`, when, { backgroundTaskId: task });
const notice = (task, when, status = 'completed') => [{ type: 'user', cwd: root, timestamp: at(when), message: { role: 'user', content:
  `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>t</tool-use-id>\n<output-file>${tasks}/${task}.output</output-file>\n<status>${status}</status>\n<summary>Background command "The job" ${status}</summary>\n</task-notification>` } }];
const REPORT = `${notes}/promise-breaker.md`;
const read = (when) => call('Read', { file_path: REPORT }, '1\tPROMISES: none broken', when, { type: 'text' });
// 2026-12-23: a report counts as read only when the result holds a line of it, so the result shows one, as a real `cat` does.
const SHOWN = 'PROMISES: none broken\ndone';
const shell = (command, tool = 'Bash') => call(tool, { command }, SHOWN, 220, { stdout: SHOWN });
// The report as the job left it, `when` seconds after T0.
function put(when) {
  fs.writeFileSync(REPORT, 'PROMISES: none broken\n');
  fs.utimesSync(REPORT, (T0 + when * 1000) / 1000, (T0 + when * 1000) / 1000);
}
function unread(...entries) {
  const f = root + '/t' + ++n + '.jsonl';
  fs.writeFileSync(f, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f).openJobs.map((j) => j.id);
}

test('[read2] one report never clears two jobs of the same notes folder', () => {
  put(190);
  assert.deepEqual(unread(launch('job1', 10), notice('job1', 100), launch('job2', 110), notice('job2', 200), read(210)), ['job1'], 'one after the other: the report is the second one\'s');
  assert.deepEqual(unread(launch('job1', 10), launch('job2', 20), notice('job1', 100), notice('job2', 200), read(210)), ['job1', 'job2'], 'side by side: it cannot say whose it is');
});

test('[read2] a report written after the job ended, or by a stopped job, is not its report', () => {
  put(150);
  assert.deepEqual(unread(launch('job1', 10), notice('job1', 100), read(210)), ['job1'], 'written later by another run');
  put(90);
  assert.deepEqual(unread(launch('job1', 10), notice('job1', 100, 'killed'), read(210)), ['job1'], 'stopped');
  assert.deepEqual(unread(launch('job1', 10), notice('job1', 100), read(210)), [], 'its own');
});

const after = (command, tool) => unread(launch('job1', 10), notice('job1', 100), shell(command, tool));

test('[read2] a report the shell never showed clears no job', () => {
  put(90);
  assert.deepEqual(after(`true || cat ${REPORT}`), ['job1'], 'skipped by ||');
  assert.deepEqual(after(`cat ${root}/gone.md && cat ${REPORT}; echo done`), ['job1'], 'skipped by &&');
  assert.deepEqual(after(`if false; then\ncat ${REPORT}\nfi`), ['job1'], 'inside an if');
  assert.deepEqual(after(`cat ${REPORT} | wc -c`), ['job1'], 'dropped by a pipe');
  assert.deepEqual(after(`echo "the report:"; cat ${REPORT}; git status`), [], 'a plain read');
});

test('[read2] a job\'s own output that a command names but does not read clears no job', () => {
  const out = `${tasks}/job1.output`;
  assert.deepEqual(after(`true || cat ${out}`), ['job1'], 'skipped by ||');
  assert.deepEqual(after(`O=${out}; true || cat $O`), ['job1'], 'skipped, by a name');
  assert.deepEqual(after(`echo "see ${out}"`), ['job1'], 'only printed');
  assert.deepEqual(after(`# ${out}\ngit status`), ['job1'], 'only a comment');
  assert.deepEqual(after(`echo "the output:"; tail -5 ${out} || cat ${out}`), [], 'a plain read');
  assert.deepEqual(after(`echo "$(cat ${out})"`), [], 'read inside the printed words');
  assert.deepEqual(after(`node - <<'EOF'\nconsole.log(require('fs').readFileSync('${out}', 'utf8'))\nEOF`), [], 'read by a script in the command');
});

test('[read2] a name set again later never says which report was read', () => {
  put(90);
  assert.deepEqual(after(`N=${oldNotes}; cat "$N/promise-breaker.md"; N=${notes}`), ['job1'], 'Bash');
  assert.deepEqual(after(`$N = "${oldNotes}"; Get-Content "$N/promise-breaker.md"; $N = "${notes}"`, 'PowerShell'), ['job1'], 'PowerShell');
  assert.deepEqual(after(`N=${notes}; cat '$N/promise-breaker.md'; echo done`), ['job1'], 'a name in single quotes');
  assert.deepEqual(after(`N=${notes}; cat "$N/promise-breaker.md"; N=${oldNotes}`), [], 'the value at the read');
});
