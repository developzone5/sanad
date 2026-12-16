import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 33 — mark parsing): "a line whose text starts with '[' must start with one known
// mark exactly as written followed by one space; any other bracket start (tab, other case, unknown mark, no space) is
// refused as not plain." Items: D18 (promises.mjs read "[Hidden] x" or "[hidden]\tx" as a plain promise, with no path
// lines asked), D19 (rests-on.mjs read "[Rests on it] x" as a line the change does not rest on, so code could start on it).
// Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPromises } from '../scripts/promises.mjs';
import { readRestsOn, restsOnState } from '../scripts/rests-on.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-marks-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const notes = (file, text) => { const d = path.join(root, `n${++n}`); fs.mkdirSync(d); fs.writeFileSync(path.join(d, file), text); return d; };
const TEST = 'mail.test.mjs proves it on the last retry';

test('[family 33, D18] a promise whose text starts with "[" but not with one known mark and one space is refused', () => {
  for (const what of ['[Hidden] the password', '[hidden]\tthe password', '[hidden]the password', '[secret] the password', '[HIDDEN] the password', '[hidden] [always] the password', '[always]  the rule holds']) {
    const r = readPromises(notes('promises.md', `# What this change promises\n- ${what} | test: ${TEST}\n`));
    assert.ok(r.errors.some((e) => /starts with "\["/.test(e)), `${JSON.stringify(what)}: ${r.errors.join(' / ')}`);
  }
  const ok = readPromises(notes('promises.md', `# What this change promises\n- the total stays at or above zero | test: ${TEST}\n`));
  assert.deepEqual(ok.errors, []);
  const hidden = readPromises(notes('promises.md', `# What this change promises\n- [hidden] the password of the mail account | test: ${TEST}\n`));
  assert.equal(hidden.promises[0].kind, 'hidden', 'the exact mark is still read');
});

test('[family 33, D19] a rests-on line whose text starts with "[" but not with the exact mark and one space is refused', () => {
  for (const what of ['[Rests on it] the queue keeps the job id', '[rests on it]\tthe queue keeps the job id', '[rests on it]the queue keeps the job id', '[rests-on] the queue keeps the job id', '[rests on it]  the queue keeps the job id']) {
    const dir = notes('rests-on.md', `# What this change rests on\n- ${what} | not checked: the retry loses the job\n`);
    const r = readRestsOn(dir);
    assert.ok(r.errors.some((e) => /starts with "\["/.test(e)), `${JSON.stringify(what)}: ${r.errors.join(' / ')}`);
    assert.equal(restsOnState(dir).ok, false, 'code never starts on it');
  }
  const exact = readRestsOn(notes('rests-on.md', '# What this change rests on\n- [rests on it] the queue keeps the job id | not checked: the retry loses the job\n'));
  assert.deepEqual(exact.errors, []);
  assert.equal(exact.blocking.length, 1, 'the exact mark is still read');
});
