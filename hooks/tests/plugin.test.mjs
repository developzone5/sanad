// plugin.test.mjs — Sanad as a Claude Code plugin (2026-12-10, owner, plugin PR, Part 1).
// What it proves, by behaviour:
//  - the manifest and the marketplace name one plugin, `sanad`, with a version, from this folder;
//  - hooks/hooks.json registers every guard the old settings.json registered, each with the plugin root, each file real;
//    the startup machine check is the one shell-form hook (no args), so it runs where Node.js is missing;
//  - the rulebook hook (sanad-context.js) gives CLAUDE.md word for word, in parts each under Claude Code's 10,000-character
//    cap, to every session start (startup, resume, clear, compact) and every helper agent but Explore and Plan; hooks.json
//    has an entry for every part the text needs; the root is written into the text and into CLAUDE_ENV_FILE once;
//  - every Claude role keeps the model and effort of engines.md (agent files), every Codex role is xhigh, the settings
//    the setup step merges hold no effort, and the implementation stage pins xhigh in its own front matter.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLASH = ROOT.replace(/\\/g, '/');
const CONTEXT = path.join(ROOT, 'hooks', 'sanad-context.js');
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
// The real path: on macOS the temp folder /var/... is a link to /private/var/..., and a script's own folder is the real one.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-plugin-test-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function runContext(part, input, env = {}) {
  const clean = { ...process.env, ...env };
  if (!('CLAUDE_ENV_FILE' in env)) delete clean.CLAUDE_ENV_FILE;
  const r = spawnSync(process.execPath, [CONTEXT, String(part)], { input: JSON.stringify(input), encoding: 'utf8', env: clean });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}
const hookEntries = (event) => readJson('hooks/hooks.json').hooks[event].flatMap((g) => g.hooks.map((h) => ({ ...h, matcher: g.matcher })));

test('the manifest and the marketplace name the plugin sanad, with a version, served from this folder', () => {
  const m = readJson('.claude-plugin/plugin.json');
  assert.equal(m.name, 'sanad');
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  const mk = readJson('.claude-plugin/marketplace.json');
  assert.equal(mk.name, 'sanad');
  assert.deepEqual(mk.plugins.map((p) => [p.name, p.source]), [['sanad', './']]);
  assert.equal(mk.plugins[0].version, undefined, 'the version lives in plugin.json only');
});

test('hooks.json registers every guard of the old settings.json, from the plugin root, and each file exists', () => {
  const want = [
    ['PreToolUse', 'Bash', 'policy-guard.js'], ['PreToolUse', 'Bash', 'precommit-guard.js'], ['PreToolUse', 'Bash', 'csharpier-guard.js', 'Bash(git*)'],
    ['PreToolUse', 'PowerShell', 'policy-guard.js'], ['PreToolUse', 'PowerShell', 'precommit-guard.js'], ['PreToolUse', 'PowerShell', 'csharpier-guard.js', 'PowerShell(git*)'],
    ['PreToolUse', 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell', 'check-lock-guard.js'],
    ['Stop', undefined, 'stop-gate.js'], ['SessionStart', undefined, 'session-start.js'],
  ];
  for (const [event, matcher, file, cond] of want) {
    const hit = hookEntries(event).find((h) => h.matcher === matcher && h.args && h.args[0] === `\${CLAUDE_PLUGIN_ROOT}/hooks/${file}`);
    assert.ok(hit, `${event} ${matcher || '(all)'} ${file}`);
    assert.equal(hit.command, 'node');
    assert.equal(hit.if, cond);
  }
  for (const event of Object.keys(readJson('hooks/hooks.json').hooks)) for (const h of hookEntries(event)) {
    assert.ok(h.timeout > 0 && h.timeout <= 90);
    if (!h.args) continue;   // the shell-form machine check, checked below
    assert.equal(h.command, 'node', h.args[0]);
    assert.ok(fs.existsSync(path.join(ROOT, h.args[0].replace('${CLAUDE_PLUGIN_ROOT}/', ''))), h.args[0]);
  }
  // 2026-12-11 (owner, any machine): the machine check is shell form (no args: the host runs the text in its shell, no
  // Node.js needed), on startup only, with the default shell. It is the only hook without args.
  const shellForm = Object.keys(readJson('hooks/hooks.json').hooks).flatMap((event) => hookEntries(event).filter((h) => !h.args).map((h) => ({ ...h, event })));
  assert.equal(shellForm.length, 1, JSON.stringify(shellForm.map((h) => h.command)));
  assert.equal(shellForm[0].event, 'SessionStart');
  assert.equal(shellForm[0].matcher, 'startup');
  assert.equal(shellForm[0].shell, undefined);
  assert.match(shellForm[0].command, /^echo 'Sanad machine check [^']*'; node --version; git --version; echo '[^']*'$/);
  // The old settings registered hooks by a user's home path; the plugin's settings.json holds none.
  assert.equal(readJson('settings.json').hooks, undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'settings.json'), 'utf8'), /Users[\\/]+Asus/);
});

