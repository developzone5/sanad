import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 2026-12-16 (Codex review PR 113, family 16, item B8). Before a run on the second PC evidence.mjs asks
// `remote-services.mjs list <work folder>` which services this task started there. It reads three answers: none (exit 0,
// no label) goes on; labels (exit 0) run the check script and go on only on its exit 0; anything else (the list ends with
// another exit, for a record that exists but cannot be read, or the check script fails) refuses the run with one
// `REMOTE SERVICES: … could not be checked; the run was not started` line. Stand-ins for the list and the check script are
// this test's own files; nothing reaches ssh or docker.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-services-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const { remoteServicesStop } = await import('../scripts/evidence.mjs');

const file = (name, text) => { const f = path.join(root, name); fs.writeFileSync(f, text); return f; };
const ran = path.join(root, 'check-ran.txt');
// 2026-12-16 round 2 (Codex recheck, family 16): the path is one single-quoted shell word with each quote escaped, so a temp
// folder named like team'$(date)'files stays a name and never runs.
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const listNone = file('list-none.mjs', '');
const listDb = file('list-db.mjs', "console.log('db');\n");
const listBroken = file('list-broken.mjs', "console.error('remote-services: the record cannot be read'); process.exit(3);\n");
const checkOk = file('check-ok.sh', `echo ran > ${sq(ran.replace(/\\/g, '/'))}\necho "REMOTE SERVICES: db is up (held 15 min)"\nexit 0\n`);
const checkFails = file('check-fails.sh', `echo ran > ${sq(ran.replace(/\\/g, '/'))}\nexit 1\n`);
const refusal = /^REMOTE SERVICES: .* could not be checked.*; the run was not started$/;

test('B8: a record that cannot be read refuses the run, never reads as "no services"', async () => {
  fs.rmSync(ran, { force: true });
  const stop = await remoteServicesStop(root, { timeoutMs: 60000, list: listBroken, script: checkOk });
  assert.match(stop, refusal);
  assert.equal(fs.existsSync(ran), false, 'nothing is checked on an answer that is not sure');
});

test('B8: labels run the check script; the run goes on only on its exit 0', async () => {
  fs.rmSync(ran, { force: true });
  const notes = [];
  assert.equal(await remoteServicesStop(root, { timeoutMs: 60000, list: listDb, script: checkOk, note: (l) => notes.push(l) }), '');
  assert.ok(fs.existsSync(ran));
  assert.deepEqual(notes, ['REMOTE SERVICES: db is up (held 15 min)']);
  fs.rmSync(ran, { force: true });
  const stop = await remoteServicesStop(root, { timeoutMs: 60000, list: listDb, script: checkFails });
  assert.ok(fs.existsSync(ran));
  assert.match(stop, refusal);
  assert.match(stop, /\bdb\b/);
});

test('B8: no service recorded: the run goes on and no check script runs', async () => {
  fs.rmSync(ran, { force: true });
  assert.equal(await remoteServicesStop(root, { timeoutMs: 60000, list: listNone, script: checkFails }), '');
  assert.equal(fs.existsSync(ran), false);
});
