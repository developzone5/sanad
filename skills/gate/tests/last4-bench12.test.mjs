// 2026-12-09 (owner, sanad-last-4): test 12's report (bench12/sanad/RESULT.md), problems 1 to 7. One test per item, each
// failing on the old copy (a479251); fixtures only, in this test's own temp folder; no time limit.
// Item 1 (problem 5): a round call in a form the push guard does not credit is refused at once, with the form to use.
// Item 2 (problem 4): the fix-file list follows the task: the files a fix round changes are added by the round itself.
// Item 3 (problem 3): hooks/tests/last4-script-fix.test.mjs (the scanner).
// Item 4 (problem 7): the test writer's brief: every new test fails on the old code; an unchanged-behavior check goes inside one.
// Item 5 (problem 1, end-list item 3): a dropped ticket line needs no Check line; an end-list note whose work is done is not asked.
// Item 6 (problem 2): a touched place closes through a [C<k>] test that loads its file; the round checks places before pre-review.
// Item 7 (problem 6): `notes.mjs decide --kind design --words go` works when "go" is the owner's whole message.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as sanad from '../scripts/sanad.mjs';
import * as notesTool from '../scripts/notes.mjs';
import { STEPS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const skillsRoot = path.join(here, '..', '..', '..');   // the folder that holds skills/, agents/ and codex/
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-last4-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });
delete process.env.SANAD_PROJECTS_DIR;
const slash = (p) => String(p).replace(/\\/g, '/');
let cases = 0;
function repoOf(files) {
  const repo = path.join(root, 'repo-' + (++cases));
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  git('init', '-q', '-b', 'base'); git('config', 'core.autocrlf', 'false');
  for (const [n, t] of Object.entries(files)) write(n, t);
  git('add', '-A'); git('commit', '-qm', 'base');
  return { repo: fs.realpathSync.native(repo), git, write };
}
const row = (o) => JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n';

test('[item 1] a round call the session log shows with its output sent to a file is refused before anything runs, with the one form to use; the plain form runs', async () => {
  const { repo } = repoOf({ 'a.js': 'export const a = 1;\n' });
  const notes = path.join(root, 'notes-1');
  // 2026-12-10 (plugin PR): the push guard credits only this plugin's own scripts, by their absolute path, so the folder is
  // the real one (the round itself is a stand-in below: nothing of it runs).
  const installed = scripts;
  const plain = `node ${slash(installed)}/sanad.mjs round --repo ${slash(repo)} --notes ${slash(notes)}`;
  const log = (command) => {
    const file = path.join(root, `log-${++cases}.jsonl`);
    fs.writeFileSync(file, row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r1', name: 'Bash', input: { command, run_in_background: true } }] } })
      + row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'Command running in background with ID: bg1. Output is being written to: x' }] }, toolUseResult: { backgroundTaskId: 'bg1' } }));
    return file;
  };
  const start = async (command) => {
    const printed = [];
    let ran = false;
    const code = await sanad.roundWithRecord({ repo, notes, sessionLog: log(command), installedDir: installed }, (l) => printed.push(String(l)), async () => { ran = true; return 0; });
    return { code, ran, out: printed.join('\n') };
  };
  // Test 12's forms: the output sent to a scratch file, and a short path after cd with a filter after it.
  for (const [command, why] of [[`${plain} > ${slash(root)}/round.txt 2>&1`, 'its output is sent to a file'],
    [`cd ${slash(installed)} && node sanad.mjs round --repo ${slash(repo)} --notes ${slash(notes)} | tail -40`, 'its output goes through a filter (a pipe)']]) {
    const r = await start(command);
    assert.equal(r.ran, false, 'nothing ran: ' + command);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, new RegExp(`^ROUND REFUSED: nothing ran — ${why.replace(/[()]/g, '\\$&')}\\.`, 'm'));
    // The one form to use, whole, at the end of its ROUND FORM line.
    assert.ok(r.out.split('\n').some((l) => l.startsWith('ROUND FORM: ') && l.endsWith(`: ${plain}`)), r.out);
  }
  const ok = await start(plain);
  assert.equal(ok.ran, true, ok.out);
  assert.equal(ok.code, 0);
  // Review by Codex (2026-12-09, note 2): a quoted "round", or a redirect right after it, is found and refused too.
  for (const form of [`node ${slash(installed)}/sanad.mjs "round" --repo ${slash(repo)} --notes ${slash(notes)} > ${slash(root)}/r.txt`, `node ${slash(installed)}/sanad.mjs round>${slash(root)}/r.txt --repo ${slash(repo)} --notes ${slash(notes)}`]) {
    const quoted = await start(form);
    assert.equal(quoted.ran, false, form + '\n' + quoted.out);
    assert.match(quoted.out, /^ROUND REFUSED: nothing ran — its output is sent to a file\./m);
  }
});

