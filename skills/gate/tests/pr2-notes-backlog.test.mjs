// 2026-12-12 (owner, PR 2 FAST PATH item 14, D14): "One backlog file". Each repository has one backlog file at a fixed
// place under the Sanad state folder (never inside the repository); every worktree shares it. The end list's
// outside-the-ticket items are appended to it once each, and the review brief reads it as the known-problem list. A
// still-set `git config sanad.outsideList` is no longer read.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backlogFile, addToBacklog, readBacklog } from '../scripts/backlog.mjs';
import { dropCopy } from '../scripts/review-copy.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-backlog-')));
const copies = [];
test.after(() => { for (const r of copies) { try { dropCopy(r); } catch { /* a temp folder */ } } fs.rmSync(root, { recursive: true, force: true }); });
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete baseEnv.CLAUDE_CODE_SESSION_ID;
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++n) + '-'));
function repoWith(env) {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  return { repo, git };
}

test('D14: the backlog file is under the state folder, never inside the repository, and every worktree shares it', () => {
  const state = fresh('state');
  const env = { ...baseEnv, SANAD_STATE_DIR: state };
  const { repo, git } = repoWith(env);
  const file = backlogFile(repo, env);
  assert.equal(path.dirname(file), path.join(state, 'backlog'));
  assert.ok(!path.resolve(file).startsWith(repo + path.sep), file);
  assert.match(path.basename(file), new RegExp(`^${path.basename(repo).replace(/[^A-Za-z0-9_.-]/g, '_')}-[0-9a-f]{12}\\.md$`));
  const tree = path.join(fresh('wt'), 'tree');
  git('worktree', 'add', '-q', '-b', 'side', tree);
  assert.equal(backlogFile(tree, env), file, 'a worktree uses the main checkout\'s file');
  assert.notEqual(backlogFile(repoWith(env).repo, env), file, 'another repository has its own');
});

test('D14: addToBacklog appends each new item once, whatever its case or date', () => {
  const env = { ...baseEnv, SANAD_STATE_DIR: fresh('state') };
  const { repo } = repoWith(env);
  const day = new Date('2026-12-12T10:00:00Z');
  let r = addToBacklog(repo, ['b.js:3 — the export pads the role', { what: 'the list has no page size', where: 'list.ts:9' }], env, day);
  assert.deepEqual(r.added, ['b.js:3 — the export pads the role', 'the list has no page size — list.ts:9']);
  r = addToBacklog(repo, ['- 2026-12-01 · B.JS:3 — the export pads the role', 'a third item'], env, day);
  assert.deepEqual([r.added, r.skipped], [['a third item'], ['B.JS:3 — the export pads the role']]);
  assert.deepEqual(readBacklog(repo, env), ['b.js:3 — the export pads the role', 'the list has no page size — list.ts:9', 'a third item']);
  const text = fs.readFileSync(r.file, 'utf8');
  assert.equal(text.match(/^- 2026-12-12 · /gm).length, 3);
  // Nothing new: nothing written.
  const before = fs.statSync(r.file).mtimeMs;
  assert.deepEqual(addToBacklog(repo, ['A third item'], env, day).added, []);
  assert.equal(fs.statSync(r.file).mtimeMs, before);
  // The command line adds the same way.
  const cli = spawnSync(process.execPath, [path.join(scripts, 'backlog.mjs'), 'add', '--repo', repo, '--item', 'a fourth item', '--item', 'a third item'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /· 1 added, 1 already there\nADDED: a fourth item\n$/);
  assert.equal(spawnSync(process.execPath, [path.join(scripts, 'backlog.mjs'), 'add', '--repo', repo], { encoding: 'utf8', windowsHide: true, env }).status, 2);
});

test('D14: the review brief reads the repository\'s backlog file, not a still-set sanad.outsideList', () => {
  const state = fresh('state'), projects = fresh('projects'), notes = fresh('notes');
  const env = { ...baseEnv, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: projects };
  const { repo, git } = repoWith(env);
  copies.push(repo);
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 2;\n');
  git('add', '-A'); git('commit', '-qm', 'task');
  // The old setting names a list of three items; the backlog holds two.
  const old = path.join(fresh('old'), 'outside.md');
  fs.writeFileSync(old, '- one old item\n- two old items\n- three old items\n');
  git('config', 'sanad.outsideList', old);
  addToBacklog(repo, ['c.js:1 — a slow export', 'd.js:2 — a missing index'], env);
  for (const [name, text] of [['ticket.md', 'The value is 2.\n'], ['lines.md', '- The value is 2.\n'], ['check.md', '- [T1] the value is 2\n']]) fs.writeFileSync(path.join(notes, name), text);
  const places = path.join(notes, 'places.md');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'valueOfA', '--out', places], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  const started = spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), 'start', '--repo', repo, '--notes', notes, '--base', 'main'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(started.status, 0, started.stdout + started.stderr);
  const r = spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--notes', notes, '--repo', repo, '--base', 'main', '--pin'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^BRIEF: .* · 2 known item\(s\), /m);
  const brief = fs.readFileSync(r.stdout.match(/^BRIEF: (\S+)/m)[1], 'utf8');
  assert.match(brief, /a slow export/);
  assert.doesNotMatch(brief, /old item/);
});

