import './safe-env.mjs';
// 2026-12-16 (owner, 1.5.0 item 29, finished): "when Sanad's own latest question is a yes/no question, the owner's plain yes
// or no is a full answer." Each place that asks him saves its own question for the action it asks about (the receipt), so
// his short whole reply ("ok", "yes", "Go.") answers it:
//   - the plan stop: plan-stop.mjs show saves "Go with this plan?" for the plan and prints it as its last line; his yes
//     drops a background line (lines.mjs --go) and picks the recommended design (notes.mjs decide --kind design);
//   - the push question: the ready step's ask-yn line saves it for push-now (notes.mjs decide --kind push-now);
//   - the one-job keep: one-job.mjs --keep takes his yes to the question saved for one-job;
//   - the size-down: sanad.mjs size --down takes his yes to the question saved for size-down.
// Every folder and log is a fresh temp one; no real session is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r3-short-ok-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
for (const k of Object.keys(process.env)) if (/^SANAD_|^CLAUDE_CODE_SESSION_ID$/i.test(k)) delete process.env[k];
const empty = fs.mkdtempSync(path.join(root, 'none-'));
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: root, USERPROFILE: root, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty, SANAD_CODEX_HOME: empty });
const node = (file, args) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env: process.env });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

// A session log: Sanad's message, then his reply; the times come after every question saved so far.
function log(sanad, owner) {
  const base = Date.now() + 2000;
  const rows = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: sanad }] }, timestamp: new Date(base).toISOString() },
    { type: 'user', message: { role: 'user', content: owner }, timestamp: new Date(base + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' }];
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  return file;
}
const decisionsOf = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, 'decisions.json'), 'utf8')).decisions; } catch { return []; } };

// The notes of a plan that plan-stop.mjs shows (the shape v15-plan-stop.test.mjs uses).
async function planNotes() {
  const { PLAN_HEADINGS } = await import(pathToFileURL(path.join(scripts, 'steps.mjs')).href);
  const notes = fresh('plan');
  write(path.join(notes, 'plan.md'), PLAN_HEADINGS.map((h) => `## ${h}\n${h === 'TASK' ? '"the owner\'s words"' : h === 'PR PLAN' ? 'PR 1 — does: adds the check; PR 1 — serves: the login part' : `${h.toLowerCase()}: nothing for this change`}\n`).join('\n'));
  write(path.join(notes, 'rests-on.md'), '# What this change rests on\n- [rests on it] the sign-in service sends the user id | checked: a real token from the test server\n');
  write(path.join(notes, 'promises.md'), '# What this change promises\n- a refused sign-in shows a plain message | test: src/login.test.mjs, the refused sign-in test\n');
  write(path.join(notes, 'plan-short.md'), '## WHAT I WILL DO\n- add the account check to sign-in\n## WHAT CAN STOP IT\n## WHAT BREAKS ON DEPLOY\n## NOT CHECKED\n## ADDED BY ME (NEEDS YOUR YES)\n## MY RECOMMENDATIONS\n- use the small design? I recommend yes: one table less\n');
  write(path.join(notes, 'lines.md'), 'T1. Fix the title\nT2. Some background on the screen\n');
  // 2026-12-19 (owner, 1.6.3 items 3 and 5): the saved size, each line's check line, and the background line named as such.
  write(path.join(notes, 'size.json'), JSON.stringify({ saved: 'small', why: 'behavior code with no risk signal' }));
  write(path.join(notes, 'check.md'), '- [T1] the title shows the new words\n');
  fs.appendFileSync(path.join(notes, 'plan.md'), '\nT2: background, no check\n');
  return notes;
}