test('[item 1] a round run from a copy the push guard never credits (a checkout) is not refused: the printed form would be the same (review by Codex, note 1)', async () => {
  const { repo } = repoOf({ 'a.js': 'export const a = 1;\n' });
  const notes = path.join(root, 'notes-1b');
  const log = (command) => {
    const file = path.join(root, `log-${++cases}.jsonl`);
    fs.writeFileSync(file, row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r1', name: 'Bash', input: { command, run_in_background: true } }] } })
      + row({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'Command running in background with ID: bg1. Output is being written to: x' }] }, toolUseResult: { backgroundTaskId: 'bg1' } }));
    return file;
  };
  const checkout = path.join(root, 'checkout-1', 'skills', 'gate', 'scripts');
  fs.mkdirSync(checkout, { recursive: true });
  for (const f of ['sanad.mjs', 'pre-review.mjs', 'evidence.mjs']) fs.writeFileSync(path.join(checkout, f), '');
  let ran = false;
  const out = [];
  const code = await sanad.roundWithRecord({ repo, notes, sessionLog: log(`node ${slash(checkout)}/sanad.mjs round --repo ${slash(repo)} --notes ${slash(notes)} > ${slash(root)}/r.txt`), installedDir: checkout }, (l) => out.push(String(l)), async () => { ran = true; return 0; });
  assert.equal(ran, true, out.join('\n'));
  assert.equal(code, 0);
});

test('[item 2] a fix round adds the product files it changed after the review to the side\'s fix-file list, so the proof\'s old-code copy is right without start', async () => {
  const { repo, git, write } = repoOf({ 'a.js': 'export const a = 1;\n' });
  const notes = path.join(root, 'notes-2');
  const lines = [];
  await sanad.main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => lines.push(l));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).sides.find((s) => s.name === 'page').fixFiles, ['a.js'], lines.join('\n'));
  git('checkout', '-q', '-b', 'feat');
  write('a.js', 'export const a = 2;\n'); git('commit', '-qam', 'fix');
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: git('rev-parse', 'HEAD'), at: new Date().toISOString() }] }));
  // The fix round: a product file changed, a new one, a test file and a doc.
  write('b.js', 'export const b = 1;\n'); write('b.test.js', 'test("[C1] b", () => {});\n'); write('NOTES.md', '# n\n');
  git('add', '-A'); git('commit', '-qm', 'fix round');
  write('c.js', 'export const c = 1;\n');   // not committed yet
  assert.deepEqual(sanad.followFixFiles(repo, notes, 'base'), [{ side: 'page', added: ['b.js', 'c.js'] }]);
  const side = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).sides.find((s) => s.name === 'page');
  assert.deepEqual(side.fixFiles, ['a.js', 'b.js', 'c.js']);
  assert.deepEqual(sanad.followFixFiles(repo, notes, 'base'), [], 'a second call adds nothing');
  // Review by Codex (2026-12-09, note 3): a file outside every side's folder goes to every side whose list was named.
  write('web/page.js', 'export const p = 1;\n'); write('shared/roles.js', 'export const r = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'two folders');
  const task = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8'));
  task.sides = [{ name: 'web', cwd: path.join(repo, 'web'), fixFiles: ['web/page.js'] }];
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify(task));
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: git('rev-parse', 'HEAD'), at: new Date().toISOString() }] }));
  write('shared/roles.js', 'export const r = 2;\n'); write('web/page.js', 'export const p = 2;\n');
  git('commit', '-qam', 'fix round 2');
  assert.deepEqual(sanad.followFixFiles(repo, notes, 'base'), [{ side: 'web', added: ['shared/roles.js'] }]);
});

