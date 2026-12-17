// 2026-12-15 (owner, 1.5.0 item 42): "Sanad does not tell the owner what it achieved. The owner had to ask for an
// explanation of his own PR. Rule: at "ready for your try", the chat shows by itself, in the owner's language: a
// two-column table "before / now", one row per behaviour that changed, plain words, no code; then the one or two files
// worth reading, with one line why; then anything outside the repo the deploy needs, or "nothing". For a split task the
// table is kept per PR and shown again in the handover and the final report."
// before-now.mjs checks the shape of the builder's <notes>/before-now.md only (it never writes a row), prints the summary
// as it is, and saves it per PR on a split task; split.mjs --handover and run-steps.mjs `end` show every PR's table. The
// pages say the rule, and CLAUDE.md names it as the owner's one exception to "no tables".
// Temp folders only: a temp SANAD_STATE_DIR, an empty git config; the end steps run stand-ins from a temp gate folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..', '..');
const SCRIPTS = path.join(here, '..', 'scripts');
const BEFORE_NOW = path.join(SCRIPTS, 'before-now.mjs');
const SPLIT = path.join(SCRIPTS, 'split.mjs');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-before-now-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const keepState = process.env.SANAD_STATE_DIR;
process.env.SANAD_STATE_DIR = `${root}/state`;
fs.mkdirSync(process.env.SANAD_STATE_DIR);
test.after(() => { if (keepState === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keepState; });
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
const env = { ...process.env, HOME: `${root}/state`, USERPROFILE: `${root}/state`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig` };
for (const k of Object.keys(env)) if (/^SANAD_(?!STATE_DIR)|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];

const run = (file, ...args) => {
  const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env, windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};
const show = (t) => run(BEFORE_NOW, 'show', '--repo', t.repo, '--notes', t.notes);

let n = 0;
function task() {
  const dir = `${root}/task-${++n}`;
  const repo = `${dir}/shop`, notes = `${dir}/notes`;
  fs.mkdirSync(`${repo}/src`, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo, env, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(`${repo}/src/limit.mjs`, 'export const orderLimit = (env) => Number(env.ORDER_LIMIT);\n');
  fs.writeFileSync(`${repo}/src/page.mjs`, 'export const page = 1;\n');
  fs.writeFileSync(`${repo}/src/third.mjs`, 'export const third = 1;\n');
  fs.writeFileSync(`${notes}/lines.md`, 'T1. The order limit comes from a setting.\nT2. The order page shows the limit.\n');
  return { dir, repo, notes };
}
const GOOD = [
  '| قبل | الآن |',
  '|---|---|',
  '| الحد ثابت على عشرة طلبات | الحد يأتي من الإعداد على كل خادم |',
  '| الطلب الحادي عشر يُرفض دائما | الطلب يُرفض فقط بعد الحد المضبوط |',
  '',
  'Files worth reading: ملفات تستحق القراءة',
  '- src/limit.mjs — هنا يُقرأ الحد من الإعداد',
  '',
  'Outside the repo for deploy: خارج المستودع للنشر',
  '- ضبط الإعداد على كل خادم قبل النشر، يقوم به فريق التشغيل',
  '',
].join('\n');
const write = (t, text) => fs.writeFileSync(`${t.notes}/before-now.md`, text);
const between = (out) => {
  const rows = out.split(/\r?\n/);
  const a = rows.findIndex((l) => /^----- before \/ now: show from here/.test(l)), b = rows.findIndex((l) => /^----- before \/ now: to here/.test(l));
  assert.ok(a >= 0 && b > a, `the summary is printed between its two marks:\n${out}`);
  return rows.slice(a + 1, b);
};

test('[1.5.0 42] a well-formed summary is printed as the builder wrote it, in his language, between two marks, to show unasked', () => {
  const t = task();
  write(t, GOOD);
  const r = show(t);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^BEFORE \/ NOW: show the lines between the marks to the owner by yourself, as they are, in his language, before the way to try it; no question$/m, r.out);
  assert.deepEqual(between(r.out), [
    '| قبل | الآن |', '|---|---|',
    '| الحد ثابت على عشرة طلبات | الحد يأتي من الإعداد على كل خادم |',
    '| الطلب الحادي عشر يُرفض دائما | الطلب يُرفض فقط بعد الحد المضبوط |',
    '', 'ملفات تستحق القراءة', '- src/limit.mjs — هنا يُقرأ الحد من الإعداد',
    '', 'خارج المستودع للنشر', '- ضبط الإعداد على كل خادم قبل النشر، يقوم به فريق التشغيل',
  ]);
  // Not a split task: nothing is saved per PR.
  assert.doesNotMatch(r.out, /BEFORE \/ NOW SAVED/);
  assert.equal(fs.existsSync(`${t.notes}/before-now-prs.json`), false);
  // With no heading after a label, the label itself is the heading the chat shows; "nothing" is one plain line.
  write(t, '| Before | Now |\n|---|---|\n| The limit was always ten | The limit comes from the setting |\n\nFiles worth reading:\n- src/limit.mjs — the setting is read here\n- src/page.mjs — the page shows it\n\nOutside the repo for deploy:\n- nothing\n');
  const plain = show(t);
  assert.equal(plain.code, 0, plain.out);
  assert.deepEqual(between(plain.out).slice(3), ['', 'Files worth reading:', '- src/limit.mjs — the setting is read here', '- src/page.mjs — the page shows it', '', 'Outside the repo for deploy:', '- nothing']);
});

test('[1.5.0 42] the shape is checked, never guessed: each broken part is refused by name and nothing is printed to show', () => {
  const t = task();
  const refused = (text, re) => {
    write(t, text);
    const r = show(t);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^BEFORE \/ NOW: refused — \d+ problems?; fix .*\/before-now\.md and run this again$/m, r.out);
    assert.match(r.out, re, r.out);
    assert.doesNotMatch(r.out, /show from here/, r.out);
  };
  const tail = '\nFiles worth reading:\n- src/limit.mjs — the setting is read here\n\nOutside the repo for deploy:\n- nothing\n';
  // No file at all.
  const none = show(t);
  assert.equal(none.code, 1, none.out);
  assert.match(none.out, /^BEFORE \/ NOW PROBLEM: no .*\/before-now\.md: write it in the owner's language/m, none.out);
  // The table: at least one row, exactly two columns, both filled, no code.
  refused(`| Before | Now |\n|---|---|\n${tail}`, /needs its head "\| before \| now \|", the line "\|---\|---\|" and at least one row/);
  refused(`| Before | Now | Why |\n|---|---|---|\n| a | b | c |\n${tail}`, /line 1 has 3 columns: the table has exactly two, before and now/);
  refused(`| Before | Now |\n|---|---|\n| The limit was ten |  |\n${tail}`, /line 3: row 1 has an empty column: fill both, before and now/);
  refused(`| Before | Now |\n|---|---|\n| orderLimit returned 10 | \`orderLimit(env)\` reads ORDER_LIMIT |\n${tail}`, /no backtick and no code block anywhere: plain words only/);
  refused(`| Before | Now |\n|---|---|\n| a \\| b | c |\n${tail}`, /line 3 is not a plain table row/);
  refused(`The change:\n| Before | Now |\n|---|---|\n| a | b |\n${tail}`, /line 1 is not a plain table row/);
  // The files: one or two, each a file of the repository, each with its reason.
  const table = '| Before | Now |\n|---|---|\n| The limit was ten | It comes from the setting |\n\n';
  refused(`${table}Files worth reading:\n\nOutside the repo for deploy:\n- nothing\n`, /"Files worth reading:" has 0 lines: write one or two/);
  refused(`${table}Files worth reading:\n- src/limit.mjs — a\n- src/page.mjs — b\n- src/third.mjs — c\n\nOutside the repo for deploy:\n- nothing\n`, /"Files worth reading:" has 3 lines: write one or two/);
  refused(`${table}Files worth reading:\n- src/gone.mjs — it was here\n\nOutside the repo for deploy:\n- nothing\n`, /line 6: src\/gone\.mjs — no such file in the repository/);
  refused(`${table}Files worth reading:\n- ../notes/lines.md — outside\n\nOutside the repo for deploy:\n- nothing\n`, /a file of the repository has no "\.\." in its path/);
  refused(`${table}Files worth reading:\n- src — a folder\n\nOutside the repo for deploy:\n- nothing\n`, /line 6: src — it is not a file/);
  refused(`${table}Files worth reading:\n- src/limit.mjs - a plain dash\n\nOutside the repo for deploy:\n- nothing\n`, /line 6 needs "—" between the file and the one line why/);
  // The outside part is there, with at least one line.
  refused(`${table}Files worth reading:\n- src/limit.mjs — the setting is read here\n`, /the part "Outside the repo for deploy:" is missing/);
  refused(`${table}Files worth reading:\n- src/limit.mjs — the setting is read here\n\nOutside the repo for deploy:\n`, /"Outside the repo for deploy:" has no line: .*or one line that says "nothing" in the owner's language/);
  refused(`${table}Outside the repo for deploy:\n- nothing\n`, /the part "Files worth reading:" is missing/);
});

