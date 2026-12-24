import './safe-env.mjs';
// 2026-12-23 (last read of 1.6.5): what a proof writes, reads and counts.
//   - a file of the old code behind a folder that is a link now was changed where the link leads, outside the repository;
//   - git took ":rules.txt" as a pattern for "rules.txt", so the old code got another file's text;
//   - a real suite with the test file's own name was read as no suite, and its failure proved another test;
//   - an option without its value took the next option as its value: a round then passed with no run on the fixed code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read4-oldcode-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const gitConfig = path.join(root, 'fixture.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', '[core]', '\tautocrlf = false', '[sanad]', '\tmemoryFloor = 0', ''].join('\n'));
function place() {
  const tmp = fresh('tmp'), state = fresh('state'), repo = fresh('repo');
  const env = Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
    GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp }).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
  const run = (...a) => { const r = spawnSync(process.execPath, [script, ...a], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env }); return { code: r.status, out: r.stdout + r.stderr }; };
  git('init', '-q', '-b', 'main');
  return { repo, state, git, put, run, save: (m) => { git('add', '--all'); git('commit', '-qm', m); return git('rev-parse', 'HEAD'); } };
}
const failing = (name) => `console.log(${JSON.stringify(` FAIL  ${name}\nAssertionError: expected 1 to be 2`)}); process.exit(1);`;

test('[1.6.5 read 4] a file of the old code behind a folder that is a link now is never changed: nothing outside is lost', () => {
  for (const wide of ['1', '2']) {
    const p = place(), outside = fresh('outside');
    p.put('shared/config', 'old\n'); p.put('rule.cjs', 'module.exports = 1;\n');
    p.put('check.cjs', `if (require('./rule.cjs') !== 2) { ${failing('a.test.cjs > rules > holds')} }\n`);
    const old = p.save('old');
    p.git('rm', '-qr', 'shared'); p.put('rule.cjs', 'module.exports = 2;\n'); p.put('.gitignore', 'shared\n');
    p.save('fix');
    fs.mkdirSync(path.join(outside, 'config')); fs.writeFileSync(path.join(outside, 'config', 'work.txt'), 'not saved anywhere\n');
    fs.symlinkSync(outside, path.join(p.repo, 'shared'), 'junction');
    const r = p.run('--repo', p.repo, '--local', '--old', old, '--files', 'rule.cjs,shared/config', '--parallel', wide, '--then-green', '--', process.execPath, 'check.cjs');
    assert.equal(fs.existsSync(path.join(outside, 'config', 'work.txt')), true, `the work outside is still there\n${r.out}`);
    assert.match(r.out, /^RED-PROOF: SETUP ✗ — shared\/config stands behind shared, which is a link now/m, r.out);
    assert.equal(r.code, 2, r.out);
    const plain = p.run('--repo', p.repo, '--local', '--old', old, '--files', 'rule.cjs', '--parallel', wide, '--then-green', '--', process.execPath, 'check.cjs');
    assert.match(plain.out, /^RED-PROOF: RED ✓/m, `control: a link the proof does not touch changes nothing\n${plain.out}`);
  }
});

test('[1.6.5 read 4] the old version of a file is that file\'s own, letter for letter', async () => {
  const { oldVersion } = await import(pathToFileURL(script).href);
  assert.equal(typeof oldVersion, 'function', 'the one reader of an old file');
  const p = place();
  p.put('rules.txt', 'OFF'); p.put('folder/a.txt', 'a');
  p.save('one');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: p.repo, input: 'ON', encoding: 'utf8', windowsHide: true }).trim();
  const text = (sha, f) => { const b = oldVersion(p.repo, sha, f); return b === null ? null : b.toString('utf8'); };
  assert.equal(text('HEAD', ':rules.txt'), null, 'a file that is not there takes no other file\'s text');
  // A name Windows cannot write to a folder stands in the commit all the same.
  p.git('-c', 'core.protectNTFS=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},:rules.txt`);
  const tree = p.git('-c', 'core.protectNTFS=false', 'write-tree');
  assert.equal(text(tree, ':rules.txt'), 'ON');
  assert.equal(text(tree, 'rules.txt'), 'OFF');
  assert.equal(text(tree, 'folder'), null, 'a folder is no file');
  assert.throws(() => oldVersion(p.repo, 'no-such-commit', 'rules.txt'), 'what git cannot read is not "not there"');
});