// 2026-12-10 (plugin PR, Part 4): the asserts on the words of the brief item and of the two workers' files went (prose the
// worker reads; red-proof.mjs is the tool that refuses a test that passes on the old code, tested in its own files). What
// stays is what a launch acts on: the brief names the worker of the task's engine, by the name its agent tool takes, and
// carries the old-code item.
test('[item 4] the test writer\'s brief names the worker of the task\'s engine and its old-code item', () => {
  const step = STEPS.find((s) => s.id === 'tests-fix');
  const brief = (engine) => step.lines({ gate: 'G', repo: 'R', notes: 'N', base: 'origin/x', engine, ticket: '', sides: [] }, { lane: 'small', size: 'small', switches: {} }).map((l) => l.text).join('\n');
  assert.match(brief('claude'), /a sanad:sonnet-worker writes the tests/);
  // 2026-12-12 (Codex re-check PR 111 N2): the Codex worker runs on the daily model that models.mjs prints.
  assert.match(brief('codex'), /a sanad-worker, on the model that node \S+models\.mjs role worker --engine codex prints, writes the tests/);
  assert.doesNotMatch(brief('codex'), /sonnet-worker/);
  for (const engine of ['claude', 'codex']) assert.match(brief(engine), /\(6\) every new test must fail on the old code/, engine);
  // The agent the Claude line names is one this plugin ships.
  assert.ok(fs.existsSync(path.join(skillsRoot, 'agents', 'sonnet-worker.md')));
});

test('[item 5] a dropped ticket line needs no Check line in the coverage check, as in the ticket-lines check', () => {
  const dir = path.join(root, 'notes-5');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. The top bar shows the role in Arabic.\nT2. [dropped by the user: "not this ticket"] The export shows the role in Arabic.\n');
  fs.writeFileSync(path.join(dir, 'check.md'), '[T1] the top bar shows the Arabic role word\n');
  const run = () => spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--coverage', '--lines', path.join(dir, 'lines.md'), '--check', path.join(dir, 'check.md')], { encoding: 'utf8', windowsHide: true });
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /T2 has no Check line/);
  // A line that is not dropped still needs one.
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. The top bar shows the role in Arabic.\nT2. The export shows the role in Arabic.\n');
  const open = run();
  assert.equal(open.status, 1);
  assert.match(open.stdout, /^T2 has no Check line: /m);
});

