// setup.test.mjs — the setup step that places what a plugin cannot carry (2026-12-10, owner, plugin PR, Part 1).
// Every case runs scripts/setup.mjs in a child process on a temporary home: the user's real ~/.claude, ~/.codex and
// ~/.agents are never read or written (SANAD_SETUP_HOME, CLAUDE_CONFIG_DIR, CLAUDE_PLUGIN_DATA, no Windows tasks).
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLASH = ROOT.replace(/\\/g, '/');
const SETUP = path.join(ROOT, 'scripts', 'setup.mjs');
const SESSION_START = path.join(ROOT, 'hooks', 'session-start.js');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-setup-test-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const pluginSettings = JSON.parse(fs.readFileSync(path.join(ROOT, 'settings.json'), 'utf8'));

let n = 0;
function home({ codex = false } = {}) {
  const h = path.join(base, `home-${++n}`);
  fs.mkdirSync(path.join(h, '.claude'), { recursive: true });
  if (codex) fs.mkdirSync(path.join(h, '.codex'), { recursive: true });
  return h;
}
function envFor(h, installed) {
  const env = { ...process.env, SANAD_SETUP_HOME: h, CLAUDE_CONFIG_DIR: path.join(h, '.claude'), CLAUDE_PLUGIN_DATA: path.join(h, '.claude', 'plugins', 'data', 'sanad-sanad'), SANAD_SETUP_INSTALLED: installed ? '1' : '0', SANAD_SETUP_NO_TASKS: '1' };
  delete env.CLAUDE_PLUGIN_ROOT;
  return env;
}
function setup(h, args = [], installed = true) {
  const r = spawnSync(process.execPath, [SETUP, ...args], { encoding: 'utf8', env: envFor(h, installed) });
  return { code: r.status, out: r.stdout + r.stderr };
}
const settingsOf = (h) => JSON.parse(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8'));
const backups = (h) => { const d = path.join(h, '.claude', 'backups'); return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x.startsWith('sanad-setup-')) : []; };

test('settings: Sanad keys merged key by key, every other key kept, a backup before the change, nothing on a second run', () => {
  const h = home();
  const mine = {
    theme: 'dark', model: 'opus', outputStyle: 'Explanatory', env: { A: '1' },
    effortLevel: 'low',
    modelSettings: { 'claude-opus-5-5': { effortLevel: 'low', autoCompactWindow: 200000 }, 'my-model': { effortLevel: 'high' } },
    permissions: { allow: ['Bash(ls*)', 'Bash(git status*)'], deny: ['Bash(rm -rf*)'], defaultMode: 'acceptEdits' },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
  };
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify(mine, null, 2));
  const first = setup(h);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /SETUP: settings: /);
  assert.match(first.out, /the settings apply from the next session/);
  const s = settingsOf(h);
  // Every key Sanad does not own is as it was, the effort settings included (2026-12-11: Sanad no longer owns them).
  for (const k of ['theme', 'model', 'outputStyle', 'env', 'hooks', 'effortLevel', 'modelSettings']) assert.deepEqual(s[k], mine[k], k);
  assert.equal(s.permissions.defaultMode, 'acceptEdits');
  // Sanad's keys hold Sanad's values; lists gained the missing items and lost none.
  for (const kind of ['allow', 'deny', 'ask']) for (const rule of pluginSettings.permissions[kind]) assert.ok(s.permissions[kind].includes(rule), `${kind} ${rule}`);
  assert.ok(s.permissions.allow.includes('Bash(ls*)') && s.permissions.deny.includes('Bash(rm -rf*)'));
  assert.equal(s.permissions.allow.filter((x) => x === 'Bash(git status*)').length, 1, 'no item twice');
  assert.deepEqual(s.attribution, pluginSettings.attribution);
  // The backup holds the file as it was.
  assert.equal(backups(h).length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h, '.claude', 'backups', backups(h)[0], '.claude', 'settings.json'), 'utf8')), mine);
  // Safe to run again: nothing changes, no new backup, exit 0.
  const before = fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8');
  const again = setup(h);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /SETUP: nothing to change/);
  assert.equal(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8'), before);
  assert.equal(backups(h).length, 1);
});

test('settings: no file yet is created with Sanad keys only; a file that is not JSON is never written', () => {
  const h = home();
  assert.equal(setup(h).code, 0);
  assert.deepEqual(Object.keys(settingsOf(h)).sort(), ['attribution', 'permissions', 'skipWorkflowUsageWarning']);
  assert.equal(backups(h).length, 0, 'nothing to back up');
  const h2 = home();
  fs.writeFileSync(path.join(h2, '.claude', 'settings.json'), '{ "theme": "dark", ');
  const r = setup(h2);
  assert.equal(r.code, 1);
  assert.match(r.out, /SETUP ERROR: .*settings\.json is not valid JSON/);
  assert.equal(fs.readFileSync(path.join(h2, '.claude', 'settings.json'), 'utf8'), '{ "theme": "dark", ');
});

