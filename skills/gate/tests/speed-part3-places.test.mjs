// 2026-12-07 (owner, Sanad speed part 3): the places list in test 9 had 46 places at the plan and 12 and 13 opened
// again after each change, each closed by hand; and two places the search had found kept the ticket's fault ("for a
// separate PR"). Task 2: a place the change touched, with a test tagged [P<n>], closes by itself, and after a change
// only new places open. Task 4: a place is never put off to another PR; `keep: <what fixing it breaks>` is the one way
// to leave one, and it is printed for the plan.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'places.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp3p-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });

const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true });
const SVC = (body) => `import { roleWord } from './rules';\nexport function save(a) {\n${body}  return 0;\n}\nexport function other(a) {\n  return roleWord(a);\n}\n`;

// A repo with a base commit; the list lives in a notes folder with task.json naming that base.
function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write('src/rules.ts', "export function roleWord(r) { return r; }\n");
  write('src/svc.ts', SVC('  const w = roleWord(a);\n'));
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, base }));
  const out = path.join(notes, 'places.md');
  return { repo, git, write, base, notes, out };
}
const rowOf = (out, where) => fs.readFileSync(out, 'utf8').split(/\r?\n/).find((l) => /^P\d+/.test(l) && l.includes(where));
const numOf = (out, where) => /^P(\d+)/.exec(rowOf(out, where))[1];
// Every place but those of save and other gets C1 (the definition, the import line).
const fillRest = (out) => { for (const l of fs.readFileSync(out, 'utf8').split(/\r?\n/)) { const m = /^P(\d+) .* · src\/(\S+) · (\S+) · lines/.exec(l); if (m && !(m[2] === 'svc.ts' && ['save', 'other'].includes(m[3]))) fill(out, m[1], 'C1'); } };
const fill = (file, n, outcome) => {
  const text = fs.readFileSync(file, 'utf8').replace(new RegExp(`^(P${n}(?: \\((?:new|gone|changed)\\))? · .*?→).*$`, 'm'), `$1 ${outcome}`);
  fs.writeFileSync(file, text);
};