test('the rulebook reaches the session word for word: the parts, joined, are the header and CLAUDE.md with the root written in', () => {
  const { parts, fullText, PART_LIMIT } = require(CONTEXT);
  const all = parts();
  const { head, rules } = fullText();
  const body = all.map((p, i) => (i === 0 ? p.slice(head.length) : p.replace(/^\(Sanad rulebook, part \d+, continued from part \d+:\)\n/, ''))).join('');
  const claudeMd = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(body, rules);
  assert.equal(rules, claudeMd.split('${CLAUDE_PLUGIN_ROOT}').join(SLASH));
  assert.ok(all[0].startsWith(head));
  for (const p of all) assert.ok(p.length <= PART_LIMIT && p.length < 10000, `a part of ${p.length} characters`);
  assert.match(head, /These instructions OVERRIDE any default behavior/);
  assert.match(head, new RegExp(`Sanad's plugin folder is ${SLASH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`));
  assert.match(head, /`sanad:sanad`/);
  // Every part the text needs has its own hook entry, on every event that gives it.
  for (const event of ['SessionStart', 'SubagentStart']) {
    const nums = hookEntries(event).filter((h) => h.args && /sanad-context\.js$/.test(h.args[0])).map((h) => Number(h.args[1]));
    assert.ok(nums.length >= all.length, `${event}: ${nums.length} entries for ${all.length} parts`);
    assert.deepEqual(nums, nums.map((_, i) => i + 1));
  }
  const start = readJson('hooks/hooks.json').hooks.SessionStart.find((g) => g.hooks.some((h) => h.args && /sanad-context/.test(h.args[0])));
  assert.deepEqual(start.matcher.split('|').sort(), ['clear', 'compact', 'resume', 'startup']);
});

test('the hook prints each part as additionalContext of its own event, nothing for a part the text does not need', () => {
  const { parts } = require(CONTEXT);
  const all = parts();
  for (let n = 1; n <= all.length; n++) {
    const out = runContext(n, { hook_event_name: 'SessionStart', source: 'startup' });
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.equal(out.hookSpecificOutput.additionalContext, all[n - 1]);
  }
  assert.equal(runContext(all.length + 1, { hook_event_name: 'SessionStart' }), null);
  const sub = runContext(1, { hook_event_name: 'SubagentStart', agent_type: 'sanad:routing-boss' });
  assert.equal(sub.hookSpecificOutput.hookEventName, 'SubagentStart');
  assert.equal(sub.hookSpecificOutput.additionalContext, all[0]);
  // Explore, Plan and web-fetch start without CLAUDE.md in Claude Code (docs: sub-agents); they get nothing here either.
  for (const agent of ['Explore', 'Plan', 'web-fetch']) assert.equal(runContext(1, { hook_event_name: 'SubagentStart', agent_type: agent }), null, agent);
  // Every other helper gets it, as it got ~/.claude/CLAUDE.md before.
  for (const agent of ['general-purpose', 'claude-code-guide']) assert.equal(runContext(1, { hook_event_name: 'SubagentStart', agent_type: agent }).hookSpecificOutput.additionalContext, all[0], agent);
});

