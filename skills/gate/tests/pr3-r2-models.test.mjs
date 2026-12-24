// Codex re-check of PR 111, round 2 (models.mjs and the model lines): F19, N1 to N6 and N12. No real model, no network and
// no real Codex: a fake claude (SANAD_CLAUDE_BIN), a fake codex (SANAD_CODEX_BIN), a list file (SANAD_CODEX_MODELS_FILE),
// the account seams, and temp state, notes and Codex home folders. Nothing is written in a real session folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as models from '../scripts/models.mjs';
import * as reviewBrief from '../scripts/review-brief.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-r2-models-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state-of-this-file');
const { STEPS } = await import('../scripts/steps.mjs');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const temp = (name) => { const d = path.join(root, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const SEAMS = ['SANAD_ACCOUNT_MODELS', 'SANAD_ACCOUNT_CODEX_MODELS', 'SANAD_CLAUDE_BIN', 'SANAD_PROBE_TIMEOUT_MS', 'SANAD_CODEX_BIN', 'SANAD_CODEX_MODELS_FILE'];
// An env with an empty state folder, no seam, an empty PATH folder and a Codex home that is not the real one.
const fresh = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('state-'), [PATH_KEY]: temp('bin-'), SANAD_CODEX_HOME: path.join(temp('codex-'), 'none'), ...extra };
  for (const k of SEAMS) if (!(k in extra)) delete env[k];
  return env;
};
const today = () => new Date().toISOString().slice(0, 10);
const ALL = ['low', 'medium', 'high', 'xhigh'].map((effort) => ({ effort, description: effort }));
const entry = (slug, visibility = 'list', levels = ALL) => ({ slug, visibility, supported_reasoning_levels: levels });
const TODAY = { models: [entry('gpt-6.3-astra'), entry('gpt-6.2-sol'), entry('gpt-6.2-astra'), entry('gpt-6.1-sol')] };
const PINNED = { 'sanad-boss': 'gpt-6.2-astra', 'sanad-expert': 'gpt-6.2-astra', 'sanad-risk-reviewer': 'gpt-6.2-astra', 'sanad-reviewer': 'gpt-6.2-sol', 'sanad-practical-expert': 'gpt-6.2-sol', 'sanad-worker': 'gpt-6.2-sol' };
function codexHome(pinned = PINNED) {
  const home = temp('codex-home-');
  fs.mkdirSync(path.join(home, 'agents'));
  for (const [role, model] of Object.entries(pinned)) fs.writeFileSync(path.join(home, 'agents', `${role}.toml`), `name = "${role}"\nmodel = "${model}"\nmodel_reasoning_effort = "xhigh"\n`);
  return home;
}
function listFile(list) {
  const file = path.join(temp('list-'), 'models.json');
  fs.writeFileSync(file, JSON.stringify(list));
  return file;
}
// A fake program `name` (claude or codex): a node script behind a .cmd shim (Windows) or a sh script. Every call is logged.
function fake(name, body) {
  const dir = temp(`fake-${name}-`);
  const log = path.join(dir, 'calls.txt');
  const js = path.join(dir, `fake-${name}.mjs`);
  fs.writeFileSync(js, `import fs from 'node:fs';\nconst a = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');\n${body}\n`);
  const bin = process.platform === 'win32' ? path.join(dir, `${name}.cmd`) : path.join(dir, name);
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length : 0) };
}
const fn = (name) => (...a) => { assert.equal(typeof models[name], 'function', `models.mjs has no ${name}`); return models[name](...a); };
const codexPick = fn('codexPick');
const cli = (env, ...args) => spawnSync(process.execPath, [path.join(scripts, 'models.mjs'), ...args], { encoding: 'utf8', env, windowsHide: true });
const cliAsync = (env, ...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(scripts, 'models.mjs'), ...args], { env, windowsHide: true });
  let stdout = '', stderr = '';
  p.stdout.on('data', (d) => { stdout += d; });
  p.stderr.on('data', (d) => { stderr += d; });
  p.on('close', (status) => resolve({ status, stdout, stderr }));
});

