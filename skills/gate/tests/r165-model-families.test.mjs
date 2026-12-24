// 2026-12-22 (owner, 1.6.5): "No Fable anywhere. Boss and judge run on opus (the family alias, so always the newest). The
// second reviewer, used only when Codex is missing, runs on Sonnet, because it must never be the model that writes the
// code. An old saved record that names fable must not break anything. In the end 'fable' stays only in dated history
// comments and in the attribution guard's test." No real model and no network: a temp state folder and saved files only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as models from '../scripts/models.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = path.join(ROOT, 'skills', 'gate', 'scripts', 'models.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-families-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const OLD = ['fa', 'ble'].join('');   // the family that is gone, never written whole outside a dated comment
let n = 0;
const temp = (name) => { const d = path.join(root, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
// An env with an empty state folder and no account seam; `have`: a list saved there by an earlier version.
const envWith = (have) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('state-') };
  delete env.SANAD_ACCOUNT_MODELS;
  if (have) fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ claude: { have }, codex: { have: null }, at: '2026-12-20T08:00:00.000Z' }) + '\n');
  return env;
};
const writer = (record) => { const notes = temp('notes-'); fs.writeFileSync(models.writerFile(notes), JSON.stringify({ at: '2026-12-20T08:00:00.000Z', ...record }) + '\n'); return notes; };
const model = (role, env, notes) => models.roleModel(role, { env, ...(notes ? { notes } : {}) }).model;

test('the boss and the judge run on Opus, the second reviewer on Sonnet; two families, each the other\'s fallback', () => {
  const env = envWith(null);
  assert.deepEqual([model('boss', env), model('judge', env), model('second', env)], ['opus', 'opus', 'sonnet']);
  assert.deepEqual(models.FAMILIES, ['opus', 'sonnet']);
  assert.deepEqual(models.FALLBACK, { opus: ['opus', 'sonnet'], sonnet: ['sonnet', 'opus'] });
  const front = (name) => /^model: (\S+)$/m.exec(fs.readFileSync(path.join(ROOT, 'agents', `${name}.md`), 'utf8'))[1];
  assert.deepEqual([front('routing-boss'), front('second-reviewer')], ['opus', 'sonnet']);
  const cli = spawnSync(process.execPath, [script, 'role', 'judge'], { encoding: 'utf8', env, windowsHide: true });
  assert.deepEqual([cli.status, cli.stdout], [0, 'opus\n'], cli.stderr);
});

test('a saved account list that names the old family is read without it; a list of only that name is a list not known', () => {
  const all = envWith([OLD, 'opus', 'sonnet']);
  assert.deepEqual([...models.accountModels('claude', { env: all })], ['opus', 'sonnet']);
  for (const [role, r] of Object.entries(models.ROLES)) assert.deepEqual([role, model(role, all)], [role, r.claude]);
  const noOpus = envWith([OLD, 'sonnet']);
  assert.deepEqual([model('boss', noOpus), model('risk', noOpus)], ['sonnet', 'sonnet'], 'the next family of today\'s order');
  const only = envWith([OLD]);
  assert.equal(models.accountModels('claude', { env: only }), null);
  assert.deepEqual([model('boss', only), model('worker', only), model('second', only)], ['opus', 'sonnet', 'sonnet'], 'each role keeps its pinned family');
  // A refusal on such an account takes that one family out, and only it.
  models.dropModel('claude', 'opus', { env: only });
  assert.deepEqual([...models.accountModels('claude', { env: only })], ['sonnet']);
  models.dropModel('claude', 'opus', { env: noOpus });
  assert.deepEqual([...models.accountModels('claude', { env: noOpus })], ['sonnet']);
});

test('a saved writer record that names the old family breaks nothing, and a real writer beside it still counts', () => {
  const env = envWith(['opus', 'sonnet']);
  const gone = writer({ model: OLD, confirmed: true, writers: [OLD] });
  assert.equal(models.secondReviewer({ env, notes: gone }).model, 'sonnet');
  assert.equal(models.taskWriter(gone, { env }), 'opus');
  assert.equal(models.taskWriter(gone, { env, model: 'opus' }), 'opus');
  assert.equal(JSON.parse(fs.readFileSync(models.writerFile(gone), 'utf8')).model, 'opus', 'the next confirmed writer replaces it');
  // Sonnet wrote code too, before the old family did: Sonnet never reviews it.
  const both = writer({ model: OLD, confirmed: true, writers: ['sonnet', OLD] });
  const seat = models.secondReviewer({ env, notes: both });
  assert.equal(seat.model, undefined, JSON.stringify(seat));
  assert.match(seat.blocker, /^SECOND REVIEWER BLOCKED: Sonnet writes the code of this task/);
});

test('the old family is never picked for a role, whatever an old account list or writer record names', () => {
  const lists = [null, [OLD], [OLD, 'opus'], [OLD, 'sonnet'], [OLD, 'opus', 'sonnet']];
  const records = [null, { model: OLD, confirmed: true, writers: [OLD] }, { model: OLD, confirmed: false, writers: [OLD] }, { model: OLD, confirmed: true, writers: ['opus', OLD] }];
  for (const have of lists) for (const record of records) {
    const env = envWith(have), notes = record ? writer(record) : undefined, why = JSON.stringify([have, record]);
    for (const role of Object.keys(models.ROLES)) assert.ok([...models.FAMILIES, null].includes(model(role, env, notes)), `${role}: ${why}`);
    if (notes) assert.ok(models.FAMILIES.includes(models.taskWriter(notes, { env })), why);
  }
  assert.ok(!JSON.stringify([models.FAMILIES, models.FALLBACK, models.ROLES]).toLowerCase().includes(OLD));
  assert.throws(() => models.taskWriter(temp('notes-'), { env: envWith(null), model: OLD }), /a Claude model is a family/);
});

// 2026-12-22 (third read of 1.6.5): one line of code may name it, models.mjs PAST_FAMILIES: an old writer record may name that
// family, and only a name the plugin really had is a known writer. It is never chosen (the test above).
const READS_OLD_RECORDS = ['skills/gate/scripts/models.mjs', `const PAST_FAMILIES = ['${OLD}'];`];
test('the old family is named only in dated history comments, in the attribution guard\'s own test and in the line that reads old records', () => {
  const found = [];
  let allowed = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['.git', '.claude', 'node_modules'].includes(e.name)) continue;
      const file = path.join(dir, e.name);
      if (e.isDirectory()) { walk(file); continue; }
      if (!/\.(?:[cm]?js|sh|md|html|json|toml|ya?ml|txt|patch)$/i.test(e.name)) continue;
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');
      if (rel === '.github/scripts/ai-authors.test.mjs') continue;
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      const comment = (l) => /\.(?:[cm]?js|sh)$/i.test(e.name) && /^\s*(?:\/\/|#|\*|\/\*)/.test(l || '');
      lines.forEach((l, i) => {
        if (!l.toLowerCase().includes(OLD)) return;
        if (rel === READS_OLD_RECORDS[0] && l === READS_OLD_RECORDS[1]) { allowed++; return; }
        let k = i;
        while (comment(lines[k]) && !/\b20\d\d-\d\d-\d\d\b/.test(lines[k])) k--;
        if (!comment(lines[k])) found.push(`${rel}:${i + 1}: ${l.trim().slice(0, 100)}`);
      });
    }
  };
  walk(ROOT);
  assert.deepEqual([found, allowed], [[], 1]);
});
