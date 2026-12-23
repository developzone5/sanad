import './safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 item 5): "Short ticket list. Headings, story, problem and background lines are left out on their
// own, with no yes needed. The plan shows only lines that need work; lines covered the same way share one line. The full
// list stays in plan-full.md."
// These tests pin: lines.mjs marks heading, story, problem and background lines in lines.md, asking nothing; such a line
// needs no check line; the printed plan shows only the lines that need work, one line for lines covered the same way and
// one line that counts the rest; plan-full.md keeps every line with its cover.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tickets from '../scripts/check-ticket-lines.mjs';
import { PLAN_HEADINGS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-short-ticket-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const node = (tool, ...args) => spawnSync(process.execPath, [path.join(scripts, tool), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });

// A ticket shaped like TUW-273: a story, a problem, background, then the lines that need work.
const TICKET = [
  '## Story',
  'As a teacher, I want to see only my own exams.',
  '',
  '## Problem',
  'Teachers see every exam of the school today.',
  '',
  '## Background',
  'The school asked for this in May.',
  '',
  '## Acceptance criteria',
  '- The exam list shows each teacher\'s own exams.',
  '- A former teacher no longer sees the exams.',
  '- A count of 3 to 10 takes the plural word in Arabic.',
  '',
].join('\n');

test('[1.6.4 item 5] lines.mjs leaves headings, story, problem and background lines out on its own, with no question', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const from = path.join(notes, 'ticket-in.md');
  fs.writeFileSync(from, TICKET);
  const out = path.join(notes, 'lines.md');
  const r = node('lines.mjs', '--from', from, '--out', out);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const rows = fs.readFileSync(out, 'utf8').split('\n').filter((l) => /^T\d+\./.test(l));
  assert.deepEqual(rows, [
    'T1. [left out on its own: heading] Story',
    'T2. [left out on its own: story] As a teacher, I want to see only my own exams.',
    'T3. [left out on its own: heading] Problem',
    'T4. [left out on its own: problem] Teachers see every exam of the school today.',
    'T5. [left out on its own: heading] Background',
    'T6. [left out on its own: background] The school asked for this in May.',
    'T7. [left out on its own: heading] Acceptance criteria',
    'T8. The exam list shows each teacher\'s own exams.',
    'T9. A former teacher no longer sees the exams.',
    'T10. A count of 3 to 10 takes the plural word in Arabic.',
  ]);
  assert.match(r.stdout, /^LEFT OUT ON THEIR OWN: T1 \(heading\), T2 \(story\), T3 \(heading\), T4 \(problem\), T5 \(heading\), T6 \(background\), T7 \(heading\) — /m);
  assert.doesNotMatch(r.stdout.split('\n').find((l) => l.startsWith('LEFT OUT')), /--go|\byes\b/i, 'no yes is asked for a left-out line');
  // A ticket of such lines only keeps every line: nothing would be left to prove.
  fs.writeFileSync(from, '## Background\nThe school asked for this in May.\n');
  const only = node('lines.mjs', '--from', from, '--out', out);
  assert.equal(only.status, 0, only.stdout + only.stderr);
  assert.doesNotMatch(fs.readFileSync(out, 'utf8'), /left out on its own/);
});

test('[1.6.4 item 5] a left-out line needs no check line and is read as no live line', () => {
  assert.ok(tickets.LEFT_OUT instanceof RegExp, 'check-ticket-lines.mjs exports LEFT_OUT');
  const d = tickets.droppedOf('T2. [left out on its own: story] As a teacher, I want to see only my own exams.');
  assert.ok(d, 'droppedOf reads a left-out line');
  assert.equal(d.leftOut, 'story');
  assert.equal(d.text, 'As a teacher, I want to see only my own exams.');
  assert.equal(tickets.droppedOf('T2. [left out on its own: anything] words'), null, 'only the four kinds count');
  assert.equal(tickets.droppedOf('T2. As a teacher, I want it.'), null);
});

