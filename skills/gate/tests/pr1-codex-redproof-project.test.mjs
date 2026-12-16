// 2026-12-12 (Codex review PR 109, F21 and F22). F21: a named node:test test that only timed out under a planned break
// counted as catching the break. F22: a CI command written as a quoted YAML value with "\n" was two shell commands, and
// the last one's pass hid the test failure. Every folder here is the test's own temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// Read as whole modules: a name the old code lacks fails its own test, not the file's load.
import * as tool from '../scripts/red-proof.mjs';
import * as project from '../scripts/project.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-codex-rp-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The runs below start `node --test` themselves: without NODE_TEST_CONTEXT, so they print node's own report.
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;

// node --test's own report of one test file, as the proof reads it.
function nodeReport(file, text, reporter) {
  const dir = fs.mkdtempSync(path.join(root, 'run-'));
  fs.writeFileSync(path.join(dir, file), text);
  const r = spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`, file], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000, env });
  return r.stdout + r.stderr;
}
const SLOW = "const { test } = require('node:test');\n" +
  "test('waits for the reply', { timeout: 50 }, () => new Promise((r) => setTimeout(r, 1500)));\n";
const ASSERTS = "const { test } = require('node:test');\nconst assert = require('node:assert/strict');\n" +
  "test('waits for the reply', () => { assert.equal(1 + 1, 3); });\n";

test('[codex 109 F21] a named node test that only timed out under a break does not catch it (TAP and spec)', () => {
  for (const reporter of ['tap', 'spec']) {
    const reasons = tool.failureReasons(nodeReport('slow.test.cjs', SLOW, reporter));
    assert.ok(reasons.some((w) => /waits for the reply/.test(w.name)), `${reporter}: the timed-out test is read: ${JSON.stringify(reasons)}`);
    assert.deepEqual(tool.survivors(['waits for the reply'], reasons), ['waits for the reply'], `${reporter}: a timeout is not seen failing`);
    assert.deepEqual(tool.caughtTests(['waits for the reply'], reasons, [], [{ file: 'slow.test.cjs', line: 2, titles: ['waits for the reply'] }]), [], `${reporter}: no caught test is recorded`);
    // The same test failing by its assertion still catches the break.
    const asserted = tool.failureReasons(nodeReport('slow.test.cjs', ASSERTS, reporter));
    assert.deepEqual(tool.survivors(['waits for the reply'], asserted), [], `${reporter}: an assertion failure catches it`);
  }
});

test('[recheck 109 N18] an assertion whose message says "timed out" is a failing test, not a runner timeout (TAP and spec)', () => {
  // The re-check's input: a named test fails by assert.fail('test timed out after retries') under a planned break.
  const WORDS = "const { test } = require('node:test');\nconst assert = require('node:assert/strict');\n" +
    "test('waits for the reply', () => { assert.fail('test timed out after retries'); });\n" +
    "test('stops the parent', () => { assert.fail('did not finish before its parent and was cancelled'); });\n";
  for (const reporter of ['tap', 'spec']) {
    const reasons = tool.failureReasons(nodeReport('words.test.cjs', WORDS, reporter));
    for (const title of ['waits for the reply', 'stops the parent']) {
      const r = reasons.find((w) => w.name.endsWith(title));
      assert.ok(r, `${reporter}: ${title} is read: ${JSON.stringify(reasons)}`);
      assert.equal(r.kind, 'assert', `${reporter}: ${title} failed by its assertion`);
      assert.equal(r.unfinished, undefined, `${reporter}: ${title} is not a runner stop: ${JSON.stringify(r)}`);
      assert.deepEqual(tool.survivors([title], reasons), [], `${reporter}: ${title} is seen failing`);
    }
    // The runner's own timeout is still a runner stop (F21).
    const slow = tool.failureReasons(nodeReport('slow.test.cjs', SLOW, reporter));
    assert.deepEqual(tool.survivors(['waits for the reply'], slow), ['waits for the reply'], `${reporter}: a real timeout still does not catch it`);
  }
});

test('[codex 109 F22] a discovered CI command with a decoded line break is never a candidate', () => {
  const steps = (...lines) => ['name: ci', 'on: [push]', 'jobs:', '  check:', '    runs-on: ubuntu-latest', '    steps:', ...lines].join('\n');
  const ci = (yaml, platform) => project.ciCommands(['.github/workflows/ci.yml'], () => yaml, platform).map((c) => c.command);
  for (const platform of ['linux', 'win32']) {
    assert.equal(project.ciRunnable('pytest\ntrue', platform), false, `${platform}: a line break runs two commands`);
    assert.equal(project.ciRunnable('pytest\r\ntrue', platform), false, `${platform}: CRLF too`);
    assert.deepEqual(ci(steps('      - run: "pytest\\ntrue"'), platform), [], `${platform}: the escaped newline is not offered`);
    assert.deepEqual(ci(steps('      - run: "pytest -q"'), platform), ['pytest -q'], `${platform}: a plain quoted command still is`);
  }
});