test('[item 5] an end-list note whose file:line the fix round changed after the review is shown as done, not asked; the others are asked', () => {
  const body = (n, line = (i) => `line ${i}`) => Array.from({ length: 12 }, (_, i) => (i + 1 === n ? line(i + 1) : `line ${i + 1}`)).join('\n') + '\n';
  const { repo, git, write } = repoOf({ 'src/SettingsPage.test.tsx': body(0), 'src/Other.tsx': body(0) });
  const notes = path.join(root, 'notes-5b');
  fs.mkdirSync(notes, { recursive: true });
  let reviewed = git('rev-parse', 'HEAD');
  const pin = (...more) => fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: reviewed, at: new Date().toISOString() }, ...more] }));
  const recheck = () => ({ kind: 'recheck', commit: git('rev-parse', 'HEAD'), at: new Date().toISOString() });
  pin();
  write('src/SettingsPage.test.tsx', body(4, (i) => `line ${i} changed`));   // the fix round changed the test N8 names (line 3, within 3 lines)
  git('commit', '-qam', 'fix round');
  const list = [
    { n: 8, state: 'end-list', kind: 'Gap', text: 'Gap | SettingsPage.test.tsx:3 | the test unmounts before the switch | assert after the switch' },
    { n: 9, state: 'end-list', kind: 'Gap', text: 'Gap | src/Other.tsx:3 | the page keeps the English word | translate it' },
    { n: 10, state: 'end-list', kind: 'Gap', text: 'Gap | src/SettingsPage.test.tsx:11 | far from the change | x' },
  ];
  // Review by Codex (2026-12-09, note 5): a change no re-check read is no sign the work is done.
  assert.equal(notesTool.endListDone(notes, list, repo).size, 0, 'no re-check after the review');
  pin(recheck());
  const done = notesTool.endListDone(notes, list, repo);
  assert.deepEqual([...done.keys()], [8]);
  assert.match(done.get(8), /^git shows a code line near src\/SettingsPage\.test\.tsx:3 changed after the review \([0-9a-f]{12}\), read by the re-check \([0-9a-f]{12}\)$/);
  const { ask, closed } = notesTool.askList(list, [], new Map(), [], false, done);
  assert.deepEqual(closed.map((x) => x.n), [8]);
  assert.deepEqual(ask.map((x) => x.n), [9, 10]);
  // A comment line changed near the note's line is no sign either (note 5): the reviewed code has a comment at line 4,
  // and the fix round rewords only that comment.
  write('src/SettingsPage.test.tsx', body(4, () => '// the old note')); git('commit', '-qam', 'a comment');
  reviewed = git('rev-parse', 'HEAD');
  write('src/SettingsPage.test.tsx', body(4, () => '// the new note')); git('commit', '-qam', 'a comment only');
  pin(recheck());
  assert.equal(notesTool.endListDone(notes, list, repo).size, 0, 'a comment only');
  // No pin: every note is asked, as before.
  fs.rmSync(path.join(notes, 'review-pin.json'));
  assert.equal(notesTool.endListDone(notes, list, repo).size, 0);
});

test('[item 6] a place the change touched closes through an added [C<k>] test that imports its file; a mock, or an untouched place, stays open', () => {
  const SVC = (body) => `import { roleWord } from './rules';\nexport function save(a) {\n${body}  return 0;\n}\nexport function other(a) {\n  return roleWord(a);\n}\n`;
  const { repo, git, write } = repoOf({ 'src/rules.ts': 'export function roleWord(r) { return r; }\n', 'src/svc.ts': SVC('  const w = roleWord(a);\n') });
  const base = git('rev-parse', 'HEAD');
  const notes = path.join(root, 'notes-6');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, base }));
  const out = path.join(notes, 'places.md');
  const places = (args) => spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(places(['--repo', repo, '--names', 'roleWord', '--out', out]).status, 0);
  const rowOf = (where) => fs.readFileSync(out, 'utf8').split(/\r?\n/).find((l) => /^P\d+/.test(l) && l.includes(where));
  // Every place but save's and other's is closed by hand (the definition, the import line).
  for (const l of fs.readFileSync(out, 'utf8').split(/\r?\n/)) {
    const m = /^P(\d+) .* · src\/(\S+) · (\S+) · lines/.exec(l);
    if (m && !(m[2] === 'svc.ts' && ['save', 'other'].includes(m[3]))) assert.equal(places(['--close', out, '--set', `P${m[1]}=C1`]).status, 0);
  }
  const save = /^P(\d+)/.exec(rowOf('src/svc.ts · save'))[1];
  write('src/svc.ts', SVC('  const w = roleWord(a);\n  if (!w) return 1;\n'));
  // A mock replaces the file: it loads nothing.
  write('src/svc.test.ts', "vi.mock('./svc');\nit('[C1] save shows the word', () => {});\n");
  let r = places(['--refresh', out, '--check', out]);
  assert.ok(r.stdout.split(/\r?\n/).includes(`OPEN: P${save} · roleWord · src/svc.ts · save`), r.stdout);
  write('src/svc.test.ts', "import { save } from './svc';\nit('[C1] save shows the word', () => { save(1); });\n");
  r = places(['--refresh', out, '--check', out]);
  assert.equal(rowOf('src/svc.ts · save'), `P${save} · roleWord · src/svc.ts · save · lines 3 → auto: changed here, test [C1] in src/svc.test.ts loads src/svc.ts`);
  // other is not touched by the change: it stays open, listed before the checks.
  assert.match(r.stdout, /^OPEN: P\d+ · roleWord · src\/svc\.ts · other/m);
  // Review by Codex (2026-12-09, note 6): the import must name the place's own file, not another file of the same name.
  write('src/svc.test.ts', "import { save } from './admin/svc';\nit('[C1] save shows the word', () => { save(1); });\n");
  write('src/admin/svc.ts', 'export function save() { return 1; }\n');
  r = places(['--refresh', out, '--check', out]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, new RegExp(`P${save}\\b.*its auto close no longer holds`), r.stdout);
});

