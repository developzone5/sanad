// 2026-12-12 (Codex re-check of PR 110: F1 and new findings N1 to N10): the full suite is left to the project's GitHub CI
// only when Sanad can prove that CI runs the same suite command, in the folder it runs in here, on this PR, and fails the
// job when it fails. Whatever it cannot prove (a quoted key it misread, a skipped needed job, a path filter, a shell
// construct, a comment) leaves the suite to run here once.
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sanad from '../scripts/sanad.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r2-ci-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
const put = (repo, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
};
// A repository with these files (path → text), committed on `base`.
function repoWith(files) {
  const repo = path.join(root, 'case-' + (++cases));
  put(repo, files);
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  return repo;
}
const ci = (text, extra = {}) => repoWith({ '.github/workflows/ci.yml': text, 'tools/all.mjs': '\n', ...extra });
// One pull-request workflow with one job (on ubuntu) and these step lines, indented under `steps:`.
const workflow = (steps, jobLines = [], runsOn = 'ubuntu-latest') => ['on: pull_request', 'jobs:', '  test:', `    runs-on: ${runsOn}`, ...jobLines, '    steps:', '      - uses: actions/checkout@v4', ...steps, ''].join('\n');
const SUITE = 'node tools/all.mjs';
const runs = (repo, mark = SUITE, folder = '') => sanad.ciRunsCommand(repo, mark, folder, 'base').runs;
const block = (lines) => ['      - run: |', ...lines.map((l) => '          ' + l)];

test('[codex 110 F1] a quoted `if:` or `continue-on-error:` key turns its job or step off like a plain one', () => {
  for (const job of [['    "if": false'], ["    'if': false"], ['    if : false'], ['    "continue-on-error": true']]) {
    assert.equal(runs(ci(workflow(['      - run: node tools/all.mjs'], job))), false, job[0]);
    assert.equal(sanad.ciCoverage(ci(workflow(['      - run: node tools/all.mjs'], job)), { sides: [] }, 'base', { mark: SUITE }).all, false, `ciCoverage: ${job[0]}`);
  }
  for (const steps of [
    ['      - "if": false', '        run: node tools/all.mjs'],
    ['      - run: node tools/all.mjs', "        'if': ${{ false }}"],
    ['      - run: node tools/all.mjs', '        "continue-on-error": true'],
    ['      - run: node tools/all.mjs', '        "\\x69f": false'],
  ]) assert.equal(runs(ci(workflow(steps))), false, steps.join(' / '));
  // The side check reads the same keys.
  assert.equal(sanad.ciRunsSuite(ci(workflow(['      - run: npm test'], ['    "if": false'])), '', 'base').runs, false);
  // Control: a quoted key that keeps the job on, and no key at all.
  assert.equal(runs(ci(workflow(['      - run: node tools/all.mjs'], ['    "if": ${{ always() }}']))), true);
  assert.equal(runs(ci(workflow(['      - run: node tools/all.mjs']))), true);
});

test('[r2 110 N1] with the suite folder not told by its files, CI must run the suite at the top, where it runs here', () => {
  const sides = { sides: [{ name: 'api', cwd: 'api', test: 'pytest' }, { name: 'web', cwd: 'web', test: 'pytest' }] };
  const webOnly = ci(workflow(['      - run: pytest', '        working-directory: web']), { 'api/a.py': '\n', 'web/b.py': '\n' });
  assert.deepEqual(sanad.suiteFolders(webOnly, sides, 'pytest'), [''], 'the suite runs at the top here');
  assert.equal(sanad.ciCoverage(webOnly, sides, 'base', { mark: 'pytest' }).all, false, 'pytest under web/ only is not the root suite');
  // Control: CI runs it at the top; and a suite whose files name its folder keeps that folder.
  assert.equal(sanad.ciCoverage(ci(workflow(['      - run: pytest']), { 'api/a.py': '\n' }), sides, 'base', { mark: 'pytest' }).all, true);
  const named = ci(workflow(['      - run: npm test', '        working-directory: web']), { 'web/package.json': '{}\n' });
  assert.equal(sanad.ciCoverage(named, sides, 'base', { mark: 'npm test' }).all, true, 'npm test runs in web/, the folder of its package.json');
});

