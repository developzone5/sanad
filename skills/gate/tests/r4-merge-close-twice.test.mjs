import './safe-env.mjs';
// 2026-12-17 (Codex review PR 114 family 49, with PR 113's close order from round 4): a close run refused for a flag given
// twice removes the earlier closed-by mark first, as a run refused for a bare word or a missing value does. Every other
// command still refuses a flag given twice at once, and nothing is written. Temp folders only; no network, no gh call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pr-findings.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r4-merge-close-twice-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (args) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};
const URL1 = 'https://github.com/shop/api/pull/11';

test('[r4 merge, family 49] a close run with a flag given twice removes the earlier closed-by mark, then refuses', () => {
  const file = path.join(root, 'findings-twice.json');
  fs.writeFileSync(file, JSON.stringify({ findings: [{ severity: 'P0', where: 'src/a.js:3', text: 'resets every account', verified: 'session', session: 's1', closedBy: { pr: 13, order: 'MERGE ORDER: old' } }], skipped: [] }) + '\n');
  const r = run(['close', '--file', file, '--id', 'F1', '--repo', root, '--pr', URL1, '--by', '13', '--by', '14']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^REFUSED: --by is given twice/m, r.out);
  assert.match(r.out, /F1's earlier closed-by mark is removed\./, r.out);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).findings[0].closedBy, undefined, 'the old mark is gone');
});

test('[r4 merge, family 47] any other command refuses a flag given twice at once, and writes nothing', () => {
  const file = path.join(root, 'findings-add.json');
  const r = run(['add', '--file', file, '--severity', 'P1', '--severity', 'P2', '--where', 'src/a.js:3', '--text', 'x']);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^REFUSED: --severity is given twice; give each flag once/m, r.out);
  assert.match(r.out, /Nothing recorded\./, r.out);
  assert.equal(fs.existsSync(file), false, 'nothing is written');
});