// Review F14 (2026-12-12): the gate wrote the end list's outside items into the backlog with no owner step. Edited: the gate
// now only prints them and the decide command; the owner's end-list answer (decide --kind outside) adds them, once each.
test('D14 [F14]: verdict --gate prints the outside items and writes nothing; decide --kind outside adds them, once each', async () => {
  const state = fresh('state');
  const env = { ...baseEnv, SANAD_STATE_DIR: state };
  const { repo } = repoWith(env);
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'siblings.md'), 'S1 · b.js:3 the same rule\n\n## Outside this PR\n- OUTSIDE PR: e.js:4 — the import skips blank rows\n- OUTSIDE PR: f.js:8 — the label is not translated\n');
  const report = path.join(fresh('reports'), 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: PASS', '', 'NOTES (max 5):', 'END NOTES', ''].join('\n'));
  const { runVerdict } = await import('../scripts/notes.mjs');
  const before = { dir: process.cwd(), state: process.env.SANAD_STATE_DIR, projects: process.env.SANAD_PROJECTS_DIR };
  process.chdir(fresh('cwd'));
  Object.assign(process.env, { SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: fresh('none') });
  try {
    const gate = async () => { let text = ''; await runVerdict({ command: 'verdict', gate: true, notes, goals: '1', reports: report, gateRecords: async () => ({ top: repo }), ready: async () => 0 }, (s) => { text += s; }); return text; };
    const file = backlogFile(repo, env).replace(/\\/g, '/');
    assert.ok(file.startsWith(state.replace(/\\/g, '/')));
    const text = await gate();
    assert.match(text, /^BACKLOG: 2 outside-the-ticket item\(s\) on the end list, not written: the owner's end-list answer decides/m);
    assert.match(text, /^NEXT: node .*notes\.mjs"? decide --kind outside --words "<his words>" --repo /m);
    assert.match(text, /^BACKLOG ITEM: e\.js:4 — the import skips blank rows$/m);
    assert.deepEqual(readBacklog(repo, env), [], 'the gate writes nothing to the backlog');
    assert.equal(fs.existsSync(file), false);
    // The owner's end-list answer, in his session log.
    const said = 'Keep both of those out of this PR, put them in the backlog';
    const log = path.join(fresh('log'), 's.jsonl');
    fs.writeFileSync(log, JSON.stringify({ type: 'user', message: { role: 'user', content: said }, timestamp: new Date().toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' }) + '\n');
    const decide = () => spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'decide', '--kind', 'outside', '--words', said, '--repo', repo, '--notes', notes, '--transcript', log], { encoding: 'utf8', windowsHide: true, env });
    let r = decide();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(`BACKLOG: ${file} · 2 outside-the-ticket item(s) added, 0 already there\n`), r.stdout);
    assert.deepEqual(readBacklog(repo, env), ['e.js:4 — the import skips blank rows', 'f.js:8 — the label is not translated']);
    r = decide();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(`BACKLOG: ${file} · 0 outside-the-ticket item(s) added, 2 already there\n`), r.stdout);
    assert.equal(readBacklog(repo, env).length, 2);
  } finally {
    process.chdir(before.dir);
    for (const [k, v] of [['SANAD_STATE_DIR', before.state], ['SANAD_PROJECTS_DIR', before.projects]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
