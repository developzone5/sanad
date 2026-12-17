// PR 3 items 1 and 2 (D2, D4): the account's models, each role's fallback family, the second reviewer's seat, the saved
// list (probe and drop, in a temp state folder) and the Codex rule. No real model and no network: the account comes from
// the test seams (SANAD_ACCOUNT_MODELS, SANAD_ACCOUNT_CODEX_MODELS) and the probe calls a fake claude (SANAD_CLAUDE_BIN).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as reviewBrief from '../scripts/review-brief.mjs';

// models.mjs is new: loaded so that on the old tree (no such file) each test fails on its own assertion, not on the load.
const models = await import('../scripts/models.mjs').catch(() => ({}));
const fn = (mod, file, name) => (...a) => { assert.equal(typeof mod[name], 'function', `${file} has no ${name}`); return mod[name](...a); };
const FALLBACK = models.FALLBACK || {};
const ROLES = models.ROLES || {};
const [accountModels, pickFamily, roleModel, secondReviewer, codexHere, codexModelFor, dropModel, probe, modelsFile] =
  ['accountModels', 'pickFamily', 'roleModel', 'secondReviewer', 'codexHere', 'codexModelFor', 'dropModel', 'probe', 'modelsFile'].map((n) => fn(models, 'models.mjs', n));
const { buildLaunch, buildRecheckLaunch } = reviewBrief;
const playbookSentence = fn(reviewBrief, 'review-brief.mjs', 'playbookSentence');
import { launchLine as siblingsLaunch } from '../scripts/siblings.mjs';
import { launchLine as noteCheckLaunch } from '../scripts/note-check.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
// An env with an empty state folder and no account seam: nothing is known.
const fresh = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('pr3-models-state-'), ...extra };
  if (!('SANAD_ACCOUNT_MODELS' in extra)) delete env.SANAD_ACCOUNT_MODELS;
  if (!('SANAD_ACCOUNT_CODEX_MODELS' in extra)) delete env.SANAD_ACCOUNT_CODEX_MODELS;
  return env;
};

test('each fallback order: fable → opus → sonnet, opus → fable → sonnet, sonnet → opus → fable; no Haiku', () => {
  assert.deepEqual(FALLBACK, { fable: ['fable', 'opus', 'sonnet'], opus: ['opus', 'fable', 'sonnet'], sonnet: ['sonnet', 'opus', 'fable'] });
  const pick = (family, account) => pickFamily(family, { env: fresh({ SANAD_ACCOUNT_MODELS: account }) });
  assert.deepEqual(pick('fable', 'opus,sonnet'), { model: 'opus', fallback: true, why: 'fable is not in the account: opus' });
  assert.equal(pick('fable', 'sonnet').model, 'sonnet');
  assert.equal(pick('opus', 'fable,sonnet').model, 'fable');
  assert.equal(pick('opus', 'sonnet').model, 'sonnet');
  assert.equal(pick('sonnet', 'opus,fable').model, 'opus');
  assert.equal(pick('sonnet', 'fable').model, 'fable');
  assert.deepEqual(pick('opus', 'opus,sonnet'), { model: 'opus', fallback: false, why: 'opus is in the account' });
  assert.equal(pick('sonnet', 'haiku').model, null, 'Haiku is never a fallback');
  // A role takes its pinned family's order: the judge (Fable) on an account with Opus and Sonnet runs on Opus.
  assert.equal(roleModel('judge', { env: fresh({ SANAD_ACCOUNT_MODELS: 'opus,sonnet' }) }).model, 'opus');
  assert.equal(roleModel('noteCheck', { env: fresh({ SANAD_ACCOUNT_MODELS: 'sonnet' }) }).model, 'sonnet');
  for (const r of Object.values(ROLES)) assert.ok(FALLBACK[r.claude], JSON.stringify(r));
});

test('an account with Opus only: the second reviewer is a blocker, never an Opus seat', () => {
  const got = secondReviewer({ env: fresh({ SANAD_ACCOUNT_MODELS: 'opus' }) });
  assert.equal(got.agent, undefined);
  assert.match(got.blocker, /^SECOND REVIEWER BLOCKED: neither Fable nor Sonnet is in this account, and the second reviewer never runs on Opus/);
  assert.deepEqual(secondReviewer({ env: fresh({ SANAD_ACCOUNT_MODELS: 'opus,sonnet' }) }).agent, 'sanad:second-reviewer-sonnet');
  assert.deepEqual(secondReviewer({ env: fresh({ SANAD_ACCOUNT_MODELS: 'opus,fable,sonnet' }) }).agent, 'sanad:second-reviewer');
});

