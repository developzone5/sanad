import './safe-env.mjs';
// 2026-12-22: an error inside the second PC's tools was read as "no remote tools here": a call of a function that does not
// exist kept a proof on this PC, and no line said why. Each test runs a copy of the scripts in the test's own temp folder whose
// second-pc.mjs is broken, or not there at all (a copy without the tools stays silent). No ssh is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REMOTE, SCRIPTS, newRoot, repository, write } from './read2-stand-in.mjs';

const top = path.resolve(SCRIPTS, '..', '..', '..'), root = newRoot('r165-read2-fault-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
let n = 0;
/** A copy of the scripts; `broken`: the text of its second-pc.mjs, '' for a copy without the folder scripts/remote. */
function copyOf(broken) {
  const dir = path.join(root, 'copy-' + (++n));
  for (const d of [path.join('hooks', 'lib'), path.join('skills', 'gate', 'scripts')]) fs.cpSync(path.join(top, d), path.join(dir, d), { recursive: true });
  if (broken) {
    fs.cpSync(REMOTE, path.join(dir, 'scripts', 'remote'), { recursive: true });
    write(dir, { 'scripts/remote/second-pc.mjs': broken });
  }
  return path.join(dir, 'skills', 'gate', 'scripts');
}
const CALL = 'export const secondPc = () => ({ on: true, host: "second-pc-test.invalid" });\nexport const taskThere = () => null;\nexport const keepOff = () => {};\nexport async function readySecondPc() { return awaitTheOther(); }\n';
const LOAD = "import './a-file-that-is-not-there.mjs';\nexport const secondPc = () => ({ on: false, host: '' });\n";
const run = (args, cwd) => { const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true }); return r.stdout + r.stderr; };

test('[1.6.5 read 2] a proof whose second PC tools fail says so in one line and runs here; a copy without the tools says nothing', () => {
  const w = repository(root, { files: { 'app.cjs': 'module.exports = 1;\n', 'check.cjs': 'process.exit(0);\n' } }), base = w.git('rev-parse', 'HEAD');
  write(w.repo, { 'app.cjs': 'module.exports = 2;\n', 'src/a.test.cjs': "describe('app', () => {\n  it('is two', () => {});\n});\n" });
  w.git('add', '-A'); w.git('commit', '-qm', 'fix');
  const proof = (broken) => run([path.join(copyOf(broken), 'red-proof.mjs'), '--repo', w.repo, '--base', base, '--old', base, '--files', 'app.cjs', '--then-green', '--strict-tests', '--', process.execPath, 'check.cjs'], w.repo);
  for (const [broken, reason] of [[CALL, /^RED-PROOF: SECOND PC: its tools failed \(ReferenceError: awaitTheOther is not defined\), so this runs on this PC$/gm], [LOAD, /^RED-PROOF: SECOND PC: its tools failed \(ERR_MODULE_NOT_FOUND: .*a-file-that-is-not-there\.mjs.*\), so this runs on this PC$/gm]]) {
    const out = proof(broken);
    assert.equal((out.match(reason) || []).length, 1, out);
    assert.match(out, /run\(s\)/, 'and then it ran here: ' + out);
  }
  const without = proof('');
  assert.doesNotMatch(without, /tools failed/);
  assert.match(without, /run\(s\)/, 'control: ' + without);
});