test('[item 6] loadsFile counts an import only when it names the place\'s own file (review by Codex, note 6)', async () => {
  const { loadsFile } = await import('../scripts/places.mjs');
  const t = (name, text) => ({ name, tag: 'C1', text });
  assert.equal(loadsFile(t('src/svc.test.ts', "import { save } from './svc';"), 'src/svc.ts'), true);
  assert.equal(loadsFile(t('tests/svc.test.ts', "import { save } from '../src/svc.js';"), 'src/svc.ts'), true);
  assert.equal(loadsFile(t('src/a.test.ts', "import { save } from '@/public/svc';"), 'src/public/svc.ts'), true);
  assert.equal(loadsFile(t('src/a.test.ts', "import r from './roles';"), 'src/roles/index.ts'), true);
  assert.equal(loadsFile(t('src/svc.test.ts', "import { save } from './admin/svc';"), 'src/public/svc.ts'), false);
  assert.equal(loadsFile(t('src/a.test.ts', "import { save } from '@/admin/svc';"), 'src/public/svc.ts'), false);
  assert.equal(loadsFile(t('src/a.test.ts', "import { save } from '@/svc';"), 'src/svc.ts'), false, 'one name after an alias could be any file');
  assert.equal(loadsFile(t('src/a.test.ts', "import svc from 'svc';"), 'src/svc.ts'), false, 'a package name');
});

test('[item 6] a task started without --base: the checks that read the places list take the integration branch, as the printed steps do', async () => {
  const { taskBase } = await import('../scripts/places.mjs');
  const { repo, git } = repoOf({ 'a.js': 'export const a = 1;\n' });
  const notes = path.join(root, 'notes-6b');
  fs.mkdirSync(notes, { recursive: true });
  const list = path.join(notes, 'places.md');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, base: '' }));
  // Review by Codex (2026-12-09, note 7): no base and no integration branch: origin/staging, as the printed steps use.
  assert.equal(taskBase(list), 'origin/staging', 'no integration branch set');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, base: 'origin/develop' }));
  assert.equal(taskBase(list), 'origin/develop', 'no integration branch: the task\'s own base');
  git('config', 'sanad.integration', 'release-x');
  assert.equal(taskBase(list), 'origin/release-x', 'the integration branch first, as the printed steps');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, base: '' }));
  assert.equal(taskBase(list), 'origin/release-x');
});

// 2026-12-16 (Codex review PR 113, family 28): "go" counts only as the owner's plain yes to Sanad's own saved yes/no
// question: the question is saved first (ask-yn), Sanad's message just before his reply ends with it as its last line,
// and the log's times come after the save. So each case saves the question and writes that message (the old logs held
// the owner's messages alone, with times before the save).
const DESIGN_Q = 'Take the small design?';
const sanadSays = (text, at) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at }) + '\n';
const ownerSays = (text, at) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: at }) + '\n';
// 2026-12-16 (Codex review PR 113, family 28, round 2): a design decision takes only a question saved for it (--for design).
const askSaved = (notes) => {
  const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', DESIGN_Q, '--for', 'design', '--notes', notes], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const base = Date.now() + 2000;
  return (i) => new Date(base + i * 1000).toISOString();
};