test('[1.5.0 42] a split task keeps the table per PR; the handover shows every PR\'s table, and `all` prints them', () => {
  const t = task();
  assert.equal(run(SPLIT, '--notes', t.notes, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2').code, 0);
  write(t, '| Before | Now |\n|---|---|\n| The limit was always ten | The limit comes from the setting |\n\nFiles worth reading:\n- src/limit.mjs — the setting is read here\n\nOutside the repo for deploy:\n- Set ORDER_LIMIT on every server before the deploy\n');
  const one = show(t);
  assert.equal(one.code, 0, one.out);
  assert.match(one.out, /^BEFORE \/ NOW SAVED: PR 1 of 2; the handover and the final report show every PR's table$/m, one.out);
  // PR 1's handover names PR 1's table.
  assert.equal(run(SPLIT, '--handover', '--notes', t.notes, '--repo', t.repo).code, 0);
  let text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  const section = (head) => {
    const rows = text.split('\n');
    const at = rows.indexOf(`## ${head}`);
    assert.ok(at >= 0, `no section "## ${head}" in:\n${text}`);
    const next = rows.findIndex((l, i) => i > at && l.startsWith('## '));
    return rows.slice(at + 1, next < 0 ? rows.length : next).join('\n').trim();
  };
  assert.equal(section('Before and now, per PR'), ['PR 1:', '| Before | Now |', '|---|---|', '| The limit was always ten | The limit comes from the setting |', '', 'Files worth reading:', '- src/limit.mjs — the setting is read here', '', 'Outside the repo for deploy:', '- Set ORDER_LIMIT on every server before the deploy'].join('\n'));
  // PR 2: a new summary, saved beside PR 1's; the handover of PR 2 shows both, in PR order.
  assert.equal(run(SPLIT, '--notes', t.notes, '--current', '2').code, 0);
  assert.equal(run(SPLIT, '--handover', '--notes', t.notes, '--repo', t.repo).code, 0);
  text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  assert.match(section('Before and now, per PR'), /^PR 2:\n- not written yet: before-now\.mjs show saves it at this PR's ready step$/m, 'a PR with no saved table is named, never skipped');
  write(t, '| Before | Now |\n|---|---|\n| The page showed no limit | The page shows the limit as a number of items |\n\nFiles worth reading:\n- src/page.mjs — the page words the limit\n\nOutside the repo for deploy:\n- nothing\n');
  const two = show(t);
  assert.equal(two.code, 0, two.out);
  assert.match(two.out, /^BEFORE \/ NOW SAVED: PR 2 of 2;/m, two.out);
  assert.equal(run(SPLIT, '--handover', '--notes', t.notes, '--repo', t.repo).code, 0);
  text = fs.readFileSync(`${t.notes}/handover.md`, 'utf8');
  const both = section('Before and now, per PR');
  assert.ok(both.indexOf('PR 1:') >= 0 && both.indexOf('PR 1:') < both.indexOf('PR 2:'), both);
  assert.match(both, /^\| The limit was always ten \| The limit comes from the setting \|$/m, both);
  assert.match(both, /^\| The page showed no limit \| The page shows the limit as a number of items \|$/m, both);
  const all = run(BEFORE_NOW, 'all', '--notes', t.notes);
  assert.equal(all.code, 0, all.out);
  assert.match(all.out, /^BEFORE \/ NOW, every PR:\nPR 1:\n\| Before \| Now \|/m, all.out);
  assert.match(all.out, /^PR 2:\n\| Before \| Now \|\n\|---\|---\|\n\| The page showed no limit/m, all.out);
});

// The end steps (sanad.mjs pr-body, notes.mjs verdict --gate) as stand-ins in a temp gate folder: each prints and exits 0.
async function end(t) {
  const gate = `${t.dir}/gate`;
  fs.mkdirSync(gate, { recursive: true });
  fs.writeFileSync(`${gate}/sanad.mjs`, "console.log('PR TEXT: written');\n");
  fs.writeFileSync(`${gate}/notes.mjs`, "console.log('GATE: PASS'); console.log('READY: yes'); console.log('TASK REPORT: stand-in');\n");
  const f = { top: t.repo, base: 'main', pins: [], notesDir: t.notes };
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ gate, repo: t.repo, notes: t.notes, sides: [] }) };
  const runSteps = await import('../scripts/run-steps.mjs');
  const out = [];
  const code = await runSteps.runCommand('end', { repo: t.repo, notes: t.notes, sanad }, (l) => out.push(l));
  return { code, out: out.join('\n') };
}

test('[1.5.0 42] the final report (sanad.mjs end) shows every PR\'s table of a split task, and nothing for a task that is one PR', async () => {
  const one = task();
  write(one, GOOD);
  const plain = await end(one);
  assert.equal(plain.code, 0, plain.out);
  assert.doesNotMatch(plain.out, /^BEFORE \/ NOW/m, plain.out);
  const t = task();
  assert.equal(run(SPLIT, '--notes', t.notes, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2').code, 0);
  write(t, GOOD);
  assert.equal(show(t).code, 0);
  assert.equal(run(SPLIT, '--notes', t.notes, '--current', '2').code, 0);
  const r = await end(t);
  assert.equal(r.code, 0, r.out);
  const rows = r.out.split('\n');
  const at = rows.indexOf("BEFORE / NOW, every PR: the final report shows these tables as they are, in the owner's language");
  assert.ok(at > rows.findIndex((l) => /^END DONE: /.test(l)), r.out);
  assert.deepEqual(rows.slice(at + 1, at + 4), ['PR 1:', '| قبل | الآن |', '|---|---|'], r.out);
  assert.ok(rows.slice(at).includes('PR 2:') && rows.slice(at).includes("- not written yet: before-now.mjs show saves it at this PR's ready step"), r.out);
});

test('[1.5.0 42] the pages say the rule: CLAUDE.md names the owner\'s one exception to "no tables", the reporting contract and loop.md say it', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
  const claude = read('CLAUDE.md');
  const talk = claude.split('\n').find((l) => l.includes('No tables, boxes, headings'));
  assert.ok(talk, 'the "How you talk" bullet with the no-tables rule');
  assert.match(talk, /No tables, boxes, headings, nested lists, history, every-case lists, repeated summaries or "want more\?" \(the owner's one exception: the "before \/ now" summary at "ready for your try", `before-now\.mjs`\)\./);
  const skill = read('skills/sanad/SKILL.md');
  const contract = skill.slice(skill.indexOf('## Reporting contract'));
  const rule = contract.split('\n').find((l) => l.startsWith('- **What the change achieved, shown unasked.**'));
  assert.ok(rule, 'the reporting contract has the rule');
  for (const part of [/At "ready for your try", before the way to try it, the chat shows by itself, in the owner's language/, /two-column "before \/ now" table, one row per behaviour that changed, plain words, no code/, /the owner's one exception to "no tables"/, /the one or two files worth reading, one line why/, /what the deploy needs outside the repo, or "nothing"/, /A split task keeps it per PR; the handover and the final report show every PR's table/]) assert.match(rule, part);
  assert.match(read('skills/sanad/reference/loop.md'), /First the chat shows, unasked, what the change achieved \(`before-now\.mjs show`\)\./);
  assert.match(read('skills/sanad/reference/loop-rare-cases.md'), /^- What each PR achieved: at each PR's ready step, `before-now\.mjs show` checks/m);
});
