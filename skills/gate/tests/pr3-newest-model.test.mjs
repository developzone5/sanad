// 2026-12-12 (owner): "Codex roles must use the newest model the account has, not a pinned one. Read the account's Codex
// model list once per day, pick the newest model of the same tier the role names today ..., keep xhigh effort, and print
// one line that names the model used. When the list cannot be read, use the pinned model, and when that is missing,
// Codex's default. ... Do the same check for the Claude roles: newest model of the role's tier."
// The real codex is never run: the list comes from a JSON file (SANAD_CODEX_MODELS_FILE) or a fake codex
// (SANAD_CODEX_BIN), and the daily copy is kept in a temp state folder (SANAD_STATE_DIR).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as reviewBrief from '../scripts/review-brief.mjs';
import * as models from '../scripts/models.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '..', 'scripts');
const agentsDir = path.resolve(here, '..', '..', '..', 'agents');
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const fn = (name) => (...a) => { assert.equal(typeof models[name], 'function', `models.mjs has no ${name}`); return models[name](...a); };
const codexPick = fn('codexPick');

const levels = (...e) => e.map((effort) => ({ effort, description: effort }));
const ALL = levels('low', 'medium', 'high', 'xhigh', 'max');
// The account list of 2026-12-12 (codex debug models), in its own shape.
const TODAY = { models: [
  ['gpt-6.3-astra', 'list'], ['gpt-6.2-sol', 'list'], ['gpt-6.2-astra', 'list'], ['gpt-reserve', 'hide'], ['gpt-6.1-terra', 'list'],
  ['gpt-6.1-sol', 'list'], ['gpt-6-astra', 'list'], ['gpt-6-sol', 'list'], ['gpt-6-luna', 'list'], ['gpt-5.6-sol', 'hide'],
  ['gpt-5.6-terra', 'hide'], ['gpt-5.6-luna', 'list'], ['codex-auto-review', 'hide'],
].map(([slug, visibility], priority) => ({ slug, visibility, priority, supported_reasoning_levels: ALL })) };
const PINNED = { 'sanad-boss': 'gpt-6.2-astra', 'sanad-expert': 'gpt-6.2-astra', 'sanad-risk-reviewer': 'gpt-6.2-astra', 'sanad-reviewer': 'gpt-6.2-sol', 'sanad-practical-expert': 'gpt-6.2-sol', 'sanad-worker': 'gpt-6.2-sol' };

function codexHome(pinned = PINNED) {
  const home = temp('pr3-nm-codex-');
  fs.mkdirSync(path.join(home, 'agents'));
  for (const [role, model] of Object.entries(pinned)) fs.writeFileSync(path.join(home, 'agents', `${role}.toml`), `name = "${role}"\nmodel = "${model}"\nmodel_reasoning_effort = "xhigh"\n`);
  return home;
}
function listFile(list) {
  const file = path.join(temp('pr3-nm-list-'), 'models.json');
  fs.writeFileSync(file, JSON.stringify(list));
  return file;
}
const fresh = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('pr3-nm-state-'), ...extra };
  for (const k of ['SANAD_ACCOUNT_MODELS', 'SANAD_ACCOUNT_CODEX_MODELS', 'SANAD_CODEX_BIN', 'SANAD_CODEX_MODELS_FILE']) if (!(k in extra)) delete env[k];
  return env;
};

test('a newer model in the account list is picked for each role, by its tier; hidden and no-xhigh models are not', () => {
  const home = codexHome();
  const env = fresh({ SANAD_CODEX_MODELS_FILE: listFile(TODAY), SANAD_CODEX_HOME: home });
  const want = { 'sanad-boss': 'gpt-6.3-astra', 'sanad-expert': 'gpt-6.3-astra', 'sanad-risk-reviewer': 'gpt-6.3-astra', 'sanad-reviewer': 'gpt-6.2-sol', 'sanad-practical-expert': 'gpt-6.2-sol', 'sanad-worker': 'gpt-6.2-sol' };
  for (const [role, model] of Object.entries(want)) {
    const got = codexPick(role, { env });
    assert.equal(got.model, model, role);
    assert.equal(got.line, `CODEX MODEL: ${role} -> ${model} (newest ${model.split('-').pop()} in the account list, xhigh)`);
  }
  assert.equal(models.roleModel('boss', { engine: 'codex', env }).model, 'gpt-6.3-astra');
  // A newer sol that is hidden, and one without xhigh, are passed over; versions compare as numbers (6.10 > 6.9).
  const more = { models: [...TODAY.models,
    { slug: 'gpt-7-sol', visibility: 'hide', supported_reasoning_levels: ALL },
    { slug: 'gpt-6.9-sol', visibility: 'list', supported_reasoning_levels: levels('low', 'high') },
    { slug: 'gpt-6.10-astra', visibility: 'list', supported_reasoning_levels: ALL },
    { slug: 'gpt-6.9-astra', visibility: 'list', supported_reasoning_levels: ALL }] };
  const env2 = fresh({ SANAD_CODEX_MODELS_FILE: listFile(more), SANAD_CODEX_HOME: home });
  assert.equal(codexPick('sanad-worker', { env: env2 }).model, 'gpt-6.2-sol');
  assert.equal(codexPick('sanad-boss', { env: env2 }).model, 'gpt-6.10-astra');
  // The launch plan: -m names the newest model, and the plan names it on one line under the seat.
  const plan = reviewBrief.buildLaunch({ brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'big', engine: 'codex', env, designerDone: '--designer-done' });
  const line = (file) => plan.split('\n').find((l) => l.includes('codex exec') && l.includes(`/${file}"`));
  assert.match(line('codex-fresh.md'), / -m "gpt-6\.3-astra" /);
  assert.match(line('codex-whole.md'), / -m "gpt-6\.2-sol" /);
  assert.match(line('codex-fresh.md'), /model_reasoning_effort="xhigh"/);
  assert.match(plan, /^CODEX MODEL: sanad-risk-reviewer -> gpt-6\.3-astra \(newest astra in the account list, xhigh\)$/m);
  assert.match(plan, /^CODEX MODEL: sanad-reviewer -> gpt-6\.2-sol \(newest sol in the account list, xhigh\)$/m);
  // A Claude task's Codex fresh eyes takes the newest too.
  const claudePlan = reviewBrief.buildLaunch({ brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'small', env });
  assert.match(claudePlan.split('\n').find((l) => l.includes('codex exec')), / -m "gpt-6\.3-astra" /);
});