test('[item 7] decide --kind design --words go works when "go" is the owner\'s whole message; inside a longer message it is still refused', () => {
  // texts: [who, text] in order; 'sanad' is Sanad's message, 'owner' the owner's typed message.
  const decide = (words, ...texts) => {
    const dir = path.join(root, `n7-${++cases}`);
    fs.mkdirSync(dir, { recursive: true });
    const at = askSaved(dir);
    const file = path.join(root, `s-${++cases}.jsonl`);
    // 'owner-before': his message typed before the question was saved (round 2: the question is saved after it).
    fs.writeFileSync(file, texts.map(([who, text], i) => (who === 'sanad' ? sanadSays(text, at(i)) : ownerSays(text, at(who === 'owner-before' ? -100 : i)))).join(''));
    const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'decide', '--kind', 'design', '--words', words, '--notes', dir, '--transcript', file], { encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const asked = ['sanad', 'Two designs: the small one and the full one.\n' + DESIGN_Q];
  for (const message of ['go', 'Go', ' go ']) {
    const r = decide(message.trim(), asked, ['owner', message]);
    assert.equal(r.code, 0, message + '\n' + r.out);
    assert.match(r.out, /DECIDED: D\d+ · design/);
  }
  // 2026-12-16 (Codex review PR 113, family 28, round 2): the words given must equal his whole message, with no end mark.
  for (const message of ['Go.', ' go! ']) assert.equal(decide('go', asked, ['owner', message]).code, 1, message);
  const inside = decide('go', asked, ['owner', 'go on with the rest after the tests']);
  assert.equal(inside.code, 1, inside.out);
  assert.match(inside.out, /^REFUSED: /m);
  assert.doesNotMatch(inside.out, /DECIDED:/, 'nothing is saved');
  // Review by Codex (2026-12-09, note 8): a "go" given for an earlier plan does not count once the owner wrote again.
  const earlier = decide('go', asked, ['owner', 'go'], ['owner', 'here is a new plan: split the page in two']);
  assert.equal(earlier.code, 1, earlier.out);
  assert.doesNotMatch(earlier.out, /DECIDED:/, 'nothing is saved');
  const newest = decide('go', ['owner-before', 'wait, change the plan first'], asked, ['owner', 'go']);
  assert.equal(newest.code, 0, newest.out);
  // The same "go" with no saved question before it is not sure: nothing is saved.
  const dir = path.join(root, `n7-${++cases}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(root, `s-${++cases}.jsonl`);
  fs.writeFileSync(file, sanadSays(asked[1], new Date().toISOString()) + ownerSays('go', new Date(Date.now() + 1000).toISOString()));
  const unsaved = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'decide', '--kind', 'design', '--words', 'go', '--notes', dir, '--transcript', file], { encoding: 'utf8', windowsHide: true });
  assert.equal(unsaved.status, 1, unsaved.stdout + unsaved.stderr);
  assert.match(unsaved.stderr, /^NOT SURE: /m);
  assert.equal(fs.existsSync(path.join(dir, 'decisions.json')), false);
});

test('[item 7] the printed design step, run as printed with "go", finds the session log by --repo and saves the decision', () => {
  const { repo } = repoOf({ 'a.js': 'export const a = 1;\n' });
  const notes = path.join(root, 'notes-7b');
  fs.mkdirSync(notes, { recursive: true });
  const projects = path.join(root, 'projects-7b'), sid = 'b12c0de0-0000-4000-8000-000000000007';
  const folder = path.join(projects, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  // 2026-12-16 (Codex review PR 113, family 28): the question is saved first and ends Sanad's message before his "go".
  const at = askSaved(notes);
  fs.writeFileSync(path.join(folder, sid + '.jsonl'), sanadSays('The small design keeps one page.\n' + DESIGN_Q, at(0)) + ownerSays('go', at(1)));
  const step = STEPS.find((s) => s.id === 'design-choice');
  const printed = step.lines({ gate: slash(scripts), repo: slash(repo), notes: slash(notes), engine: 'claude', sides: [] }).map((l) => l.text).find((t) => / decide --kind design /.test(t));
  const words = printed.replace('OWNER-WORDS', 'go').split(' ');
  assert.equal(words[0], 'node', printed);
  const r = spawnSync(process.execPath, words.slice(1), { encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: sid } });
  assert.equal(r.status, 0, printed + '\n' + r.stdout + r.stderr);
  assert.match(r.stdout, /DECIDED: D\d+ · design · "go"/);
});