test('task 2: a place the change touched, with a changed test tagged [P<n>], closes by itself; the base comes from task.json', () => {
  const { repo, write, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  // The change touches save (a new line inside it) and not other; one test is tagged for save, one for other.
  write('src/svc.ts', SVC('  const w = roleWord(a);\n  if (!w) return 1;\n'));
  write('src/svc.test.ts', `it('[P${save}] save shows the word', () => {});\nit('[P${other}] other', () => {});\n`);
  const r = run(['--refresh', out, '--check', out]);
  assert.match(r.stdout, /^AUTO: 1 place\(s\) closed by the tool/m, r.stdout);
  assert.equal(rowOf(out, 'src/svc.ts · save'), `P${save} · roleWord · src/svc.ts · save · lines 3 → auto: changed here, test [P${save}] in src/svc.test.ts`);
  // other is tagged but untouched: it still waits for the builder.
  assert.ok(r.stdout.split(/\r?\n/).includes(`OPEN: P${other} · roleWord · src/svc.ts · other`), r.stdout);
  assert.match(r.stdout, /closed by the tool \(changed here, tagged test\)/, r.stdout);
});

test('task 2: an untagged change, or a typed auto: with no tagged test, stays open', () => {
  const { repo, write, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const save = numOf(out, 'src/svc.ts · save');
  write('src/svc.ts', SVC('  const w = roleWord(a);\n  if (!w) return 1;\n'));
  write('src/svc.test.ts', "it('save shows the word', () => {});\n");
  let r = run(['--refresh', out, '--check', out]);
  assert.ok(r.stdout.split(/\r?\n/).includes(`OPEN: P${save} · roleWord · src/svc.ts · save`), r.stdout);
  // An auto: outcome typed by hand is proved again, and fails.
  fill(out, save, 'auto: changed here, test [P99] in x.test.ts');
  r = run(['--check', out]);
  assert.equal(r.status, 1, r.stdout);
  assert.ok(r.stdout.includes(`OPEN: P${save} · roleWord · src/svc.ts · save — its auto close no longer holds`), r.stdout);
  // --close never writes an auto: outcome.
  assert.equal(run(['--close', out, '--set', `P${save}=auto: changed here, test [P${save}] in a.test.ts`]).status, 2);
});

test('task 2: after a change only new places open — a C<n> place keeps its outcome; a new place opens', () => {
  const { repo, write, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fillRest(out); fill(out, save, 'C1'); fill(out, other, 'none: other only passes the value on, unchanged');
  assert.equal(run(['--refresh', out, '--check', out]).status, 0);
  // A changed use line inside save, and a new function that uses the word.
  write('src/svc.ts', SVC("  const w = roleWord(a ?? 'none');\n") + 'export function third(a) { return roleWord(a); }\n');
  const r = run(['--refresh', out, '--check', out]);
  assert.equal(rowOf(out, 'src/svc.ts · save'), `P${save} · roleWord · src/svc.ts · save · lines 3 → C1`);
  const lines = r.stdout.split(/\r?\n/).filter((l) => l.startsWith('OPEN: '));
  assert.deepEqual(lines.map((l) => / · (\w+)(?: —|$)/.exec(l)[1]), ['third'], r.stdout);
});

test('task 4: an outcome that puts a place off to another PR is refused; keep: <what it breaks> is the one way to leave it, printed for the plan', () => {
  const { repo, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fillRest(out);
  for (const words of ['none: the view-as strip has the same word, fix in a separate PR', 'none: follow-up ticket for the export', 'none: out of scope for this ticket, later', 'none: not in this PR, the owner decides']) {
    fill(out, save, words); fill(out, other, 'C1');
    const r = run(['--check', out]);
    assert.equal(r.status, 1, words + '\n' + r.stdout);
    assert.ok(r.stdout.includes(`OPEN: P${save} · roleWord · src/svc.ts · save — a place the search found is fixed in this task`), r.stdout);
  }
  // --close refuses it too.
  assert.equal(run(['--close', out, '--set', `P${save}=none: move it to another PR please`]).status, 2);
  // keep: closes it and is named for the plan.
  fill(out, save, 'keep: the export file format is read by the payroll import, a new word breaks it');
  const r = run(['--check', out]);
  assert.equal(r.status, 0, r.stdout);
  assert.ok(r.stdout.split(/\r?\n/).includes(`KEEP: P${save} · roleWord · src/svc.ts · save — the export file format is read by the payroll import, a new word breaks it (show this line in the plan, before code)`), r.stdout);
  // A short keep: reason is refused.
  fill(out, save, 'keep: breaks');
  assert.equal(run(['--check', out]).status, 1);
  // A plain none: reason with no putting-off word still closes.
  fill(out, save, 'none: save only passes the value through, no text is shown');
  assert.equal(run(['--check', out]).status, 0);
});

test('task 2: a caller that reads the list itself (the review brief) sees the tool\'s auto close as closed', async () => {
  const { repo, write, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fillRest(out); fill(out, other, 'C1');
  write('src/svc.ts', SVC('  const w = roleWord(a);\n  if (!w) return 1;\n'));
  write('src/svc.test.ts', `it('[P${save}] save', () => {});\n`);
  assert.equal(run(['--refresh', out, '--check', out]).status, 0);
  const places = await import(pathToFileURL(script).href);
  const r = places.checkPlaces(places.readPlaces(out), { checkCount: 1 });
  assert.equal(r.ok, true, r.text);
});

test('task 4: an OUTSIDE PR line of the second look that points into a place closed as none: is open until that place is fixed, kept, or named another fault', async () => {
  const { repo, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fill(out, save, 'C1');
  fill(out, other, 'none: other already shows the word with its own key');
  const places = await import(pathToFileURL(script).href);
  const sib = await import(pathToFileURL(path.join(scripts, 'siblings.mjs')).href);
  const outside = ['src/svc.ts:6 — other shows the English word: the same fault, the ticket names only save'];
  const check = () => sib.checkSiblings({ rows: [], none: true, jobs: [], jobNone: true, outside }, { places: places.readPlaces(out) });
  let r = check();
  assert.equal(r.ok, false, r.text);
  assert.ok(r.text.split('\n').some((l) => l.startsWith(`OPEN: OUTSIDE src/svc.ts:6 — the second look found a fault in P${other} (other)`)), r.text);
  // A line in a place that a check line covers is fine when it names another fault (it goes to the end list).
  // 2026-12-08 (owner, last fix part 2, A2 wins): "A place with the ticket's own fault is part of the ticket, never
  // outside", so a line there that does not say "other fault —" is the ticket's fault and is open (last2-plan-places A2.4).
  assert.equal(sib.checkSiblings({ rows: [], none: true, jobs: [], jobNone: true, outside: ['src/svc.ts:3 — other fault — a different fault in save'] }, { places: places.readPlaces(out) }).ok, true);
  assert.equal(sib.checkSiblings({ rows: [], none: true, jobs: [], jobNone: true, outside: ['src/svc.ts:3 — a different fault in save'] }, { places: places.readPlaces(out) }).ok, false);
  // Named another fault: closed.
  fill(out, other, 'none: other fault — the name fallback, not the role word');
  r = check();
  assert.equal(r.ok, true, r.text);
  // 2026-12-08 (owner, last fix part 2, A2 wins over this test's 2026-12-07 "fixed here or kept: closed"): fixed here or
  // kept, the place has the ticket's fault and is part of the ticket, so its OUTSIDE line is false: it stays open until
  // the line is taken out of the OUTSIDE list.
  for (const o of ['C1', 'keep: the payroll export reads this word, changing it breaks the import']) {
    fill(out, other, o);
    r = check();
    assert.equal(r.ok, false, o + '\n' + r.text);
    assert.ok(r.text.includes('take the line out of the OUTSIDE list of siblings.md'), o + '\n' + r.text);
  }
  assert.equal(sib.checkSiblings({ rows: [], none: true, jobs: [], jobNone: true, outside: [] }, { places: places.readPlaces(out) }).ok, true, 'the line taken out: closed');
});

// Codex review of the release (2026-12-07): four wrong passes, one test each.
test('review: a [P<n>] tag counts only in a test title, never in a comment or a helper', () => {
  const { repo, write, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fill(out, other, 'C1');
  write('src/svc.ts', SVC('  const w = roleWord(a);\n  if (!w) return 1;\n'));
  write('tests/helpers.ts', `// a helper for [P${save}]\nexport const label = "[P${save}]";\n`);
  const r = run(['--refresh', out, '--check', out]);
  assert.equal(r.status, 1, r.stdout);
  assert.ok(r.stdout.split(/\r?\n/).includes(`OPEN: P${save} · roleWord · src/svc.ts · save`), r.stdout);
  assert.doesNotMatch(r.stdout, /^AUTO:/m);
});

test('review: a deleted line next to a file-level use is no change of that use', () => {
  const { repo, git, write, out, notes } = fixture();
  write('src/svc.ts', '// header\n' + SVC('  const w = roleWord(a);\n'));
  git('add', '-A'); git('commit', '-qm', 'header');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, base: git('rev-parse', 'HEAD') }));
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const fileRow = fs.readFileSync(out, 'utf8').split(/\r?\n/).find((l) => /^P\d+ .* · src\/svc\.ts · \(file\)/.test(l));
  assert.ok(fileRow, 'the import line is a file-level place');
  const n = /^P(\d+)/.exec(fileRow)[1];
  fill(out, n, '');
  for (const fn of ['save', 'other']) fill(out, numOf(out, `src/svc.ts · ${fn}`), 'C1');
  write('src/svc.ts', SVC('  const w = roleWord(a);\n'));
  write('src/svc.test.ts', `it('[P${n}] the import', () => {});\n`);
  const r = run(['--refresh', out, '--check', out]);
  assert.doesNotMatch(r.stdout, /^AUTO:/m, r.stdout);
  assert.ok(r.stdout.split(/\r?\n/).some((l) => l.startsWith(`OPEN: P${n} `)), r.stdout);
});

test('review: a PR or ticket number, or "will be fixed", puts a place off too', () => {
  const { repo, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fill(out, other, 'C1');
  for (const words of ['none: export has the same wrong word and will be fixed in PR #123', 'none: tracked in ticket 4512', 'none: the strip is #812']) {
    fill(out, save, words);
    const r = run(['--check', out]);
    assert.equal(r.status, 1, words + '\n' + r.stdout);
    assert.ok(r.stdout.includes(`OPEN: P${save} · roleWord · src/svc.ts · save — a place the search found is fixed in this task`), r.stdout);
  }
});

test('review: an OUTSIDE line keeps the function it was recorded in, so lines added above it do not let it pass', async () => {
  const { repo, write, out } = fixture();
  run(['--repo', repo, '--names', 'roleWord', '--out', out]);
  fillRest(out);
  const save = numOf(out, 'src/svc.ts · save'), other = numOf(out, 'src/svc.ts · other');
  fill(out, save, 'C1');
  fill(out, other, 'none: other already shows the word with its own key');
  const sib = await import(pathToFileURL(path.join(scripts, 'siblings.mjs')).href);
  const places = await import(pathToFileURL(script).href);
  const body = 'src/svc.ts:6 — other shows the English word: the same fault';
  // Recorded with its function; the stored line survives a write and a read of the list.
  const text = sib.renderSiblings({ brief: 'b', report: 'r', recorded: 'now', rows: [], outside: [body], outsideHolds: { [body]: 'other' } });
  const parsed = sib.parseSiblings(text);
  assert.deepEqual(parsed.outsideHolds, { [body]: 'other' });
  // Four lines go in above it (inside save); line 6 is now in save, and other is not fixed.
  write('src/svc.ts', SVC('  const w = roleWord(a);\n  // one\n  // two\n  // three\n  // four\n'));
  run(['--refresh', out]);
  const r = sib.checkSiblings({ rows: [], none: true, jobs: [], jobNone: true, outside: [body], outsideHolds: parsed.outsideHolds }, { places: places.readPlaces(out) });
  assert.equal(r.ok, false, r.text);
  assert.ok(r.text.split('\n').some((l) => l.startsWith(`OPEN: OUTSIDE src/svc.ts:6 — the second look found a fault in P${other} (other)`)), r.text);
});
