// 2026-12-22 (owner, 1.6.5): "The red run of review notes repeats the same work for every note." One call of
// `note-check.mjs --red` takes several notes and does one old-code run and one green run per side. Each note is judged
// alone, by its own titles and by the rules of one note; it keeps its own record and log. A call that cannot be read is
// refused before any run. When the pin or a file of the work tree changes while it runs, nothing is credited.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-notes-one-red-run-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (args, tool = 'note-check.mjs') => spawnSync(process.execPath, [path.join(scripts, tool), ...args], { encoding: 'utf8', windowsHide: true, env });

const asserts = (title) => [` FAIL  app.test.cjs > app > ${title}`, 'AssertionError: expected 1 to be 2'];
const crashes = (title, error = 'RangeError: too far') => [` FAIL  app.test.cjs > app > ${title}`, error];

let n = 0;
// A task repository: the reviewed commit (the pin) gives 1, the fix gives 2. check.cjs <side> is a stand-in runner: it
// writes one line per run (`<side> old|fixed`) into a file outside the repository and names its failures as vitest does.
// fails: { <side>: [lines] } printed on the reviewed code; during: code the runner runs there (R: the real repository,
// N: the notes folder), to change something while the red run is going.
function fixture({ fails = {}, sides = ['node'], during = '', inside = false } = {}) {
  const dir = path.join(root, 'case' + (++n));
  const repo = path.join(dir, 'repo'), notes = inside ? path.join(repo, 'my notes') : path.join(dir, 'notes'), runs = path.join(dir, 'runs.txt');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    "const fs = require('fs'), path = require('path');",
    `const side = process.argv[2], old = require('./app.cjs') !== 2, R = ${JSON.stringify(repo)}, N = ${JSON.stringify(notes)};`,
    `fs.appendFileSync(${JSON.stringify(runs)}, side + (old ? ' old\\n' : ' fixed\\n'));`,
    `if (old) { ${during} }`,
    `const lines = old ? (${JSON.stringify(fails)})[side] || [] : [];`,
    'if (lines.length) { console.log(lines.join("\\n")); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', 'app.cjs', 'app.test.cjs', 'check.cjs'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n  it('newer test', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: sides.map((name) => ({ name, cwd: repo, testCommand: [process.execPath, 'check.cjs', name], server: false, fixFiles: [] })), base: pin, branch: 'main' }));
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString(), round: 1 }] }));
  const file = path.join(notes, 'note-red.json');
  return {
    dir, repo, notes, pin, git,
    ran: () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n') : []),
    saved: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).runs : null),
    // 2026-12-23 (1.6.5): as 1.6.4 wrote them: no round, but the time of the run, by which it belongs to the round of this pin.
    save: (...numbers) => fs.writeFileSync(file, JSON.stringify({ version: 1, runs: numbers.map((x) => ({ notes: [x], pin, files: ['app.cjs'], tests: ['earlier'], log: 'x.log', at: new Date(Date.now() + 1).toISOString() })) })),
  };
}
const FULL = (title) => `app.test.cjs > app > ${title}`;
const shape = (f) => f.saved().map((x) => [x.notes, x.pin, x.files, x.tests]);

test('two notes of one fix: one old-code run and one green run, and a record and a log of its own for each note', () => {
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...asserts('keeps the tax')] } });
  const before = f.git('status', '--porcelain');
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the tax', '--notes', f.notes]);
  assert.deepEqual(f.ran().slice().sort(), ['node fixed', 'node old'], 'the test command ran once per code');
  assert.deepEqual(shape(f), [[[1], f.pin, ['app.cjs'], [FULL('keeps the total')]], [[2], f.pin, ['app.cjs'], [FULL('keeps the tax')]]], r.stdout + r.stderr);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED RUN: NOTES 1, 2 — the reviewed code [0-9a-f]{12} with 1 fix file\(s\) put back/m);
  for (const x of [1, 2]) {
    assert.match(r.stdout, new RegExp(`^CONFIRMED BY A TEST: NOTE ${x} — its test`, 'm'));
    const log = path.join(f.notes, `note-red-N${x}.log`);
    assert.equal(f.saved()[x - 1].log, log.replace(/\\/g, '/'));
    assert.match(fs.readFileSync(log, 'utf8'), /RED-PROOF: RED ✓/);
  }
  assert.equal(f.git('status', '--porcelain'), before, 'the work folder is not touched');
});

