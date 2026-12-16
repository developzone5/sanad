import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, wave 2 regression): pr-watch.mjs, run as the main script, reads what a push left
// owed (owedOf: sanad.mjs owedItems). Since family 23 the PR text item loads series.mjs whenever a notes folder is set,
// and series.mjs imports pr-watch.mjs. While pr-watch.mjs waited at a top-level await for owedOf, that import waited
// for pr-watch.mjs to finish: neither ever settled and Node ended the run with exit 13 ("unsettled top-level await")
// before GitHub was asked. These tests run pr-watch.mjs as the main script with an owed push and a stand-in for gh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pr-watch.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-owed-import-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
// The stand-in for gh writes down that it was asked, then answers like gh with no pull request for the branch.
const fakeGh = path.join(root, 'fake-gh.cjs');
fs.writeFileSync(fakeGh, [
  "const fs = require('node:fs');",
  "fs.appendFileSync(process.env.FAKE_GH_CALLS, process.argv.slice(2).join(' ') + '\\n');",
  "process.stderr.write('no pull requests found for branch \"feat/x\"\\n');",
  'process.exitCode = 1;',
].join('\n'));

let cases = 0;
function runWatch({ decisions }) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes'), calls = path.join(dir, 'gh-calls.txt');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(notes, { recursive: true });
  if (decisions) fs.writeFileSync(path.join(notes, 'decisions.json'), JSON.stringify({ version: 1, decisions }));
  const r = spawnSync(process.execPath, [script, '--repo', repo, '--notes', notes, '--interval-sec', '0.2'], {
    encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, SANAD_GH: fakeGh, FAKE_GH_CALLS: calls, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' },
  });
  return { status: r.status, stderr: r.stderr || '', all: (r.stdout || '') + (r.stderr || ''), ghAsked: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
}

const PUSH_NOW = { id: 'D1', kind: 'push-now', question: 'push before the proof ends?', words: 'push it now, the proof can finish after', source: 'user', notes: [], at: '2026-11-19T10:00:00.000Z' };

test('an owed push read by pr-watch.mjs as the main script settles: GitHub is asked, never exit 13', () => {
  const r = runWatch({ decisions: [PUSH_NOW] });
  assert.doesNotMatch(r.stderr, /unsettled top-level await/, r.all);
  assert.notEqual(r.status, 13, r.all);
  assert.match(r.ghAsked, /^pr view/m, 'owedOf returned and the watch asked gh: ' + r.all);
});

test('with no owed push the same run asks GitHub too (unchanged)', () => {
  const r = runWatch({ decisions: null });
  assert.notEqual(r.status, 13, r.all);
  assert.match(r.ghAsked, /^pr view/m, r.all);
});