// 2026-12-11 (owner): setup writes no general effort setting; each role keeps its effort in its own file.
test('settings: effortLevel and modelSettings are never written, and a file that has them keeps them exactly', () => {
  assert.equal('effortLevel' in pluginSettings || 'modelSettings' in pluginSettings, false, 'the plugin carries no effort setting');
  // A new settings file gets none.
  const fresh = home();
  assert.equal(setup(fresh).code, 0);
  assert.equal('effortLevel' in settingsOf(fresh) || 'modelSettings' in settingsOf(fresh), false);
  // The user's own effort settings stay as they are, while Sanad's keys are added; the change line and the backup line
  // keep the shapes the session start shows.
  const own = home();
  const mine = { effortLevel: 'high', modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' }, 'claude-sonnet-5-5': { effortLevel: 'max' } } };
  fs.writeFileSync(path.join(own, '.claude', 'settings.json'), JSON.stringify(mine));
  const r = setup(own);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^SETUP: settings: permissions\.allow \(\+\d+\), /m);
  assert.doesNotMatch(r.out, /effortLevel|modelSettings/);
  assert.match(r.out, /^SETUP: backup of 1 file\(s\) in .+\/\.claude\/backups\/sanad-setup-[^/\s]+$/m);
  assert.equal(settingsOf(own).effortLevel, 'high');
  assert.deepEqual(settingsOf(own).modelSettings, mine.modelSettings);
  // A machine set up by the earlier plugin (its effort values and Sanad's keys): the file is not touched at all.
  const old = home();
  const before = JSON.stringify({ ...wantedNow(), effortLevel: 'medium', modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'xhigh' },'claude-opus-5': { effortLevel: 'medium' }, 'claude-opus-5-5': { effortLevel: 'xhigh' } } }, null, 2) + '\n';
  fs.writeFileSync(path.join(old, '.claude', 'settings.json'), before);
  const again = setup(old);
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.out, /SETUP: settings:/);
  assert.equal(fs.readFileSync(path.join(old, '.claude', 'settings.json'), 'utf8'), before);
  assert.equal(backups(old).length, 0);
});
function wantedNow() {
  const out = {};
  for (const k of ['permissions', 'attribution', 'skipWorkflowUsageWarning']) if (k in pluginSettings) out[k] = pluginSettings[k];
  return out;
}