test('three notes with mixed results: each is judged alone; one that is not red neither blocks nor credits another', () => {
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...crashes('keeps the tax')] } });
  f.save(2, 3, 9);
  const args = ['--red', 'N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the label', '--red', 'N3', '--test', 'keeps the tax', '--notes', f.notes];
  const r = run(args);
  assert.equal(f.ran().length, 2, f.ran().join(', '));
  assert.deepEqual(f.saved().map((x) => [x.notes, x.tests]), [[[9], ['earlier']], [[1], [FULL('keeps the total')]]], 'N1 is credited; the older runs of N2 and N3 are undone; N9 was not named');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^CONFIRMED BY A TEST: NOTE 1 — /m);
  assert.match(r.stdout, /^NOTE 2: NOT RED — its test passes on the reviewed code; /m);
  assert.match(r.stdout, /^NOT RED: NOTE 2 — no test named "keeps the label" failed on the reviewed code/m);
  assert.match(r.stdout, /^NOT RED: NOTE 3 — /m);
  assert.doesNotMatch(r.stdout, /^NOTE 3: NOT RED — its test passes/m, 'its test crashed there: it did not pass');
  assert.match(r.stdout, /^NEXT: correct the tests of NOTES 2, 3, then run this same command again: it proves all 3 notes in one run\.$/m);
});

// The proof tool's own rule, the same for one note: one setup failure on the reviewed code stops the whole proof. No note is
// credited then, and none is told that its test did not fail.
test('a setup failure of one note\'s test stops the proof: no note is credited or blamed, and the lines say why', () => {
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...crashes('keeps the tax', 'TypeError: x is not a function')] } });
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the tax', '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(f.saved(), null);
  for (const x of [1, 2]) assert.match(r.stdout, new RegExp(`^NOT RED: NOTE ${x} — the proof tool stopped at a setup failure of the test\\(s\\) marked ✗ setup above, so no test is judged`, 'm'));
  assert.match(r.stdout, /^\s+✗ setup\s+app\.test\.cjs > app > keeps the tax — TypeError/m);
});

test('a cut failure list credits the note it names and neither credits nor blames the note it does not name', () => {
  const others = Array.from({ length: 11 }, (_, i) => asserts('other ' + (i + 1))).flat();
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...others, ...asserts('keeps the tax')] } });
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the tax', '--notes', f.notes]);
  assert.deepEqual((f.saved() || []).map((x) => x.notes), [[1]], r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^NOT RED: NOTE 2 — .*the proof names only 12 of 13 failing tests\)/m);
  assert.doesNotMatch(r.stdout, /its test passes on the reviewed code/);
});

test('two sides, no side named: a side runs once, only for the notes no earlier side proved', () => {
  const f = fixture({ sides: ['page', 'server', 'jobs'], fails: { page: asserts('shows the total'), server: asserts('saves the total'), jobs: asserts('sends the total') } });
  const r = run(['--red', 'N1', '--test', 'saves the total', '--red', 'N2', '--test', 'shows the total', '--notes', f.notes]);
  assert.deepEqual(f.ran().slice().sort(), ['page fixed', 'page old', 'server fixed', 'server old'], 'the third side has no note left');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED RUN: NOTES 1, 2 \(side page\)/m);
  assert.match(r.stdout, /^RED RUN: NOTE 1 \(side server\)/m);
  assert.deepEqual(f.saved().map((x) => [x.notes, x.tests]), [[[1], [FULL('saves the total')]], [[2], [FULL('shows the total')]]]);
  assert.match(fs.readFileSync(path.join(f.notes, 'note-red-N2.log'), 'utf8'), /shows the total/, 'the log of the side that proved N2');
});

