#!/usr/bin/env node
// run-suite.mjs — CI: runs one whole suite of the installed plugin and judges it. A suite passes with exit 0, "ℹ fail 0"
// and a pass count above 0. A suite that failed only in tests with a wall-clock limit (time-limits.mjs TIME_LIMIT_TESTS,
// HELPER_LIMIT_FILES) runs their files again, one at a time, alone; each test that failed must show a pass there. Any
// other failing test fails the step.
// 2026-12-06: CI had no such rule. PR #87's run failed on note-block.test.mjs ("read in under 100 ms": 101.9 ms) and the
// run of main after it on sanad.test.mjs ("next took 1074 ms" of 1000); both tests are on the list and the change touched
// neither tool.
// 2026-12-10 (owner, plugin PR): the lists came from the installer's install-lists.mjs; they are CI's own now.
//
// 2026-12-11 (owner): the suites run in parts, one job each, at the same time (parts.mjs). A part runs only its files, or
// its whole folder when it lists none, and is judged the same way.
//
//   node run-suite.mjs <hooks|gate> <tests folder>
//   node run-suite.mjs part <name> <plugin folder>      one part of parts.mjs, from the plugin folder given
//
// 2026-12-15 (owner, 1.5.0 item 27): the tool sets process.exitCode and returns; it never calls process.exit(). On Linux
// and macOS a write to a pipe finishes later, and process.exit() right after the last line could drop it (PR #112).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: node run-suite.mjs <hooks|gate> <tests folder>\n       node run-suite.mjs part <name> <plugin folder>\n';
const args = process.argv.slice(2);
let [suite, folder] = args;
let files = [];
let label = suite;

/** The whole run; returns the exit code. */
async function main() {
if (args[0] === 'part') {
  const { PARTS, suiteOf, testFiles, GLOB_CHAR } = await import('./parts.mjs');
  const part = PARTS.find((p) => p.name === args[1]);
  if (!part || !args[2] || !fs.existsSync(args[2])) { process.stderr.write(USAGE); return 2; }
  suite = suiteOf(part);
  folder = path.join(args[2], part.folder);
  files = part.files || [];
  label = part.name;
  // Review 2026-12-11 (Codex notes 2 and 3): node runs the files it finds and says nothing of a name that matches none,
  // so a test file the install left out would pass unseen. Every file of the part in this checkout must be in the
  // installed folder, and no name may hold a glob character (node reads a name as a pattern).
  const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const want = part.files || testFiles(path.join(checkout, part.folder));
  const have = fs.existsSync(folder) ? testFiles(folder) : [];
  const missing = want.filter((f) => !have.includes(f));
  const globbed = want.filter((f) => GLOB_CHAR.test(f));
  if (missing.length || globbed.length || !want.length) {
    if (missing.length) console.log(`SUITE ${label}: FAILED — not in the installed plugin: ${missing.join(' ')}`);
    if (globbed.length) console.log(`SUITE ${label}: FAILED — a glob character in a test file name: ${globbed.join(' ')}`);
    if (!want.length) console.log(`SUITE ${label}: FAILED — the part has no test file`);
    return 1;
  }
}
if ((suite !== 'hooks' && suite !== 'gate') || !folder || !fs.existsSync(folder)) {
  process.stderr.write(USAGE);
  return 2;
}
const { retryFiles, passedAlone } = await import('./time-limits.mjs');

const whole = await run(files);
if (ok(whole)) return 0;
const again = retryFiles(whole.out, suite);
if (!again) {
  console.log(`\nSUITE ${label}: FAILED (exit ${whole.code}) — a failing test has no wall-clock limit, or the failures could not be read`);
  return 1;
}
for (const file of again) {
  console.log(`\n== ${file}, run again alone`);
  const alone = await run([file]);
  if (!ok(alone) || !passedAlone(whole.out, alone.out, file)) {
    console.log(`\nSUITE ${label}: FAILED — ${file} did not pass alone`);
    return 1;
  }
}
console.log(`\nSUITE ${label}: only test files with a wall-clock limit failed under load, and they passed alone: ${again.join(' ')}`);
return 0;
}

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

process.exitCode = await main();