test('[r2 110 N2] a job that needs a skipped (or unknown) job does not run the suite', () => {
  const two = (setup, test) => ['on: pull_request', 'jobs:', '  setup:', '    runs-on: ubuntu-latest', ...setup, '    steps:', '      - run: echo setup',
    '  test:', '    runs-on: ubuntu-latest', ...test, '    steps:', '      - run: node tools/all.mjs', ''].join('\n');
  assert.equal(runs(ci(two(['    if: false'], ['    needs: setup']))), false, 'needs: setup, setup off');
  assert.equal(runs(ci(two(['    if: false'], ['    needs: [setup]']))), false, 'the flow form');
  assert.equal(runs(ci(two(['    if: false'], ['    needs:', '      - setup']))), false, 'the list form');
  assert.equal(runs(ci(two([], ['    needs: missing']))), false, 'a job not in the file');
  assert.equal(runs(ci(two([], ['    needs: ${{ matrix.x }}']))), false, 'needs that cannot be told');
  const chain = ['on: pull_request', 'jobs:', '  setup:', '    if: false', '    steps:', '      - run: echo a', '  build:', '    needs: setup', '    steps:', '      - run: echo b',
    '  test:', '    needs: build', '    runs-on: ubuntu-latest', '    steps:', '      - run: node tools/all.mjs', ''].join('\n');
  assert.equal(runs(ci(chain)), false, 'a skipped job two links up');
  assert.equal(sanad.ciRunsSuite(ci(two(['    if: false'], ['    needs: setup']).replace('node tools/all.mjs', 'npm test')), '', 'base').runs, false, 'the side check too');
  // Control: the needed job runs.
  assert.equal(runs(ci(two([], ['    needs: setup']))), true);
  assert.equal(runs(ci(two([], ['    needs: [setup]']))), true);
});