test('two sides, each note with its side: a test runs only on its own side', () => {
  const fails = { page: asserts('shows the total'), server: asserts('saves the total') };
  const f = fixture({ sides: ['page', 'server'], fails });
  const r = run(['--red', 'N1@server', '--test', 'saves the total', '--red', 'N2@page', '--test', 'shows the total', '--notes', f.notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED RUN: NOTE 2 \(side page\)/m);
  assert.match(r.stdout, /^RED RUN: NOTE 1 \(side server\)/m);
  assert.equal(f.ran().length, 4);
  // A side no note belongs to does not run; a test of another side proves nothing.
  const g = fixture({ sides: ['page', 'server'], fails });
  const s = run(['--red', 'N1@server', '--test', 'saves the total', '--red', 'N2@server', '--test', 'shows the total', '--notes', g.notes]);
  assert.equal(s.status, 1, s.stdout + s.stderr);
  assert.deepEqual(g.ran().slice().sort(), ['server fixed', 'server old']);
  assert.deepEqual(g.saved().map((x) => x.notes), [[1]]);
});

test('the fix, a test, a new file or the pin changes while it runs: no note is credited, one note or several', () => {
  const write = (file, text) => `fs.writeFileSync(path.join(R, ${JSON.stringify(file)}), ${JSON.stringify(text)});`;
  const pinNow = "const p = path.join(N, 'review-pin.json'), j = JSON.parse(fs.readFileSync(p)); j.pins.push({ ...j.pins[0], commit: 'a'.repeat(40) }); fs.writeFileSync(p, JSON.stringify(j));";
  const fails = { node: [...asserts('keeps the total'), ...asserts('keeps the tax')] };
  for (const [what, during, named] of [
    ['the fix file', write('app.cjs', 'module.exports = 2; // edited\n'), 'app.cjs'],
    ['a test file', write('app.test.cjs', "describe('app', () => {});\n"), 'app.test.cjs'],
    ['a new file', write('new.cjs', '1;\n'), 'new.cjs'],
    ['a file that did not differ from the reviewed code', write('check.cjs', 'process.exit(0);\n'), 'check.cjs'],
    ['the pin', pinNow, 'the review pin'],
  ]) {
    const f = fixture({ fails, during });
    f.save(1, 9);
    const r = run(['--red', 'N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the tax', '--notes', f.notes]);
    assert.deepEqual(f.saved().map((x) => x.notes), [[9]], `${what}: nothing credited, the older run of N1 is undone\n${r.stdout}${r.stderr}`);
    assert.equal(r.status, 1, what);
    assert.ok(r.stdout.includes(`NOT COUNTED: NOTES 1, 2 — ${named} changed while the red run was going`), r.stdout);
    assert.doesNotMatch(r.stdout, /CONFIRMED BY A TEST/);
  }
  const one = fixture({ fails, during: write('app.cjs', 'module.exports = 2; // edited\n') });
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--notes', one.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(one.saved(), null);
});

test('no change of the code: the same bytes committed meanwhile, and a notes folder inside the repository', () => {
  const fails = { node: asserts('keeps the total') };
  const commit = "require('child_process').execFileSync('git', ['commit', '-qam', 'the fix'], { cwd: R, windowsHide: true });";
  for (const f of [fixture({ fails, during: commit }), fixture({ fails, inside: true })]) {
    const r = run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(f.saved().map((x) => x.notes), [[1]]);
  }
});

test('the one-note form: the options in any order, several titles, --side, and a title that is an option word', () => {
  const f = fixture({ sides: ['page', 'server'], fails: { page: asserts('--local'), server: asserts('--local') } });
  const r = run(['--test', 'no such test', '--notes', f.notes, '--side', 'server', '--test', '--local', '--red', 'N1']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(f.ran().slice().sort(), ['server fixed', 'server old']);
  assert.match(r.stdout, /^RED RUN: NOTE 1 — the reviewed code/m);
  assert.deepEqual(f.saved().map((x) => [x.notes, x.tests]), [[[1], [FULL('--local')]]]);
  assert.doesNotMatch(r.stdout, /^NEXT: /m);
});

test('a title with spaces, quotes, Arabic letters, or one that looks like an option stays with its own note', () => {
  const titles = ['shows «المدير» as "manager" — it\'s the $HOME role [ar]', '--side server prints the help', '--red N9 --test keeps the tax'];
  const f = fixture({ fails: { node: [...asserts(titles[0]), ...asserts(titles[1])] } });
  const r = run([...titles.flatMap((t, i) => ['--red', 'N' + (i + 1), '--test', t]), '--notes', f.notes]);
  assert.deepEqual((f.saved() || []).map((x) => [x.notes, x.tests]), [[[1], [FULL(titles[0])]], [[2], [FULL(titles[1])]]], r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^NOT RED: NOTE 3 — /m);
});

test('a call that cannot be read is refused whole: nothing runs and nothing is saved', () => {
  const f = fixture({ sides: ['page', 'server'], fails: { page: asserts('a'), server: asserts('b') } });
  f.save(1);
  const was = JSON.stringify(f.saved());
  for (const [why, args] of [
    [/each --test belongs to the --red before it/, ['--test', 'a', '--red', 'N1', '--red', 'N2', '--test', 'b']],
    [/: NOTE 1 has none/, ['--red', 'N1', '--red', 'N2', '--test', 'a', '--test', 'b']],
    [/: NOTE 2 has none/, ['--red', 'N1', '--test', 'a', '--red', 'N2', '--test', '<the title of its test>']],
    [/NOTE 1 is given twice/, ['--red', 'N1', '--test', 'a', '--red', 'NOTE 1', '--test', 'b']],
    [/--side is for one note: .*--red N1@<side>/, ['--red', 'N1', '--test', 'a', '--side', 'page', '--red', 'N2', '--test', 'b']],
    [/name the side of NOTE 1 once/, ['--red', 'N1@page', '--test', 'a', '--side', 'server']],
    [/no side api with a test command in the task \(page, server\)/, ['--red', 'N1@page', '--test', 'a', '--red', 'N2@api', '--test', 'b']],
    [/the --test of NOTE 1 is '--local', an option of this tool/, ['--red', 'N1', '--test', '--local', '--red', 'N2', '--test', 'b']],
    [/Unknown or empty option: N2/, ['--red', 'N1', '--test', '--red', 'N2', '--test', 'b']],
    [/not 'N1,N2'/, ['--red', 'N1,N2', '--test', 'a', '--red', 'N3', '--test', 'b']],
  ]) {
    const r = run([...args, '--notes', f.notes]);
    assert.equal(r.status, 2, args.join(' ') + '\n' + r.stdout + r.stderr);
    assert.match(r.stderr, why);
  }
  assert.deepEqual(f.ran(), []);
  assert.equal(JSON.stringify(f.saved()), was);
});

// ---- the printed step and the readers of the command ----
const step = (text) => /^RED RUN — (NOTES? [\d, ]+)(?: ha(?:s|ve) no red run on the reviewed code)? \((.*)\): node (\S+note-check\.mjs .+)$/m.exec(text);

test('notes.mjs answer prints one command for every fixed note with no red run, those of earlier answers too; it runs as printed', () => {
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...asserts('keeps the tax')] } });
  const report = path.join(f.notes, 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: FAIL', '', 'NOTES:', ...[1, 2, 3].map((i) => `Gap | src/a${i}.ts:${i} | input ${i} | is not read`), 'END NOTES', ''].join('\n'));
  const answer = (x) => run(['answer', '--fixed', 'N' + x, '--what', `a${x}.ts reads the input now; a${x}.test.ts checks it`, '--reports', report, '--notes', f.notes], 'notes.mjs');
  assert.equal(step(answer(1).stderr)[1], 'NOTE 1');
  const second = answer(2).stderr, line = step(second);
  assert.equal(line && line[1], 'NOTES 1, 2', second);
  assert.equal(second.match(/^RED RUN — /gm).length, 1);
  assert.equal((line[3].match(/--red N\d+ --test "<the title of its test>"/g) || []).length, 2);
  // Filled in, the printed line is one plain call that proves both.
  const titles = ['keeps the total', 'keeps the tax'];
  const words = line[3].replace(/<the title of its test>/g, () => titles.shift()).match(/"[^"]*"|\S+/g).map((w) => w.replace(/^"|"$/g, ''));
  const r = spawnSync(process.execPath, words, { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(f.ran().length, 2);
  assert.equal(step(answer(3).stderr)[1], 'NOTE 3', 'the proved notes are not named again');
  // A new pin: the notes of the earlier one are not named.
  const pins = path.join(f.notes, 'review-pin.json'), j = JSON.parse(fs.readFileSync(pins, 'utf8'));
  j.pins.push({ ...j.pins[0], commit: 'b'.repeat(40) });
  fs.writeFileSync(pins, JSON.stringify(j));
  assert.equal(step(answer(2).stderr)[1], 'NOTE 2');
});

test('the printed step names the sides of the task when it has several', async () => {
  const { redStep } = await import('../scripts/note-check.mjs');
  const f = fixture({ sides: ['page', 'server'] });
  const text = redStep ? redStep(f.notes, [4, 7]) : '';
  assert.match(text, /^RED RUN — NOTES 4, 7 \(one run for all of them, .*; a note whose test belongs to one side: --red N4@<side> \(page, server\)\): node /);
});

test('the guards read one command for several notes as one red run: a pass when all are proved, no real failure when one is not red', () => {
  const scan = createRequire(import.meta.url)(path.join(here, '..', '..', '..', 'hooks', 'lib', 'transcript-scan.js'));
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...asserts('keeps the tax')] } });
  let k = 0;
  const read = (second) => {
    const args = ['--red', 'N1', '--test', 'keeps the total', '--red', 'N2', '--test', second, '--notes', f.notes];
    const r = run(args);
    const command = ['node', path.join(scripts, 'note-check.mjs').replace(/\\/g, '/'), ...args].map((w) => (/[\s\\]/.test(w) ? `"${w.replace(/\\/g, '/')}"` : w)).join(' ');
    assert.equal(scan.hasVerify(command), true, command);
    const at = (s) => new Date(Date.UTC(2026, 11, 22, 7, 0, s)).toISOString();
    const file = path.join(f.dir, `log${++k}.jsonl`);
    fs.writeFileSync(file, [
      { type: 'user', cwd: f.repo, message: { role: 'user', content: 'go' }, timestamp: at(0) },
      { type: 'assistant', cwd: f.repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] }, timestamp: at(1) },
      { type: 'user', cwd: f.repo, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: r.status !== 0, content: (r.status ? `Exit code ${r.status}\n` : '') + r.stdout }] }, timestamp: at(2) },
    ].map((x) => JSON.stringify(x) + '\n').join(''));
    return { status: r.status, res: scan.scanTranscript(file) };
  };
  const mixed = read('keeps the label');
  assert.equal(mixed.status, 1);
  assert.ok(mixed.res.lastFailedVerify > 0, 'the push guard counts it until the same command passes');
  assert.equal(mixed.res.lastFailedVerifyStop, -1, 'no failed check for the stop gate');
  const both = read('keeps the tax');
  assert.equal(both.status, 0);
  assert.equal(both.res.lastFailedVerify, -1);
  assert.ok(both.res.lastVerify > 0, 'one passing test run');
});
