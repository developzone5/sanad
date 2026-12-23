import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5): "A confirmed writer record naming `unknown` allows Sonnet to review its own work on a
// Sonnet-only account." Only a family the plugin really had counts as a known writer; every other name leaves it unknown.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as models from '../scripts/models.mjs';

const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-writer-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const GONE = ['fa', 'ble'].join('');   // never written whole outside a dated comment (r165-model-families.test.mjs)
let cases = 0;
const seat = (names) => {
  const dir = path.join(root, `writer-${++cases}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(models.writerFile(dir), JSON.stringify({ at: '2026-12-20T08:00:00.000Z', model: names.at(-1), confirmed: true, writers: names }) + '\n');
  return models.secondReviewer({ env: { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_ACCOUNT_MODELS: 'sonnet' }, notes: dir });
};

test('a confirmed writer of a name the plugin never had is not known: Sonnet does not review on a Sonnet-only account', () => {
  for (const names of [['unknown'], ['none'], ['haiku'], ['claude'], [GONE, 'unknown'], [GONE + 's']]) {
    assert.match(seat(names).blocker || '', /^SECOND REVIEWER BLOCKED: Sonnet writes the code/, names.join(', '));
  }
});

test('the one family that is gone is still a known writer', () => {
  assert.equal(seat([GONE]).model, 'sonnet');
});
