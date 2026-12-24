// 2026-12-15 (owner, 1.5.0 items 5 and 6, an addition): a real plan stop was about 45 lines with file names, line numbers
// and nine "rests on" lines; the owner could not tell what was asked of him. His rule, as he changed it the same day: "show
// it as fixed sections with plain headings, in this order: WHAT I WILL DO, WHAT CAN STOP IT, WHAT BREAKS ON DEPLOY, NOT
// CHECKED, ADDED BY ME (NEEDS YOUR YES), MY RECOMMENDATIONS. One or two short lines under each; a section with nothing says
// 'nothing'. Then 'Reply yes to all, or name the section to change', then the path of the full plan file. No file names or
// line numbers in the sections." Test: a plan with many findings prints the short form in the chat and writes the rest to
// the file. The tool reads the short plan's form only. Everything here is written under this test's own temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SECTIONS, REPLY_LINE, notPlain, planStop } from '../scripts/plan-stop.mjs';
import { STEPS, PLAN_SHAPE, PLAN_HEADINGS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'scripts', 'plan-stop.mjs');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-plan-stop-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (notes) => spawnSync(process.execPath, [tool, 'show', '--notes', notes], { encoding: 'utf8', windowsHide: true });
// 2026-12-19 (owner, 1.6.3 items 3 and 5): the plan shows the saved size and every ticket line with its check line.
const dir = (name) => {
  const d = path.join(root, name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'size.json'), JSON.stringify({ saved: 'small', why: 'behavior code with no risk signal' }));
  fs.writeFileSync(path.join(d, 'lines.md'), 'T1. A locked account cannot sign in\n');
  fs.writeFileSync(path.join(d, 'check.md'), '- [T1] a locked account is refused with a plain message\n');
  return d;
};
const many = (word, n) => Array.from({ length: n }, (_, i) => `- ${word} finding number ${i + 1} in plain words`).join('\n');
// 2026-12-16 (Codex review PR 113, family 22): the full plan holds each of the seven headings (steps.mjs PLAN_HEADINGS)
// once, with text under it, and the rests-on and promises checks (--plan) pass on the notes; else nothing prints.
const FULL_PLAN = PLAN_HEADINGS.map((h) => `## ${h}\n${h === 'TASK' ? '"the owner\'s words"' : h === 'PR PLAN' ? 'PR 1 — does: adds the check; PR 1 — serves: the login part' : `${h.toLowerCase()}: nothing for this change`}\n`).join('\n');
const PROMISES = '# What this change promises\n- a refused sign-in shows a plain message | test: src/login.test.mjs, the refused sign-in test\n';

