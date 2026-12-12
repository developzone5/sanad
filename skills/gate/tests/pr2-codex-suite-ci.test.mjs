// 2026-12-12 (Codex review PR 110, F1 F2 F3 F4 F15 F16; owner decision D2): the full suite counts as left to the
// project's GitHub CI only when that CI really runs the same suite command (sanad.suite) in the same folder; otherwise it
// runs here once. When in doubt the answer is "run here". And a fix's fast check keeps every side it cannot narrow.
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
// One pull-request workflow with one job and these steps (YAML step lines, indented under `steps:`).
const workflow = (steps, jobLines = []) => ['on: pull_request', 'jobs:', '  test:', '    runs-on: ubuntu-latest', ...jobLines, '    steps:', '      - uses: actions/checkout@v4', ...steps, ''].join('\n');
const ci = (text, extra = {}) => repoWith({ '.github/workflows/ci.yml': text, 'package.json': '{"scripts":{"test":"node --test"}}\n', ...extra });
const task = (sides = []) => ({ sides });

test('[codex 110 F1] a CI job or step that is turned off (if: false) does not run the suite: the suite runs here', () => {
  const off = ci(workflow(['      - run: npm test'], ['    if: false']));
  assert.equal(sanad.ciRunsCommand(off, 'npm test', '', 'base').runs, false, 'a job with if: false never runs');
  assert.equal(sanad.ciCoverage(off, task(), 'base', { mark: 'npm test' }).all, false, 'ciCoverage: not left to CI');
  const offStep = ci(workflow(['      - if: ${{ false }}', '        run: npm test']));
  assert.equal(sanad.ciRunsCommand(offStep, 'npm test', '', 'base').runs, false, 'a step with if: false never runs');
  const maybe = ci(workflow(['      - run: npm test', "        if: github.event_name == 'push'"]));
  assert.equal(sanad.ciRunsCommand(maybe, 'npm test', '', 'base').runs, false, 'a condition that cannot be told: run here');
  const late = ci(['on: pull_request', 'jobs:', '  test:', '    steps:', '      - run: npm test', '    if: false', ''].join('\n'));
  assert.equal(sanad.ciRunsCommand(late, 'npm test', '', 'base').runs, false, 'a job if: written after its steps');
  const ignored = ci(workflow(['      - run: npm test', '        continue-on-error: true']));
  assert.equal(sanad.ciRunsCommand(ignored, 'npm test', '', 'base').runs, false, 'a step whose failure is ignored');
  // Control: the same job turned on runs it.
  assert.equal(sanad.ciRunsCommand(ci(workflow(['      - run: npm test'], ['    if: ${{ always() }}'])), 'npm test', '', 'base').runs, true);
  assert.equal(sanad.ciRunsCommand(ci(workflow(['      - run: npm test'])), 'npm test', '', 'base').runs, true);
});

test('[codex 110 F2] a suite command inside a quoted string, or one whose failure is ignored, is not a run of the suite', () => {
  for (const run of [
    "echo 'skip && npm test && done'",
    'echo "a; npm test"',
    'echo "x\n          npm test\n          y"',
    'npm test || true',
    'npm test | tee log.txt',
    'false || npm test',
    'npm test &',
  ]) {
    const lines = run.includes('\n') ? ['      - run: |', ...run.split('\n').map((l, i) => (i ? l : '          ' + l))] : [`      - run: ${run}`];
    assert.equal(sanad.ciRunsCommand(ci(workflow(lines)), 'npm test', '', 'base').runs, false, run);
  }
  for (const lines of [
    ['      - run: |', '          if [ -n "$X" ]; then', '            npm test', '          fi'],
    ['      - run: |', '          set +e', '          npm test'],
    ['      - run: |', '          echo $(', '          npm test', '          )'],
  ]) assert.equal(sanad.ciRunsCommand(ci(workflow(lines)), 'npm test', '', 'base').runs, false, lines.join(' / '));
  // Control: a real command among others still counts.
  assert.equal(sanad.ciRunsCommand(ci(workflow(['      - run: npm ci && npm test'])), 'npm test', '', 'base').runs, true);
  assert.equal(sanad.ciRunsCommand(ci(workflow(['      - run: |', '          npm ci', '          npm test'])), 'npm test', '', 'base').runs, true);
});

test('[codex 110 F3] the suite run in another folder is not the suite: root `npm test` is not `npm test` under docs/', () => {
  const repo = ci(workflow(['      - run: node --test', '      - run: npm test', '        working-directory: docs']), { 'docs/package.json': '{}\n' });
  assert.equal(sanad.ciCoverage(repo, task(), 'base', { mark: 'npm test' }).all, false, 'the docs suite does not stand for the root suite');
  const cd = ci(workflow(['      - run: cd docs && npm test']), { 'docs/package.json': '{}\n' });
  assert.equal(sanad.ciCoverage(cd, task(), 'base', { mark: 'npm test' }).all, false, 'cd docs before it');
  // Control: the same command at the top counts, and `cd docs && cd ..` comes back to the top.
  assert.equal(sanad.ciCoverage(ci(workflow(['      - run: npm test'])), task(), 'base', { mark: 'npm test' }).all, true);
  assert.equal(sanad.ciCoverage(ci(workflow(['      - run: cd docs && cd .. && npm test']), { 'docs/package.json': '{}\n' }), task(), 'base', { mark: 'npm test' }).all, true);
});

test('[codex 110 F4] argument boundaries count: `node --test "integration tests"` is not `node --test integration tests`', () => {
  const split = ci(workflow(['      - run: node --test integration tests']));
  assert.equal(sanad.ciRunsCommand(split, 'node --test "integration tests"', '', 'base').runs, false);
  assert.equal(sanad.ciRunsCommand(split, ['node', '--test', 'integration tests'], '', 'base').runs, false);
  const joined = ci(workflow(['      - run: node --test "integration tests"']));
  assert.equal(sanad.ciRunsCommand(joined, 'node --test integration tests', '', 'base').runs, false);
  // Control: the same boundaries match.
  assert.equal(sanad.ciRunsCommand(joined, 'node --test "integration tests"', '', 'base').runs, true);
  assert.equal(sanad.ciRunsCommand(joined, ['node', '--test', 'integration tests'], '', 'base').runs, true);
});

test('[codex 110 F16] the configured suite is recognised when CI runs exactly it in its folder, though it is no usual test command', () => {
  const repo = ci(workflow(['      - run: node tools/all.mjs']), { 'tools/all.mjs': '\n' });
  const cover = sanad.ciCoverage(repo, task(), 'base', { mark: 'node tools/all.mjs' });
  assert.equal(cover.all, true, JSON.stringify(cover));
  // With a side whose own folder has no test job, the suite CI runs as written still is the suite.
  const sided = sanad.ciCoverage(repo, task([{ name: 'page', cwd: 'web', testCommand: ['node', '--test', 'web/a.test.mjs'] }]), 'base', { mark: 'node tools/all.mjs' });
  assert.equal(sided.all, true, JSON.stringify(sided));
  // Control: when CI does not run it, the suite runs here.
  assert.equal(sanad.ciCoverage(ci(workflow(['      - run: echo lint'])), task(), 'base', { mark: 'node tools/all.mjs' }).all, false);
});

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