test('[1.6.5 read 2] sanad.mjs and pre-review.mjs say it when the second PC tools cannot be loaded; a copy without them says nothing', () => {
  const load = (broken, name) => run(['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(copyOf(broken), name)).href)}); console.log('loaded');`], root);
  for (const name of ['sanad.mjs', 'pre-review.mjs']) {
    const out = load(LOAD, name);
    assert.match(out, /^SECOND PC: its tools failed \(ERR_MODULE_NOT_FOUND: .*\), so this runs on this PC$/m, name + ': ' + out);
    assert.match(out, /^loaded$/m, name + ' still works');
    assert.equal(load('', name).trim(), 'loaded', name);
  }
});

test('[1.6.5 read 2] a task\'s start goes on when the second PC tools fail in the middle, and says it once', () => {
  const w = repository(root), out = run([path.join(copyOf(CALL), 'sanad.mjs'), 'start', '--repo', w.repo, '--notes', path.join(root, 'notes-fault'), '--engine', 'claude'], w.repo);
  assert.match(out, /^START: /m, out);
  assert.equal((out.match(/^SECOND PC: its tools failed \(ReferenceError: awaitTheOther is not defined\)/gm) || []).length, 1, out);
});

const FAULT = /^SECOND PC: its tools failed \(ERR_MODULE_NOT_FOUND: .*a-file-that-is-not-there\.mjs.*\), so this runs on this PC$/gm;

test('[1.6.5 read 2] evidence.mjs says it when the second PC tools cannot be loaded; a copy without them says nothing', () => {
  const load = (broken) => run(['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(copyOf(broken), 'evidence.mjs')).href)}); console.log('loaded');`], root);
  const out = load(LOAD);
  assert.equal((out.match(FAULT) || []).length, 1, out);
  assert.match(out, /^loaded$/m, 'and it still works');
  assert.equal(load('').trim(), 'loaded');
});

test('[1.6.5 read 2] a check says it once when the tool that sends it to the second PC cannot be loaded, and runs here', () => {
  const w = repository(root), scripts = copyOf('export const secondPc = () => ({ on: false, host: "" });\nexport const taskThere = () => null;\n');
  write(path.resolve(scripts, '..', '..', '..'), { 'scripts/remote/second-pc-run.mjs': "import './a-file-that-is-not-there.mjs';\n" });
  const spec = path.join(root, 'fault-spec.json');
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: ['-e', 'console.log("it ran")'], cwd: w.repo, outputRoot: path.join(root, 'fault-checks') }));
  const out = run([path.join(scripts, 'evidence.mjs'), '--spec', spec], w.repo);
  assert.equal((out.match(FAULT) || []).length, 1, out);
  assert.match(out, /CHECK_COMPLETED/, out);
});

test('[1.6.5 read 2] a command held to this PC says it when the second PC tools cannot be loaded, and runs', () => {
  const held = (broken) => run([path.join(copyOf(broken), 'test-machine-lock.mjs'), 'run', '--', process.execPath, '-e', 'console.log("it ran")'], root);
  const out = held(LOAD);
  assert.equal((out.match(FAULT) || []).length, 1, out);
  assert.match(out, /^it ran$/m);
  const without = held('');
  assert.doesNotMatch(without, /tools failed/);
  assert.match(without, /^it ran$/m);
});

test('[1.6.5 read 2] the browser check says it when the second PC tools cannot be loaded, and looks for the app on this PC', () => {
  const w = repository(root);
  w.git('config', 'sanad.remoteWebUp', 'npm start');
  const start = (broken) => run(['--input-type=module', '-e', `const { startApp } = await import(${JSON.stringify(pathToFileURL(path.join(copyOf(broken), 'browser-check.mjs')).href)}); console.log('ANSWER ' + JSON.stringify(await startApp({ repo: ${JSON.stringify(w.repo)}, base: 'http://127.0.0.1:9' })));`], root);
  const out = start(LOAD);
  assert.equal((out.match(FAULT) || []).length, 1, out);
  assert.match(out, /^ANSWER \{"why":/m, out);
  const without = start('');
  assert.doesNotMatch(without, /tools failed/);
  assert.match(without, /^ANSWER \{"why":/m, without);
});

test('[1.6.5 read 2] the line of a failed command names its kind only: its message can hold the machine\'s address', async () => {
  const { faultLine } = await import(pathToFileURL(path.join(SCRIPTS, 'remote-tools.mjs')).href).catch(() => ({ faultLine: () => 'no remote-tools.mjs' }));
  const e = Object.assign(new Error('Command failed: ssh -o HostName=second-pc-address.invalid'), { status: 255 });
  assert.equal(faultLine(e), 'SECOND PC: its tools failed (Error), so this runs on this PC');
});
