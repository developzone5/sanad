import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 35: F8): a test command's scope keeps only its own language's test files. A
// pytest proof of a change that also added a page test answered for that page test (and the one-run proof asked it to be red
// on the old code); a page proof answered for the Python tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { proofScope } from '../scripts/red-proof.mjs';

const files = ['tests/test_calc.py', 'web/src/a.test.ts', 'web/src/b.test.jsx', 'Api.Tests/SaveTests.cs', 'Api.Tests/More.fs'];

test('[F8] pytest and python -m pytest keep the Python test files only', () => {
  assert.deepEqual(proofScope(['pytest', '-q'], files), ['tests/test_calc.py']);
  assert.deepEqual(proofScope(['python', '-m', 'pytest'], files), ['tests/test_calc.py']);
  assert.deepEqual(proofScope(['C:/py/python.exe', '-m', 'pytest', 'tests'], files), ['tests/test_calc.py']);
});

test('[F8] node, vitest, jest and npm keep the JavaScript and TypeScript test files only', () => {
  assert.deepEqual(proofScope(['node', 'node_modules/vitest/vitest.mjs', 'run'], files), ['web/src/a.test.ts', 'web/src/b.test.jsx']);
  assert.deepEqual(proofScope(['npm', 'test'], files), ['web/src/a.test.ts', 'web/src/b.test.jsx']);
  assert.deepEqual(proofScope(['npx', 'jest'], files), ['web/src/a.test.ts', 'web/src/b.test.jsx']);
  assert.deepEqual(proofScope([process.execPath, '--test'], files), ['web/src/a.test.ts', 'web/src/b.test.jsx']);
});

test('[F8] dotnet keeps the C#, F# and VB test files only; a command of no known language keeps every file that is not .NET, as before', () => {
  assert.deepEqual(proofScope(['dotnet', 'test'], files), ['Api.Tests/SaveTests.cs', 'Api.Tests/More.fs']);
  const notDotnet = ['tests/test_calc.py', 'web/src/a.test.ts', 'web/src/b.test.jsx'];
  assert.deepEqual(proofScope(['make', 'check'], files), notDotnet);
  // node running a script of the project may run any runner: no language is taken from it.
  assert.deepEqual(proofScope(['node', 'scripts/run-tests.mjs'], files), notDotnet);
});