// Review notes 2 and 3: the second reviewer never runs on the family that writes the code, and `role second` answers what
// secondReviewer answers, never the plain fallback order.
test('an account without Opus: Fable writes the code, so the second reviewer runs on Sonnet; Fable alone is a blocker', () => {
  assert.equal(roleModel('main', { env: fresh({ SANAD_ACCOUNT_MODELS: 'fable,sonnet' }) }).model, 'fable');
  const got = secondReviewer({ env: fresh({ SANAD_ACCOUNT_MODELS: 'fable,sonnet' }) });
  assert.deepEqual([got.agent, got.model], ['sanad:second-reviewer-sonnet', 'sonnet']);
  assert.match(got.why, /^Fable writes the code on this account: the second reviewer runs on Sonnet$/);
  const alone = secondReviewer({ env: fresh({ SANAD_ACCOUNT_MODELS: 'fable' }) });
  assert.equal(alone.agent, undefined);
  assert.match(alone.blocker, /^SECOND REVIEWER BLOCKED: the only model left for the second reviewer is the one that writes the code \(fable writes the code on this account\)/);
  // Sonnet alone writes the code too: no second reviewer.
  assert.ok(secondReviewer({ env: fresh({ SANAD_ACCOUNT_MODELS: 'sonnet' }) }).blocker);
  // roleModel('second') follows secondReviewer.
  assert.equal(roleModel('second', { env: fresh({ SANAD_ACCOUNT_MODELS: 'opus,sonnet' }) }).model, 'sonnet');
  assert.equal(roleModel('second', { env: fresh({ SANAD_ACCOUNT_MODELS: 'fable,sonnet' }) }).model, 'sonnet');
  assert.equal(roleModel('second', { env: fresh({ SANAD_ACCOUNT_MODELS: 'opus' }) }).model, null);
  const run = (extra, ...args) => spawnSync(process.execPath, [path.join(scripts, 'models.mjs'), ...args], { encoding: 'utf8', env: fresh(extra), windowsHide: true });
  const cli = run({ SANAD_ACCOUNT_MODELS: 'opus,sonnet' }, 'role', 'second');
  assert.deepEqual([cli.status, cli.stdout], [0, 'sonnet\n'], cli.stderr);
  const blocked = run({ SANAD_ACCOUNT_MODELS: 'opus' }, 'role', 'second');
  assert.equal(blocked.status, 3);
  assert.match(blocked.stderr, /SECOND REVIEWER BLOCKED/);
});

test('an unknown account keeps the pinned family of every role, and the second reviewer on Fable', () => {
  const env = fresh();
  assert.equal(accountModels('claude', { env }), null);
  for (const [role, r] of Object.entries(ROLES)) assert.deepEqual([role, roleModel(role, { env }).model, roleModel(role, { env }).fallback], [role, r.claude, false]);
  assert.equal(secondReviewer({ env }).agent, 'sanad:second-reviewer');
});

test('drop writes the temp state folder only: a refused family leaves the list, a Codex id is kept as gone', () => {
  const env = fresh();
  const file = dropModel('claude', 'fable', { env });
  assert.equal(file, modelsFile({ env }));
  assert.ok(file.startsWith(env.SANAD_STATE_DIR), file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).claude.have, ['opus', 'sonnet']);
  assert.equal(pickFamily('fable', { env }).model, 'opus');
  assert.equal(secondReviewer({ env }).agent, 'sanad:second-reviewer-sonnet');
  // A second drop removes from the saved list.
  dropModel('claude', 'sonnet', { env });
  assert.deepEqual([...accountModels('claude', { env })], ['opus']);
  assert.ok(secondReviewer({ env }).blocker);
  // Codex: no list is known, so the refused id is kept as gone and its role runs on Codex's default.
  const home = temp('pr3-codex-home-');
  fs.mkdirSync(path.join(home, 'agents'));
  fs.writeFileSync(path.join(home, 'agents', 'sanad-risk-reviewer.toml'), 'model = "m-risk"\n');
  assert.equal(codexModelFor('sanad-risk-reviewer', { env, codexHome: home }).model, 'm-risk');
  dropModel('codex', 'm-risk', { env });
  assert.equal(codexModelFor('sanad-risk-reviewer', { env, codexHome: home }).model, '');
  assert.throws(() => dropModel('claude', 'haiku', { env }), /a Claude model is a family/);
  // The CLI writes the same file.
  const cliEnv = fresh();
  const r = spawnSync(process.execPath, [path.join(scripts, 'models.mjs'), 'drop', 'claude', 'opus'], { encoding: 'utf8', env: cliEnv, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(modelsFile({ env: cliEnv }), 'utf8')).claude.have, ['fable', 'sonnet']);
});

