// 2026-12-13 (owner, PR 110 go words): "accept only a short fixed list of clear approvals as the owner's whole message,
// in English and Arabic. Any other wording is 'not sure': ask once more." lines.mjs --drop T<n> --go "<go>" drops a
// background line only for a whole-message entry of GO_APPROVALS; anything else is "not sure", never an approval and
// never read as a refusal. Every lines file here is a fake one in a temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as linesLib from '../scripts/lines.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r5-go-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete env.CLAUDE_CODE_SESSION_ID;
let made = 0;
function linesFile() {
  const out = path.join(fs.mkdtempSync(path.join(root, 'lines-' + (++made) + '-')), 'lines.md');
  const text = linesLib.renderLines(['Show the role in the page language.', 'Every other word is Arabic, so this looks broken.', 'Keep the old menu.']);
  fs.writeFileSync(out, text);
  return { out, text };
}
const drop = (out, go, line = 'T2', log = '') => spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', line, '--go', go, '--out', out, ...(log ? ['--transcript', log] : [])], { encoding: 'utf8', windowsHide: true, env });
const NOT_SURE = /not sure — ask the owner once more, with a plain yes/;
// 2026-12-16 (Codex review PR 113, family 28, wave 2): an approval drops the line only as the owner's whole newest message
// right after Sanad's message whose last line is the plan's saved question (ask-yn). The plan's question saved in `folder`,
// and a session log of that message and his reply `go`; returns the log's path.
const PLAN_Q = 'Go with this plan?';
// 2026-12-16 (Codex review PR 113, family 28, round 2): the question is saved for the plan (--for plan).
function planGoLog(folder, go) {
  const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask-yn', '--question', PLAN_Q, '--for', 'plan', '--notes', folder], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = Date.now() + 2000;
  const file = path.join(folder, 'plan-session.jsonl');
  fs.writeFileSync(file, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'T2: background, no check\n' + PLAN_Q }] }, timestamp: new Date(after).toISOString() },
    { type: 'user', message: { role: 'user', content: go }, timestamp: new Date(after + 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'plan' },
  ].map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
}

test('[r5 110 go] the approvals are one short exported list; a whole-message entry drops the line (case, spaces, end marks aside)', () => {
  const list = linesLib.GO_APPROVALS;
  assert.ok(Array.isArray(list) && Object.isFrozen(list), 'GO_APPROVALS is one exported, frozen list');
  assert.ok(list.length <= 15, `the list stays short: ${list.length} entries`);
  for (const entry of ['yes', 'go', 'go ahead', 'approve', 'approved', 'ok', 'okay', 'نعم', 'موافق', 'تم', 'اعتمد']) assert.ok(list.includes(entry), `the list holds "${entry}"`);
  // 2026-12-16 (Codex review PR 113, family 28, round 2): goApproves still reads end marks aside, but a drop takes only
  // his exact word, so a go with an end mark drops nothing even after the saved plan question.
  for (const go of ['Yes.', 'Go ahead!', 'تم،', 'APPROVED.']) {
    assert.equal(linesLib.goApproves(go), true, `"${go}" approves`);
    const { out, text } = linesFile();
    assert.equal(drop(out, go, 'T2', planGoLog(path.dirname(out), go)).status, 2, `--go "${go}" is not his exact word`);
    assert.equal(fs.readFileSync(out, 'utf8'), text);
  }
  for (const go of ['yes', 'go', 'approve', 'نعم', 'موافق', 'OK', '  okay  ', 'اعتمد']) {
    assert.equal(linesLib.goApproves(go), true, `"${go}" approves`);
    const { out, text } = linesFile();
    // The approval alone, with no saved question and no session log: NOT SURE, nothing dropped.
    const alone = drop(out, go);
    assert.equal(alone.status, 2, `--go "${go}" alone: ${alone.stdout}`);
    assert.match(alone.stderr, /NOT SURE/);
    assert.equal(fs.readFileSync(out, 'utf8'), text);
    const r = drop(out, go, 'T2', planGoLog(path.dirname(out), go));
    assert.equal(r.status, 0, `--go "${go}" is a plain yes: ${r.stderr}`);
    assert.match(fs.readFileSync(out, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: /m, `--go "${go}" dropped T2`);
  }
  // The dropped line's number plays no part: the same yes drops T3.
  const { out } = linesFile();
  assert.equal(drop(out, 'yes', 'T3', planGoLog(path.dirname(out), 'yes')).status, 0);
  assert.match(fs.readFileSync(out, 'utf8'), /^T3\. \[dropped by the user: "background, no check; the owner's go on the plan: yes"\] Keep the old menu\.$/m);
});

test('[r5 110 go] an objection, a keep of the line or a yes inside a longer sentence never approves: not sure, ask once more', () => {
  const { out, text } = linesFile();
  for (const go of [
    'I object to dropping T2. Go ahead with the rest.', 'Yes, but keep T2.', 'Go ahead with the rest.', 'yes T2', 'yes, drop T2',
    'No objections, go ahead', 'موافق على ما سبق', 'نعم، لكن خل T2', 'غير موافق', 'not ok', 'ok?', 'yes?', 'نعم؟',
  ]) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" drops nothing: ${r.stdout}`);
    assert.match(r.stderr, NOT_SURE, `--go "${go}" asks once more`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
    assert.equal(linesLib.goApproves(go), false, `"${go}" does not approve`);
  }
});

test('[r5 110 go] other wording is "not sure", never read as a refusal', () => {
  const { out, text } = linesFile();
  for (const go of ['Yes. Drop T2 and test against staging.', 'No.', 'no', 'I cannot approve', 'maybe ok', 'لا']) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" drops nothing: ${r.stdout}`);
    assert.match(r.stderr, NOT_SURE, `--go "${go}" is not sure`);
    assert.doesNotMatch(r.stderr, /says no|holds no go|refus/i, `--go "${go}" is not read as a refusal`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
});