test('[codex 111 F19] a connection error or a DNS failure in the probe is passing, never a refusal: nothing is saved', () => {
  for (const [family, said] of [['opus', "process.stderr.write('Connection error.\\n')"], ['sonnet', "process.stdout.write('DNS lookup failed.\\n')"]]) {
    const claude = fake('claude', `const family = a[a.indexOf('--model') + 1];\nif (family === '${family}') { ${said}; process.exit(1); }\nprocess.exit(0);`);
    const env = fresh({ SANAD_CLAUDE_BIN: claude.bin });
    const got = models.probe({ env });
    assert.deepEqual([got.saved, got.temporary], [false, [family]], JSON.stringify(got));
    assert.equal(fs.existsSync(models.modelsFile({ env })), false, 'a network failure saved a list of one family');
    assert.equal(models.pickFamily(family, { env }).model, family, `${family} stays: the list is still not known`);
  }
  // A real refusal still takes the family out.
  const refuse = fake('claude', "const family = a[a.indexOf('--model') + 1];\nif (family === 'opus') { process.stdout.write(\"There's an issue with the selected model (opus). It may not exist or you may not have access to it.\\n\"); process.exit(1); }\nprocess.exit(0);");
  const env2 = fresh({ SANAD_CLAUDE_BIN: refuse.bin });
  assert.deepEqual(models.probe({ env: env2 }).have, ['sonnet']);
});

test('[r2 111 N1] an unknown account estimates Opus; a probe then finds Sonnet only: Sonnet never reviews its own code', () => {
  const env = fresh();
  const notes = temp('notes-');
  // Task start on an unknown account: the estimate is Opus.
  const start = cli(env, 'writer', notes);
  assert.deepEqual([start.status, start.stdout], [0, 'opus\n'], start.stderr);
  assert.equal(models.secondReviewer({ env, notes }).model, 'sonnet', 'Opus is the estimate, so Sonnet reviews');
  // The background probe finds Sonnet only: Sonnet writes the code.
  fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ claude: { have: ['sonnet'] }, codex: { have: null } }) + '\n');
  const seat = models.secondReviewer({ env, notes });
  assert.match(String(seat.blocker), /^SECOND REVIEWER BLOCKED: Sonnet writes the code of this task/, JSON.stringify(seat));
  assert.equal(models.roleModel('second', { env, notes }).model, null);
  // Implementation starts on Sonnet: the confirmed writer replaces the estimate.
  const confirm = cli(env, 'writer', notes, '--model', 'sonnet');
  assert.deepEqual([confirm.status, confirm.stdout], [0, 'sonnet\n'], confirm.stderr);
  const saved = JSON.parse(fs.readFileSync(models.writerFile(notes), 'utf8'));
  assert.deepEqual([saved.model, saved.confirmed], ['sonnet', true]);
  assert.equal(models.taskWriter(notes, { env }), 'sonnet');
  assert.ok(models.secondReviewer({ env, notes }).blocker);
  // A later estimate never replaces the confirmed writer.
  assert.equal(cli(env, 'writer', notes).stdout, 'sonnet\n');
  // A confirmed Opus writer: Sonnet reviews, even on this account (Opus wrote the code, not Sonnet).
  const notes2 = temp('notes-');
  cli(env, 'writer', notes2);
  assert.equal(cli(env, 'writer', notes2, '--model', 'opus').stdout, 'opus\n');
  assert.equal(models.secondReviewer({ env, notes: notes2 }).model, 'sonnet');
});

