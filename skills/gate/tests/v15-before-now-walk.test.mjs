// 2026-12-15 (owner, 1.5.0 item 42): the walk of the rule in the printed steps. "At "ready for your try", the chat shows by
// itself, in the owner's language: a two-column table "before / now" …; then the one or two files worth reading …; then
// anything outside the repo the deploy needs, or "nothing". For a split task the table is kept per PR …"
// The ready step, as steps.mjs prints it for `sanad.mjs next` (render), on every stack (a page side and a server side):
// its before-now line comes before the way to try it and before the push question, and says the chat shows it by itself
// in the owner's language. The printed command is then run as printed, on a throwaway repository, for a task that is one
// PR and for a task split into two PRs. Temp folders only: a home, a state folder and an empty git config of its own.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-before-now-walk-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
}
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`,
});
const keepState = process.env.SANAD_STATE_DIR;
process.env.SANAD_STATE_DIR = `${root}/state`;
test.after(() => { if (keepState === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keepState; });
const { STEPS, render } = await import('../scripts/steps.mjs');

// The words of one printed command line: plain words, '…' (the steps' own quoting, with '\'' for a quote) and "…".
function words(line) {
  const out = [];
  let cur = null, i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    cur ??= '';
    if (ch === "'") { const end = line.indexOf("'", i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '"') { const end = line.indexOf('"', i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '\\' && line[i + 1] === "'") { cur += "'"; i += 2; } else { cur += ch; i++; }
  }
  if (cur !== null) out.push(cur);
  return out;
}
function runPrinted(line, cwd) {
  const w = words(line);
  assert.equal(w[0], 'node', line);
  assert.equal(slash(path.dirname(w[1])), slash(scripts), `the printed command runs this plugin's own ${path.basename(w[1])}: ${line}`);
  const r = spawnSync(process.execPath, w.slice(1), { cwd, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); };

let n = 0;
function task() {
  const dir = `${root}/walk-${++n}`, repo = `${dir}/shop`, notes = `${dir}/notes/limit`;
  fs.mkdirSync(`${repo}/src`, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  git(repo, 'init', '-q');
  fs.writeFileSync(`${repo}/src/limit.mjs`, 'export const orderLimit = (env) => Number(env.ORDER_LIMIT);\n');
  fs.writeFileSync(`${repo}/src/page.mjs`, "export const limitText = (n) => 'Limit: ' + n;\n");
  fs.writeFileSync(`${notes}/lines.md`, 'T1. The order limit comes from the ORDER_LIMIT setting.\nT2. The order page shows the limit as a number of items.\n');
  return { dir, repo, notes };
}
// The ready step as `next` prints it: a header and its indented lines.
function readyBlock(t, sides) {
  const c = { gate: slash(scripts), repo: t.repo, notes: t.notes, sides, base: 'main' };
  const out = render([STEPS.find((s) => s.id === 'ready')], c, { lane: 'small' }).join('\n');
  const lines = out.split('\n');
  const at = lines.findIndex((l) => l.startsWith('STEP ready '));
  assert.ok(at >= 0, out);
  const rest = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('  ')) break; rest.push(l); }
  return rest;
}
const command = (l) => l.replace(/^ {2}\$ /, '');

