// 2026-12-12 (owner, PR 3 item 2, D4): the worker that writes the tests runs in the account's models. Sonnet missing → the
// line names the fallback family (sonnet → opus → fable) as the Agent tool's model; an unknown account or Sonnet present →
// the line as before; a Codex task keeps its role name.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STEPS } from '../scripts/steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-steps-worker-'))).replace(/\\/g, '/');
process.env.SANAD_STATE_DIR = root + '/state';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(root + '/n/linked', { recursive: true });

const F = {
  lane: 'small', size: 'small', base: 'b', installs: [], switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: true, places: true, siblings: true, check: true, size: false, breaks: false }, open: { places: 0, siblings: 0 },
  git: { head: '', clean: true, ahead: 0 }, pins: [], lastPin: null, proof: { done: false }, checks: {}, suite: { done: false },
  notes: { known: true, all: [], open: [] }, decisions: [],
};
const text = (id, engine) => STEPS.find((s) => s.id === id).lines({ gate: '/g', repo: '/r', notes: root + '/n', base: 'b', engine, size: 'small', sides: [] }, F).map((l) => l.text).join('\n');
function withModels(value, fn) {
  const keep = process.env.SANAD_ACCOUNT_MODELS;
  if (value === undefined) delete process.env.SANAD_ACCOUNT_MODELS; else process.env.SANAD_ACCOUNT_MODELS = value;
  try { return fn(); } finally { if (keep === undefined) delete process.env.SANAD_ACCOUNT_MODELS; else process.env.SANAD_ACCOUNT_MODELS = keep; }
}

test('[D4] no Sonnet in the account: the worker lines name the fallback family, opus, else fable', () => {
  withModels('opus,fable', () => {
    assert.match(text('tests-fix', 'claude'), /side by side: a sanad:sonnet-worker, model opus, writes the tests/);
    assert.match(text('size', 'claude'), /for the sanad:sonnet-worker, model opus, that writes the tests at the go/);
  });
  withModels('fable', () => assert.match(text('tests-fix', 'claude'), /side by side: a sanad:sonnet-worker, model fable, writes the tests/));
});

test('[D4] Sonnet in the account, or the account not known: the worker line as before; Codex keeps its role', () => {
  withModels('sonnet,opus', () => assert.match(text('tests-fix', 'claude'), /side by side: a sanad:sonnet-worker writes the tests/));
  withModels(undefined, () => assert.match(text('tests-fix', 'claude'), /side by side: a sanad:sonnet-worker writes the tests/));
  withModels('opus', () => {
    // 2026-12-12 (Codex re-check PR 111 N2): the Codex worker runs on the daily model that models.mjs prints.
    assert.match(text('tests-fix', 'codex'), /side by side: a sanad-worker, on the model that node \S+models\.mjs role worker --engine codex prints, writes the tests/);
    assert.doesNotMatch(text('tests-fix', 'codex'), /, model /);
    // The new case still fails on the old code: no fallback there.
    assert.match(text('tests-fix', 'claude'), /, model opus,/);
  });
});