test('--check changes nothing: exit 1 with each change that is due, exit 0 once setup ran', () => {
  const h = home({ codex: true });
  const r = setup(h, ['--check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^DUE: settings: /m);
  assert.match(r.out, /^DUE: Codex: \.codex\/agents\/sanad-boss\.toml$/m);
  assert.match(r.out, /^DUE: push-lock pointer/m);
  assert.equal(fs.existsSync(path.join(h, '.claude', 'settings.json')), false);
  assert.equal(fs.existsSync(path.join(h, '.codex', 'agents')), false);
  assert.equal(setup(h).code, 0);
  const ok = setup(h, ['--check']);
  assert.equal(ok.code, 0, ok.out);
});

test('Codex: role files and skill mirrors placed with the plugin folder written in; config keys merged, the rest kept', () => {
  const h = home({ codex: true });
  fs.writeFileSync(path.join(h, '.codex', 'config.toml'), 'model = "mine"\nmodel_reasoning_effort = "low"\n\n[mcp_servers.x]\ncommand = "x"\n');
  const r = setup(h);
  assert.equal(r.code, 0, r.out);
  for (const f of fs.readdirSync(path.join(ROOT, 'codex', 'agents'))) {
    const placed = fs.readFileSync(path.join(h, '.codex', 'agents', f), 'utf8');
    assert.equal(placed, fs.readFileSync(path.join(ROOT, 'codex', 'agents', f), 'utf8').split('${CLAUDE_PLUGIN_ROOT}').join(SLASH), f);
    assert.doesNotMatch(placed, /\$\{CLAUDE_PLUGIN_ROOT\}/);
  }
  const skill = fs.readFileSync(path.join(h, '.agents', 'skills', 'sanad', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /\$\{CLAUDE_PLUGIN_ROOT\}/);
  if (/\$\{CLAUDE_PLUGIN_ROOT\}/.test(fs.readFileSync(path.join(ROOT, 'codex', 'skills', 'sanad', 'SKILL.md'), 'utf8'))) assert.ok(skill.includes(SLASH + '/skills/'));
  const cfg = fs.readFileSync(path.join(h, '.codex', 'config.toml'), 'utf8');
  assert.match(cfg, /^model = "mine"$/m);
  assert.match(cfg, /^model_reasoning_effort = "xhigh"$/m);
  assert.doesNotMatch(cfg, /"low"/);
  assert.match(cfg, /\[mcp_servers\.x\]\ncommand = "x"/);
  assert.match(cfg, /\[agents\]\ndefault_subagent_reasoning_effort = "xhigh"/);
  assert.ok(cfg.indexOf('model_reasoning_effort') < cfg.indexOf('[mcp_servers.x]'), 'a top-level key stays above the first table');
  // The config as it was is in the backup; a second run changes nothing.
  assert.match(fs.readFileSync(path.join(h, '.claude', 'backups', backups(h)[0], '.codex', 'config.toml'), 'utf8'), /"low"/);
  assert.match(setup(h).out, /nothing to change/);
  // The pointer the pre-push shim reads names this folder.
  assert.equal(fs.readFileSync(path.join(h, '.claude', 'plugins', 'data', 'sanad-sanad', 'root'), 'utf8'), SLASH + '\n');
});

test('Codex: a file setup placed before that the plugin no longer has is removed; other skills in ~/.agents stay', () => {
  const h = home({ codex: true });
  assert.equal(setup(h).code, 0);
  const own = path.join(h, '.agents', 'skills', 'old-sanad-skill', 'SKILL.md');
  const other = path.join(h, '.agents', 'skills', 'someone-else', 'SKILL.md');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(own, 'old');
  fs.writeFileSync(other, 'not ours');
  const mf = path.join(h, '.claude', 'plugins', 'data', 'sanad-sanad', 'setup.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  // As setup records a file it wrote: its path and the hash of what it wrote.
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const changed = path.join(h, '.agents', 'skills', 'old-sanad-skill', 'EDITED.md');
  fs.writeFileSync(changed, 'edited by the user since');
  m.placed.push(own, changed);
  m.placedHash = { ...m.placedHash, [own]: sha('old'), [changed]: sha('as setup wrote it') };
  fs.writeFileSync(mf, JSON.stringify(m));
  const r = setup(h);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /removed Codex: no longer in the plugin/);
  assert.equal(fs.existsSync(own), false);
  assert.equal(fs.readFileSync(other, 'utf8'), 'not ours');
  // Review 2026-12-10 (Codex re-check note 5): a file that is no longer what setup wrote (the user's, or another tool's
  // since) stays.
  assert.equal(fs.readFileSync(changed, 'utf8'), 'edited by the user since');
});

test('no ~/.codex: the Codex files are skipped, said once, and settings still merge', () => {
  const h = home();
  const r = setup(h);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Codex: ~\/\.codex not found, Codex files skipped/);
  assert.equal(fs.existsSync(path.join(h, '.agents')), false);
  assert.ok(fs.existsSync(path.join(h, '.claude', 'settings.json')));
});

test('a folder loaded with --plugin-dir (not the installed plugin) changes settings only: no Codex files, no pointer', () => {
  const h = home({ codex: true });
  const r = setup(h, [], false);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /not the installed one/);
  assert.equal(fs.existsSync(path.join(h, '.codex', 'agents')), false);
  assert.equal(fs.existsSync(path.join(h, '.claude', 'plugins', 'data', 'sanad-sanad', 'root')), false);
  assert.ok(fs.existsSync(path.join(h, '.claude', 'settings.json')));
});

function sessionStart(h, extra, event = { hook_event_name: 'SessionStart', source: 'startup' }) {
  const env = { ...envFor(h, true), ...extra };
  const r = spawnSync(process.execPath, [SESSION_START], { input: JSON.stringify({ ...event, cwd: h }), encoding: 'utf8', env, cwd: h });
  // 2026-12-11 (owner, any machine): a session start that changed the settings prints JSON (a notice for the developer,
  // and the usual text as the model's context); the context is the text these tests read.
  try { return JSON.parse(r.stdout).hookSpecificOutput.additionalContext; } catch { return r.stdout; }
}

test('session start runs setup by itself when Claude Code started it from this plugin, and prints only the changes', () => {
  const h = home({ codex: true });
  const first = sessionStart(h, { CLAUDE_PLUGIN_ROOT: ROOT });
  assert.match(first, /^Sanad SETUP: settings: /m);
  assert.match(first, /^Sanad SETUP: Codex: /m);
  assert.ok(fs.existsSync(path.join(h, '.codex', 'agents', 'sanad-boss.toml')));
  // Nothing missing: nothing said.
  assert.doesNotMatch(sessionStart(h, { CLAUDE_PLUGIN_ROOT: ROOT }), /Sanad SETUP/);
  // Something removed: it comes back by itself.
  fs.rmSync(path.join(h, '.codex', 'agents', 'sanad-boss.toml'));
  assert.match(sessionStart(h, { CLAUDE_PLUGIN_ROOT: ROOT }), /^Sanad SETUP: Codex: \.codex\/agents\/sanad-boss\.toml$/m);
});

test('session start of a folder loaded with --plugin-dir changes nothing, not even settings, and names what is due', () => {
  const h = home({ codex: true });
  const mine = { modelSettings: { 'claude-sonnet-5-5': { effortLevel: 'high' } }, permissions: { allow: ['Bash(ls*)'] } };
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify(mine));
  const out = sessionStart(h, { CLAUDE_PLUGIN_ROOT: ROOT, SANAD_SETUP_INSTALLED: '0' });
  assert.match(out, /^Sanad DUE: settings: .*permissions\.allow \(\+\d+\).*a --plugin-dir folder changes nothing by itself/m);
  assert.doesNotMatch(out, /Sanad SETUP: /);
  assert.deepEqual(settingsOf(h), mine, 'the user\'s own value stays');
  assert.equal(backups(h).length, 0);
  assert.equal(fs.existsSync(path.join(h, '.codex', 'agents')), false);
  // Run by hand, the same folder applies the settings (and only them); the user's own effort value still stays.
  assert.equal(setup(h, [], false).code, 0);
  for (const rule of pluginSettings.permissions.allow) assert.ok(settingsOf(h).permissions.allow.includes(rule), rule);
  assert.ok(settingsOf(h).permissions.allow.includes('Bash(ls*)'));
  assert.deepEqual(settingsOf(h).modelSettings, mine.modelSettings);
});

