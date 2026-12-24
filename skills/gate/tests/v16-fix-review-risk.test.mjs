import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 43: review level too low, Q1-Q5, Q7-Q10). Small or medium only when git's own
// --raw and --numstat list every changed file as a plain text file and size-check.mjs sizes the change tiny or small.
// Anything else (a risk size-check finds, a rename, a mode or type change, a gitlink, a binary or NUL file, a name git
// would quote) is full. Every case is a git repository in the test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, codeText, cleanRoots } from './v16-fixture.mjs';
import { levelOf } from '../scripts/review-level.mjs';

test.after(cleanRoots);

const full = (r, from, at, what) => {
  const l = levelOf(r.repo, from, at);
  assert.equal(l.level, 'full', `${what}: ${l.why}`);
  return l;
};

test('family 43 (Q1): removing an access attribute from a plainly named file is full: size-check reads the changed code', () => {
  const r = makeRepo('f43-q1', { 'src/Orders.cs': 'public class Orders {\n  [Authorize(Roles = "Admin")]\n  public int Get() => 1;\n}\n' });
  const at = r.write({ 'src/Orders.cs': 'public class Orders {\n  public int Get() => 1;\n}\n' });
  const l = full(r, r.first, at, 'Orders.cs lost [Authorize]');
  assert.match(l.why, /server access rules/);
  assert.doesNotMatch(l.plainWhy, /[\\/]|Orders/, 'the plain why names no file');
});

test('family 43 (Q2, Q3): the risk list is size-check\'s: a DbContext, a client type, file handling, a sign-in call', () => {
  const cases = {
    'Data/AppDbContext.cs': ['public class AppDbContext {\n}\n', 'public class AppDbContext {\n  public int Seed = 1;\n}\n'],
    'src/types/User.ts': ['export type User = { id: string };\n', 'export type User = { id: string; name: string };\n'],
    'src/FileUpload.cs': ['public class FileUpload {\n}\n', 'public class FileUpload {\n  public void Save(string p) { using var s = File.OpenRead(p); }\n}\n'],
    'src/SignIn.cs': ['public class SignIn {\n}\n', 'public class SignIn {\n  public Task Go() => HttpContext.SignInAsync(principal);\n}\n'],
  };
  for (const [file, [before, after]] of Object.entries(cases)) {
    const r = makeRepo(`f43-q2-${file.replace(/\W/g, '')}`, { [file]: before });
    full(r, r.first, r.write({ [file]: after }), file);
  }
});

// 2026-12-22 (owner, 1.6.5): the names are read as whole words of the path (r165-review-level-words.test.mjs); the title
// said "plain substrings of the whole path, no word splitting". Every case stays full.
test('family 43 (Q2, Q3): a risky name alone is full', () => {
  for (const file of ['hooks/stop-gate.js', 'src/SignIn.cs', 'src/FileUpload.cs', 'src/billing/x.ts', 'certs/site.pem', 'certs/site.key', 'api/openapi.yaml']) {
    const r = makeRepo(`f43-name-${file.replace(/\W/g, '')}`);
    const l = full(r, r.first, r.write({ [file]: 'x = 1\n' }), file);
    assert.match(l.why, /touches a risky area: /);
    assert.doesNotMatch(l.plainWhy, /[\\/]/, 'the plain why names no path');
  }
});

test('family 43 (Q4): a name git would quote is not plain: full', () => {
  const r = makeRepo('f43-q4', { 'db/é.sql': 'select 1;\n' });
  const l = full(r, r.first, r.write({ 'db/é.sql': 'select 2;\n' }), 'db/é.sql');
  assert.match(l.why, /not sure/);
});

test('family 43 (Q5): a mode change next to a harmless edit is full', () => {
  const r = makeRepo('f43-q5', { 'tools/run.sh': 'echo hi\n', 'src/list.ts': codeText(3) });
  // The mode on disk too: `git add -A` reads it back where git keeps modes (Linux, macOS); Windows keeps the index's.
  fs.chmodSync(path.join(r.repo, 'tools/run.sh'), 0o755);
  r.git('update-index', '--chmod=+x', 'tools/run.sh');
  const at = r.write({ 'src/list.ts': codeText(4) });
  const l = full(r, r.first, at, 'tools/run.sh made executable');
  assert.match(l.why, /mode 100644 → 100755/);
});

test('family 43 (Q7): a NUL file that .gitattributes forces to text is full', () => {
  const r = makeRepo('f43-q7', { '.gitattributes': '*.bin diff\n', 'data/x.bin': 'a\nb\n' });
  const at = r.write({ 'data/x.bin': Buffer.from('a\n\0b\nc\n') });
  const l = full(r, r.first, at, 'data/x.bin with a NUL byte');
  assert.match(l.why, /NUL byte/);
});

