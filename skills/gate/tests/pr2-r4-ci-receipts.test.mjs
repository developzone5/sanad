// 2026-12-13 (Codex re-check r2 of PR 110: findings 1, 7 and 13): the gate counts the suite's receipt as "ready" does (its
// folder and its program), a saved spec stands for the suite only from the suite's folder, and a quoted Windows folder that
// ends in a backslash stays one word. (Findings 8, 9 and 10 read CI shapes the owner's plain CI rule, r5, no longer reads:
// pr2-r5-ci-plain.test.mjs.)
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sanad from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import * as runRecord from '../scripts/run-record.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r4-ci-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
delete process.env.SANAD_PROJECTS_DIR;
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
// A repository with these files (path → text); only made a repository.
function repoWith(files) {
  const repo = path.join(root, 'case-' + (++cases));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  gitIn(repo, 'init', '-q', '-b', 'base');
  return repo;
}

// ---- F1: the gate's suite receipt -------------------------------------------------------------------------------------
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const fwd = (p) => p.replace(/\\/g, '/');
const iso = (ms) => new Date(ms).toISOString();
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
// A task whose suite is `node run full-suite` (no file of it names a folder: it runs at the top), on a fix commit.
async function gateTask() {
  const dir = path.join(root, 'gate-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo: fs.realpathSync.native(repo), notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  const out = [];
  const status = await sanad.main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--suite', 'node run full-suite'], (l) => out.push(l), {});
  assert.equal(status, 0, out.join('\n'));
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  fx.web = fwd(path.join(fx.repo, 'web'));
  return fx;
}
const receiptLine = (fx, cwd) => 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd, executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } });
const evidenceCall = (line) => ({ id: 'e1', at: iso(Date.now()), command: `node ${GATE}/evidence.mjs --spec x/suite.json`, output: line + '\n' });
const roundCall = (fx) => ({ id: 'r9', launchAt: iso(Date.now() - 2000), at: iso(Date.now() + 2000), output: 'round exit 0\n',
  command: `node ${GATE}/sanad.mjs round --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)} > ${fwd(fx.notes)}/round-4.log 2>&1; echo "round exit $?"` });
const scanned = (fx, cwd) => ({ transcript: 'x.jsonl', scan: { passingReceipts: [{ toplevel: fwd(fx.repo), treeBefore: fx.tree, treeAfter: fx.tree, cwd }] } });
const gateOf = (fx, runs, list) => { process.env.SANAD_STATE_DIR = fx.state; return gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'medium', runs }, list); };

test('[r4 110 F1] the gate counts the suite\'s receipt only from the suite\'s folder, run directly or by a round, as "ready" does', async () => {
  const fx = await gateTask();
  // Run directly under web/: the same words, but not the suite (the root suite runs at the top).
  let r = await gateOf(fx, [evidenceCall(receiptLine(fx, fx.web))], scanned(fx, fx.web));
  assert.equal(r.tests.ok, false, 'direct, under web/: ' + JSON.stringify(r.tests));
  // A round job's receipt under web/.
  process.env.SANAD_STATE_DIR = fx.state;
  runRecord.startRoundRecord({ argv: ['round', '--repo', fx.repo, '--notes', fx.notes], top: fx.repo, tree: () => fx.tree })(0, [receiptLine(fx, fx.web)]);
  r = await gateOf(fx, [roundCall(fx)], scanned(fx, fx.web));
  assert.equal(r.tests.ok, false, 'round, under web/: ' + JSON.stringify(r.tests));
  // Control: the same receipt at the top counts, direct and by a round.
  r = await gateOf(fx, [evidenceCall(receiptLine(fx, fwd(fx.repo)))], scanned(fx, fwd(fx.repo)));
  assert.equal(r.tests.ok, true, 'direct, at the top: ' + JSON.stringify(r.tests));
  fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
  runRecord.startRoundRecord({ argv: ['round', '--repo', fx.repo, '--notes', fx.notes], top: fx.repo, tree: () => fx.tree })(0, [receiptLine(fx, fwd(fx.repo))]);
  r = await gateOf(fx, [roundCall(fx)], scanned(fx, fwd(fx.repo)));
  assert.equal(r.tests.ok, true, 'round, at the top: ' + JSON.stringify(r.tests));
});

// ---- F7: a saved spec stands for the suite only from its folder and with its program ------------------------------------
test('[r4 110 F7] a saved spec of `pytest` under web/ is not reused for the root `pytest` suite, nor ./docs/check for ./tools/check', () => {
  const top = repoWith({ 'web/b.py': '\n', 'tools/check': '\n', 'docs/check': '\n' });
  const dir = path.join(top, 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'focus.json'), JSON.stringify({ executable: 'pytest', args: [], cwd: fwd(path.join(top, 'web')), outputRoot: fwd(dir) }));
  fs.writeFileSync(path.join(dir, 'docs.json'), JSON.stringify({ executable: './docs/check', args: [], cwd: fwd(top), outputRoot: fwd(dir) }));
  assert.doesNotMatch(sanad.suiteRunCommand([dir], 'pytest', top), /focus\.json/, 'the root suite');
  assert.doesNotMatch(sanad.suiteRunCommand([dir], './tools/check', top), /docs\.json/, 'another program');
  // The printed suite run (fillSpecs) writes the suite's own spec, at the top.
  const f = sanad.fillSpecs({ top, notesDir: path.join(top, 'notes'), task: { receipts: dir, sides: [] }, suite: { mark: 'pytest', focusSides: [] }, config: {} });
  assert.doesNotMatch(f.suite.run, /focus\.json/);
  const spec = JSON.parse(fs.readFileSync(path.join(dir, 'auto-suite.json'), 'utf8'));
  assert.ok(sanad.sameFolder(spec.cwd, top), spec.cwd);
  // Control: the saved spec stands for a run in its own folder, and for the same program.
  assert.match(sanad.suiteRunCommand([dir], 'pytest', path.join(top, 'web')), /focus\.json/);
  assert.match(sanad.suiteRunCommand([dir], './docs/check', top), /docs\.json/);
});

// ---- F13: backslashes before a closing quote ---------------------------------------------------------------------------
test('[r4 110 F13] a double-quoted Windows folder that ends in a backslash closes its quote', () => {
  assert.deepEqual(sanad.markWords('dotnet test --results-directory "C:\\My Tests\\\\" --no-build'), ['dotnet', 'test', '--results-directory', 'C:\\My Tests\\', '--no-build']);
  // An odd count: the last backslash makes the quote a quote mark of the word.
  assert.deepEqual(sanad.markWords('a "x\\\\\\"y"'), ['a', 'x\\"y']);
  // Control: last round's case, and backslashes before other signs.
  assert.deepEqual(sanad.markWords('npm test -- --grep "say \\"hi\\""'), ['npm', 'test', '--', '--grep', 'say "hi"']);
  assert.deepEqual(sanad.markWords('node --test "C:\\dir\\\\x.test.mjs"'), ['node', '--test', 'C:\\dir\\\\x.test.mjs']);
});