test('an unreadable list keeps the pinned model; no pinned model gives Codex\'s default', () => {
  const home = codexHome();
  for (const unreadable of [path.join(temp('pr3-nm-gone-'), 'missing.json'), listFile('not json'), listFile({ nothing: 1 })]) {
    const env = fresh({ SANAD_CODEX_MODELS_FILE: unreadable, SANAD_CODEX_HOME: home });
    const got = codexPick('sanad-boss', { env });
    assert.deepEqual([got.model, got.line], ['gpt-6.2-astra', 'CODEX MODEL: sanad-boss -> gpt-6.2-astra (pinned: list unreadable)'], unreadable);
  }
  const env = fresh({ SANAD_CODEX_MODELS_FILE: path.join(temp('pr3-nm-gone-'), 'missing.json'), SANAD_CODEX_HOME: temp('pr3-nm-empty-home-') });
  const none = codexPick('sanad-boss', { env });
  assert.deepEqual([none.model, none.line], ['', 'CODEX MODEL: sanad-boss -> default (Codex default: no pinned model)']);
  const plan = reviewBrief.buildLaunch({ brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'small', engine: 'codex', env });
  assert.doesNotMatch(plan.split('\n').find((l) => l.includes('codex-fresh.md') && l.includes('codex exec')), / -m "/);
  assert.match(plan, /^CODEX MODEL: sanad-risk-reviewer -> default \(Codex default: no pinned model\)$/m);
});

test('the list is read once per day: a fake codex is asked once, and again only on a new date', () => {
  const dir = temp('pr3-nm-codex-bin-');
  const out = path.join(dir, 'list.json');
  const log = path.join(dir, 'calls.txt');
  const js = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(js, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.stdout.write(fs.readFileSync(${JSON.stringify(out)}, 'utf8'));\n`);
  const bin = process.platform === 'win32' ? path.join(dir, 'codex.cmd') : path.join(dir, 'codex');
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(out, JSON.stringify(TODAY));
  const env = fresh({ SANAD_CODEX_BIN: bin, SANAD_CODEX_HOME: codexHome() });
  const role = () => spawnSync(process.execPath, [path.join(scripts, 'models.mjs'), 'role', 'boss', '--engine', 'codex'], { encoding: 'utf8', env, windowsHide: true });
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').length;
  let r = role();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'gpt-6.3-astra\n');
  assert.match(r.stderr, /^CODEX MODEL: sanad-boss -> gpt-6\.3-astra \(newest astra in the account list, xhigh\)$/m);
  assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8').trim()), ['debug', 'models']);
  // The account gains gpt-6.4-astra the same day: the saved copy of today is used, codex is not asked again.
  fs.writeFileSync(out, JSON.stringify({ models: [{ slug: 'gpt-6.4-astra', visibility: 'list', supported_reasoning_levels: ALL }, ...TODAY.models] }));
  r = role();
  assert.equal(r.stdout, 'gpt-6.3-astra\n');
  assert.equal(calls(), 1);
  const cache = path.join(env.SANAD_STATE_DIR, 'codex-models.json');
  const saved = JSON.parse(fs.readFileSync(cache, 'utf8'));
  assert.equal(saved.date, new Date().toISOString().slice(0, 10));
  // A new day: the list is read again.
  fs.writeFileSync(cache, JSON.stringify({ ...saved, date: '2000-01-01' }));
  r = role();
  assert.equal(r.stdout, 'gpt-6.4-astra\n');
  assert.equal(calls(), 2);
});

test('Claude roles: every agent and role names a family alias (the newest of its tier), never a pinned version', () => {
  const families = models.FAMILIES;
  const pinnedOf = (file) => (/^model:\s*(\S+)\s*$/m.exec(fs.readFileSync(path.join(agentsDir, file), 'utf8').split(/^---\s*$/m)[1] || '') || [])[1];
  const agentFiles = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'));
  assert.ok(agentFiles.length >= 10, agentFiles.join(', '));
  for (const f of agentFiles) assert.ok(families.includes(pinnedOf(f)), `${f}: model ${pinnedOf(f)} is not a family alias`);
  // Each role's family is its agent file's family, so the account's alias (always that family's newest model) is used.
  for (const [role, r] of Object.entries(models.ROLES)) {
    if (r.agent) assert.equal(pinnedOf(`${r.agent.replace(/^sanad:/, '')}.md`), r.claude, role);
    for (const account of ['fable,opus,sonnet', 'opus,sonnet', '']) {
      const env = fresh(account ? { SANAD_ACCOUNT_MODELS: account } : {});
      const got = models.roleModel(role, { env }).model;
      assert.ok(got === null || families.includes(got), `${role} on ${account || 'an unknown account'}: ${got}`);
    }
  }
});