test('a Codex role whose model id is not in the account gets no -m: Codex\'s own default, with one line', () => {
  const home = temp('pr3-codex-home-');
  fs.mkdirSync(path.join(home, 'agents'));
  for (const role of ['sanad-risk-reviewer', 'sanad-reviewer', 'sanad-practical-expert']) fs.writeFileSync(path.join(home, 'agents', `${role}.toml`), `model = "m-${role}"\n`);
  const env = fresh({ SANAD_ACCOUNT_CODEX_MODELS: 'm-sanad-reviewer' });
  assert.deepEqual(roleModel('risk', { engine: 'codex', env, codexHome: home }), { model: '', fallback: true, why: 'm-sanad-risk-reviewer, the model of sanad-risk-reviewer, is not in this account\'s Codex models' });
  assert.equal(roleModel('whole', { engine: 'codex', env, codexHome: home }).model, 'm-sanad-reviewer');
  const plan = buildLaunch({ brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'big', engine: 'codex', codexHome: home, env, designerDone: '--designer-done' });
  const freshLine = plan.split('\n').find((l) => l.includes('codex-fresh.md'));
  assert.doesNotMatch(freshLine, / -m "/);
  // 2026-12-12 (Codex re-check PR 111 N12): one model line per launch, the CODEX MODEL line.
  assert.match(plan, /^CODEX MODEL: sanad-risk-reviewer -> default \(Codex default: the pinned m-sanad-risk-reviewer is not in the account\)$/m);
  assert.doesNotMatch(plan, /this launch runs on the Codex default model/);
  assert.match(plan.split('\n').find((l) => l.includes('codex-whole.md')), / -m "m-sanad-reviewer" /);
});

test('the probe asks claude once per family and saves the families that answered; no answer saves nothing', () => {
  const dir = temp('pr3-fake-claude-');
  const log = path.join(dir, 'calls.txt');
  const js = path.join(dir, 'fake-claude.mjs');
  // Opus is refused; Fable and Sonnet answer.
  fs.writeFileSync(js, `import fs from 'node:fs';\nconst a = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');\nprocess.exit(a[a.indexOf('--model') + 1] === 'opus' ? 1 : 0);\n`);
  const bin = process.platform === 'win32' ? path.join(dir, 'claude.cmd') : path.join(dir, 'claude');
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  const env = fresh({ SANAD_CLAUDE_BIN: bin });
  const got = probe({ env });
  assert.deepEqual(got.have, ['fable', 'sonnet']);
  const saved = JSON.parse(fs.readFileSync(modelsFile({ env }), 'utf8'));
  assert.deepEqual(saved.claude.have, ['fable', 'sonnet']);
  assert.ok(!Number.isNaN(Date.parse(saved.at)), saved.at);
  // Review note 9: the prompt is one plain word, so a Windows .cmd shim (shell: true) passes it as one argument.
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), [['-p', '--model', 'fable', 'ok'], ['-p', '--model', 'opus', 'ok'], ['-p', '--model', 'sonnet', 'ok']]);
  assert.equal(roleModel('risk', { env }).model, 'fable', 'Opus refused: the risk reviewer runs on Fable');
  // A claude that never answers (not signed in, offline) leaves no list: every role keeps its pinned family.
  const none = fresh({ SANAD_CLAUDE_BIN: path.join(dir, 'no-such-claude') });
  assert.equal(probe({ env: none }).saved, false);
  assert.equal(fs.existsSync(modelsFile({ env: none })), false);
});

test('models.mjs role prints the fallback for orca-launch.sh; Codex is here only with codex on PATH and its home', () => {
  const run = (extra, ...args) => spawnSync(process.execPath, [path.join(scripts, 'models.mjs'), ...args], { encoding: 'utf8', env: fresh(extra), windowsHide: true });
  const judge = run({ SANAD_ACCOUNT_MODELS: 'opus,sonnet' }, 'role', 'judge');
  assert.equal(judge.status, 0, judge.stderr);
  assert.equal(judge.stdout, 'opus\n');
  assert.equal(run({}, 'role', 'judge').stdout, 'fable\n');
  assert.equal(run({}, 'role', 'nope').status, 2);
  assert.equal(run({ SANAD_ACCOUNT_MODELS: 'haiku' }, 'role', 'code').status, 3);
  const bin = temp('pr3-codex-bin-');
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  const home = temp('pr3-codex-home-');
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  assert.equal(codexHere({ ...process.env, [key]: bin + path.delimiter + process.env[key], SANAD_CODEX_HOME: home }), true);
  assert.equal(codexHere({ ...process.env, [key]: bin + path.delimiter + process.env[key], SANAD_CODEX_HOME: path.join(home, 'missing') }), false);
  assert.equal(codexHere({ ...process.env, [key]: temp('pr3-empty-bin-'), SANAD_CODEX_HOME: home }), false);
});

