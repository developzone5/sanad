import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 2026-12-16 (Codex review PR 113, family 16, round 2). Only second-pc.mjs binds a run to the second PC, so a
// remote-services.mjs missing beside it is no answer about the task's services: the run is refused with the one
// `REMOTE SERVICES: … could not be checked …; the run was not started` line, never read as "no services".
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-services-missing-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const { remoteServicesStop } = await import('../scripts/evidence.mjs');

test('round 2: no remote-services.mjs beside second-pc.mjs refuses the remote run', async () => {
  const stop = await remoteServicesStop(root, { list: path.join(root, 'no-such', 'remote-services.mjs'), script: path.join(root, 'no-such', 'remote-services.sh') });
  assert.match(stop, /^REMOTE SERVICES: .* could not be checked — remote-services\.mjs is not beside second-pc\.mjs; the run was not started$/);
});

// 2026-12-16 (family 16, round 3). The services are read only for the task the run was bound to (`want`: its notes
// folder, start time and the second PC's name, read before the wait): the list is asked with `names` and that task, and a
// task pointer that names another task by then is "not sure", so the run is refused.
test('round 3: the services list is asked for the bound task only, and another task by then refuses the run', async () => {
  const fake = path.join(root, 'fake-services.mjs'), said = path.join(root, 'fake-said.json');
  fs.writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(said)}, JSON.stringify(process.argv.slice(2)));\n`.replace("require('fs')", "(await import('node:fs')).default"));
  const want = { notes: path.join(root, 'notes-a'), startedAt: '2026-12-16T10:00:00.000Z', host: 'pc2' };
  assert.equal(await remoteServicesStop(root, { list: fake, script: path.join(root, 'no-such.sh'), want }), '');
  assert.deepEqual(JSON.parse(fs.readFileSync(said, 'utf8')), ['names', root, want.notes, want.startedAt, 'pc2']);
  // The real list: this work folder's task pointer now names another task than the one bound at the start.
  const { execFileSync } = await import('node:child_process');
  const notesDir = await import('../scripts/notes-dir.mjs');
  const repo = path.join(root, 'repo'), other = path.join(root, 'notes-b');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(other, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true, stdio: 'ignore' });
  notesDir.writeTask(other, { repo, sides: [], startedAt: '2026-12-16T11:00:00.000Z' });
  notesDir.setTaskDir(repo, other);
  const stop = await remoteServicesStop(repo, { script: path.join(root, 'no-such.sh'), want });
  assert.match(stop, /^REMOTE SERVICES: the services this task started on the second PC could not be checked — remote-services\.mjs list ended with exit 3; the run was not started$/);
});

// 2026-12-16 (family 16, round 4): the check script gets the bound task too (--task <notes> <startedAt>), so the services
// it starts and holds are that task's, never those of a task that took the folder's pointer after the list was read.
test('round 4: the check script is handed the bound task', async () => {
  const list = path.join(root, 'list-db.mjs'), args = path.join(root, 'script-args.txt');
  fs.writeFileSync(list, "console.log('db');\n");
  const script = path.join(root, 'args.sh');
  fs.writeFileSync(script, `printf '%s\\n' "$@" > '${args.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'\nexit 0\n`);
  const want = { notes: path.join(root, 'notes-a'), startedAt: '2026-12-16T10:00:00.000Z', host: 'pc2' };
  assert.equal(await remoteServicesStop(root, { timeoutMs: 60000, list, script, want }), '');
  assert.deepEqual(fs.readFileSync(args, 'utf8').trim().split(/\r?\n/), ['--hold', '11', '--task', want.notes, want.startedAt]);
});
