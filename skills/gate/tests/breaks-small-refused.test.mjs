// 2026-12-07 (bench 10, problem 1): a Small task never meets the break plan. breaks.mjs refuses to write breaks.json in
// a notes folder whose saved size is Small (or text), in one line that says what to do instead; pre-review --before-proof
// on such a task runs no break plan check and does not tell the asserts check there is a break plan. Medium (with a
// risk signal) and Big behave as before.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const breaksScript = path.join(scripts, 'breaks.mjs');
const preReviewScript = path.join(scripts, 'pre-review.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'breaks-small-')));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state') };
process.env.SANAD_STATE_DIR = env.SANAD_STATE_DIR;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const REFUSAL = 'BREAKS: REFUSED — A Small task has no break plan. Prove each new test with one run: red-proof.mjs --old <base> --files <fix files> --strict-tests --then-green (no --breaks); assert the exact text that is shown in place of each "nothing happens" check.';

function repoWithChange() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'a.test.cjs'), "test('[C1] old', () => {});\n");
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  fs.writeFileSync(path.join(repo, 'a.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'a.test.cjs'), "test('[C1] old', () => {});\ntest('[C2] new value', () => {});\n");
  return repo;
}
function notesWithSize(size) {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  if (size) {
    fs.writeFileSync(path.join(notes, 'size.txt'), size + '\n');
    fs.writeFileSync(path.join(notes, 'size.json'), JSON.stringify({ tool: size, saved: size }) + '\n');
  }
  return notes;
}
const breaks = (args) => spawnSync(process.execPath, [breaksScript, ...args], { encoding: 'utf8', env, windowsHide: true });
const addArgs = (repo, list) => ['add', '--breaks', list, '--repo', repo, '--file', 'a.cjs', '--line', '1', '--put', 'module.exports = 1;', '--must-fail', 'new value'];

test('Small: breaks.mjs add and seed are refused in one line, exit 2, and no breaks.json is written', () => {
  const repo = repoWithChange();
  for (const size of ['small', 'tiny']) {
    const notes = notesWithSize(size), list = path.join(notes, 'breaks.json');
    const add = breaks(addArgs(repo, list));
    assert.equal(add.status, 2, add.stdout + add.stderr);
    assert.equal(add.stderr.trim(), REFUSAL);
    assert.equal(add.stdout, '');
    const seed = breaks(['seed', '--breaks', list, '--repo', repo, '--base', 'base']);
    assert.equal(seed.status, 2, seed.stdout + seed.stderr);
    assert.equal(seed.stderr.trim(), REFUSAL);
    assert.equal(fs.existsSync(list), false, 'nothing written');
    assert.deepEqual(fs.readdirSync(notes).sort(), ['size.json', 'size.txt'], 'no list, no lock, no temp file');
  }
});

test('Medium with a risk signal, Big and no saved size: breaks.mjs add still writes the break', () => {
  const repo = repoWithChange();
  for (const size of ['medium', 'big', '']) {
    const notes = notesWithSize(size), list = path.join(notes, 'breaks.json');
    const add = breaks(addArgs(repo, list));
    assert.equal(add.status, 0, `${size}: ${add.stdout}${add.stderr}`);
    assert.equal(JSON.parse(fs.readFileSync(list, 'utf8'))[0].name, 'new value');
  }
  // A size.txt typed below the saved size.json is no Small task (the larger counts).
  const notes = notesWithSize('medium');
  fs.writeFileSync(path.join(notes, 'size.txt'), 'small\n');
  assert.equal(breaks(addArgs(repo, path.join(notes, 'breaks.json'))).status, 0);
});

test('pre-review --before-proof on a Small task with breaks.json: no break plan check, no --break-plan, the advice once', async () => {
  const { planChecks } = await import('../scripts/pre-review.mjs');
  const { writeTask } = await import('../scripts/notes-dir.mjs');
  const repo = repoWithChange();
  const plan = (notes) => planChecks({ repo, base: 'base', node: process.execPath, remote: null, beforeProof: true,
    breaks: path.join(notes, 'breaks.json'), proofs: [{ name: 'tests', cmd: [process.execPath, '-e', '0'], cwd: '' }] });
  const small = notesWithSize('small');
  fs.writeFileSync(path.join(small, 'breaks.json'), JSON.stringify([{ name: 'new value', file: 'a.cjs', find: 'module.exports = 2;\n', put: 'module.exports = 1;\n', mustFail: ['new value'] }]));
  const s = plan(small);
  assert.equal(s.checks.some((c) => /^break plan/.test(c.name)), false, 'no break plan check on Small');
  assert.equal(s.checks.find((c) => c.name === 'test asserts').args.includes('--break-plan'), false, 'the asserts check is not told there is a break plan');
  // Medium (a risk signal assumed) and Big keep the break plan check and --break-plan.
  for (const size of ['medium', 'big']) {
    const notes = notesWithSize(size);
    const p = plan(notes);
    assert.equal(p.checks.some((c) => c.name === 'break plan'), true, size);
    assert.equal(p.checks.find((c) => c.name === 'test asserts').args.includes('--break-plan'), true, size);
  }
  // The command line, with the notes folder: the advice line once, and no break plan check listed.
  writeTask(small, { repo, base: 'base', sides: [{ name: 'tests', cwd: '', testCommand: [process.execPath, '-e', '0'] }] });
  const r = spawnSync(process.execPath, [preReviewScript, '--repo', repo, '--base', 'base', '--notes', small, '--before-proof', '--no-cache'], { encoding: 'utf8', env, windowsHide: true });
  assert.doesNotMatch(r.stdout, /[✓✗–] break plan/, r.stdout + r.stderr);
  const advice = r.stdout.split(/\r?\n/).filter((l) => l.includes('a Small task has no break plan. Prove each new test with one run: red-proof.mjs --old <base> --files <fix files> --strict-tests --then-green (no --breaks)'));
  assert.equal(advice.length, 1, r.stdout);
});