const F = {
  lane: 'small', size: 'small', base: 'b', installs: [], switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: true, places: true, siblings: true, check: true, size: false, breaks: false }, open: { places: 0, siblings: 0 },
  git: { head: '', clean: true, ahead: 0 }, pins: [], lastPin: null, proof: { done: false }, checks: {}, suite: { done: false },
  notes: { known: true, all: [], open: [] }, decisions: [],
};
test('[r2 111 N2] every native Codex role takes the daily model of its tier: the worker line and engines.md name the pick', () => {
  const notes = temp('steps-notes-').replace(/\\/g, '/');
  fs.mkdirSync(notes + '/linked', { recursive: true });
  const text = (id) => STEPS.find((s) => s.id === id).lines({ gate: '/g', repo: '/r', notes, base: 'b', engine: 'codex', size: 'small', sides: [] }, F).map((l) => l.text).join('\n');
  assert.match(text('tests-fix'), /side by side: a sanad-worker, on the model that node \/g\/models\.mjs role worker --engine codex prints, writes the tests/);
  assert.match(text('size'), /for the sanad-worker, on the model that node \/g\/models\.mjs role worker --engine codex prints, that writes the tests at the go/);
  const engines = fs.readFileSync(path.resolve(here, '..', '..', 'sanad', 'reference', 'engines.md'), 'utf8');
  const codexHost = engines.split('\n').find((l) => l.startsWith('- **Codex host + Codex choice:**'));
  assert.match(codexHost, /models\.mjs role <boss\|expert\|practical\|worker> --engine codex/);
  assert.match(codexHost, /never on its file's pinned model alone/);
  // The command picks the newest of each native role's tier, with its one CODEX MODEL line.
  const env = fresh({ SANAD_CODEX_MODELS_FILE: listFile(TODAY), SANAD_CODEX_HOME: codexHome() });
  for (const [role, file, model] of [['boss', 'sanad-boss', 'gpt-6.3-astra'], ['expert', 'sanad-expert', 'gpt-6.3-astra'], ['practical', 'sanad-practical-expert', 'gpt-6.2-sol'], ['worker', 'sanad-worker', 'gpt-6.2-sol']]) {
    const r = cli(env, 'role', role, '--engine', 'codex');
    assert.deepEqual([r.status, r.stdout], [0, `${model}\n`], role);
    assert.match(r.stderr, new RegExp(`^CODEX MODEL: ${file} -> ${model.replace(/\./g, '\\.')} \\(newest`, 'm'), role);
  }
});

test('[r2 111 N3] a readable list with no eligible model of the tier gives Codex\'s default, never the pinned model', () => {
  const home = codexHome();
  const only = (list) => codexPick('sanad-boss', { env: fresh({ SANAD_CODEX_MODELS_FILE: listFile(list), SANAD_CODEX_HOME: home }) });
  const sol = only({ models: [entry('gpt-6.2-sol')] });
  assert.deepEqual([sol.model, sol.line], ['', 'CODEX MODEL: sanad-boss -> default (Codex default: no listed astra model with xhigh in the account list)']);
  // The pinned Astra is listed but hidden, or listed without xhigh: not eligible, so not used either.
  assert.equal(only({ models: [entry('gpt-6.2-astra', 'hide'), entry('gpt-6.2-sol')] }).model, '');
  assert.equal(only({ models: [entry('gpt-6.2-astra', 'list', ALL.slice(0, 3)), entry('gpt-6.2-sol')] }).model, '');
  assert.equal(models.roleModel('boss', { engine: 'codex', env: fresh({ SANAD_CODEX_MODELS_FILE: listFile({ models: [entry('gpt-6.2-sol')] }), SANAD_CODEX_HOME: home }) }).model, '');
});

test('[r2 111 N4] the account command fails and an old Codex cache holds Astra 6.0: the pinned Astra 6.2 is kept', () => {
  const home = codexHome();
  fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ models: [entry('gpt-6.0-astra'), entry('gpt-5.6-sol')] }));
  const codex = fake('codex', "process.stderr.write('error: not signed in\\n'); process.exit(1);");
  const got = codexPick('sanad-boss', { env: fresh({ SANAD_CODEX_BIN: codex.bin, SANAD_CODEX_HOME: home }) });
  assert.deepEqual([got.model, got.line], ['gpt-6.2-astra', 'CODEX MODEL: sanad-boss -> gpt-6.2-astra (pinned: list unreadable)']);
  assert.equal(codex.calls(), 1);
});