test('[item 29, plan-stop] the plan stop saves its own question for the plan and ends with it; his "ok" or "Go." answers it', async () => {
  const notes = await planNotes();
  const r = node('plan-stop.mjs', ['show', '--notes', notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines[lines.length - 1], 'Go with this plan?', r.stdout);
  assert.deepEqual(lines.slice(-3, -1), ['Reply yes to all, or name the section to change', path.resolve(notes, 'plan-full.md')], 'the owner\'s two lines stay, in his order');
  const asked = JSON.parse(fs.readFileSync(path.join(notes, 'yes-no.json'), 'utf8')).asked;
  assert.deepEqual(asked.map((a) => [a.question, a.for]), [['Go with this plan?', 'plan']]);
  // His "ok", typed right after the message that ends with the plan stop's lines, drops the background line.
  const drop = node('lines.mjs', ['--drop', 'T2', '--go', 'ok', '--notes', notes, '--transcript', log(r.stdout.trimEnd(), 'ok')]);
  assert.equal(drop.status, 0, drop.stdout + drop.stderr);
  assert.match(fs.readFileSync(path.join(notes, 'lines.md'), 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: ok"\]/m);
});

test('[item 29, design choice] his yes to the plan question picks the recommended design (decide --kind design)', async () => {
  const notes = await planNotes();
  const r = node('plan-stop.mjs', ['show', '--notes', notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const d = node('notes.mjs', ['decide', '--kind', 'design', '--words', 'Go.', '--notes', notes, '--transcript', log(r.stdout.trimEnd(), 'Go.')]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.deepEqual(decisionsOf(notes).map((x) => [x.kind, x.words, x.question]), [['design', 'Go.', 'Go with this plan?']]);
  // A question saved for another action is no plan yes.
  const other = fresh('other');
  assert.equal(node('notes.mjs', ['ask-yn', '--question', 'Keep it as one job?', '--for', 'one-job', '--notes', other]).status, 0);
  assert.equal(node('notes.mjs', ['decide', '--kind', 'design', '--words', 'yes', '--notes', other, '--transcript', log('Keep it as one job?', 'yes')]).status, 1);
  assert.deepEqual(decisionsOf(other), []);
});

// The facts of a fresh task, for the printed steps.
async function facts() {
  const dir = fresh('task'), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'staging');
  write(path.join(repo, 'a.mjs'), 'export const a = 1;\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'feature/one');
  write(path.join(notes, 'task.json'), JSON.stringify({ base: 'staging' }) + '\n');
  const sanad = await import(pathToFileURL(path.join(scripts, 'sanad.mjs')).href);
  const f = sanad.readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }) });
  const steps = await import(pathToFileURL(path.join(scripts, 'steps.mjs')).href);
  return { repo, notes, text: (id) => steps.STEPS.find((s) => s.id === id).lines(sanad.context(f), f).map((l) => `${l.text}${l.note ? ` ${l.note}` : ''}`).join('\n') };
}

test('[item 29, steps.mjs:811] the push question is saved for push-now; his "ok" to it is the push decision', async () => {
  const t = await facts();
  const ready = t.text('ready');
  const line = ready.split('\n').find((l) => /notes\.mjs"? ask-yn /.test(l));
  assert.ok(line, ready);
  assert.match(line, / --for push-now /, line);
  // Following the printed line: the question saved, asked as the last line, then his "ok".
  const q = 'Pushing feature/one → PR base staging. Approve?';
  assert.equal(node('notes.mjs', ['ask-yn', '--question', q, '--for', /--for (\S+)/.exec(line)[1], '--notes', t.notes]).status, 0);
  const d = node('notes.mjs', ['decide', '--kind', 'push-now', '--words', 'ok', '--notes', t.notes, '--transcript', log(`Risk: low.\n${q}`, 'ok')]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.deepEqual(decisionsOf(t.notes).map((x) => [x.kind, x.words, x.question]), [['push-now', 'ok', q]]);
});

// 2026-12-16 (family 36, round 3, the NEEDS of try-it.mjs): the ready step's try-it note says the steps file as try-it.mjs
// reads it (requests as lists of words), the order of the two tries (Sanad's receipt first, then the owner's own typed
// result), and never the old "TRY IT FIRST" line try-it.mjs no longer prints.
test('[family 36 r3, steps.mjs:796] the try-it note follows try-it.mjs: requests as word lists, Sanad\'s receipt, then the owner\'s own result', async () => {
  const t = await facts();
  const ready = t.text('ready');
  const at = ready.split('\n').findIndex((l) => /try-it\.mjs"? plan --repo /.test(l));
  assert.ok(at >= 0, ready);
  const why = ready.split('\n')[at + 1];
  assert.match(why, /"requests": \[\["curl", "-s", "<address>"\], \.\.\.\] for the ready-requests way/, why);
  assert.match(why, /"Sanad's try is not recorded": run the line it prints \(your own try\), then plan again/, why);
  assert.match(why, /try-it\.mjs tried --repo \S+ --notes \S+ --words "<his whole reply>"/, why);
  assert.doesNotMatch(why, /TRY IT FIRST/, why);
});

test('[item 29, steps] the plan stop, the design choice and the size-down name the question they are saved for', async () => {
  const t = await facts();
  const size = t.text('size');
  assert.match(size, /plan-stop\.mjs"? show [^\n]*\n[^\n]*then the plan question "Go with this plan\?", which it saves for the plan/, size);
  assert.match(size, /--down <size> --words "<the owner's words>"[^\n]*ask-yn --question "<the size-down question, ending with \?>" --for size-down/, size);
  assert.match(t.text('design-choice'), /his plain yes to the plan question picks the design you recommend/);
});

test('[item 29, one-job.mjs:88] his "ok" to the question saved for one-job keeps it as one job', async () => {
  const dir = fresh('job'), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'feat');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  fs.mkdirSync(notes, { recursive: true });
  const store = await import(pathToFileURL(path.join(scripts, 'notes-dir.mjs')).href);
  store.setTaskDir(repo, notes);
  const { verdict } = await import(pathToFileURL(path.join(scripts, 'one-job.mjs')).href);
  assert.match(verdict({ lines: 900, codeFiles: 40 }, '').text, /ask-yn --question "Keep it as one job\?" --for one-job/);
  assert.equal(node('notes.mjs', ['ask-yn', '--question', 'Keep it as one job?', '--for', 'one-job', '--notes', notes]).status, 0);
  const r = spawnSync(process.execPath, [path.join(scripts, 'one-job.mjs'), '--repo', repo, '--keep', 'ok', '--transcript', log('900 logic lines.\nKeep it as one job?', 'ok')], { cwd: repo, encoding: 'utf8', windowsHide: true, env: process.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ONE JOB: kept as one job on feat — the user: "ok"$/m);
});
