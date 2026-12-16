// 2026-12-12 (Codex review PR 110, F15): a fix's fast check keeps every side it cannot narrow.
// 2026-12-13 (owner, CI answer): the CI reader is gone, and with it this file's tests of it (F1 F2 F3 F4 F16): whether CI
// runs the suite is the owner's saved answer now (pr2-r6-ci-answer.test.mjs).
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sanad from '../scripts/sanad.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-codex-suite-ci-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
// A repository with these files (path → text), committed on `base`.
function repoWith(files) {
  const repo = path.join(root, 'case-' + (++cases));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  return repo;
}

test('[codex 110 F15] a fix\'s fast check keeps the whole command of a side it cannot narrow, beside the side it narrows', () => {
  const repo = repoWith({
    'lib.mjs': 'export const x = () => 1;\n',
    'other.mjs': 'export const y = () => 2;\n',
    'a.test.mjs': "import test from 'node:test';\nimport { x } from './lib.mjs';\ntest('reads x', () => { x(); });\n",
    'b.test.mjs': "import test from 'node:test';\nimport { y } from './other.mjs';\ntest('reads y', () => { y(); });\n",
    'web/package.json': '{"scripts":{"test":"node --test"}}\n',
    'web/c.test.mjs': "import test from 'node:test';\nimport { x } from '../lib.mjs';\ntest('web reads x', () => { x(); });\n",
  });
  const pin = gitIn(repo, 'rev-parse', 'HEAD');
  // 2026-12-16 (hand-over F32, item 39): the narrowed tests come from the load record of the reviewed tree, kept by a passing run.
  const own = { ...process.env };
  delete own.NODE_TEST_CONTEXT;   // the record's own run is a test run of its own, not a child of this one
  const scope = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'rerun-scope.mjs');
  const rec = spawnSync(process.execPath, [scope, '--record', '--repo', repo, '--', process.execPath, '--test', 'a.test.mjs', 'b.test.mjs', 'web/c.test.mjs'], { cwd: repo, encoding: 'utf8', env: own });
  assert.match(rec.stdout, /^LOAD RECORD: saved/m, rec.stdout + rec.stderr);
  fs.writeFileSync(path.join(repo, 'lib.mjs'), 'export const x = () => 3;\n');
  gitIn(repo, 'commit', '-q', '-am', 'fix');
  const notes = path.join(path.dirname(repo), path.basename(repo) + '-notes');
  fs.mkdirSync(notes);
  const node = 'node --test a.test.mjs b.test.mjs';
  const f = sanad.fillSpecs({ notesDir: notes, top: repo, base: 'base', config: {},
    task: { sides: [{ name: 'api', test: node, cwd: '' }, { name: 'web', test: 'npm test', cwd: 'web' }] },
    suite: { focusSides: [{ test: node, cwd: repo }, { test: 'npm test', cwd: path.join(repo, 'web') }] }, lastPin: { commit: pin }, pinAtHead: false });
  const specOf = (line) => { const m = /--spec\s+(?:'([^']+)'|"([^"]+)"|(\S+))\s*$/.exec(line); return JSON.parse(fs.readFileSync(m[1] || m[2] || m[3], 'utf8')); };
  const runs = (f.suite.fastRuns || []).map(specOf);
  assert.ok(runs.length >= 2, JSON.stringify(f.suite.fastRuns));
  const words = runs.map((s) => [path.basename(String(s.executable)).replace(/\.(?:exe|cmd)$/i, ''), ...s.args].join(' '));
  assert.ok(words.some((w) => /--test .*a\.test\.mjs/.test(w) && !/b\.test\.mjs/.test(w)), `the api side is narrowed: ${words.join(' | ')}`);
  assert.ok(runs.some((s) => /npm/i.test(String(s.executable) + ' ' + s.args.join(' ')) && s.args.includes('test')), `the web side's whole command stays: ${words.join(' | ')}`);
});