test('[1.5.0 5, 6] a plan with many findings prints at most two lines per section in the chat, in the fixed order, and writes the rest to the full plan file', () => {
  const notes = dir('many');
  fs.writeFileSync(path.join(notes, 'plan.md'), FULL_PLAN);
  fs.writeFileSync(path.join(notes, 'rests-on.md'), '# What this change rests on\n- [rests on it] the sign-in service sends the user id | checked: a real token from the test server\n');
  fs.writeFileSync(path.join(notes, 'promises.md'), PROMISES);
  fs.writeFileSync(path.join(notes, 'plan-short.md'), [
    '## WHAT I WILL DO', '- add the account check to sign-in', '- show a plain message when it fails', '- also log the refusal',
    '## WHAT CAN STOP IT', many('stop', 9),
    '## WHAT BREAKS ON DEPLOY',
    '## NOT CHECKED', many('unchecked', 5),
    '## ADDED BY ME (NEEDS YOUR YES)', '- a test that makes the team update the error list',
    '## MY RECOMMENDATIONS', '- keep the old message for one release? I recommend yes: old screens still read it', many('recommend', 3),
  ].join('\n') + '\n');
  const r = run(notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  const full = path.join(notes, 'plan-full.md');
  // 1.6.5 item 10: a blank line before each heading, the ticket block and the reply line; "- " before each line under a heading.
  assert.deepEqual(lines, [
    '▸ size: small — behavior code with no risk signal',
    '', 'WHAT I WILL DO', '- add the account check to sign-in', '- show a plain message when it fails (+1 more in the full plan)',
    '', 'WHAT CAN STOP IT', '- stop finding number 1 in plain words', '- stop finding number 2 in plain words (+7 more in the full plan)',
    '', 'WHAT BREAKS ON DEPLOY', '- nothing',
    '', 'NOT CHECKED', '- unchecked finding number 1 in plain words', '- unchecked finding number 2 in plain words (+3 more in the full plan)',
    '', 'ADDED BY ME (NEEDS YOUR YES)', '- a test that makes the team update the error list',
    '', 'MY RECOMMENDATIONS', '- keep the old message for one release? I recommend yes: old screens still read it', '- recommend finding number 1 in plain words (+2 more in the full plan)',
    '', 'EVERY LINE OF THE TICKET, AND HOW IT IS COVERED', '- T1. A locked account cannot sign in → a locked account is refused with a plain message',
    '', REPLY_LINE, path.resolve(full),
    // 2026-12-16 (owner, 1.5.0 item 29): the plan question it saves for the plan, last (v15-fix-r3-short-ok.test.mjs).
    'Go with this plan?',
  ]);
  // The chat holds 18 short lines for 25 findings; every line is in the full plan file, with the full plan and rests-on.
  const text = fs.readFileSync(full, 'utf8');
  assert.ok(text.startsWith(FULL_PLAN.trimEnd()), text.slice(0, 200));
  for (const n of [1, 9]) assert.ok(text.includes(`- stop finding number ${n} in plain words`), `stop ${n}`);
  assert.ok(text.includes('- also log the refusal'));
  assert.ok(text.includes('## WHAT BREAKS ON DEPLOY\n- nothing'));
  assert.ok(text.includes('- recommend finding number 3 in plain words'));
  assert.ok(text.includes('the sign-in service sends the user id | checked: a real token from the test server'));
  // The ticket section holds the owner's own words, so the plain-words rule is not for it.
  for (const l of lines.slice(0, lines.indexOf('EVERY LINE OF THE TICKET, AND HOW IT IS COVERED'))) assert.equal(notPlain(l.replace(/ \(\+\d+ more in the full plan\)$/, '')), '', l);
});

test('[1.5.0 5, 6] a line with a file name, a path, a line number, a short code or a command option is refused and named; nothing is written', () => {
  for (const [bad, why] of [
    ['change src/auth/login.cs', /a path or a code mark/],
    ['change the login.cs file', /a file name/],
    ['the check at line 42', /a line number/],
    ['the place at Login:42', /a line number/],
    ['close C3 first', /a short code like C3/],
    ['run it with --strict', /a command option/],
    ['use `npm test`', /a path or a code mark/],
    ['x'.repeat(141), /longer than 140 characters/],
  ]) {
    const notes = dir(`bad-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(path.join(notes, 'plan.md'), FULL_PLAN);
    // 2026-12-16 (Codex review PR 113, family 22): every other part of the plan passes, so the bad line alone refuses it.
    fs.writeFileSync(path.join(notes, 'rests-on.md'), '# What this change rests on\n- [rests on it] the sign-in service sends the user id | checked: a real token from the test server\n');
    fs.writeFileSync(path.join(notes, 'promises.md'), PROMISES);
    fs.writeFileSync(path.join(notes, 'plan-short.md'), SECTIONS.map((s, i) => `## ${s}\n${i === 1 ? `- ${bad}\n` : i === 0 ? '- add the check\n' : ''}`).join(''));
    const r = run(notes);
    assert.equal(r.status, 1, bad);
    assert.equal(r.stdout.trim().split(/\r?\n/).length, 1, `only the bad line is refused\n${r.stdout}`);
    assert.match(r.stdout, /^PLAN STOP: refused — WHAT CAN STOP IT: ".*" is not short and plain/m, bad);
    assert.match(r.stdout, why, bad);
    assert.equal(fs.existsSync(path.join(notes, 'plan-full.md')), false, bad);
  }
  assert.equal(notPlain('أضيف فحص الحساب عند الدخول'), '', 'plain words in any language pass');
});

test('[1.5.0 5, 6] the six headings must be there in their order, WHAT I WILL DO needs a line, and the full plan file must exist', () => {
  const notes = dir('form');
  fs.writeFileSync(path.join(notes, 'plan-short.md'), SECTIONS.slice().reverse().map((s) => `## ${s}\n- a line\n`).join(''));
  let r = planStop(notes);
  assert.equal(r.ok, false);
  assert.match(r.errors.join('\n'), /the headings must be exactly these six, in this order/);
  assert.match(r.errors.join('\n'), /the full plan is missing/);
  fs.writeFileSync(path.join(notes, 'plan.md'), FULL_PLAN);
  fs.writeFileSync(path.join(notes, 'plan-short.md'), SECTIONS.map((s) => `## ${s}\n`).join(''));
  r = planStop(notes);
  assert.match(r.errors.join('\n'), /WHAT I WILL DO needs at least one line/);
  fs.rmSync(path.join(notes, 'plan-short.md'));
  r = run(notes);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /the short plan is missing/);
  assert.equal(run('').status, 2);
});

test('[1.5.0 5, 6] the plan step prints the short-plan headings and the command, and the full plan asks its questions with my recommended answer', () => {
  const size = STEPS.find((s) => s.id === 'size');
  const c = { repo: 'C:/work/repo', notes: 'C:/work/notes', engine: 'claude' };
  const lines = size.lines(c, { plan: null, switches: {}, decisions: [], git: {}, has: {} }).map((l) => l.text);
  const chat = lines.find((t) => /The chat shows only the SHORT plan/.test(t)) || '';
  assert.match(chat, /WHAT I WILL DO, WHAT CAN STOP IT, WHAT BREAKS ON DEPLOY, NOT CHECKED, ADDED BY ME \(NEEDS YOUR YES\), MY RECOMMENDATIONS/);
  assert.match(chat, /no file names, line numbers, short codes or tool names/);
  assert.ok(lines.some((t) => /plan-stop\.mjs"? show --notes C:\/work\/notes$/.test(t)), lines.join('\n'));
  assert.ok(lines.some((t) => /^send exactly the lines it prints and nothing else/.test(t)));
  assert.ok(PLAN_SHAPE.some((l) => /^7\. QUESTIONS: each one with the answer I recommend, .*"yes to all"$/.test(l)));
});

test('[1.5.0 5, 6] the loop\'s rare cases say the rule', () => {
  const rare = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'loop-rare-cases.md'), 'utf8');
  assert.match(rare, /The chat shows only the short plan \(`plan-stop\.mjs show`\): six fixed sections with plain headings, in this order: WHAT I WILL DO, WHAT CAN STOP IT, WHAT BREAKS ON DEPLOY, NOT CHECKED, ADDED BY ME \(NEEDS YOUR YES\), MY RECOMMENDATIONS/);
  assert.match(rare, /Reply yes to all, or name the section to change/);
});