test('a fallback names its family on every Agent line (`, model <alias>`) and every claude -p line (`--model <alias>`); the pinned family adds nothing', () => {
  const args = { brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'big' };
  const noOpus = fresh({ SANAD_ACCOUNT_MODELS: 'fable,sonnet' });
  const plan = buildLaunch({ ...args, env: noOpus });
  assert.match(plan, /^## Fresh eyes \(Claude\) — Agent sanad:independent-reviewer, model fable, run_in_background$/m);
  assert.match(plan, /^## Risk files \(Claude\) — Agent sanad:independent-reviewer, model fable, run_in_background$/m);
  assert.match(plan, /^## Test designer — Agent sanad:braintrust-expert-sonnet, run_in_background$/m, 'Sonnet is in the account');
  const noSonnet = buildLaunch({ ...args, env: fresh({ SANAD_ACCOUNT_MODELS: 'opus,fable' }) });
  assert.match(noSonnet, /^## Test designer — Agent sanad:braintrust-expert-sonnet, model opus, run_in_background$/m);
  const codexTask = buildLaunch({ ...args, size: 'small', engine: 'codex', env: noOpus });
  assert.match(codexTask, /claude -p --plugin-dir "[^"]+" --agent sanad:independent-reviewer --model fable --permission-mode plan "/);
  const recheck = buildRecheckLaunch({ brief: 'C:/n/brief-recheck-2.md', repo: 'C:/r', round: 2, risk: null, env: fresh({ SANAD_ACCOUNT_MODELS: 'opus,fable' }) });
  assert.match(recheck, /^## Re-check, whole diff \(Claude\) — Agent sanad:recheck-reviewer, model opus, run_in_background$/m);
  assert.match(recheck, /^## Re-check, risk files \(Claude\) — Agent sanad:independent-reviewer, run_in_background$/m);
  assert.match(siblingsLaunch('C:/n/siblings-brief.md', { env: noOpus }), /^LAUNCH: Agent sanad:second-look, model fable · prompt: /);
  assert.match(noteCheckLaunch('C:/n/note-check-brief.md', true, { env: noOpus }), /^LAUNCH: Agent sanad:note-checker, model fable · prompt: /);
  // Every family in the account, or an unknown account: the lines as before.
  for (const env of [fresh({ SANAD_ACCOUNT_MODELS: 'fable,opus,sonnet' }), fresh()]) {
    assert.doesNotMatch(buildLaunch({ ...args, env }), /, model \w+|--model/);
    assert.match(siblingsLaunch('C:/n/siblings-brief.md', { env }), /^LAUNCH: Agent sanad:second-look · prompt: /);
    assert.match(noteCheckLaunch('C:/n/note-check-brief.md', false, { env }), /^LAUNCH: Agent sanad:note-checker · prompt: /);
  }
});

test('the Test designer is told the exact playbooks of the stack, never "the stack\'s playbooks"', () => {
  const args = { brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'big', env: fresh() };
  const books = playbookSentence({ playbooks: ['dotnet.md', 'mysql.md'], line: '.NET 9 · MySQL' });
  assert.match(books, /^Use the \[TEST\] lines of these playbooks: \S+\/braintrust\/playbooks\/dotnet\.md, \S+\/braintrust\/playbooks\/mysql\.md\.$/);
  assert.equal(playbookSentence({ playbooks: ['/abs/guides/react.md'], line: '' }), 'Use the [TEST] lines of these playbooks: /abs/guides/react.md.');
  assert.equal(playbookSentence({ playbooks: [], line: 'no .NET, React or Next.js project found' }), 'No playbook fits this stack (no .NET, React or Next.js project found): design the tests from the brief and the code.');
  for (const engine of ['claude', 'codex']) {
    const plan = buildLaunch({ ...args, engine, guides: { playbooks: ['react.md'], line: 'React 19' } });
    assert.doesNotMatch(plan, /the stack's playbooks/, engine);
    assert.match(plan, /Use the \[TEST\] lines of these playbooks: \S+\/braintrust\/playbooks\/react\.md\./, engine);
  }
});