test('session start run by hand (no plugin variables, or another plugin folder) never runs setup', () => {
  const h = home({ codex: true });
  const env = envFor(h, true);
  delete env.CLAUDE_PLUGIN_DATA;
  const r = spawnSync(process.execPath, [SESSION_START], { input: JSON.stringify({ cwd: h }), encoding: 'utf8', env, cwd: h });
  assert.doesNotMatch(r.stdout, /SETUP/);
  assert.doesNotMatch(sessionStart(h, { CLAUDE_PLUGIN_ROOT: path.join(base, 'elsewhere') }), /SETUP/);
  // Review 2026-12-10 (Codex, note 8): a hand run that inherited both plugin variables is no session start either.
  for (const event of [{}, { hook_event_name: 'Stop' }]) assert.doesNotMatch(sessionStart(h, { CLAUDE_PLUGIN_ROOT: ROOT }, event), /SETUP/, JSON.stringify(event));
  assert.equal(fs.existsSync(path.join(h, '.claude', 'settings.json')), false);
});

test('a setup record that names a file outside the Codex folders never makes setup delete it', () => {
  const h = home({ codex: true });
  assert.equal(setup(h).code, 0);
  const victim = path.join(h, 'my-notes.txt');
  const relative = 'relative.txt';
  fs.writeFileSync(victim, 'mine');
  fs.writeFileSync(path.join(h, relative), 'mine too');
  const mf = path.join(h, '.claude', 'plugins', 'data', 'sanad-sanad', 'setup.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  // Review 2026-12-10 (Codex re-check note 2): a folder inside ~/.agents/skills that links outside it.
  const outside = path.join(h, 'outside');
  fs.mkdirSync(outside);
  const linkedFile = path.join(outside, 'kept.txt');
  fs.writeFileSync(linkedFile, 'mine');
  fs.symlinkSync(outside, path.join(h, '.agents', 'skills', 'linked'), 'junction');
  const config = path.join(h, '.codex', 'config.toml');
  const listed = [victim, relative, config, path.join(h, '.agents', 'skills', '..', '..', 'my-notes.txt'), path.join(h, '.agents', 'skills', 'linked', 'kept.txt')];
  m.placed.push(...listed);
  // Each with the hash of what is there now, so only the place rule can keep it.
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.resolve(h, f), 'utf8')).digest('hex');
  m.placedHash = { ...m.placedHash, ...Object.fromEntries(listed.map((f) => [f, sha(f)])) };
  fs.writeFileSync(mf, JSON.stringify(m));
  const r = setup(h);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /removed/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'mine');
  assert.equal(fs.readFileSync(linkedFile, 'utf8'), 'mine');
  assert.ok(fs.existsSync(config));
});

