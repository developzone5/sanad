import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (1.6.5, found by the older tests on the joined branch): before-now.mjs waited for its own main at its top level;
// that main loads open-points.mjs, which loads sanad.mjs, which loads before-now.mjs. Each waited for the other: "ready for
// your try" ended with exit 13 and printed nothing (r163-open-points.test.mjs shows that case with a whole task). Here: no
// tool that loads another one while it runs waits at its top level, and the shared start (is-main.mjs runMain) keeps the
// exit codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');

test('no tool that loads another one while it runs waits for its own main at its top level', () => {
  const waits = /^(?:if \(.*\) |  try \{ )?(?:process\.exitCode = )?await \w+\(/m;
  assert.match('if (isMain(import.meta.url)) process.exitCode = await main();', waits);
  assert.match('  try { process.exitCode = await main(process.argv.slice(2)); }', waits);
  const found = fs.readdirSync(scripts).filter((f) => f.endsWith('.mjs')).filter((f) => {
    const source = fs.readFileSync(path.join(scripts, f), 'utf8');
    const start = source.search(/^if \((?:isMain\(|process\.argv\[1\])/m);
    return start >= 0 && waits.test(source.slice(start)) && /\bawait import\(/.test(source);
  });
  assert.deepEqual(found, [], 'start these with runMain (is-main.mjs)');
});

test('runMain: the exit code is main\'s number, an error is answered or reported, and a main that never ends is no pass', () => {
  const run = (code) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { runMain } from ${JSON.stringify(pathToFileURL(path.join(scripts, 'is-main.mjs')).href)};\n${code}`], { encoding: 'utf8', windowsHide: true });
  assert.equal(run('runMain(async () => 0);').status, 0);
  assert.equal(run('runMain(async () => 3);').status, 3);
  assert.equal(run('runMain(async () => { process.exitCode = 2; });').status, 2, 'a main that sets the code itself');
  assert.equal(run('runMain(async () => { process.exit(0); });').status, 0, 'a main that ends the process itself');
  const answered = run('runMain(async () => { throw new Error("no file"); }, (e) => { console.error("TOOL: " + e.message); process.exitCode = 2; });');
  assert.deepEqual([answered.status, answered.stderr.trim()], [2, 'TOOL: no file']);
  const reported = run('runMain(async () => { throw new Error("a crash"); });');
  assert.equal(reported.status, 1);
  assert.match(reported.stderr, /Error: a crash/);
  const hung = run('runMain(() => new Promise(() => {}));');
  assert.equal(hung.status, 13);
  assert.match(hung.stderr, /stopped before it finished: nothing it printed counts/);
});
