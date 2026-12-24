// 2026-11-30 (owner, part D task 3): no check runs in the wrong folder, and the size is judged on the changed lines.
// Test 6: every shell call started in another work tree; a printed pre-review with no --repo checked that tree's branch
// (364 foreign places), and `start --cwd larkspur-frontend` saved a side folder of the other tree. The size check read
// `typeof role === 'string'` in a text helper as role gating.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STEPS } from '../scripts/steps.mjs';
import { sizeTask } from '../scripts/size-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'light-d-folders-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function repoWith(baseFiles, changed = {}) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => { for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); } };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write({ 'README.md': 'base\n', ...baseFiles }); git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  if (Object.keys(changed).length) { write(changed); git('add', '-A'); git('commit', '-qm', 'change'); }
  return repo;
}

// Facts rich enough that every step prints all of its command lines.
function facts(over = {}) {
  return {
    lane: 'medium', size: 'medium', testsOnly: false, last: false, round: 1, stop: 3, base: 'origin/staging', textProof: true,
    switches: { stopRound: '', testsOnlyLane: false, designChoice: true, reviewEarly: false, remoteHost: 'pc2', lateCheckLines: true },
    has: { lines: false, places: false, siblings: false, check: false, size: false, breaks: false },
    open: { places: 1, siblings: 1 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [{ round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' }], lastPin: { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' }, pinAtHead: false,
    proof: { done: true, early: true, breaks: 1, entries: 1, progress: [], logs: [] }, proofLogs: ['/n/proof-page.log'],
    checks: { code: undefined, all: undefined, beforeProof: false },
    suite: { done: false, receipt: null, ci: '', mark: 'full', run: '' },
    notes: { known: true, all: [{ n: 1, kind: 'Question', text: 'which?', open: true }], open: [{ n: 1, kind: 'Question', text: 'which?', open: true }] },
    decisions: [], pushed: true, selfRead: '', ticket: { required: true, marked: false, hasId: false },
    installs: [{ dir: '/r/my repo/web', command: 'npm ci' }],
    ...over,
  };
}
const REPO = '/r/my repo';
const ctx = { gate: '/g', repo: REPO, notes: '/n', base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', ticket: '/n/ticket-text.md',
  sides: [{ name: 'page', cwd: '/r/my repo/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'], server: false }, { name: 'api', cwd: '', test: 'dotnet test', fixFiles: [], server: true }] };

// The gate tools that read no repository from the shell folder: each reads only the files it is given.
const NO_REPO = {
  'lines.mjs': 'reads the ticket file or the notes folder it is given',
  'places.mjs': '--close reads the repository saved in the places file',
  'sanad-timer.mjs': 'reads the notes folder it is given',
  'review-score.mjs': 'reads the state folder only',
  'guard-score.mjs': 'reads the state folder only',
  // 1.5.0: tools of the plan stop and the plan's records read only the notes folder they are given.
  'plan-stop.mjs': 'reads and writes only the notes folder it is given (the short and the full plan)',
  'rests-on.mjs': 'reads and writes only the notes folder it is given (the section and the design changes)',
  'behaviours.mjs': 'reads only the notes folder it is given (the behaviour list)',
  'promises.mjs': 'check reads only the notes folder it is given (its brief form, which reads a repository, takes --repo)',
  'split.mjs': 'the plan-stop save reads and writes only the notes folder (its handover form, which reads a repository, takes --repo)',
  // 1.6.2 item C: run-parts.mjs reads no file or folder; it orders the parts its --parts value names.
  'run-parts.mjs': 'reads nothing: it orders the parts it is given',
};

function commandLines() {
  const out = [];
  for (const s of STEPS) for (const f of [facts(), facts({ sides: [] }), facts({ pins: [], lastPin: null, git: { head: 'h2', tree: 't2', clean: true, ahead: 1 } })]) {
    let lines = [];
    try { lines = s.lines(ctx, f); } catch { continue; }
    for (const l of lines) if (!l.plain) out.push({ step: s.id, text: l.text });
  }
  return out;
}

test('every printed command names the task repository or a full folder, so a shell that starts elsewhere checks nothing else', () => {
  const bad = [];
  for (const { step, text } of commandLines()) {
    if (/^cd '\/r\/my repo(?:\/web)?' && /.test(text)) continue;
    // siblings.mjs --record reads only the notes folder it is given (it refuses --repo).
    if (/^node \S*\/siblings\.mjs --record \S+ --notes \S+$/.test(text)) continue;
    if (/^git -C '\/r\/my repo' /.test(text)) continue;
    // 1.5.0 item 29: notes.mjs ask-yn saves Sanad's own question in the notes folder only.
    // Round 3: the question is saved for what it asks (--for push-now, size-down, one-job...).
    if (/^node \S*\/notes\.mjs ask-yn --question "[^"]*"(?: --for [\w-]+)? --notes \S+$/.test(text)) continue;
    const tool = /^node \S*\/(\w[\w-]*\.mjs)\b/.exec(text);
    if (!tool) { bad.push(`${step}: not a command bound to the repo: ${text}`); continue; }
    if (text.includes(`--repo '${REPO}'`)) continue;
    if (NO_REPO[tool[1]] && !(tool[1] === 'places.mjs' && !/ --close /.test(text))) continue;
    bad.push(`${step}: ${tool[1]} has no --repo: ${text}`);
  }
  assert.deepEqual(bad, []);
});

test('the checks and the brief carry --repo; a side with no folder runs its tests from the repository', () => {
  const all = commandLines().map((c) => c.text).join('\n');
  assert.match(all, /pre-review\.mjs --before-proof --repo '\/r\/my repo' --base \S+ --was/);
  assert.match(all, /review-brief\.mjs --(?:pin|recheck) --repo '\/r\/my repo' --base [^ ]+ --out/);
  // 2026-12-12 (PR 3 item 7, R1): the PR text check step is gone (ready's "PR text" item checks it); the PR text step stays.
  assert.doesNotMatch(all, /check-pr-body\.mjs/);
  assert.match(all, /sanad\.mjs pr-body --repo '\/r\/my repo'/);
  assert.match(all, /^cd '\/r\/my repo' && dotnet test$/m);
});

test('check-pr-body takes --repo, so it reads the task repository and not the shell folder', () => {
  const repo = repoWith({});
  const body = path.join(root, 'pr-body.md');
  fs.writeFileSync(body, '## What\nx\n');
  const r = spawnSync(process.execPath, [path.join(scripts, 'check-pr-body.mjs'), body, '--repo', repo], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.notEqual(r.status, 2, 'the option is known: ' + r.stderr);
  assert.doesNotMatch(r.stderr, /Usage/);
});

test('start --cwd reads a relative side folder from the repository, never from the shell folder, and refuses one outside it', async () => {
  const repo = repoWith({ 'web/package.json': '{}\n' });
  const { main, sideFolder } = await import('../scripts/sanad.mjs');
  assert.equal(sideFolder(repo, 'web'), path.resolve(repo, 'web'));
  assert.equal(sideFolder(repo, path.join(repo, 'web')), path.resolve(repo, 'web'));
  assert.throws(() => sideFolder(repo, '../other'), /outside the repository/);
  const notes = path.join(root, 'notes-start');
  const before = process.cwd();
  process.chdir(os.tmpdir());
  try {
    const code = await main(['start', '--repo', repo, '--notes', notes, '--side', 'page', '--cwd', 'web', '--', 'npx', 'vitest', 'run'], () => {});
    assert.equal(code, 0);
  } finally { process.chdir(before); }
  const task = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8'));
  assert.equal(path.resolve(task.sides[0].cwd), path.resolve(repo, 'web'), 'the side folder is inside the task repository');
});

test('size: a type check on a value is not role gating; a compare with a role name still is', () => {
  const helper = "export function label(role: unknown) {\n  return 'x';\n}\n";
  const typed = repoWith({ 'web/src/utils/role-label.ts': helper }, { 'web/src/utils/role-label.ts': helper.replace("return 'x';", "if (typeof role === 'string') return role;\n  return 'x';") });
  const r1 = sizeTask({ repo: typed, base: 'base' });
  assert.equal(r1.signals.accessUi, undefined, JSON.stringify(r1.signals));
  assert.equal(r1.size, 'small');
  const flipped = repoWith({ 'web/src/utils/role-label.ts': helper }, { 'web/src/utils/role-label.ts': helper.replace("return 'x';", "if ('string' !== typeof role) return '';\n  return 'x';") });
  assert.equal(sizeTask({ repo: flipped, base: 'base' }).signals.accessUi, undefined);
  const gate = repoWith({ 'web/src/utils/role-label.ts': helper }, { 'web/src/utils/role-label.ts': helper.replace("return 'x';", "if (role === 'Admin') return 'all';\n  return 'x';") });
  const r2 = sizeTask({ repo: gate, base: 'base' });
  assert.ok(r2.signals.accessUi, 'a role compare is role gating');
  assert.equal(r2.size, 'medium');
  const both = repoWith({ 'web/src/utils/role-label.ts': helper }, { 'web/src/utils/role-label.ts': helper.replace("return 'x';", "if (typeof role === 'string' && role === 'Admin') return 'all';\n  return 'x';") });
  assert.equal(sizeTask({ repo: both, base: 'base' }).size, 'medium', 'a type check beside a real role compare does not hide it');
});

test('size, plan: a page signal in the unchanged body of a named function is a LOOK line, not the size; an auth file still sizes it; a big server rule in the body is a LOOK line too (1.6.5 item 4)', () => {
  const page = [
    'export function SettingsPage() {',
    '  const upload = (file: File) => { const body = new FormData(); body.append("f", file); };',
    "  const isAdminView = user.role === 'Admin';",
    '  return <p>{roleLabel(user.role)}</p>;',
    '}',
    '',
  ].join('\n');
  const repo = repoWith({ 'web/src/pages/SettingsPage.tsx': page, 'web/src/auth/AuthGate.tsx': 'export function AuthGate() { return null; }\n', 'src/Api/Ctl.cs': 'public class Ctl : ControllerBase\n{\n    public IActionResult Archive(long id)\n    {\n        if (!User.IsInRole("Admin")) return Forbid();\n        return Ok();\n    }\n}\n' });
  const r = sizeTask({ repo, files: ['web/src/pages/SettingsPage.tsx'], names: ['SettingsPage'] });
  assert.equal(r.size, 'small', JSON.stringify(r.signals));
  assert.ok(r.look.filesUi && r.look.accessUi, 'both are kept as LOOK lines: ' + JSON.stringify(r.look));
  const out = spawnSync(process.execPath, [path.join(scripts, 'size-check.mjs'), '--repo', repo, '--files', 'web/src/pages/SettingsPage.tsx', '--names', 'SettingsPage'], { encoding: 'utf8' }).stdout;
  assert.match(out, /^ {2}LOOK \(not sized: .*role gating in the UI \(SettingsPage\.tsx:SettingsPage\)/m, out);
  assert.equal(sizeTask({ repo, files: ['web/src/auth/AuthGate.tsx'], names: ['AuthGate'] }).size, 'medium', 'an auth file sizes by its path');
  // 2026-12-21 (owner, 1.6.5 item 4): a big server rule in the unchanged body of a named function is a LOOK line, not the size.
  const server = sizeTask({ repo, files: ['src/Api/Ctl.cs'], names: ['Archive'] });
  assert.equal(server.size, 'small', JSON.stringify(server.signals));
  assert.deepEqual(server.look.access, ['Ctl.cs:Archive'], JSON.stringify(server.look));
});

// Review (2026-11-30, both reviewers): the printed siblings --record line carried --repo, which siblings.mjs refuses.
test('the printed siblings --record line runs as printed', () => {
  const line = commandLines().map((c) => c.text).find((t) => /siblings\.mjs --record /.test(t));
  assert.ok(line, 'printed');
  assert.doesNotMatch(line, / --repo /);
  const dir = fs.mkdtempSync(path.join(root, 'sib-'));
  fs.writeFileSync(path.join(dir, 'siblings-report.md'), 'S1 · b.js:3 the same rule\n');
  const r = spawnSync(process.execPath, [path.join(scripts, 'siblings.mjs'), '--record', path.join(dir, 'siblings-report.md'), '--notes', dir], { encoding: 'utf8' });
  assert.doesNotMatch(r.stderr, /--repo goes with|Unknown or empty option/, r.stderr);
});

test('the test machine lines start in the task repository, so its own settings are read', () => {
  const remote = commandLines().map((c) => c.text).filter((t) => /remote-preflight\.sh/.test(t));
  assert.ok(remote.length >= 2);
  // 2026-12-10 (plugin PR): the script is the plugin's own, by its absolute path (one shell word), never the home folder's.
  const own = path.resolve(here, '..', '..', '..', 'scripts', 'remote', 'remote-preflight.sh').replace(/\\/g, '/');
  const word = /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(own) ? own : `'${own.replace(/'/g, `'\\''`)}'`;
  for (const t of remote) assert.ok(t === `cd '/r/my repo' && bash ${word} --connect` || t === `cd '/r/my repo' && bash ${word} --db`, t);
  assert.ok(fs.existsSync(own), 'the printed script is there');
});

test('a side folder that is a link out of the repository is refused', { skip: process.platform !== 'win32' && !fs.symlinkSync }, async () => {
  const repo = repoWith({ 'web/package.json': '{}\n' });
  const outside = fs.mkdtempSync(path.join(root, 'outside-'));
  fs.symlinkSync(outside, path.join(repo, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const { sideFolder } = await import('../scripts/sanad.mjs');
  assert.throws(() => sideFolder(repo, 'linked'), /outside the repository/);
  assert.equal(sideFolder(repo, 'web'), path.resolve(repo, 'web'));
});
