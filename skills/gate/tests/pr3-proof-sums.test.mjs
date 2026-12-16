// PR 3 item 7 (D9, R4): the proof record's check sums are gone. They stopped only a hand edit of one field of a plain
// file the author can write; no push or commit guard module reads proof records (only the run records under
// proof/runs). What stays is correctness: a result counts only for its own break id and only on the exact code tree
// its run was on, with a passing run on that tree.
import './safe-env.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { breakId, breakStates, codeFingerprint, declaredTests, proofDir, provenTests, readRecord, recordKey, withdrawRunFacts,
  writeBreakResult, writeRunFacts } from '../scripts/proof-record.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-proof-sums-'));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.SANAD_STATE_DIR = path.join(root, 'state');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const lines = (...l) => l.join('\n') + '\n';
const F = 'src/rules.test.cjs';
const C1 = '[C1] returns the correct value', C2 = '[C2] refuses unauthorized writes';
const one = (title) => [`  it('${title}', () => {`, '    expect(calc.value()).toBe(2);', '  });'];
const TEST_NEW = lines("describe('rules', () => {", ...one(C1), ...one(C2), '});');
const KEY = recordKey(['node', 'check.cjs'], '');
const B1 = { name: 'value is wrong', file: 'calc.cjs', find: '() => 2', put: '() => 3', mustFail: ['[C1]'] };
const B2 = { name: 'writes are open', file: 'calc.cjs', find: 'rows.push', put: 'rows.unshift', mustFail: ['[C2]'] };

let n = 0;
function repoWith() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const write = (files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); } };
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write({ 'calc.cjs': lines('module.exports = {', '  value: () => 2,', "  write: (rows) => { rows.push('x'); },", '};'), 'other.cjs': 'module.exports = 1;\n' });
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  write({ [F]: TEST_NEW });
  const lineOf = (title) => declaredTests(fs.readFileSync(path.join(repo, F), 'utf8'), F).find(d => d.titles.includes(title)).line;
  const hit = (title) => ({ file: F, line: lineOf(title), title, ran: 'rules > ' + title });
  return { repo, write, lineOf, hit };
}
function recordFile(repo) {
  for (const name of fs.readdirSync(proofDir()).filter(x => x.endsWith('.json'))) {
    const file = path.join(proofDir(), name);
    try { if (path.resolve(JSON.parse(fs.readFileSync(file, 'utf8')).top) === path.resolve(repo)) return file; } catch { /* another file */ }
  }
  throw new Error('no record file for ' + repo);
}
const edit = (file, change) => { const record = JSON.parse(fs.readFileSync(file, 'utf8')); change(record); fs.writeFileSync(file, JSON.stringify(record, null, 2)); };
const titles = (proven) => [...proven.values()].flat().map(t => t.title).sort();

test('the writers save no sum, and a record with no sum on this tree counts', () => {
  const f = repoWith();
  const tree = codeFingerprint(f.repo);
  writeRunFacts(f.repo, KEY, { tree, run: 'run-1', green: true });
  writeBreakResult(f.repo, KEY, B1, { state: 'caught', tree, run: 'run-1', caught: [f.hit(C1)] });
  const file = recordFile(f.repo);
  // A record written before this change carried a sum; take it out, as a record written now has none.
  edit(file, r => { delete r.perBreak[KEY][breakId(B1)].sum; delete r.runs[KEY][tree].sum; });
  assert.deepEqual(titles(provenTests(f.repo)), [C1], 'a caught result with no sum, on this tree, after a passing run on it, counts');
  assert.deepEqual(breakStates(f.repo, KEY, [B1]).map(s => [s.state, s.counts]), [['proved', true]]);
  // Written again now: no sum is saved.
  writeRunFacts(f.repo, KEY, { tree, run: 'run-2', green: true });
  writeBreakResult(f.repo, KEY, B2, { state: 'caught', tree, run: 'run-2', caught: [f.hit(C2)] });
  const record = readRecord(f.repo);
  assert.equal('sum' in record.perBreak[KEY][breakId(B2)], false);
  assert.equal('sum' in record.runs[KEY][tree], false);
  assert.deepEqual(titles(provenTests(f.repo)), [C1, C2]);
});

test('a sum left in an older record is ignored, even a wrong one', () => {
  const f = repoWith();
  const tree = codeFingerprint(f.repo);
  writeRunFacts(f.repo, KEY, { tree, run: 'run-1', green: true });
  writeBreakResult(f.repo, KEY, B1, { state: 'caught', tree, run: 'run-1', caught: [f.hit(C1)] });
  edit(recordFile(f.repo), r => { r.perBreak[KEY][breakId(B1)].sum = '0'.repeat(32); r.runs[KEY][tree].sum = 'x'; });
  assert.deepEqual(titles(provenTests(f.repo)), [C1]);
});

test('correctness stays: a result of another tree, under another break id, or without a passing run never counts', () => {
  const f = repoWith();
  const tree = codeFingerprint(f.repo);
  // A caught result of another tree.
  writeRunFacts(f.repo, KEY, { tree, run: 'run-1', green: true });
  writeBreakResult(f.repo, KEY, B2, { state: 'caught', tree: 'a'.repeat(40), run: 'run-0', caught: [f.hit(C2)] });
  assert.equal(provenTests(f.repo).size, 0, 'a result of another tree is no proof here');
  // A result copied under another break's id.
  writeBreakResult(f.repo, KEY, B1, { state: 'caught', tree, run: 'run-1', caught: [f.hit(C1)] });
  const file = recordFile(f.repo);
  // The sums are taken out too, so only the rules that stay decide.
  edit(file, r => { r.perBreak[KEY][breakId(B2)] = { ...r.perBreak[KEY][breakId(B1)] }; for (const x of Object.values(r.perBreak[KEY])) delete x.sum; for (const x of Object.values(r.runs[KEY])) delete x.sum; });
  assert.deepEqual(breakStates(f.repo, KEY, [B1, B2]).map(s => s.state), ['proved', 'run'], 'a copy under another id is not that break\'s result');
  // No passing run on this tree: nothing counts.
  withdrawRunFacts(f.repo, KEY, tree);
  assert.equal(provenTests(f.repo).size, 0, 'without a passing run on this tree nothing is proven');
  // An edit of the code: another tree, so the result stops counting.
  writeRunFacts(f.repo, KEY, { tree, run: 'run-3', green: true });
  assert.deepEqual(titles(provenTests(f.repo)), [C1]);
  f.write({ 'other.cjs': 'module.exports = 2;\n' });
  assert.equal(provenTests(f.repo).size, 0, 'a result of the tree before the edit counts no more');
});
