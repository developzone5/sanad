import './safe-env.mjs';
// 2026-12-22 (second review of 1.6.5): the writer a task's record confirms, when its family is gone since. The second
// reviewer may never be the model that wrote the code; a writer that is not known still blocks it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as models from '../scripts/models.mjs';

const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-writer-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The family that is gone is never written whole here (r165-model-families.test.mjs).
const GONE = ['fa', 'ble'].join('');
let cases = 0;
const reviewer = (record, account) => {
  const dir = path.join(root, `writer-${++cases}`);
  fs.mkdirSync(dir);
  if (record) fs.writeFileSync(models.writerFile(dir), JSON.stringify({ at: '2026-12-20T08:00:00.000Z', ...record }) + '\n');
  const env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), SANAD_ACCOUNT_MODELS: account };
  return { seat: models.secondReviewer({ env, notes: dir }), dir, env };
};

test('a confirmed writer of a family that is gone lets Sonnet review on an account with Sonnet only', () => {
  const r = reviewer({ model: GONE, confirmed: true, writers: [GONE] }, 'sonnet');
  assert.equal(r.seat.model, 'sonnet', JSON.stringify(r.seat));
  // The next confirmed writer joins it: once Sonnet wrote too, Sonnet is no reviewer.
  models.taskWriter(r.dir, { env: r.env, model: 'sonnet' });
  assert.match(models.secondReviewer({ env: r.env, notes: r.dir }).blocker || '', /Sonnet writes the code of this task/);
  assert.deepEqual(JSON.parse(fs.readFileSync(models.writerFile(r.dir), 'utf8')).writers, [GONE, 'sonnet']);
});

test('a writer that is not known still blocks Sonnet on an account with Sonnet only', () => {
  for (const [name, record] of [
    ['no record', null],
    ['only an estimate', { model: GONE, confirmed: false, writers: [GONE] }],
    ['no name', { confirmed: true, writers: [] }],
    ['a full model id', { model: 'claude-sonnet-5-6', confirmed: true, writers: ['claude-sonnet-5-6'] }],
    ['a known family beside no text', { model: GONE, confirmed: true, writers: [GONE, 7] }],
    ['Sonnet beside the old family', { model: GONE, confirmed: true, writers: ['sonnet', GONE] }],
  ]) assert.match(reviewer(record, 'sonnet').seat.blocker || '', /SECOND REVIEWER BLOCKED: Sonnet writes the code/, name);
});
