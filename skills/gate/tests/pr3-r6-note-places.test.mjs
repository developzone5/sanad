// Codex re-check of PR 111, round 6 (2026-12-13): F5 (a re-check naming the note's file by a full path with a space,
// `C:/Users/Jane Doe/repo/skills/gate/scripts/models.mjs:193`, was read from the space on, so the note closed although
// the re-check raised it again), F6 (`./models.mjs:193`, a file at the repository root, was read as a bare file name, so
// it kept a note at skills/gate/scripts/models.mjs:193 open). The owner's rule: a bare name is ambiguous and matches by
// name; a path from the root is exact; a path whose start is not known for certain is read the safe way (it keeps the note).
// No network, no real session folder: temp repositories and notes folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as notes from '../scripts/notes.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-r6-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state-of-this-file');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
const fwd = (p) => p.replace(/\\/g, '/');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// A repository (in a folder named `folder`, under the test's temp folder) where the reviewed commit and the re-checked
// commit differ at `changedLine` of `file`, and a notes folder with both pins and the re-check report `report`.
function pinned(folder, file, changedLine, report) {
  const repo = fs.mkdtempSync(path.join(root, folder));
  gitIn(repo, 'init', '-q');
  fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
  const body = Array.from({ length: 220 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(path.join(repo, file), body.join('\n') + '\n');
  gitIn(repo, 'add', '.'); gitIn(repo, 'commit', '-q', '-m', 'a');
  const reviewed = gitIn(repo, 'rev-parse', 'HEAD');
  body[changedLine - 1] = 'the fix';
  fs.writeFileSync(path.join(repo, file), body.join('\n') + '\n');
  gitIn(repo, 'commit', '-q', '-am', 'b');
  const checked = gitIn(repo, 'rev-parse', 'HEAD');
  const dir = fs.mkdtempSync(path.join(root, 'notes-'));
  const old = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: reviewed, at: old }, { kind: 'recheck', commit: checked, at: old }] }));
  fs.writeFileSync(path.join(dir, notes.RECHECK_REPORT), typeof report === 'function' ? report(fwd(fs.realpathSync.native(repo))) : report);
  return { repo: fs.realpathSync.native(repo), dir };
}
const report = (line) => `RECOMMEND: PASS\nNOTES:\n- Gap | ${line} | another matter\nEND NOTES\n`;
const RAISED = 'the re-check report raises NOTE 4 (or its place) again';
const MODELS = { n: 4, text: 'Bug | skills/gate/scripts/models.mjs:193 | the refusal is cleared too early' };

test('[r4 111 F5] a full path with a space, to the note\'s own place, keeps the note open', () => {
  const r = pinned('Jane Doe-', 'skills/gate/scripts/models.mjs', 193, (repo) => report(`${repo}/skills/gate/scripts/models.mjs:193`));
  assert.match(r.repo, / /, 'the repository folder has a space');
  assert.equal(notes.noBehaviorWhy(r.dir, MODELS, r.repo), RAISED);
  // In Markdown, and with Windows back slashes, too.
  for (const line of [(repo) => `\`${repo}/skills/gate/scripts/models.mjs:193\``, (repo) => `${repo.replace(/\//g, '\\')}\\skills\\gate\\scripts\\models.mjs:193`]) {
    const m = pinned('Jane Doe-', 'skills/gate/scripts/models.mjs', 193, (repo) => report(line(repo)));
    assert.equal(notes.noBehaviorWhy(m.dir, MODELS, m.repo), RAISED, fs.readFileSync(path.join(m.dir, notes.RECHECK_REPORT), 'utf8'));
  }
  // A full path in another clone (its start is not this repository) is not read for certain: the note stays open.
  const other = pinned('plain-', 'skills/gate/scripts/models.mjs', 193, report('C:/Users/Jane Doe/other clone/skills/gate/scripts/models.mjs:193'));
  assert.equal(notes.noBehaviorWhy(other.dir, MODELS, other.repo), RAISED, 'another clone, with a space');
  const outside = pinned('plain-', 'skills/gate/scripts/models.mjs', 193, report('/home/jane/clone/skills/gate/scripts/models.mjs:193'));
  assert.equal(notes.noBehaviorWhy(outside.dir, MODELS, outside.repo), RAISED, 'another clone');
  // Still working: a full path with a space to another file, or another line, does not keep the note open.
  for (const line of [(repo) => `${repo}/skills/gate/scripts/notes.mjs:193`, (repo) => `${repo}/skills/gate/scripts/models.mjs:194`, (repo) => `${repo}/models.mjs:193`]) {
    const c = pinned('Jane Doe-', 'skills/gate/scripts/models.mjs', 193, (repo) => report(line(repo)));
    assert.equal(notes.noBehaviorWhy(c.dir, MODELS, c.repo), '', fs.readFileSync(path.join(c.dir, notes.RECHECK_REPORT), 'utf8'));
  }
});

