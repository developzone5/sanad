#!/usr/bin/env node
// run-suite.mjs — CI: runs one installed suite and judges it the way the installer does (workflow-install.sh suite_ok and
// again_ok). A suite passes with exit 0, "ℹ fail 0" and a pass count above 0. A suite that failed only in tests with a
// wall-clock limit (install-lists.mjs TIME_LIMIT_TESTS, HELPER_LIMIT_FILES) runs their files again, one at a time, alone;
// each test that failed must show a pass there. Any other failing test fails the step.
// 2026-12-06: CI had no such rule. PR #87's run failed on note-block.test.mjs ("read in under 100 ms": 101.9 ms) and the
// run of main after it on sanad.test.mjs ("next took 1074 ms" of 1000); both tests are on the list and the change touched
// neither tool.
//
//   node run-suite.mjs <hooks|gate> <tests folder> <install-lists.mjs>
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [suite, folder, listsFile] = process.argv.slice(2);
if ((suite !== 'hooks' && suite !== 'gate') || !folder || !listsFile) {
  process.stderr.write('usage: node run-suite.mjs <hooks|gate> <tests folder> <install-lists.mjs>\n');
  process.exit(2);
}
const { retryFiles, passedAlone } = await import(pathToFileURL(path.resolve(listsFile)).href);

const env = { ...process.env, NO_COLOR: '1' };
delete env.FORCE_COLOR;   // a colour code before a summary line reads as "no summary"

/** Runs `node --test` on the files (none = the whole folder); its output goes to this step's log as it comes. */
function run(files) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...files], { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (chunk) => { const s = chunk.toString('utf8'); out += s; process.stdout.write(s); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => { out += `\nrun-suite: ${e.message}\n`; resolve({ code: null, out }); });
    child.on('close', (code) => resolve({ code, out }));
  });
}
const ok = (r) => r.code === 0 && /^ℹ fail 0\s*$/m.test(r.out) && /^ℹ pass [1-9]\d*\s*$/m.test(r.out) && !/^ℹ fail [1-9]/m.test(r.out);

const whole = await run([]);
if (ok(whole)) process.exit(0);
const files = retryFiles(whole.out, suite);
if (!files) {
  console.log(`\nSUITE ${suite}: FAILED (exit ${whole.code}) — a failing test has no wall-clock limit, or the failures could not be read`);
  process.exit(1);
}
for (const file of files) {
  console.log(`\n== ${file}, run again alone`);
  const again = await run([file]);
  if (!ok(again) || !passedAlone(whole.out, again.out, file)) {
    console.log(`\nSUITE ${suite}: FAILED — ${file} did not pass alone`);
    process.exit(1);
  }
}
console.log(`\nSUITE ${suite}: only test files with a wall-clock limit failed under load, and they passed alone: ${files.join(' ')}`);