test('[1.6.4 item 5] the printed plan shows only lines that need work, one line for lines covered the same way; plan-full.md keeps all', () => {
  const notes = fs.mkdtempSync(path.join(root, 'plan-'));
  const w = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  w('size.json', JSON.stringify({ saved: 'medium', why: 'database query shape' }));
  w('lines.md', [
    'T1. [left out on its own: story] As a teacher, I want to see only my own exams.',
    'T2. The exam list shows each teacher\'s own exams',
    'T3. A former teacher no longer sees the exams',
    'T4. A count of 3 to 10 takes the plural word in Arabic',
    'T5. [dropped by the user: "not this sprint"] The list can be printed',
    'T6. The school asked for this in May',
    '',
  ].join('\n'));
  w('plan.md', PLAN_HEADINGS.map((h) => `## ${h}\n${h.toLowerCase()} in plain words\n`).join('\n') + '\nT6: background, no check\n');
  w('plan-short.md', '## WHAT I WILL DO\n- show each teacher only the exams of their own classes\n## WHAT CAN STOP IT\n## WHAT BREAKS ON DEPLOY\n## NOT CHECKED\n## ADDED BY ME (NEEDS YOUR YES)\n## MY RECOMMENDATIONS\n');
  w('rests-on.md', '# What this change rests on\n- [rests on it] the exam keeps the teacher who made it | checked: the exam table on the test server\n');
  w('promises.md', '# What this change promises\n- a former teacher sees no exam | test: the exam list test\n');
  w('check.md', '- [T2,T3] the list holds only the exams of a current teacher\n- [T4] the count 3 shows the plural word\n');
  const r = node('plan-stop.mjs', 'show', '--notes', notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  const at = lines.indexOf('EVERY LINE OF THE TICKET, AND HOW IT IS COVERED');
  assert.ok(at > 0, r.stdout);
  // 1.6.5 item 10: each line under a heading is a "- " line.
  assert.deepEqual(lines.slice(at + 1, at + 4), [
    '- T2, T3. The exam list shows each teacher\'s own exams (+1 more line covered the same way) → the list holds only the exams of a current teacher',
    '- T4. A count of 3 to 10 takes the plural word in Arabic → the count 3 shows the plural word',
    '- 3 lines need no work here and are not shown: T1, T5, T6; your yes leaves out T6; every line is in plan-full.md',
  ]);
  assert.doesNotMatch(r.stdout, /As a teacher|can be printed|asked for this in May/);
  const full = fs.readFileSync(path.join(notes, 'plan-full.md'), 'utf8');
  for (const want of [/- T1\. As a teacher, I want to see only my own exams\.\n {2}- left out on its own: story, nothing to prove/, /- T3\. A former teacher no longer sees the exams\n {2}- the list holds only the exams of a current teacher/, /- T5\. The list can be printed\n {2}- left out, in your words: "not this sprint"/, /- T6\. The school asked for this in May\n/]) assert.match(full, want);
});

// ---------- 2026-12-20: findings of the Codex attack on PR 118, each red on the code before its fix ----------
test('[PR 118 attack] a requirement is never left out: list items, "must" lines and lines after "Acceptance criteria:" stay', async () => {
  const { ticketParts, renderLines } = await import('../scripts/lines.mjs');
  const got = Object.fromEntries(ticketParts([
    '## Background', 'The school asked for this in May.', 'The list must hide closed exams.', '- Show the teacher name', '',
    'Acceptance criteria:', 'The page loads the list once.', '',
    '## Description', 'The export writes one row per exam.', '', '## Summary', 'Rename the button to Save.', '', '**Hide the Delete button.**', '',
  ].join('\n')).map((p) => [p.text, p.kind]));
  assert.equal(got['The school asked for this in May.'], 'background');
  for (const live of ['The list must hide closed exams.', 'Show the teacher name', 'The page loads the list once.', 'The export writes one row per exam.', 'Rename the button to Save.', '**Hide the Delete button.**']) {
    assert.equal(got[live], '', `${live} needs work: ${JSON.stringify(got)}`);
  }
  // The ticket's own text never carries a mark of Sanad's.
  const lines = renderLines(['[left out on its own: story] Delete the old exams', '[dropped by the user: "x"] Keep the log']);
  for (const l of lines.split('\n').filter((x) => /^T\d/.test(x))) assert.equal(tickets.droppedOf(l), null, l);
});

test('[PR 118 attack] a line left out on its own is no goal, is never named the owner\'s drop, and must still be the ticket\'s text', async () => {
  const { goalCount } = await import('../scripts/notes.mjs');
  const { ticketCover } = await import('../scripts/plan-stop.mjs');
  const siblings = await import('../scripts/siblings.mjs'), review = await import('../scripts/review-brief.mjs');
  const d = fs.mkdtempSync(path.join(root, 'left-'));
  const lines = 'T1. [left out on its own: background] The school asked in May\nT2. The list is sorted by date\n';
  fs.writeFileSync(path.join(d, 'lines.md'), lines);
  assert.equal(typeof goalCount, 'function', 'notes.mjs counts the goals');
  assert.equal(goalCount(d), 1);
  assert.equal(siblings.ticketRows(lines)[0].leftOut, 'background');
  const brief = siblings.buildBrief({ repo: '/r', ticket: ['x'], checks: [], list: { names: ['a'], places: [] }, leftOut: [1] });
  assert.match(brief, /\(T1 left out on their own: .*not the user's decision/);
  const base = { repo: 'C:/r', branch: 'b', base: 'origin/staging', mergeBase: 'a'.repeat(40), ticket: 't', outside: { other: [], decided: [] }, facts: {}, size: 'small', changed: [], checks: ['C1'] };
  const text = review.buildFreshBrief({ ...base, dropped: [{ n: 1, text: '[left out on its own: background] The school asked in May' }, { n: 3, text: 'Print it' }] });
  assert.match(text, /## Dropped by the owner[^\n]*\n\n- T3\. Print it\n/);
  assert.match(text, /## Left out by Sanad on its own[^\n]*not the owner's decision[^\n]*\n\n- T1\. /);
  // The ticket changed after lines.md was written: the same count of lines, another text under the mark.
  // 2026-12-20 (second read): the line's kind is read from the ticket too, so the ticket says it is background ("Background: …").
  const at = { check: '- [T2] the newest exam is first\n', plan: '' }, labelled = lines.replace('] The school', '] Background: The school');
  assert.deepEqual(ticketCover({ lines: labelled, ...at, ticket: 'Background: The school asked in May\nThe list is sorted by date\n' }).errors, []);
  const moved = ticketCover({ lines, ...at, ticket: 'Delete the closed exams\nThe list is sorted by date\n' });
  assert.match(moved.errors.join('\n'), /the ticket's line 1 is now "Delete the closed exams", and lines\.md left out another text there/);
});

test('[PR 118 attack] an Arabic story line is left out on its own', async () => {
  const { ticketParts } = await import('../scripts/lines.mjs');
  assert.equal(ticketParts('بصفتي معلما أريد رؤية اختباراتي فقط.\n')[0].kind, 'story');
});

test('[PR 118 attack] the plan shows a line with its own check, also when plan.md calls it background', async () => {
  const { ticketCover } = await import('../scripts/plan-stop.mjs');
  const { rows } = ticketCover({ lines: 'T1. The list is sorted by date\nT2. The school asked in May\n', check: '- [T1] the newest exam is first\n', plan: 'T1: background, no check\nT2: background, no check\n' });
  assert.deepEqual(rows.map((r) => [r.n, r.work]), [[1, true], [2, false]]);
});

// 2026-12-20 (owner, from the live try of 1.6.4): "when the plan says "your yes leaves them out", a "Yes to all" reply, with
// or without a change, also drops those lines. Keep the plain-yes rule only for push, publish, merge, release and ship."
test('[1.6.4 live try] "Yes to all", with or without a change, drops the lines the plan leaves out; a change that names one keeps it', () => {
  const drop = (reply, { plan = 'T2: background, no check\nT3: background, no check\n', line = 'T2', question = 'Go with this plan?', tag = 'plan', later = 'I build it now.' } = {}) => {
    const d = fs.mkdtempSync(path.join(root, 'go-')), file = path.join(d, 'lines.md'), log = path.join(d, 's.jsonl');
    fs.writeFileSync(file, 'T1. The price never goes below zero\nT2. No ticket, work on the current branch\nT3. Keep the old menu for now\n');
    fs.writeFileSync(path.join(d, 'plan.md'), plan);
    const ask = node('notes.mjs', 'ask-yn', '--question', question, '--for', tag, '--notes', d);
    assert.equal(ask.status, 0, ask.stdout + ask.stderr);
    const at = (s) => new Date(Date.now() + s * 1000).toISOString();
    const says = (text, s) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(s) });
    // As in the live session: Sanad wrote a line after the owner's reply, before it dropped the lines.
    fs.writeFileSync(log, [says(`The plan.\n${question}`, 2), { type: 'user', message: { role: 'user', content: reply }, timestamp: at(3), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' }, ...(later ? [says(later, 4)] : [])].map((e) => JSON.stringify(e) + '\n').join(''));
    const r = node('lines.mjs', '--drop', line, '--go', reply, '--out', file, '--transcript', log);
    return { code: r.status, text: fs.readFileSync(file, 'utf8'), said: r.stdout + r.stderr };
  };
  for (const reply of ['Yes to all', 'yes to all.', 'Yes to all, with one change: put the percent used in each new test\'s name.', 'Yes, with one change: use a constant.', 'نعم للكل', 'نعم للكل، مع تغيير واحد: استخدم ثابتا', 'yes']) {
    const r = drop(reply);
    assert.equal(r.code, 0, `${reply}\n${r.said}`);
    assert.match(r.text, /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: /m, reply);
  }
  for (const [reply, o] of [
    ['Yes to all, with one change: keep T2.', {}], ['Yes to all, with one change: test T2 and T3 too.', {}], ['Yes to all, with one change: check the background lines.', {}],
    ['Yes to all, with one change: the old menu must stay tested.', { line: 'T3' }],
    ['Yes to all, but wait.', {}], ['Yes to all?', {}],
    ['Yes to all', { plan: 'T3: background, no check\n' }],   // the plan did not say this line is left out
    ['Yes to all', { question: 'Push the branch now?', tag: 'push-now' }],
  ]) {
    const r = drop(reply, o);
    assert.equal(r.code, 2, `${reply} ${JSON.stringify(o)}\n${r.said}`);
    assert.doesNotMatch(r.text, /dropped by the user/, reply);
  }
});

test('[PR 118 attack] --drop needs words the owner typed; "Yes, ..." with more words drops nothing', () => {
  const d = fs.mkdtempSync(path.join(root, 'drop-')), file = path.join(d, 'lines.md'), log = path.join(d, 's.jsonl');
  fs.writeFileSync(file, 'T1. One line here\nT2. Another line here\n');
  fs.writeFileSync(log, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Yes, keep the old name. Leave the second line for later.' }, timestamp: new Date().toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' }) + '\n');
  const drop = (words) => node('lines.mjs', '--drop', 'T2', '--words', words, '--out', file, '--transcript', log);
  for (const words of ['the owner does not need this line', 'Yes, keep the old name.']) {
    const r = drop(words);
    assert.equal(r.status, 2, words + '\n' + r.stdout + r.stderr);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /dropped by the user/);
  }
  const ok = drop('Leave the second line for later.');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});