test('session start writes the plugin root to CLAUDE_ENV_FILE once, as a plain assignment; a helper agent does not', () => {
  const envFile = path.join(tmp, 'env.sh');
  fs.writeFileSync(envFile, 'OTHER=1');
  runContext(1, { hook_event_name: 'SessionStart' }, { CLAUDE_ENV_FILE: envFile });
  runContext(1, { hook_event_name: 'SessionStart' }, { CLAUDE_ENV_FILE: envFile });
  runContext(2, { hook_event_name: 'SessionStart' }, { CLAUDE_ENV_FILE: envFile });
  assert.equal(fs.readFileSync(envFile, 'utf8'), `OTHER=1\nCLAUDE_PLUGIN_ROOT=${SLASH}\n`);
  const sub = path.join(tmp, 'env-sub.sh');
  runContext(1, { hook_event_name: 'SubagentStart', agent_type: 'general-purpose' }, { CLAUDE_ENV_FILE: sub });
  assert.equal(fs.existsSync(sub), false);
});

// Review 2026-12-10 (Codex, note 10): Bash reads the file before each command; a folder with a space must come back whole.
test('a plugin folder with a space or a quote comes back whole when Bash reads CLAUDE_ENV_FILE', () => {
  // Git's own bash, found from git itself (Git may live outside its default folder).
  let bash = 'bash';
  if (process.platform === 'win32') {
    const exec = spawnSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    const found = path.resolve(exec, '..', '..', '..', 'usr', 'bin', 'bash.exe');
    if (fs.existsSync(found)) bash = found;
  }
  for (const name of ["with space", "it's here"]) {
    const copy = path.join(tmp, name);
    fs.mkdirSync(path.join(copy, 'hooks'), { recursive: true });
    fs.copyFileSync(CONTEXT, path.join(copy, 'hooks', 'sanad-context.js'));
    fs.copyFileSync(path.join(ROOT, 'CLAUDE.md'), path.join(copy, 'CLAUDE.md'));
    const envFile = path.join(tmp, `env-${name.replace(/\W/g, '')}.sh`);
    const r = spawnSync(process.execPath, [path.join(copy, 'hooks', 'sanad-context.js'), '1'], { input: JSON.stringify({ hook_event_name: 'SessionStart' }), encoding: 'utf8', env: { ...process.env, CLAUDE_ENV_FILE: envFile } });
    assert.equal(r.status, 0, r.stderr);
    const read = spawnSync(bash, ['-c', `source "$1" && printf '%s' "$CLAUDE_PLUGIN_ROOT"`, 'x', envFile.replace(/\\/g, '/')], { encoding: 'utf8' });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(read.stdout, copy.replace(/\\/g, '/'), name);
  }
  const { envValue } = require(CONTEXT);
  assert.equal(envValue('C:/Users/me/.claude/plugins/cache/sanad/sanad/1.0.0'), 'C:/Users/me/.claude/plugins/cache/sanad/sanad/1.0.0', 'a plain folder stays a plain assignment');
});

test('an unreadable rulebook is said, never a crash and never silence', () => {
  const copy = path.join(tmp, 'broken');
  fs.mkdirSync(path.join(copy, 'hooks'), { recursive: true });
  fs.copyFileSync(CONTEXT, path.join(copy, 'hooks', 'sanad-context.js'));
  const r = spawnSync(process.execPath, [path.join(copy, 'hooks', 'sanad-context.js'), '1'], { input: '{}', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).systemMessage, /the rulebook could not be read/);
});