test('family 43 (Q8): code renamed to prose keeps its removed lines: a rename, or 401 removed lines, is full', () => {
  // 1000 lines kept as 599: git finds a rename (60% alike), and the 401 removed code lines sat under the new .md name.
  const r = makeRepo('f43-q8', { 'src/big.ts': codeText(1000, 'b') });
  const at = r.write({ 'src/big.ts': null, 'docs/big.md': codeText(599, 'b') });
  const l = full(r, r.first, at, 'big.ts → big.md with 401 lines gone');
  assert.match(l.why, /renamed/);
  const r2 = makeRepo('f43-q8b', { 'src/mid.ts': codeText(40, 'm') });
  full(r2, r2.first, r2.write({ 'src/mid.ts': null, 'docs/mid.md': codeText(40, 'm') }), 'a pure rename to prose');
});

test('family 43 (Q9): a submodule (gitlink) update is full', () => {
  const r = makeRepo('f43-q9');
  r.git('update-index', '--add', '--cacheinfo', `160000,${r.first},lib`);
  r.git('commit', '-q', '-m', 'sub');
  const one = r.git('rev-parse', 'HEAD');
  const other = r.write({ 'x.txt': 'x\n' });
  r.git('update-index', '--add', '--cacheinfo', `160000,${other},lib`);
  r.git('commit', '-q', '-m', 'sub moves');
  const two = r.git('rev-parse', 'HEAD');
  const l = full(r, one, two, 'lib moved');
  assert.match(l.why, /160000/);
});

test('family 43 (Q10): every line git counts is counted, a line of only * too: 401 lines is full', () => {
  const r = makeRepo('f43-q10');
  const body = ['export const v = 1'];
  for (let i = 0; i < 200; i++) body.push('*', String(i + 2));
  const at = r.write({ 'src/mul.js': body.join('\n') + ';\n' });
  const l = full(r, r.first, at, '401-line multiplication');
  assert.equal(l.lines, 401);
});

// 2026-12-16 (Codex check f114level, family 43): git's own binary test reads only the first 8000 bytes, so a NUL byte
// after them was missed. A changed file with a NUL byte anywhere is full.
test('family 43 (f114level): a NUL byte after the first 8000 bytes is a binary file: full', () => {
  const r = makeRepo('f43-nul8001', { 'src/data.js': 'export const d = 1;\n' });
  const at = r.write({ 'src/data.js': Buffer.concat([Buffer.from('x'.repeat(8000)), Buffer.from([0]), Buffer.from('\n')]) });
  const l = full(r, r.first, at, 'a NUL byte at byte 8001');
  assert.match(l.why, /NUL byte/);
});

// 2026-12-16 (Codex check f114level, family 43): size-check reads the changed files and searches the callers in the work
// folder. When that folder is not the reviewed commit, its answer is of other code: not sure, full.
test('family 43 (f114level): eleven callers at NEW whose file is deleted in the work folder: not sure, full', () => {
  const calls = Array.from({ length: 11 }, (_, i) => `export const c${i} = helperFn() + ${i};`).join('\n');
  const r = makeRepo('f43-callers', { 'src/util.js': 'export function helperFn() { return 1; }\n', 'src/callers.js': `import { helperFn } from './util.js';\n${calls}\n` });
  const at = r.write({ 'src/util.js': 'export function helperFn() { return 2; }\n' });
  assert.equal(levelOf(r.repo, r.first, at).level, 'full', 'with every caller in the work folder: more than ten callers');
  fs.rmSync(path.join(r.repo, 'src/callers.js'));
  const l = full(r, r.first, at, 'the callers file is deleted in the work folder');
  assert.match(l.why, /work folder/);
});

test('family 43 (f114level): a changed file a sparse checkout leaves out of the work folder is not read: full', () => {
  const r = makeRepo('f43-sparse', { 'src/list.js': codeText(3) });
  const at = r.write({ 'src/Orders.cs': 'public class Orders {\n  [AllowAnonymous]\n  public int Get() => 1;\n}\n' });
  r.git('sparse-checkout', 'set', '--no-cone', '/*', '!/src/Orders.cs');
  assert.equal(fs.existsSync(path.join(r.repo, 'src/Orders.cs')), false, 'the sparse checkout left the file out');
  const l = full(r, r.first, at, 'Orders.cs is not in the work folder');
  assert.match(l.why, /Orders\.cs/);
});

test('family 43: the plain case stays small, with its counted lines and no risk', () => {
  const r = makeRepo('f43-plain');
  const at = r.write({ 'src/widgets/list.ts': codeText(60) });
  const l = levelOf(r.repo, r.first, at);
  assert.equal(l.level, 'small', l.why);
  assert.equal(l.lines, 60);
  assert.deepEqual(l.changed, ['src/widgets/list.ts']);
});