test('Codex config: a table header with a comment after it is the same table; no second table is added', async () => {
  const { mergeToml } = await import(pathToFileURL(SETUP).href);
  const { text, changes } = mergeToml('[agents] # my agents\ndefault_subagent_reasoning_effort = "low"\n', [{ table: 'agents', key: 'default_subagent_reasoning_effort', line: 'default_subagent_reasoning_effort = "xhigh"' }]);
  assert.equal(text, '[agents] # my agents\ndefault_subagent_reasoning_effort = "xhigh"\n');
  assert.deepEqual(changes, ['agents.default_subagent_reasoning_effort']);
  assert.equal((text.match(/^\[agents\]/gm) || []).length, 1);
  // Review 2026-12-10 (Codex re-check note 12): an [[array]] header after the table ends the table; the key goes before it.
  const arr = mergeToml('[agents] # mine\nmax_threads = 4\n\n[[skills.config]]\npath = "a"\n', [{ table: 'agents', key: 'default_subagent_reasoning_effort', line: 'default_subagent_reasoning_effort = "xhigh"' }]);
  assert.equal(arr.text, '[agents] # mine\nmax_threads = 4\n\ndefault_subagent_reasoning_effort = "xhigh"\n[[skills.config]]\npath = "a"\n');
  // Re-check 2, note 13: a file with an [[agents]] array cannot also get an [agents] table: the key is left out and named.
  const same = mergeToml('[[agents]]\nname = "x"\n', [{ table: 'agents', key: 'k', line: 'k = 1' }]);
  assert.equal(same.text, '[[agents]]\nname = "x"\n');
  assert.deepEqual(same.changes, []);
  assert.deepEqual(same.conflicts, ['agents.k']);
});

test('Codex: setup owns only what it wrote: an equal file another tool put there first, a renamed case, a folder in place', () => {
  const h = home({ codex: true });
  // Another tool placed a file equal to one of Sanad's before setup ever ran.
  const role = fs.readdirSync(path.join(ROOT, 'codex', 'agents')).find((f) => f.endsWith('.toml'));
  const theirs = path.join(h, '.codex', 'agents', role);
  fs.mkdirSync(path.dirname(theirs), { recursive: true });
  fs.writeFileSync(theirs, fs.readFileSync(path.join(ROOT, 'codex', 'agents', role), 'utf8').split('${CLAUDE_PLUGIN_ROOT}').join(ROOT.replace(/\\/g, '/')));
  assert.equal(setup(h).code, 0);
  const mf = path.join(h, '.claude', 'plugins', 'data', 'sanad-sanad', 'setup.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  assert.equal(m.placed.includes(theirs), false, 'not recorded as setup\'s own');
  // A recorded file whose place is now a folder: left alone, and the run goes on.
  const folder = path.join(h, '.agents', 'skills', 'was-a-file');
  fs.mkdirSync(folder, { recursive: true });
  m.placed.push(folder);
  m.placedHash = { ...m.placedHash, [folder]: 'x' };
  // On Windows a recorded name that differs only in case is the file setup places now: never removed.
  const placedNow = m.placed.find((f) => f.endsWith('.toml'));
  const upper = placedNow && process.platform === 'win32' ? placedNow.toUpperCase() : null;
  if (upper) { m.placed.push(upper); m.placedHash[upper] = m.placedHash[placedNow]; }
  fs.writeFileSync(mf, JSON.stringify(m));
  const r = setup(h);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /removed/);
  assert.ok(fs.statSync(folder).isDirectory());
  if (upper) assert.ok(fs.existsSync(placedNow));
});

