// 2026-12-12 (Codex re-check, PR 110 F5, N11): the owner's quoted go on the plan. A Gulf or plain "cannot" refusal never
// drops a ticket line; a clear affirmative phrase that holds ما or No ("موافق على ما سبق", "No objections, go ahead") does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderLines } from '../scripts/lines.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r2-go-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete env.CLAUDE_CODE_SESSION_ID;
let n = 0;
function linesFile() {
  const dir = fs.mkdtempSync(path.join(root, 'lines-' + (++n) + '-'));
  const out = path.join(dir, 'lines.md');
  const text = renderLines(['Show the role in the page language.', 'Every other word is Arabic, so this looks broken.']);
  fs.writeFileSync(out, text);
  return { out, text };
}
const drop = (out, go) => spawnSync(process.execPath, [path.join(scripts, 'lines.mjs'), '--drop', 'T2', '--go', go, '--out', out], { encoding: 'utf8', windowsHide: true, env });

test('[codex 110 F5] "ماني موافق", "I cannot approve" and other refusals never drop a ticket line', () => {
  const { out, text } = linesFile();
  for (const go of ['ماني موافق', 'I cannot approve', 'مب موافق', 'موب موافق', 'مانيب موافق', 'I refuse, ok?', 'ok, one objection']) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" must be refused: ${r.stdout}`);
    assert.match(r.stderr, /says no/, `--go "${go}" is refused as a no`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
});

test('[r2 110 N11] "موافق على ما سبق" and "No objections, go ahead" drop the line; a refusal beside such a phrase is still no', () => {
  for (const go of ['موافق على ما سبق', 'No objections, go ahead', 'لا مانع، موافق', 'ما عندي مانع، تم', 'no problem, go']) {
    const { out } = linesFile();
    const r = drop(out, go);
    assert.equal(r.status, 0, `--go "${go}" is a clear go: ${r.stderr}`);
    assert.match(fs.readFileSync(out, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: /m);
  }
  const { out, text } = linesFile();
  for (const go of ['No objections, but wait', 'غير موافق على ما سبق', 'no problem, but do not go', 'لا مانع لكن لا تكمل، ok']) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" must be refused: ${r.stdout}`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
});