test('[r2 111 N5] a failed daily attempt is shared: a second process the same day does not ask codex again', () => {
  const codex = fake('codex', 'process.exit(1);');
  const env = fresh({ SANAD_CODEX_BIN: codex.bin, SANAD_CODEX_HOME: codexHome() });
  for (const role of ['boss', 'expert', 'worker']) {
    const r = cli(env, 'role', role, '--engine', 'codex');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /\(pinned: list unreadable\)$/m, role);
  }
  assert.equal(codex.calls(), 1, 'one attempt a day, for every process');
  const saved = JSON.parse(fs.readFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), 'utf8'));
  assert.deepEqual([saved.date, saved.failed], [today(), true]);
  assert.ok(!fs.existsSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json.lock')), 'the lock is given back');
});

test('[r2 111 N5] two processes that start together share one daily attempt: codex is asked once', async () => {
  const out = listFile(TODAY);
  const codex = fake('codex', `setTimeout(() => { process.stdout.write(fs.readFileSync(${JSON.stringify(out)}, 'utf8')); process.exit(0); }, 1500);`);
  const env = fresh({ SANAD_CODEX_BIN: codex.bin, SANAD_CODEX_HOME: codexHome() });
  const [a, b] = await Promise.all([cliAsync(env, 'role', 'boss', '--engine', 'codex'), cliAsync(env, 'role', 'expert', '--engine', 'codex')]);
  assert.deepEqual([a.status, a.stdout, b.status, b.stdout], [0, 'gpt-6.3-astra\n', 0, 'gpt-6.3-astra\n'], a.stderr + b.stderr);
  assert.equal(codex.calls(), 1, 'the second process waited for the first one\'s answer');
});

test('[r2 111 N6] a saved list of today with a null entry does not crash: the pinned model, and codex is not asked', () => {
  const codex = fake('codex', 'process.exit(0);');
  const env = fresh({ SANAD_CODEX_BIN: codex.bin, SANAD_CODEX_HOME: codexHome() });
  fs.mkdirSync(env.SANAD_STATE_DIR, { recursive: true });
  for (const bad of [[null], [{ slug: 'gpt-6.3-astra' }], [{ slug: 7, visibility: 'list', xhigh: true }]]) {
    fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'codex-models.json'), JSON.stringify({ date: today(), source: `codex debug models (${codex.bin})`, models: bad }));
    let got;
    assert.doesNotThrow(() => { got = codexPick('sanad-boss', { env }); }, JSON.stringify(bad));
    assert.deepEqual([got.model, got.line], ['gpt-6.2-astra', 'CODEX MODEL: sanad-boss -> gpt-6.2-astra (pinned: list unreadable)'], JSON.stringify(bad));
  }
  assert.equal(codex.calls(), 0);
});

test('[r2 111 N12] a Codex role on the default model has exactly one model line, in the plan and in the role command', () => {
  const args = { brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', designerDone: '--designer-done' };
  const modelLines = (section) => section.split('\n').filter((l) => /^CODEX MODEL:|default model\)$/.test(l));
  // No pinned model, and a pinned model that is not in the account: both run on the Codex default.
  const empty = temp('codex-empty-');
  const partial = codexHome({ 'sanad-risk-reviewer': 'm-risk', 'sanad-reviewer': 'm-whole' });
  for (const [home, extra] of [[empty, {}], [partial, { SANAD_ACCOUNT_CODEX_MODELS: 'm-whole' }]]) {
    const env = fresh({ SANAD_CODEX_HOME: home, ...extra });
    for (const plan of [reviewBrief.buildLaunch({ ...args, size: 'big', engine: 'codex', codexHome: home, env }), reviewBrief.buildLaunch({ ...args, size: 'small', codexHome: home, env })]) {
      const sections = plan.split(/^## /m).filter((s) => s.includes('codex exec -s'));
      assert.ok(sections.length >= 1);
      for (const s of sections) assert.equal(modelLines(s).length, 1, s);
    }
  }
  const env = fresh({ SANAD_CODEX_HOME: partial, SANAD_ACCOUNT_CODEX_MODELS: 'm-whole' });
  const r = cli(env, 'role', 'risk', '--engine', 'codex');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '\n');
  assert.deepEqual(r.stderr.trim().split('\n'), ['CODEX MODEL: sanad-risk-reviewer -> default (Codex default: the pinned m-risk is not in the account)']);
});