test('[1.6.5 read 4] the failure of a test in a suite named like its file proves no table beside that suite', () => {
  const FILE = 'src/page.test.ts';
  const proofOf = (suite, name) => {
    const p = place();
    p.put('app.cjs', 'module.exports = { ok: true };\n');
    p.put('check.cjs', `if (!require('./app.cjs').ok) { ${failing(`${FILE} > ${name}`)} }\n`);
    p.save('base'); p.git('checkout', '-q', '-b', 'task');
    p.put(FILE, ["import { it, describe, expect } from 'vitest';", "const { run } = require('../app.cjs');", "it.each([[1]])('case %i', (v) => { expect(run(v)).toBe(1); });",
      `describe('${suite}', () => {`, "  it('case 1', () => { expect(run()).toBe(1); });", '});', ''].join('\n'));
    p.save('tests');
    const breaks = path.join(fresh('breaks'), 'breaks.json');
    fs.writeFileSync(breaks, JSON.stringify([{ name: 'the rule off', file: 'app.cjs', find: 'ok: true', put: 'ok: false', mustFail: ['case %i'] }]));
    return p.run('--repo', p.repo, '--local', '--base', 'main', '--breaks', breaks, '--then-green', '--', process.execPath, 'check.cjs').out;
  };
  assert.match(proofOf('page.test.ts', 'page.test.ts > case 1'), /BREAK ✗ the rule off/);
  assert.match(proofOf('inner', 'case 1'), /BREAK ✓ the rule off/, 'control: the table\'s own row, beside a suite of another name');
  assert.match(proofOf('inner', 'page.test.ts > case 1'), /BREAK ✓ the rule off/, 'control: an older node prints the file once more');
});

test('[1.6.5 read 4] an option without its value stops the proof: no round passes without its run on the fixed code', () => {
  const p = place();
  p.put('rule.cjs', 'module.exports = 1;\n');
  p.put('check.cjs', `if (require('./rule.cjs') !== 2) { ${failing('a.test.cjs > rules > holds')} }\nconsole.log('      Tests  1 passed (1)');\n`);
  const old = p.save('old'); p.put('rule.cjs', 'module.exports = 2;\n'); p.save('fix');
  const round = path.join(fresh('round'), 'round.json');
  fs.writeFileSync(round, JSON.stringify([{ command: [process.execPath, 'check.cjs'] }]));
  const start = ['--repo', p.repo, '--old', old, '--files', 'rule.cjs', '--round', round];
  const slip = p.run(...start, '--log', '--then-green');
  assert.doesNotMatch(slip.out, /ROUND ✓/, slip.out);
  assert.match(slip.out, /^RED-PROOF: --log needs a value, and --then-green stands in its place\. Nothing ran\.$/m, slip.out);
  assert.equal(slip.code, 2, slip.out);
  assert.equal(fs.existsSync(path.join(p.state, 'proof', 'runs')), false, 'no record of a run');
  const one = ['--repo', p.repo, '--local', '--old', old, '--files', 'rule.cjs', '--then-green'];
  assert.match(p.run(...one, '--timeout-min').out, /^RED-PROOF: --timeout-min needs a value\. Nothing ran\.$/m);
  const log = path.join(fresh('log'), 'proof.log');
  const good = p.run(...start, '--then-green', '--log', log);
  assert.match(good.out, /^RED-PROOF: ROUND ✓/m, `control: with its value it passes\n${good.out}`);
});