test('[r2 110 N3] a path filter the PR\'s files do not meet keeps the workflow from starting: the suite runs here', () => {
  const on = (trigger) => `${trigger}\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node tools/all.mjs\n`;
  // A branch `feat` off `base` that changes only src/app.js.
  const pr = (trigger) => {
    const repo = ci(on(trigger), { 'src/app.js': 'a\n', 'docs/x.md': 'x\n' });
    gitIn(repo, 'checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(repo, 'src/app.js'), 'b\n');
    gitIn(repo, 'commit', '-q', '-am', 'change app');
    return repo;
  };
  const cover = (repo) => sanad.ciCoverage(repo, { sides: [] }, 'base', { mark: SUITE }).all;
  assert.equal(cover(pr("on:\n  pull_request:\n    paths: ['docs/**']")), false, 'paths: docs/** with only src changed');
  assert.equal(cover(pr("on:\n  pull_request:\n    paths-ignore:\n      - 'src/**'")), false, 'paths-ignore: src/** with only src changed');
  assert.equal(cover(pr("on:\n  push:\n    paths: ['src/**']")), false, 'a push with a path filter compares with the last push only');
  assert.equal(cover(pr('on:\n  pull_request:\n    types: [opened]')), false, 'types without synchronize: newer commits do not start it');
  assert.equal(cover(pr("on: {pull_request: {paths: ['docs/**']}}")), false, 'an inline on: mapping is not read');
  assert.equal(cover(pr("on:\n  pull_request:\n    paths: ['src/[a]*']")), false, 'a pattern form not read');
  // Only an uncommitted file meets the filter: the committed PR does not start it.
  const loose = pr("on:\n  pull_request:\n    paths: ['docs/**']");
  fs.writeFileSync(path.join(loose, 'docs/x.md'), 'y\n');
  assert.equal(cover(loose), false, 'an uncommitted docs change');
  // The side check reads the same filter.
  const side = pr("on:\n  pull_request:\n    paths: ['docs/**']");
  fs.writeFileSync(path.join(side, '.github/workflows/ci.yml'), "on:\n  pull_request:\n    paths: ['docs/**']\njobs:\n  test:\n    steps:\n      - run: npm test\n");
  gitIn(side, 'commit', '-q', '-am', 'npm test');
  assert.equal(sanad.ciRunsSuite(side, '', 'base').runs, false);
  // Control: a filter the PR's files meet.
  assert.equal(cover(pr("on:\n  pull_request:\n    paths: ['src/**']")), true, 'paths: src/**');
  assert.equal(cover(pr("on:\n  pull_request:\n    paths: ['**/app.js']")), true, 'paths: **/app.js');
  assert.equal(cover(pr("on:\n  pull_request:\n    paths-ignore: ['docs/**']")), true, 'paths-ignore: docs/**');
  assert.equal(cover(pr('on:\n  pull_request:\n    types: [opened, synchronize]')), true, 'types with synchronize');
  assert.equal(cover(pr('on: pull_request')), true, 'no filter');
});

test('[r2 110 N4] only the step\'s own `run:` is its command: an env variable or an input named run is not', () => {
  for (const steps of [
    ['      - run: echo ok', '        env:', '          run: node tools/all.mjs'],
    ['      - name: x', '        env:', '          run: node tools/all.mjs', '        run: echo ok'],
    ['      - uses: some/action@v1', '        with:', '          run: node tools/all.mjs'],
  ]) assert.equal(runs(ci(workflow(steps))), false, steps.join(' / '));
  // Nor is an env variable named working-directory the step's folder.
  const wd = ci(workflow(['      - run: npm test', '        env:', '          working-directory: web']), { 'web/package.json': '{}\n' });
  assert.equal(runs(wd, 'npm test', 'web'), false, 'an env variable working-directory');
  assert.equal(runs(wd, 'npm test', ''), true, 'the step runs at the top');
  // Control: the step's own run after its env block.
  assert.equal(runs(ci(workflow(['      - env:', '          run: x', '        run: node tools/all.mjs']))), true);
});

test('[r2 110 N5] a program named by its path in the repository is that program: ./docs/check is not ./tools/check', () => {
  assert.equal(runs(ci(workflow(['      - run: ./docs/check'])), './tools/check'), false);
  assert.equal(runs(ci(workflow(['      - run: docs/check.cmd'])), 'tools\\check.cmd'), false);
  assert.equal(sanad.normalCommand('./tools/check --all') === sanad.normalCommand('./docs/check --all'), false, 'normalCommand keeps the path');
  // Control: the same path written either way, and a bare program name as before.
  assert.equal(runs(ci(workflow(['      - run: ./tools/check'])), 'tools/check'), true);
  assert.equal(runs(ci(workflow(['      - run: ./tools/check'])), '.\\tools\\check.cmd'), true);
  assert.equal(runs(ci(workflow(['      - run: npm test'])), 'npm.cmd test'), true);
});

test('[r2 110 N6] a suite in a conditional chain, or whose failure the script can hide, does not count', () => {
  for (const steps of [
    ['      - run: false && node tools/all.mjs && echo passed || true'],
    block(['npm ci && node tools/all.mjs', 'echo done']),
    block(['{ node tools/all.mjs; } || true']),
    block(['{', '  node tools/all.mjs', '} || true']),
    block(['echo ${{ github.sha }}', 'node tools/all.mjs']),
  ]) assert.equal(runs(ci(workflow(steps))), false, steps.join(' / '));
  // PowerShell (the Windows runner's shell) does not stop at a failed program: only the last command decides.
  assert.equal(runs(ci(workflow(block(['node tools/all.mjs', 'echo done']), [], 'windows-latest'))), false, 'pwsh, not the last command');
  assert.equal(runs(ci(workflow([...block(['node tools/all.mjs', 'echo done']), '        shell: cmd']))), false, 'cmd, not the last command');
  assert.equal(runs(ci(workflow([...block(['node tools/all.mjs', 'echo done']), '        shell: bash {0}']))), false, 'a bash without -e');
  assert.equal(runs(ci(workflow([...block(['node tools/all.mjs']), '        shell: python']))), false, 'a shell not read');
  // Control: the chain is the script's last, or bash stops at the failed suite.
  assert.equal(runs(ci(workflow(['      - run: npm ci && node tools/all.mjs']))), true);
  assert.equal(runs(ci(workflow(block(['node tools/all.mjs', 'echo done'])))), true, 'bash -e on ubuntu');
  assert.equal(runs(ci(workflow(block(['echo $HOME ${HOME}', 'node tools/all.mjs'])))), true, 'a ${name} is a word');
  assert.equal(runs(ci(workflow(block(['echo start', 'node tools/all.mjs']), [], 'windows-latest'))), true, 'pwsh, the last command');
  assert.equal(runs(ci(workflow([...block(['node tools/all.mjs', 'echo done']), '        shell: bash -el {0}']))), true, 'a bash with -e');
});

test('[r2 110 N7] an `&&`, `||` or `|` at a line end goes on to the next line', () => {
  assert.equal(runs(ci(workflow(block(['true ||', 'node tools/all.mjs'])))), false, 'true || on the line before');
  assert.equal(runs(ci(workflow(block(['true ||', '  # a comment', '  node tools/all.mjs'])))), false, 'a comment line between');
  assert.equal(runs(ci(workflow(block(['node tools/all.mjs |', 'tee log.txt'])))), false, 'a pipe on the line before');
  assert.equal(runs(ci(workflow(block(['false &&', 'node tools/all.mjs', 'echo done'])))), false, 'a chain that is not the last');
  // Control: a chain on two lines that is the script's last.
  assert.equal(runs(ci(workflow(block(['npm ci &&', 'node tools/all.mjs'])))), true);
});

test('[r2 110 N8] a PowerShell block comment or here-string is not read as commands: the suite runs here', () => {
  const pw = (lines, extra = []) => workflow([...block(lines), ...extra], [], 'windows-latest');
  assert.equal(runs(ci(pw(['<#', 'node tools/all.mjs', '#>', 'echo ok']))), false, 'a <# #> comment on a Windows runner');
  assert.equal(runs(ci(pw(['<#', 'node tools/all.mjs', '#>']))), false, 'the comment is the whole script');
  assert.equal(runs(ci(workflow([...block(['<# x #> node tools/all.mjs']), '        shell: pwsh']))), false, 'shell: pwsh');
  assert.equal(runs(ci(pw(["$s = @'", 'node tools/all.mjs', "'@"]))), false, 'a here-string');
  const unknown = ['on: pull_request', 'jobs:', '  test:', '    runs-on: ${{ matrix.os }}', '    steps:', ...block(['<#', 'node tools/all.mjs', '#>']), ''].join('\n');
  assert.equal(runs(ci(unknown)), false, 'a runner that cannot be told may be Windows');
  // Control: the plain command on a Windows runner.
  assert.equal(runs(ci(pw(['node tools/all.mjs']))), true);
});

test('[r2 110 N9] a job indented by any width, or with a comment after its name, is read', () => {
  const four = ['on: pull_request', 'jobs:', '    test:', '        runs-on: ubuntu-latest', '        steps:', '            - run: npm test', ''].join('\n');
  assert.equal(runs(ci(four), 'npm test'), true, 'four spaces');
  assert.equal(sanad.ciRunsSuite(ci(four), '', 'base').runs, true, 'four spaces, the side check');
  const comment = ['on: pull_request', 'jobs: # all jobs', '  test: # suite', '    runs-on: ubuntu-latest', '    steps:', '      - run: npm test', ''].join('\n');
  assert.equal(runs(ci(comment), 'npm test'), true, 'comments after jobs: and the job name');
  assert.equal(sanad.ciRunsSuite(ci(comment), '', 'base').runs, true, 'comments, the side check');
  // Control: the keys of a four-space job are read too.
  assert.equal(runs(ci(four.replace('        steps:', '        if: false\n        steps:')), 'npm test'), false);
});

test('[r2 110 N10] a quoted run value is its YAML text, then split as the shell splits it', () => {
  assert.equal(runs(ci(workflow(['      - run: "npm test"'])), 'npm test'), true, 'double quotes');
  assert.equal(runs(ci(workflow(["      - run: 'npm test'"])), 'npm test'), true, 'single quotes');
  assert.equal(runs(ci(workflow(['      - run: "node --test \\"integration tests\\""'])), 'node --test "integration tests"'), true, 'escaped quotes stay shell quotes');
  // Control: a YAML string that holds a shell string is still one argument.
  assert.equal(runs(ci(workflow(['      - run: "echo \'npm test\'"'])), 'npm test'), false);
});
