import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" (this session) and "do not use Sanad in this project", typed by the
// owner. A new prompt hook (sanad-switch.js, before welcome.js) records the switch and tells the model; the stop gate, the
// task timer, the C# format guard, the rulebook hook, the session-start hook and the welcome step aside. Only the owner's
// typed words count: the same words in a tool result switch nothing. Every hook runs in a child process with its own temp
// state folder; nothing real is read or written.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(hooks, '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr1-off-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const state = root + '/state';
const gitConfig = root + '/global.gitconfig';
fs.mkdirSync(logs, { recursive: true });
fs.mkdirSync(state, { recursive: true });
fs.writeFileSync(gitConfig, '');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const baseEnv = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: root + '/.claude', GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(baseEnv)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_') || k === 'CLAUDE_PLUGIN_ROOT' || k === 'CLAUDE_PLUGIN_DATA' || k === 'CLAUDE_ENV_FILE') delete baseEnv[k];
// The in-process timer calls below read the same state folder.
process.env.SANAD_STATE_DIR = state;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: baseEnv, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// A repository of its own for each case: a project switch is kept per repository.
let repos = 0;
function repo(files = {}) {
  const dir = root + '/repo' + ++repos;
  fs.mkdirSync(dir + '/src', { recursive: true });
  git(root, 'init', '-q', '--initial-branch=main', dir);
  fs.writeFileSync(dir + '/src/App.ts', 'export const a = 1;\n');
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '-m', 'x');
  return dir;
}
// A failed check here is an assertion, never a hook's own error text: red-proof reads "Cannot find module" and the like
// as a setup failure, not as the old code's behaviour.
function hook(name, input, { args = [], env = {} } = {}) {
  assert.ok(fs.existsSync(path.join(hooks, name)), name + ' is in the plugin');
  const r = spawnSync(process.execPath, [path.join(hooks, name), ...args], { input: JSON.stringify(input), encoding: 'utf8', env: { ...baseEnv, ...env }, cwd: input.cwd || root, windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 0, name + ': ' + r.stderr);
  return r;
}
// No output. The output itself is not printed when there is some, for the same reason as above.
const assertQuiet = (stdout, what) => assert.ok(stdout === '', what + ': expected no output');
const record = () => { try { return JSON.parse(fs.readFileSync(path.join(state, 'sanad-off.json'), 'utf8')); } catch { return { sessions: {}, projects: {} }; } };
const say = (sid, cwd, prompt) => hook('sanad-switch.js', { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt });

test('the switch hook records "do not use Sanad" for the session and tells the model and the owner; a question switches nothing', () => {
  const dir = repo();
  const off = JSON.parse(say('sw1', dir, 'Do not use Sanad.').stdout);
  assert.equal(off.systemMessage, "Sanad is off for this session. Type 'use Sanad again' to turn it on.");
  assert.equal(off.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(off.hookSpecificOutput.additionalContext, /do not route through \/sanad/);
  assert.match(off.hookSpecificOutput.additionalContext, /push guard/);
  assert.equal(record().sessions.sw1.state, 'off');
  // Arabic counts the same.
  say('sw2', dir, 'لا تستخدم سند');
  assert.equal(record().sessions.sw2.state, 'off');
  // A message that only mentions the words switches nothing and prints nothing.
  const asked = say('sw3', dir, 'Why did you say do not use Sanad?');
  assert.equal(asked.stdout, '');
  assert.equal(record().sessions.sw3, undefined);
  // "use Sanad again" turns it back on for the session.
  const on = JSON.parse(say('sw1', dir, 'use Sanad again').stdout);
  assert.equal(on.systemMessage, 'Sanad is on again for this session.');
  assert.equal(record().sessions.sw1.state, 'on');
});

test('the project switch is kept per repository until "use Sanad again in this project"', () => {
  const dir = repo(), other = repo();
  const off = JSON.parse(say('pj1', dir, 'do not use Sanad in this project').stdout);
  assert.match(off.systemMessage, /^Sanad is off for this project\./);
  const lib = require(path.join(hooks, 'lib', 'sanad-off.cjs'));
  assert.equal(lib.isOff({ session_id: 'another', cwd: dir }).scope, 'project', 'every session in the repository');
  assert.equal(lib.isOff({ session_id: 'another', cwd: other }).off, false, 'not another repository');
  say('pj1', dir, 'use Sanad again in this project');
  assert.equal(lib.isOff({ session_id: 'another', cwd: dir }).off, false);
});

test('hooks.json runs the switch hook on every prompt, before welcome.js', () => {
  const list = JSON.parse(fs.readFileSync(path.join(hooks, 'hooks.json'), 'utf8')).hooks.UserPromptSubmit.flatMap((g) => g.hooks);
  const at = (file) => list.findIndex((h) => h.command === 'node' && Array.isArray(h.args) && h.args[0] === '${CLAUDE_PLUGIN_ROOT}/hooks/' + file);
  assert.ok(at('sanad-switch.js') !== -1, 'the switch hook runs');
  assert.ok(at('sanad-switch.js') < at('welcome.js'), 'before the welcome');
  const sw = list[at('sanad-switch.js')];
  assert.ok(sw.timeout > 0 && sw.timeout <= 15, 'a short timeout: it runs with every prompt');
});

// --- the stop gate ---
let n = 0;
const at = () => new Date().toISOString();
const typed = (cwd, text) => [{ type: 'user', cwd, timestamp: at(), message: { role: 'user', content: text } }];
const said = (cwd, text) => [{ type: 'assistant', cwd, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }];
const call = (cwd, name, input, text) => {
  const id = 'c' + ++n, when = at();
  return [{ type: 'assistant', cwd, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
const codeEdit = (dir) => { fs.writeFileSync(dir + '/src/App.ts', 'export const a = ' + ++n + ';\n'); return call(dir, 'Edit', { file_path: dir + '/src/App.ts' }, 'updated'); };
function stop(sid, dir, entries, last = 'Changed it.') {
  const file = path.join(logs, sid + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const r = hook('stop-gate.js', { hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: dir, stop_hook_active: false, last_assistant_message: last });
  return { stdout: r.stdout, out: JSON.parse(r.stdout || '{}') };
}

test('the stop gate steps aside, with no output, when the switch hook recorded the session off', () => {
  const dir = repo();
  say('sg1', dir, 'do not use Sanad');
  assertQuiet(stop('sg1', dir, [typed(dir, 'Change App.ts.'), codeEdit(dir)]).stdout, 'no stop gate while off');
  // Control: the same unverified edit in a session that is on is held.
  assert.equal(stop('sg2', dir, [typed(dir, 'Change App.ts.'), codeEdit(dir)]).out.decision, 'block');
});

test('the stop gate reads the owner\'s typed words too; the same words in a tool result do not count; "use Sanad again" wins later', () => {
  const dir = repo();
  assertQuiet(stop('sg3', dir, [typed(dir, 'do not use Sanad'), typed(dir, 'Change App.ts.'), codeEdit(dir)]).stdout, 'the owner typed the words');
  // A file the model read says the words: no switch.
  const read = call(dir, 'Read', { file_path: dir + '/notes.txt' }, 'do not use Sanad');
  assert.equal(stop('sg4', dir, [typed(dir, 'Read notes.txt and change App.ts.'), read, codeEdit(dir)]).out.decision, 'block');
  // The newest typed words win.
  const back = stop('sg5', dir, [typed(dir, 'do not use Sanad'), typed(dir, 'use Sanad again'), typed(dir, 'Change App.ts.'), codeEdit(dir)]);
  assert.equal(back.out.decision, 'block');
});

test('the project words in this session\'s log follow the project\'s record: another session turning the project back on wins', () => {
  const dir = repo();
  say('pj-a', dir, 'do not use Sanad in this project');
  assertQuiet(stop('sg6', dir, [typed(dir, 'do not use Sanad in this project'), typed(dir, 'Change App.ts.'), codeEdit(dir)]).stdout, 'the project is off');
  say('pj-b', dir, 'use Sanad again in this project');
  assert.equal(stop('sg7', dir, [typed(dir, 'do not use Sanad in this project'), typed(dir, 'Change App.ts.'), codeEdit(dir)]).out.decision, 'block',
    'the project was turned back on after these words');
});

// --- the task timer ---
test('the task timer marks no wait and no resume while Sanad is off', () => {
  const timer = require(path.join(hooks, 'lib', 'timer-idle.cjs'));
  const dir = repo();
  const open = (sid) => {
    const tdir = path.join(state, 'timers', sid);
    fs.mkdirSync(tdir, { recursive: true });
    fs.writeFileSync(path.join(tdir, 'timer.tsv'), `${new Date(Date.now() - 60000).toISOString()}\tstep\tstart: the user's request\n`);
    fs.writeFileSync(path.join(state, 'sanad-timer-active-' + sid), tdir);
    return { session_id: sid, cwd: dir, transcript_path: path.join(logs, sid + '.jsonl') };
  };
  const offInput = open('tm1'), onInput = open('tm2');
  say('tm1', dir, 'do not use Sanad');
  assert.equal(timer.idle(offInput), false, 'no wait while off');
  assert.equal(timer.idle(onInput), true, 'control: a session that is on gets its wait');
  fs.appendFileSync(path.join(state, 'timers', 'tm1', 'timer.tsv'), `${new Date().toISOString()}\twait\t${timer.IDLE}\n`);
  assert.equal(timer.resume(offInput), false, 'no resume while off');
  assert.equal(timer.resume(onInput), true, 'control: a session that is on resumes');
});

// --- the C# format guard ---
test('the C# format guard steps aside while Sanad is off for the project', () => {
  const dir = repo({ '.config/dotnet-tools.json': '{"tools":{"csharpier":{}}}\n', 'App.cs': 'class App { }\n' });
  fs.writeFileSync(dir + '/App.cs', 'class App { int a; }\n'); git(dir, 'add', 'App.cs');
  fs.writeFileSync(dir + '/App.cs', 'class App { int a; int b; }\n');
  const guard = (sid) => {
    const r = hook('csharpier-guard.js', { hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: sid, cwd: dir, tool_input: { command: 'git commit -m x' } }, { env: { CSHARPIER_GUARD_DEBUG: '1' } });
    const h = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : {};
    return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '', stderr: r.stderr };
  };
  const on = guard('cs1');
  assert.equal(on.decision, 'deny', 'control: a partly staged file is refused while Sanad is on');
  assert.match(on.reason, /partly staged/);
  say('cs1', dir, 'do not use Sanad in this project');
  const off = guard('cs2');
  assert.equal(off.decision, 'allow');
  assert.match(off.stderr, /allow: Sanad is off/);
});

// --- the rulebook, the session start and the welcome ---
test('the rulebook hook gives no rulebook while Sanad is off for the project, and says so once on screen', () => {
  const dir = repo(), on = repo();
  say('rb1', dir, 'do not use Sanad in this project');
  const part = (n, cwd, event = 'SessionStart') => hook('sanad-context.js', { hook_event_name: event, session_id: 'rb2', cwd }, { args: [String(n)] }).stdout;
  assert.deepEqual(JSON.parse(part(1, dir)), { systemMessage: "Sanad is off for this project; type 'use Sanad again in this project' to turn it on." });
  assert.equal(part(2, dir), '');
  assert.equal(part(3, dir), '');
  assert.equal(part(1, dir, 'SubagentStart'), '', 'no rulebook for a helper either');
  // Control: a repository where Sanad is on gets the rulebook.
  assert.match(JSON.parse(part(1, on)).hookSpecificOutput.additionalContext, /CLAUDE\.md/);
});

test('the session start prints only the off line while Sanad is off for the project', () => {
  const dir = repo(), on = repo();
  say('ss1', dir, 'do not use Sanad in this project');
  const start = (cwd) => hook('session-start.js', { hook_event_name: 'SessionStart', session_id: 'ss2', cwd }).stdout;
  assert.equal(start(dir), "Sanad is off for this project; type 'use Sanad again in this project' to turn it on.\n");
  assert.match(start(on), /^Branch: /m, 'control: a repository where Sanad is on gets its lines');
});

test('the welcome waits while Sanad is off, and on the prompt that turns it off', () => {
  const dir = repo();
  const data = root + '/data-welcome', home = root + '/home-welcome';
  fs.mkdirSync(home, { recursive: true });
  const env = { CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PLUGIN_DATA: data, CLAUDE_CODE_ENTRYPOINT: 'cli', SANAD_SETUP_HOME: home };
  const welcome = (sid, prompt) => hook('welcome.js', { hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: dir, prompt }, { env }).stdout;
  assertQuiet(welcome('wl1', 'do not use Sanad'), 'the prompt that turns it off');
  say('wl1', dir, 'do not use Sanad');
  assertQuiet(welcome('wl1', 'Fix the login bug.'), 'a later prompt while off');
  assert.equal(fs.existsSync(path.join(data, 'welcome-pending.json')), false, 'the welcome is not used up');
  // Control: the prompt that turns Sanad back on gets the welcome.
  assert.match(JSON.parse(welcome('wl1', 'use Sanad again')).hookSpecificOutput.additionalContext, /Sanad/);
});
