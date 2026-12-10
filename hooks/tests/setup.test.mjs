// setup.test.mjs — the setup step that places what a plugin cannot carry (2026-12-10, owner, plugin PR, Part 1).
// Every case runs scripts/setup.mjs in a child process on a temporary home: the user's real ~/.claude, ~/.codex and
// ~/.agents are never read or written (SANAD_SETUP_HOME, CLAUDE_CONFIG_DIR, CLAUDE_PLUGIN_DATA, no Windows tasks).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  // Every key Sanad does not own is as it was.
  for (const k of ['theme', 'model', 'outputStyle', 'env', 'hooks']) assert.deepEqual(s[k], mine[k], k);
  assert.equal(s.permissions.defaultMode, 'acceptEdits');
  assert.equal(s.modelSettings['claude-opus-5-5'].autoCompactWindow, 200000);
  assert.deepEqual(s.modelSettings['my-model'], { effortLevel: 'high' });
  // Sanad's keys hold Sanad's values; lists gained the missing items and lost none.
  assert.equal(s.effortLevel, pluginSettings.effortLevel);
  for (const [model, v] of Object.entries(pluginSettings.modelSettings)) assert.equal(s.modelSettings[model].effortLevel, v.effortLevel, model);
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
  assert.deepEqual(Object.keys(settingsOf(h)).sort(), ['attribution', 'effortLevel', 'modelSettings', 'permissions', 'skipWorkflowUsageWarning']);
  assert.equal(backups(h).length, 0, 'nothing to back up');
  const h2 = home();
  fs.writeFileSync(path.join(h2, '.claude', 'settings.json'), '{ "theme": "dark", ');
  const r = setup(h2);
  assert.equal(r.code, 1);
  assert.match(r.out, /SETUP ERROR: .*settings\.json is not valid JSON/);
  assert.equal(fs.readFileSync(path.join(h2, '.claude', 'settings.json'), 'utf8'), '{ "theme": "dark", ');
});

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
  m.placed.push(own);
  fs.writeFileSync(mf, JSON.stringify(m));
  const r = setup(h);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /removed Codex: no longer in the plugin/);
  assert.equal(fs.existsSync(own), false);
  assert.equal(fs.readFileSync(other, 'utf8'), 'not ours');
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

function sessionStart(h, extra) {
  const env = { ...envFor(h, true), ...extra };
  const r = spawnSync(process.execPath, [SESSION_START], { input: JSON.stringify({ cwd: h }), encoding: 'utf8', env, cwd: h });
  return r.stdout;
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
  const mine = { modelSettings: { 'claude-fable-5-2': { effortLevel: 'high' } } };
  fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify(mine));
  const out = sessionStart(h, { CLAUDE_PLUGIN_ROOT: ROOT, SANAD_SETUP_INSTALLED: '0' });
  assert.match(out, /^Sanad DUE: settings: .*modelSettings\.claude-fable-5-2\.effortLevel.*a --plugin-dir folder changes nothing by itself/m);
  assert.doesNotMatch(out, /Sanad SETUP: /);
  assert.deepEqual(settingsOf(h), mine, 'the user\'s own value stays');
  assert.equal(backups(h).length, 0);
  assert.equal(fs.existsSync(path.join(h, '.codex', 'agents')), false);
  // Run by hand, the same folder applies the settings (and only them).
  assert.equal(setup(h, [], false).code, 0);
  assert.equal(settingsOf(h).modelSettings['claude-fable-5-2'].effortLevel, pluginSettings.modelSettings['claude-fable-5-2'].effortLevel);
});

test('session start run by hand (no plugin variables, or another plugin folder) never runs setup', () => {
  const h = home({ codex: true });
  const env = envFor(h, true);
  delete env.CLAUDE_PLUGIN_DATA;
  const r = spawnSync(process.execPath, [SESSION_START], { input: JSON.stringify({ cwd: h }), encoding: 'utf8', env, cwd: h });
  assert.doesNotMatch(r.stdout, /SETUP/);
  assert.doesNotMatch(sessionStart(h, { CLAUDE_PLUGIN_ROOT: path.join(base, 'elsewhere') }), /SETUP/);
  assert.equal(fs.existsSync(path.join(h, '.claude', 'settings.json')), false);
});