// ---- Windows tasks ---------------------------------------------------------------------------------------------------
// 2026-12-10 (owner): no test and no proof run may register or change a real scheduled task. A task test never runs
// this repository's setup.mjs with tasks on: it runs a COPY of the plugin whose register-tasks.ps1 is a fake that only
// writes a marker file and names test-only tasks ("Sanad Test …"). Whatever version of setup.mjs runs (the old code in
// a red proof too), the only task script it can run is that fake, and no real task name is ever queried for a change.
function pluginCopy(fakeTaskScript) {
  const dir = path.join(base, `plugin-${++n}`);
  fs.mkdirSync(path.join(dir, 'scripts', 'docker'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'settings.json'), path.join(dir, 'settings.json'));
  fs.copyFileSync(SETUP, path.join(dir, 'scripts', 'setup.mjs'));
  const marker = path.join(dir, 'fake-ran.txt');
  fs.writeFileSync(path.join(dir, 'scripts', 'docker', 'register-tasks.ps1'), fakeTaskScript(marker.replace(/'/g, "''")));
  return { setup: path.join(dir, 'scripts', 'setup.mjs'), ran: () => fs.existsSync(marker) };
}
function taskEnv(h) {
  const env = envFor(h, true);
  delete env.SANAD_SETUP_NO_TASKS;   // tasks on, but only the copy's fake task script can run
  return env;
}
const testTask = (what) => `Sanad Test ${what} ${process.pid}-${n}`;

test('Windows tasks: a failed registration fails setup (exit 1) and comes again on the next run', { skip: process.platform !== 'win32' && 'Windows tasks only on Windows' }, () => {
  const h = home();
  const copy = pluginCopy((marker) => `# -TaskName '${testTask('Fail')}'\nSet-Content -LiteralPath '${marker}' -Value ran\nWrite-Error "no task here"; exit 3\n`);
  const env = taskEnv(h);
  const first = spawnSync(process.execPath, [copy.setup], { encoding: 'utf8', env });
  assert.equal(first.status, 1, first.stdout + first.stderr);
  assert.ok(copy.ran(), 'the fake task script ran');
  assert.match(first.stdout, /^SETUP ERROR: register-tasks\.ps1 failed .*it runs again next time$/m);
  const check = spawnSync(process.execPath, [copy.setup, '--check'], { encoding: 'utf8', env });
  assert.match(check.stdout, /^DUE: Windows: the Docker tasks point at this plugin folder$/m);
});

test('Windows tasks: a task removed after it was registered for this folder is due again', { skip: process.platform !== 'win32' && 'Windows tasks only on Windows' }, () => {
  const h = home();
  // The fake says it made a test task, and makes none: the task is "removed" from the start.
  const copy = pluginCopy((marker) => `# -TaskName '${testTask('Missing')}'\nSet-Content -LiteralPath '${marker}' -Value ran\nexit 0\n`);
  const env = taskEnv(h);
  const first = spawnSync(process.execPath, [copy.setup], { encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.ok(copy.ran());
  // The setup record now names this folder; the task the script names does not exist.
  const check = spawnSync(process.execPath, [copy.setup, '--check'], { encoding: 'utf8', env });
  assert.match(check.stdout, /^DUE: Windows: the Docker tasks point at this plugin folder$/m);
});

test('a test can never register a real task: setup refuses any task name but "Sanad Test …", and runs no task script', { skip: process.platform !== 'win32' && 'Windows tasks only on Windows' }, () => {
  // The fake names the real tasks but changes nothing: it only writes its marker. A setup that would run it fails here.
  const real = pluginCopy((marker) => `# -TaskName 'Sanad Docker Idle Stop'\n# -TaskName 'Sanad Docker Desktop'\nSet-Content -LiteralPath '${marker}' -Value ran\nexit 0\n`);
  // Under node --test (NODE_TEST_CONTEXT), and with only a test home set: refused both ways.
  const inTest = taskEnv(home());
  const homeOnly = taskEnv(home());
  delete homeOnly.NODE_TEST_CONTEXT;
  for (const [name, env] of [['under node --test', inTest], ['a test home only', homeOnly]]) {
    const r = spawnSync(process.execPath, [real.setup], { encoding: 'utf8', env });
    assert.equal(r.status, 1, name + ': ' + r.stdout + r.stderr);
    assert.match(r.stdout, /^SETUP ERROR: a test, or a plugin folder that is not the installed one, may register only tasks named "Sanad Test …"; refused: Sanad Docker Idle Stop, Sanad Docker Desktop\. Nothing was registered\.$/m, name);
    assert.equal(real.ran(), false, name + ': the task script did not run');
  }
  // Re-check 2, note 2: two registrations on one line, the test task first, are refused.
  const twoOnOne = pluginCopy((marker) => `if ($false) { Register-ScheduledTask -TaskName '${testTask('First')}'; Register-ScheduledTask -TaskName 'Sanad Docker Idle Stop' }\nSet-Content -LiteralPath '${marker}' -Value ran\nexit 0\n`);
  const two = spawnSync(process.execPath, [twoOnOne.setup], { encoding: 'utf8', env: taskEnv(home()) });
  assert.equal(two.status, 1, two.stdout + two.stderr);
  assert.match(two.stdout, /refused: .*\(more than one task on one line\)/);
  assert.equal(twoOnOne.ran(), false);
  // A Register-ScheduledTask line whose name the guard cannot read is refused too.
  const hidden = pluginCopy((marker) => `# -TaskName '${testTask('Shown')}'\n$n = 'Sanad Docker Idle Stop'\nif ($false) { Register-ScheduledTask -TaskName $n }\nSet-Content -LiteralPath '${marker}' -Value ran\nexit 0\n`);
  const r = spawnSync(process.execPath, [hidden.setup], { encoding: 'utf8', env: taskEnv(home()) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /refused: \(a task whose name the script does not give as -TaskName '…'\)/);
  assert.equal(hidden.ran(), false);
});

test('real tasks only from the installed plugin outside any test; each test sign alone is enough to refuse', async () => {
  const { underTest, mayTouchRealTasks } = await import(pathToFileURL(SETUP).href);
  // Re-check 2, note 15: each sign alone.
  for (const k of ['NODE_TEST_CONTEXT', 'SANAD_SETUP_HOME', 'SANAD_SETUP_INSTALLED']) assert.equal(underTest({ [k]: '1' }), true, k);
  assert.equal(underTest({}), false);
  // Re-check 2, note 1: no test sign at all (a proof outside node --test), but this checkout is not the installed plugin.
  const claude = path.join(home(), '.claude');
  assert.equal(mayTouchRealTasks({}, { claude }), false, 'a checkout or copy never touches real tasks');
  assert.equal(mayTouchRealTasks({}, { claude: path.resolve(ROOT, '..', '..', '..', '..') }), false);
  // Only a plugin inside <claude home>/plugins/cache, outside any test, may.
  const cacheHome = path.resolve(ROOT, '..');
  const asCache = path.join(cacheHome, 'plugins', 'cache');
  assert.equal(ROOT.startsWith(asCache), false, 'this checkout is not in a cache');
  // Re-check 2, note 3: setup starts Windows programs by their full path only, never a bare name looked up in a folder.
  const src = fs.readFileSync(SETUP, 'utf8');
  assert.doesNotMatch(src, /spawnSync\(\s*'[^'\\/]+'/, 'no bare program name');
  assert.doesNotMatch(src, /execFileSync\(\s*'[^'\\/]+'/);
});

// 2026-12-11 (owner): a machine gets only the tasks whose condition holds; the idle task needs docker-idle.json.
test('the idle task is made only with docker-idle.json, the same file idle-stop.ps1 reads; setup reads each condition from the script', async () => {
  const { taskNames, notTestTasks, idleConfigFile, places } = await import(pathToFileURL(SETUP).href);
  const lines = (f) => fs.readFileSync(path.join(ROOT, 'scripts', 'docker', f), 'utf8').split(/\r?\n/);
  const reg = lines('register-tasks.ps1');
  const idle = lines('idle-stop.ps1');
  // The same file, found the same way in both scripts.
  for (const line of ["$home_ = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.claude' } else { Join-Path $HOME '.claude' }", "$config = Join-Path $home_ 'docker-idle.json'"]) {
    assert.ok(reg.includes(line), `register-tasks.ps1: ${line}`);
    assert.ok(idle.includes(line), `idle-stop.ps1: ${line}`);
  }
  // Review 2026-12-11 (Codex): only a file counts; a folder named docker-idle.json is no config.
  assert.ok(reg.includes('if (Test-Path $config -PathType Leaf) {'));
  assert.equal(taskNames(reg.join('\n')).find((t) => t.name === 'Sanad Docker Idle Stop').ifConfig, true);
  // The guard of the real tasks still refuses both real names, inside their blocks, exactly as before.
  assert.deepEqual(notTestTasks(reg.join('\n')), ['Sanad Docker Idle Stop', 'Sanad Docker Desktop']);
  // A block ends at its `}`: a task after it has no condition; a test of another variable is no condition.
  const text = "if (Test-Path $config) {\n  a -TaskName 'A'\n}\nb -TaskName 'B'\nif (Test-Path $app) {\n  c -TaskName 'C'\n}\nif (Test-Path $other) {\n  d -TaskName 'D'\n}\n";
  assert.deepEqual(taskNames(text), [
    { name: 'A', ifApp: false, ifConfig: true }, { name: 'B', ifApp: false, ifConfig: false },
    { name: 'C', ifApp: true, ifConfig: false }, { name: 'D', ifApp: false, ifConfig: false },
  ]);
  // Setup looks for it in the user's home (a test home here), as idle-stop.ps1 does, not in CLAUDE_CONFIG_DIR.
  const h = path.join(base, 'config-home');
  assert.equal(idleConfigFile(places({ SANAD_SETUP_HOME: h, CLAUDE_CONFIG_DIR: path.join(base, 'elsewhere') })), path.join(h, '.claude', 'docker-idle.json'));
});

test('a folder named docker-idle.json is no config file; a file is (review 2026-12-11, Codex)', async () => {
  const { isFile } = await import(pathToFileURL(SETUP).href);
  const dir = path.join(base, 'idle-dir', '.claude', 'docker-idle.json');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(isFile(dir), false);
  const file = path.join(base, 'idle-file', 'docker-idle.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{}');
  assert.equal(isFile(file), true);
  assert.equal(isFile(path.join(base, 'idle-none', 'docker-idle.json')), false);
});

test('the task registration is due only for a task whose condition holds; with none it is not due and no task is asked', async () => {
  const { taskNames, tasksDue } = await import(pathToFileURL(SETUP).href);
  const names = taskNames(fs.readFileSync(path.join(ROOT, 'scripts', 'docker', 'register-tasks.ps1'), 'utf8'));
  const root = path.join(base, 'plugin-root').replace(/\\/g, '/');
  const asked = [];
  const there = (name) => { asked.push(name); return '<Task><Exec><Command>conhost.exe</Command></Exec></Task>'; };
  const missing = (name) => { asked.push(name); return null; };
  const due = (facts) => tasksDue({ names, tasksRoot: root, root, lookup: there, ...facts });
  // No docker-idle.json and no Docker app: never due, not even for a new plugin folder, and nothing is asked.
  for (const tasksRoot of [root, undefined, '/old/sanad']) assert.equal(due({ app: false, config: false, tasksRoot, lookup: missing }), false, String(tasksRoot));
  assert.deepEqual(asked, []);
  // docker-idle.json only: due for a new folder; for the registered folder only the idle task is asked.
  assert.equal(due({ app: false, config: true, tasksRoot: undefined }), true);
  assert.equal(due({ app: false, config: true }), false);
  assert.deepEqual(asked, ['Sanad Docker Idle Stop']);
  asked.length = 0;
  assert.equal(due({ app: false, config: true, lookup: missing }), true, 'the idle task removed');
  // The Docker app only: only the app task is asked; the missing idle task is no reason to run.
  asked.length = 0;
  assert.equal(due({ app: true, config: false }), false);
  assert.deepEqual(asked, ['Sanad Docker Desktop']);
  assert.equal(due({ app: true, config: false, tasksRoot: undefined }), true);
  // Both: both are asked.
  asked.length = 0;
  assert.equal(due({ app: true, config: true }), false);
  assert.deepEqual(asked, ['Sanad Docker Idle Stop', 'Sanad Docker Desktop']);
  // A script with no task name stays due, as before.
  assert.equal(due({ names: [], app: false, config: false }), true);
  // A task that runs a script of another folder is due; one that runs this folder's script is not (Windows paths).
  if (process.platform === 'win32') {
    const xml = (dir) => `<Arguments>-File &quot;${dir.replace(/\//g, '\\')}\\scripts\\docker\\idle-stop.ps1&quot;</Arguments>`;
    assert.equal(due({ app: false, config: true, lookup: () => xml(path.join(base, 'old-copy')) }), true);
    assert.equal(due({ app: false, config: true, lookup: () => xml(root) }), false);
  }
});

test('Windows tasks: without docker-idle.json in the home nothing is due and the task script never starts; with it, it runs', { skip: process.platform !== 'win32' && 'Windows tasks only on Windows' }, () => {
  const h = home();
  const copy = pluginCopy((marker) => `$config = '${marker}.none'\nif (Test-Path $config) {\n# -TaskName '${testTask('Idle')}'\n}\nSet-Content -LiteralPath '${marker}' -Value ran\nexit 0\n`);
  const env = taskEnv(h);
  const check = spawnSync(process.execPath, [copy.setup, '--check'], { encoding: 'utf8', env });
  assert.doesNotMatch(check.stdout, /DUE: Windows/, check.stdout);
  const first = spawnSync(process.execPath, [copy.setup], { encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(copy.ran(), false, 'PowerShell was not started');
  assert.doesNotMatch(first.stdout, /Windows Docker tasks/);
  // The machine gets the file: the registration is due and runs.
  fs.writeFileSync(path.join(h, '.claude', 'docker-idle.json'), '{ "idleMinutes": 30 }');
  assert.match(spawnSync(process.execPath, [copy.setup, '--check'], { encoding: 'utf8', env }).stdout, /^DUE: Windows: the Docker tasks point at this plugin folder$/m);
  const second = spawnSync(process.execPath, [copy.setup], { encoding: 'utf8', env });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.ok(copy.ran(), 'the fake task script ran');
  assert.match(second.stdout, /^SETUP: Windows Docker tasks point at this plugin folder$/m);
});

test('a task that runs a script of another folder is due again: the script paths are read from the task definition', async () => {
  const { taskScripts } = await import(pathToFileURL(SETUP).href);
  const xml = '<Exec><Command>conhost.exe</Command><Arguments>--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File &quot;C:\\Users\\me\\AppData\\Local\\Temp\\red\\scripts\\docker\\idle-stop.ps1&quot;</Arguments></Exec>';
  assert.deepEqual(taskScripts(xml), ['C:\\Users\\me\\AppData\\Local\\Temp\\red\\scripts\\docker\\idle-stop.ps1']);
  assert.deepEqual(taskScripts('<Command>C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe</Command>'), []);
});

test('the real task script names only real tasks, so a test run of it is always refused; every task test uses a copy', async () => {
  const { taskNames } = await import(pathToFileURL(SETUP).href);
  const text = fs.readFileSync(path.join(ROOT, 'scripts', 'docker', 'register-tasks.ps1'), 'utf8');
  assert.deepEqual(taskNames(text), [{ name: 'Sanad Docker Idle Stop', ifApp: false, ifConfig: true }, { name: 'Sanad Docker Desktop', ifApp: true, ifConfig: false }]);
  assert.equal((text.match(/Register-ScheduledTask/g) || []).length, 2, 'every registration names its task where the guard reads it');
  // In this file, tasks are turned on (SANAD_SETUP_NO_TASKS removed) only in taskEnv, and taskEnv's setups are copies.
  const self = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.equal((self.match(/delete env\.SANAD_SETUP_NO_TASKS/g) || []).length, 1, 'one place turns tasks on');
  assert.doesNotMatch(self, /spawnSync\(process\.execPath, \[SETUP[^\]]*\], \{[^}]*taskEnv/, 'no task test runs the real setup');
});
