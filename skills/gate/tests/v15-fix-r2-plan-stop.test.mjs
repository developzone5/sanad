import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 22, round 2): "the plan text is built from ONE read of promises.md and
// rests-on.md, the same read the checks used; any 'not checked' line shows in NOT CHECKED, or the plan does not go out."
// Items: plan-stop.mjs:123 (a [rests on it] line marked not checked, an empty NOT CHECKED section: the reply line asked
// for a yes while the section said "nothing"), plan-stop.mjs:125 (promises.md changed between the check and the reads
// that built the plan). Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planStop, SECTIONS } from '../scripts/plan-stop.mjs';
import * as steps from '../scripts/steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-plan-stop-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const SHORT = SECTIONS.map((s, i) => `## ${s}\n${i === 0 ? '- add the account check to sign-in\n' : ''}`).join('');
const PROMISES = '# What this change promises\n- a locked account never signs in | test: login.test.mjs refuses the locked account\n';
const fullPlan = () => steps.PLAN_HEADINGS.map((h) => `## ${h}\n${h} — words written under it.\n`).join('\n');
let n = 0;
function notes(files) {
  const d = path.join(root, `n${++n}`);
  fs.mkdirSync(d);
  // 2026-12-19 (owner, 1.6.3 items 3 and 5): the saved size and the ticket's lines with their check lines are in every plan.
  const base = { 'size.json': JSON.stringify({ saved: 'small', why: 'behavior code with no risk signal' }), 'lines.md': 'T1. A locked account cannot sign in\n', 'check.md': '- [T1] a locked account is refused\n' };
  for (const [name, text] of Object.entries({ ...base, ...files })) fs.writeFileSync(path.join(d, name), text);
  return d;
}
// 1.6.5 item 10: the lines under a heading are "- " lines, and a blank line comes before the next heading.
const notChecked = (chat) => chat.slice(chat.indexOf('NOT CHECKED') + 1, chat.indexOf(SECTIONS[4])).filter((l) => l !== '').map((l) => l.replace(/^- /, ''));

test('[family 22, plan-stop.mjs:123] a not-checked line of rests-on shows under NOT CHECKED, never "nothing"', () => {
  for (const rests of [
    '# What this change rests on\n- [rests on it] the sign-in service sends the user id | not checked: every sign-in fails\n',
    '# What this change rests on\n- the sign-in service sends the user id | not checked: the audit line is empty\n',
  ]) {
    const r = planStop(notes({ 'plan-short.md': SHORT, 'plan.md': fullPlan(), 'rests-on.md': rests, 'promises.md': PROMISES }));
    assert.equal(r.ok, true, r.errors.join('\n'));
    const under = notChecked(r.chat);
    assert.ok(under.length && !under.includes('nothing'), `NOT CHECKED: ${under.join(' / ')}`);
    assert.match(under.join(' '), /not checked/i);
  }
});

// Round 3 (plan-stop.mjs:149): "nothing" is only ever the tool's word; a planner's "- nothing" line is refused, and the
// tool's own line stands first under NOT CHECKED, before the planner's lines.
test('[family 22, round 3, plan-stop.mjs:149] the planner\'s "nothing" never stands beside an unchecked dependency', () => {
  const rests = '# What this change rests on\n- [rests on it] the sign-in service sends the user id | not checked: every sign-in fails\n';
  for (const word of ['nothing', 'Nothing.']) {
    const r = planStop(notes({ 'plan-short.md': SHORT.replace('## NOT CHECKED\n', `## NOT CHECKED\n- ${word}\n`), 'plan.md': fullPlan(), 'rests-on.md': rests, 'promises.md': PROMISES }));
    assert.equal(r.ok, false, r.chat.join(' / '));
    assert.match(r.errors.join('\n'), /NOT CHECKED: "- nothing\.?" is no line/i);
  }
  const r = planStop(notes({ 'plan-short.md': SHORT.replace('## NOT CHECKED\n', '## NOT CHECKED\n- the old mobile app was not tried\n'), 'plan.md': fullPlan(), 'rests-on.md': rests, 'promises.md': PROMISES }));
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.deepEqual(notChecked(r.chat), ['1 thing the change depends on is not checked (1 of them the whole change rests on)', 'the old mobile app was not tried']);
});

test('[family 22, plan-stop.mjs:125] the plan is built from the one read the checks used', () => {
  const rests = '# What this change rests on\n- [rests on it] the sign-in service sends the user id | checked: a real token from the test server\n';
  const d = notes({ 'plan-short.md': SHORT, 'plan.md': fullPlan(), 'rests-on.md': rests, 'promises.md': PROMISES });
  const reads = new Map();
  // The stand-in reader: the second read of a file gets other text (the file changed after the check).
  const read = (file) => {
    const name = path.basename(file);
    reads.set(name, (reads.get(name) || 0) + 1);
    const text = fs.readFileSync(file, 'utf8');
    return reads.get(name) > 1 ? 'CHANGED AFTER THE CHECK\n' : text;
  };
  const r = planStop(d, { read });
  assert.equal(r.ok, true, r.errors.join('\n'));
  for (const name of ['promises.md', 'rests-on.md', 'plan.md', 'plan-short.md', 'lines.md', 'check.md', 'size.json']) assert.equal(reads.get(name), 1, `${name} is read once`);
  assert.doesNotMatch(r.full, /CHANGED AFTER THE CHECK/);
  assert.ok(r.full.includes(PROMISES.trim()) && r.full.includes(rests.trim()), r.full);
});
