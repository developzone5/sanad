// 2026-12-12 (Codex re-check, PR 110 F5, N11): the owner's quoted go on the plan. A Gulf or plain "cannot" refusal never
// drops a ticket line. 2026-12-13 (owner, PR 110 go words): an affirmative phrase ("موافق على ما سبق", "No objections, go
// ahead") is no longer read either: only the fixed approvals drop a line, and every other go is "not sure".
import './safe-env.mjs';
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
    // 2026-12-13 (owner, PR 110 go words): outside the fixed approvals the go is "not sure", not read as a no.
    assert.match(r.stderr, /not sure — ask the owner once more/, `--go "${go}" asks once more`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
});

// 2026-12-13 (owner, PR 110 go words): these phrases were read as a go (N11); only a whole-message entry of the fixed
// approvals drops a line now, so each is "not sure" and the owner is asked once more.
test('[r2 110 N11] "موافق على ما سبق", "No objections, go ahead" and a refusal beside them drop nothing: not sure, ask once more', () => {
  const { out, text } = linesFile();
  for (const go of ['موافق على ما سبق', 'No objections, go ahead', 'لا مانع، موافق', 'ما عندي مانع، تم', 'no problem, go']) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" drops nothing: ${r.stdout}`);
    assert.match(r.stderr, /not sure — ask the owner once more/, `--go "${go}" asks once more`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
  for (const go of ['No objections, but wait', 'غير موافق على ما سبق', 'no problem, but do not go', 'لا مانع لكن لا تكمل، ok']) {
    const r = drop(out, go);
    assert.equal(r.status, 2, `--go "${go}" must be refused: ${r.stdout}`);
    assert.equal(fs.readFileSync(out, 'utf8'), text, `--go "${go}" left the lines file as it was`);
  }
});