test('[r4 111 F6] a path from the repository root is not a bare file name: ./models.mjs does not keep a note at skills/gate/scripts/models.mjs open', () => {
  for (const line of ['./models.mjs:193', '`./models.mjs:193`', './scripts/models.mjs:193', 'scripts/models.mjs:193']) {
    const r = pinned('plain-', 'skills/gate/scripts/models.mjs', 193, report(line));
    assert.equal(notes.noBehaviorWhy(r.dir, MODELS, r.repo), '', line);
  }
  // Still working: a bare file name is ambiguous, so it keeps the note open; the note's own path does too.
  for (const line of ['models.mjs:193', '**models.mjs:193**', 'skills/gate/scripts/models.mjs:193', './skills/gate/scripts/models.mjs:193']) {
    const r = pinned('plain-', 'skills/gate/scripts/models.mjs', 193, report(line));
    assert.equal(notes.noBehaviorWhy(r.dir, MODELS, r.repo), RAISED, line);
  }
});

test('[r4 111 F6] a note at a root file named by ./ is not matched by a file of the same name in a folder; a bare root name still is', () => {
  const rootNote = { n: 4, text: 'Bug | ./models.mjs:193 | the refusal is cleared too early' };
  const r = pinned('plain-', 'models.mjs', 193, report('skills/gate/scripts/models.mjs:193'));
  assert.equal(notes.noBehaviorWhy(r.dir, rootNote, r.repo), '');
  // Still working: the root file named again keeps it open, by ./ or by its bare name.
  for (const line of ['./models.mjs:193', 'models.mjs:193']) {
    const k = pinned('plain-', 'models.mjs', 193, report(line));
    assert.equal(notes.noBehaviorWhy(k.dir, rootNote, k.repo), RAISED, line);
  }
  // A note naming only the bare name is ambiguous: a same-named file in a folder keeps it open (the safe way).
  const bare = { n: 4, text: 'Bug | models.mjs:193 | the refusal is cleared too early' };
  const b = pinned('plain-', 'models.mjs', 193, report('skills/gate/scripts/models.mjs:193'));
  assert.equal(notes.noBehaviorWhy(b.dir, bare, b.repo), RAISED);
});

// 2026-12-13 (Codex re-check r5 of PR 111).
test('[r5 111 F1] a full path cut by an apostrophe (John O\'Connor) keeps the note open', () => {
  const rootNote = { n: 4, text: 'Bug | ./models.mjs:193 | the refusal is cleared too early' };
  // The control: another file, named after a space, still closes it.
  const c = pinned('plain-', 'models.mjs', 193, report('skills/gate/scripts/notes.mjs:193'));
  assert.equal(notes.noBehaviorWhy(c.dir, rootNote, c.repo), '');
  for (const line of ["C:/Users/John O'Connor/repo/models.mjs:193", "/home/o'connor/repo/models.mjs:193"]) {
    const r = pinned('plain-', 'models.mjs', 193, report(line));
    assert.equal(notes.noBehaviorWhy(r.dir, rootNote, r.repo), RAISED, line);
  }
});