// ---- models and effort ----------------------------------------------------------------------------------------------

function frontMatter(file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8'));
  return Object.fromEntries(m[1].split(/\r?\n/).map((l) => /^([\w-]+):\s*(.*)$/.exec(l)).filter(Boolean).map((x) => [x[1], x[2].trim()]));
}
function roleTable() {
  const text = fs.readFileSync(path.join(ROOT, 'skills', 'sanad', 'reference', 'engines.md'), 'utf8');
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const claude = /\|\s*`sanad:([\w-]+)`:\s*(\w+) \(newest\) \/ (\w+)/.exec(line);
    const codex = /\|\s*`(sanad-[\w-]+)`:\s*\w+ \/ (\w+)\s*\|\s*$/.exec(line);
    if (claude) rows.push({ agent: claude[1], family: claude[2].toLowerCase(), effort: claude[3], codex: codex && codex[1], codexEffort: codex && codex[2] });
  }
  return rows;
}

test('every Claude role keeps the model and effort of the engines.md table: the plugin pins them in its agent files', () => {
  const rows = roleTable();
  const agents = fs.readdirSync(path.join(ROOT, 'agents')).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, ''));
  assert.deepEqual(rows.map((r) => r.agent).sort(), agents.sort(), 'one table row per agent file');
  for (const r of rows) {
    const fm = frontMatter(path.join(ROOT, 'agents', r.agent + '.md'));
    assert.equal(fm.name, r.agent);
    assert.equal(fm.model, r.family, `${r.agent} model`);
    assert.equal(fm.effort, r.effort, `${r.agent} effort`);
    // Fields a plugin agent ignores would silently drop a rule.
    for (const k of ['permissionMode', 'hooks', 'mcpServers']) assert.equal(fm[k], undefined, `${r.agent}: ${k} is ignored for plugin agents`);
  }
});

test('every Codex role runs at xhigh, and the setup step merges xhigh as the Codex default', () => {
  // 2026-12-12 (PR 3 item 1): the second reviewer is the Claude seat a machine without Codex uses, so it has no Codex row.
  for (const r of roleTable()) if (!/^second-reviewer(?:-sonnet)?$/.test(r.agent)) assert.equal(r.codexEffort, 'xhigh', r.agent);
  assert.deepEqual(roleTable().filter((r) => !r.codex).map((r) => r.agent).sort(), ['second-reviewer', 'second-reviewer-sonnet']);
  for (const f of fs.readdirSync(path.join(ROOT, 'codex', 'agents')).filter((f) => f.endsWith('.toml'))) {
    assert.match(fs.readFileSync(path.join(ROOT, 'codex', 'agents', f), 'utf8'), /^model_reasoning_effort = "xhigh"$/m, f);
  }
  const example = fs.readFileSync(path.join(ROOT, 'codex', 'config.example.toml'), 'utf8');
  assert.match(example, /^model_reasoning_effort = "xhigh"$/m);
  assert.match(example, /\[agents\][\s\S]*^default_subagent_reasoning_effort = "xhigh"$/m);
});

// 2026-12-11 (owner): no general effort setting goes into a developer's settings; the implementation stage carries its own.
test('the settings the setup step merges hold no effort; the implementation stage pins xhigh in its own front matter', () => {
  const s = readJson('settings.json');
  assert.equal('effortLevel' in s, false, 'effortLevel');
  assert.equal('modelSettings' in s, false, 'modelSettings');
  assert.equal(frontMatter(path.join(ROOT, 'skills', 'sanad-implementation', 'SKILL.md')).effort, 'xhigh');
});

test('the output style is forced while the plugin is on', () => {
  const fm = frontMatter(path.join(ROOT, 'output-styles', 'plain-short.md'));
  assert.equal(fm.name, 'Plain and short');
  assert.equal(fm['force-for-plugin'], 'true');
});