for (const [stack, sides] of [['a server change', [{ name: 'server', cwd: '', test: 'dotnet test', fixFiles: ['Orders/Limit.cs'] }]], ['a page change', [{ name: 'web', cwd: '', test: 'npx vitest run', fixFiles: ['src/OrderPage.tsx'] }]]]) {
  test(`[1.5.0 42] walk, ${stack}: the ready step prints the before / now summary before the way to try it and the push question, shown unasked in the owner's language`, () => {
    const t = task();
    const ready = readyBlock(t, sides);
    const at = (re) => { const i = ready.findIndex((l) => re.test(l)); assert.ok(i >= 0, `${re} in the ready step:\n${ready.join('\n')}`); return i; };
    const show = at(/^ {2}\$ node \S*before-now\.mjs show --repo \S+ --notes \S+$/);
    const find = at(/^ {2}\$ node \S*try-it\.mjs find --repo \S+$/), check = at(/^ {2}\$ node \S*sanad\.mjs push-check --repo \S+(?: --base \S+)?$/), ask = at(/^ {2}\$ node \S*notes\.mjs ask-yn /);
    assert.ok(show < find && find < check && check < ask, ready.join('\n'));
    assert.match(ready[show + 1], /^ {2}write \S*before-now\.md first, in the owner's language: the table "\| before \| now \|" with one row per behaviour that changed \(plain words, no code\), "Files worth reading:" with one or two "- <file> — <why>" lines, "Outside the repo for deploy:" with its lines or one line that says nothing; the chat shows the printed summary by itself, as it is, before the way to try it$/, ready.join('\n'));

    // The builder writes the summary; the printed command checks it and prints it to show.
    const printed = command(ready[show]);
    const missing = runPrinted(printed, t.repo);
    assert.equal(missing.code, 1, missing.out);
    assert.match(missing.out, /^BEFORE \/ NOW PROBLEM: no \S*before-now\.md: write it in the owner's language/m, missing.out);
    fs.writeFileSync(`${t.notes}/before-now.md`, '| قبل | الآن |\n|---|---|\n| الحد ثابت على عشرة | الحد يأتي من الإعداد |\n\nFiles worth reading: ملفات تستحق القراءة\n- src/limit.mjs — هنا يُقرأ الحد\n\nOutside the repo for deploy: خارج المستودع للنشر\n- لا شيء\n');
    const r = runPrinted(printed, t.repo);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^BEFORE \/ NOW: show the lines between the marks to the owner by yourself, as they are, in his language, before the way to try it; no question$/m);
    assert.match(r.out, /^----- before \/ now: show from here, as it is -----\n\| قبل \| الآن \|\n\|---\|---\|\n\| الحد ثابت على عشرة \| الحد يأتي من الإعداد \|\n\nملفات تستحق القراءة\n- src\/limit\.mjs — هنا يُقرأ الحد\n\nخارج المستودع للنشر\n- لا شيء\n----- before \/ now: to here -----$/m, r.out);
    assert.doesNotMatch(r.out, /SAVED/, 'a task that is one PR saves no per-PR table');
  });
}

test('[1.5.0 42] walk, a task split into two PRs: each PR\'s ready step saves its own table; PR 2\'s handover and `all` show both', () => {
  const t = task();
  const split = spawnSync(process.execPath, [path.join(scripts, 'split.mjs'), '--notes', t.notes, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2'], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(split.status, 0, split.stderr);
  const printed = command(readyBlock(t, []).find((l) => /before-now\.mjs show /.test(l)));
  fs.writeFileSync(`${t.notes}/before-now.md`, '| Before | Now |\n|---|---|\n| The limit was always ten | The limit comes from the ORDER_LIMIT setting |\n\nFiles worth reading:\n- src/limit.mjs — the setting is read here\n\nOutside the repo for deploy:\n- Set ORDER_LIMIT on every server before the deploy\n');
  const one = runPrinted(printed, t.repo);
  assert.equal(one.code, 0, one.out);
  assert.match(one.out, /^BEFORE \/ NOW SAVED: PR 1 of 2; the handover and the final report show every PR's table$/m, one.out);
  assert.equal(spawnSync(process.execPath, [path.join(scripts, 'split.mjs'), '--notes', t.notes, '--current', '2'], { env, windowsHide: true }).status, 0);
  fs.writeFileSync(`${t.notes}/before-now.md`, '| Before | Now |\n|---|---|\n| The page showed no limit | The page shows the limit as a number of items |\n\nFiles worth reading:\n- src/page.mjs — the page words the limit\n\nOutside the repo for deploy:\n- nothing\n');
  const two = runPrinted(command(readyBlock(t, []).find((l) => /before-now\.mjs show /.test(l))), t.repo);
  assert.equal(two.code, 0, two.out);
  assert.match(two.out, /^BEFORE \/ NOW SAVED: PR 2 of 2;/m, two.out);
  const hand = spawnSync(process.execPath, [path.join(scripts, 'split.mjs'), '--handover', '--notes', t.notes, '--repo', t.repo], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(hand.status, 0, hand.stderr);
  const text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  const part = text.slice(text.indexOf('## Before and now, per PR'));
  assert.match(part, /^PR 1:\n\| Before \| Now \|\n\|---\|---\|\n\| The limit was always ten \| The limit comes from the ORDER_LIMIT setting \|$/m, text);
  assert.match(part, /^PR 2:\n\| Before \| Now \|\n\|---\|---\|\n\| The page showed no limit \| The page shows the limit as a number of items \|$/m, text);
  const all = spawnSync(process.execPath, [path.join(scripts, 'before-now.mjs'), 'all', '--notes', t.notes], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(all.status, 0, all.stderr);
  assert.ok(all.stdout.indexOf('PR 1:') < all.stdout.indexOf('PR 2:') && all.stdout.includes('- Set ORDER_LIMIT on every server before the deploy'), all.stdout);
});
