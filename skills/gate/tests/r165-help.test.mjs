import './safe-env.mjs';
// 2026-12-21 (owner, 1.6.5 item 12): "Every tool explains itself. … every script there that a session runs answers --help in
// at most 15 lines (what it does, its usage, one real example), exit 0, reading and writing nothing. One shared helper; one
// test walks every script." In a real task about 12 calls read a tool's source or a rule page only to find its usage.
// This test walks every script of skills/gate/scripts with a command line (found by the isMain pattern, so a new tool
// without help fails here) and runs `node <script> --help` in a fresh empty home, state, temp and work folder, with git,
// every other program, file writes and the network made to fail loudly: exit 0, 1 to 15 lines, a usage line naming the
// script, an example line, every option it names read by the script, and nothing written.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-help-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
// Loaded inside the tests, so on code without the helper each test fails on its own assertion.
const helper = async () => { try { return await import(pathToFileURL(path.join(scripts, 'help.mjs')).href); } catch (e) { assert.fail('help.mjs: ' + e.message); } };

// A script with a command line: it asks whether it is the script Node runs (is-main.mjs, or its own copy of that check).
const CLI = /\bisMain\(import\.meta\.url\)|\bprocess\.argv\[1\]/;
const NOT_TOOLS = new Set(['is-main.mjs', 'help.mjs']);
const cliScripts = () => fs.readdirSync(scripts).filter((f) => f.endsWith('.mjs') && !NOT_TOOLS.has(f))
  .filter((f) => CLI.test(fs.readFileSync(path.join(scripts, f), 'utf8'))).sort();
// The tools of 1.6.5: a scan that finds fewer has lost its pattern, not its tools.
const AT_LEAST = 56;

// Loaded before the script: every way to start a program, write a file or reach the network stops the run with exit 97.
const PRELOAD = path.join(root, 'preload', 'no-effects.mjs');
fs.mkdirSync(path.dirname(PRELOAD));
fs.writeFileSync(PRELOAD, `import { createRequire, syncBuiltinESMExports } from 'node:module';
const require = createRequire(import.meta.url);
const stop = (what) => function () { process.stderr.write('HELP RAN ' + what + '\\n'); process.exit(97); };
const cut = (mod, name, keys) => { for (const k of keys) if (typeof mod[k] === 'function') mod[k] = stop(name + '.' + k); };
cut(require('node:child_process'), 'child_process', ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
const fs = require('node:fs');
cut(fs, 'fs', ['writeFileSync', 'appendFileSync', 'mkdirSync', 'mkdtempSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'renameSync', 'copyFileSync', 'cpSync', 'symlinkSync', 'linkSync', 'truncateSync',
  'writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'rename', 'copyFile', 'cp', 'symlink', 'truncate']);
cut(fs.promises, 'fs.promises', ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'rename', 'copyFile', 'cp', 'symlink', 'truncate']);
cut(require('node:net'), 'net', ['connect', 'createConnection']);
cut(require('node:http'), 'http', ['request', 'get']);
cut(require('node:https'), 'https', ['request', 'get']);
globalThis.fetch = stop('fetch');
syncBuiltinESMExports();
`);

const list = (dir) => {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(path.relative(dir, p)); if (e.isDirectory()) walk(p); } };
  walk(dir);
  return out.sort();
};

let runs = 0;
async function runHelp(script, args = ['--help']) {
  const box = path.join(root, `run-${++runs}`);
  const dirs = { home: path.join(box, 'home'), state: path.join(box, 'state'), tmp: path.join(box, 'tmp'), cwd: path.join(box, 'cwd') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GIT_|SANAD_)/i.test(k))),
    HOME: dirs.home, USERPROFILE: dirs.home, SANAD_STATE_DIR: dirs.state, SANAD_CHECK_LOCK_DIR: path.join(dirs.state, 'locks'),
    TMP: dirs.tmp, TEMP: dirs.tmp, TMPDIR: dirs.tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dirs.home, 'none') };
  const before = list(box);
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(PRELOAD).href, path.join(scripts, script), ...args], { cwd: dirs.cwd, env, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (b) => { stdout += b; });
    child.stderr.on('data', (b) => { stderr += b; });
    const timer = setTimeout(() => child.kill(), 60000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  return { ...r, before, after: list(box) };
}

// The text of the help call in the script's source, so an option it names is looked for in the rest of the file.
const HELP_CALL = /answerHelp\(import\.meta\.url,\s*`([^`]*)`\);/;
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
function readsOption(rest, opt) {
  const name = opt.slice(2), esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  return new RegExp(`${esc(opt)}(?![\\w-])|['"\`]${esc(name)}['"\`]|\\.${esc(camel(name))}\\b|\\b${esc(camel(name))}\\s*[:=,})]`).test(rest);
}

test('[1.6.5 item 12] the walk finds every script with a command line, and each one calls the shared helper first', () => {
  const found = cliScripts();
  assert.ok(found.length >= AT_LEAST, `the isMain pattern found ${found.length} scripts, fewer than the ${AT_LEAST} tools of 1.6.5: ${found.join(', ')}`);
  for (const f of found) {
    const text = fs.readFileSync(path.join(scripts, f), 'utf8');
    assert.match(text, /^import \{ answerHelp \} from '\.\/help\.mjs';$/m, `${f} imports the shared help helper`);
    assert.match(text, HELP_CALL, `${f} answers --help through answerHelp(import.meta.url, \`…\`)`);
    // Before any statement of its own: only imports, comments and blank lines come before the call.
    const head = text.slice(0, text.search(/^answerHelp\(import\.meta\.url,/m));
    const own = head.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^import\b[\s\S]*?from\s+'[^']+';$/gm, '').split('\n')
      .filter((l) => l.trim() && !/^\s*\/\//.test(l) && !/^#!/.test(l));
    assert.deepEqual(own, [], `${f}: nothing of its own runs before its help answer`);
  }
});

test('[1.6.5 item 12] every tool answers --help in 1 to 15 lines with its usage and an example, exit 0, and reads and writes nothing', { concurrency: 6 }, async (t) => {
  const { MAX_HELP_LINES } = await helper();
  assert.equal(MAX_HELP_LINES, 15);
  const found = cliScripts();
  assert.ok(found.length >= AT_LEAST, `found ${found.length}`);
  await Promise.all(found.map((f) => t.test(f, async () => {
    const name = f;
    const r = await runHelp(f);
    assert.equal(r.status, 0, `${f} --help exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stderr, '', `${f} --help says nothing on stderr`);
    assert.deepEqual(r.after, r.before, `${f} --help wrote nothing in its home, state, temp or work folder`);
    const lines = r.stdout.replace(/\r/g, '').replace(/\n$/, '').split('\n');
    assert.ok(lines.length >= 1 && lines.length <= MAX_HELP_LINES, `${f}: ${lines.length} lines\n${r.stdout}`);
    assert.ok(lines[0].startsWith(`${name} — `), `${f}: the first line says what it does: ${lines[0]}`);
    assert.ok(lines.some((l) => l.startsWith(`Usage: node ${name} `) || l === `Usage: node ${name}`), `${f}: a usage line names the script\n${r.stdout}`);
    const example = lines.filter((l) => l.startsWith('Example: node '));
    assert.equal(example.length, 1, `${f}: one example line\n${r.stdout}`);
    assert.ok(example[0].includes(path.join(scripts, f).replace(/\\/g, '/')), `${f}: the example runs this very script by its path: ${example[0]}`);
    // No line a guard reads: a help line never starts with a word in capitals (REVIEW:, GATE:, NOTE 3:, JOB ENDED, GREEN ✓, CHECK_…).
    for (const l of lines) assert.doesNotMatch(l, /^\s*[A-Z][A-Z_]+(?![a-z])/, `${f}: a help line that looks like a guard's line: ${l}`);
    // Every option the help names is one the script reads.
    const text = fs.readFileSync(path.join(scripts, f), 'utf8');
    const rest = text.replace(HELP_CALL, '');
    for (const opt of new Set(r.stdout.match(/--[a-z][a-z0-9-]*/g) || [])) assert.ok(readsOption(rest, opt), `${f}: its help names ${opt}, which the script does not read`);
  })));
});

test('[1.6.5 item 12] help is asked only by --help alone, or alone after a subcommand word; a value never asks', async () => {
  const { asksHelp } = await helper();
  assert.equal(asksHelp(['--help']), true);
  // C1 (Codex review of 1.6.5): any word after --help is a real call, never a help answer.
  assert.equal(asksHelp(['--help', '--repo', '.']), false);
  assert.equal(asksHelp(['--help', 'start']), false);
  assert.equal(asksHelp(['--help', '--help']), false);
  assert.equal(asksHelp(['start', '--help']), true);
  assert.equal(asksHelp(['ci-answer', '--help']), true);
  // The owner's words and other values: the tool runs as always.
  assert.equal(asksHelp(['remote', '--words', '--help']), false);
  assert.equal(asksHelp(['decide', '--kind', 'note', '--words', '--help']), false);
  assert.equal(asksHelp(['--words', '--help']), false);
  assert.equal(asksHelp(['--repo', '.', '--help']), false);
  assert.equal(asksHelp(['C:/notes/out.txt', '--help']), false);
  assert.equal(asksHelp(['start', '--help', '--repo', '.']), false);
  assert.equal(asksHelp([]), false);
  // -h is no help word: the hooks' scanner does not set it aside as it does --help (next test).
  assert.equal(asksHelp(['-h']), false);
  assert.equal(asksHelp(['start', '-h']), false);
});

test('[1.6.5 item 12] a call that gets help (exit 0, nothing run) is never counted as a check, a proof or a note run by the hooks', async () => {
  const { asksHelp } = await helper();
  const scan = createRequire(import.meta.url)(path.join(here, '..', '..', '..', 'hooks', 'lib', 'transcript-scan.js'));
  const proof = path.join(scripts, 'red-proof.mjs').replace(/\\/g, '/');
  const noteCheck = path.join(scripts, 'note-check.mjs').replace(/\\/g, '/');
  const proofRun = ['--repo', '.', '--old', 'HEAD', '--files', 'a.mjs', '--then-green', '--', 'node', '--test', 't.mjs'];
  const noteRun = ['--red', 'N1', '--test', 'x', '--notes', '../n'];
  // Without a help word these are counted: a proof's green run and a note's red run.
  assert.equal(scan.hasVerify(`node ${proof} ${proofRun.join(' ')}`), true);
  assert.equal(scan.hasVerify(`node ${noteCheck} ${noteRun.join(' ')}`), true);
  // Every call that gets help ends 0 having run nothing, so the hooks must count none of them, also when a variable hides
  // the word --help from the command they read (`h=--help; node <tool> "$h" …`, C1).
  const calls = [[proof, proofRun], [noteCheck, noteRun], ...cliScripts().map((f) => [path.join(scripts, f).replace(/\\/g, '/'), []])];
  let helped = 0;
  for (const [tool, rest] of calls) {
    for (const word of ['--help', '-h']) {
      if (!asksHelp([word, ...rest])) continue;
      helped++;
      for (const typed of [word, '"$h"', '$h']) {
        const command = `h=${word}; node ${[tool, typed, ...rest].join(' ')}`;
        assert.equal(scan.hasVerify(command), false, command);
      }
    }
  }
  assert.equal(helped, calls.length - 2, 'each tool answers --help alone, none -h, and no proof or note run');
});

// 2026-12-21 (Codex review of 1.6.5, C1): "`h=--help; node note-check.mjs "$h" --red N1 --test x --notes N` prints help and
// earns verification credit without testing."
test('[C1] --help before the words of a proof or a note run is no help call: it never ends 0 without testing', async () => {
  for (const [tool, args] of [['note-check.mjs', ['--help', '--red', 'N1', '--test', 'x', '--notes', 'N']],
    ['red-proof.mjs', ['--help', '--repo', '.', '--old', 'HEAD', '--files', 'a.mjs', '--then-green', '--', 'node', '--test', 't.mjs']]]) {
    const r = await runHelp(tool, args);
    assert.notEqual(r.status, 0, `${tool} ${args.join(' ')} ended 0\n${r.stdout}`);
    assert.doesNotMatch(r.stdout, /^Usage: node /m, tool);
  }
});

test('[C1] a help answer earns no credit when the words of a proof or a note run stand where the shell drops them', async () => {
  const scan = createRequire(import.meta.url)(path.join(here, '..', '..', '..', 'hooks', 'lib', 'transcript-scan.js'));
  const lastVerify = (command, stdout) => {
    const file = path.join(root, `session-${++runs}.jsonl`);
    const at = (s) => new Date(Date.UTC(2026, 11, 21, 10, 0, s)).toISOString();
    fs.writeFileSync(file, [
      { type: 'assistant', timestamp: at(0), cwd: root, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] } },
      { type: 'user', timestamp: at(5), cwd: root, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: stdout }] }, toolUseResult: { stdout, stderr: '', interrupted: false } },
    ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    return scan.scanTranscript(file).lastVerify;
  };
  const proof = path.join(scripts, 'red-proof.mjs').replace(/\\/g, '/'), note = path.join(scripts, 'note-check.mjs').replace(/\\/g, '/');
  // The same session shape with a proof's own passing lines is credited, so -1 below is the help text's doing.
  // 2026-12-23 (last read of 1.6.5): a proof counts for the repository it names, so each names one.
  const repo = path.join(root, 'proof-repo').replace(/\\/g, '/');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  assert.notEqual(lastVerify(`node ${proof} --repo ${repo} --then-green -- node --test t.mjs`, 'GREEN ✓ the tests pass\nRED-PROOF: PROVED ✓\n'), -1);
  for (const [name, command] of [['red-proof.mjs', `h=--help; node ${proof} $h # --repo ${repo} --then-green -- node --test t.mjs`],
    ['red-proof.mjs', `h=--help; node ${proof} $h \${none:+ --repo ${repo} --then-green }`], ['note-check.mjs', `h=--help; node ${note} $h # --red N1 --test x`]]) {
    const r = await runHelp(name);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(lastVerify(command, r.stdout), -1, `credited as a passed check: ${command}`);
  }
});

// C15: "An installation under `/work/R&D/` produces a broken shell example. A path containing `$&` also corrupts the
// replacement."
test('[C15] the example names the tool by one shell word, whatever characters its folder has', async () => {
  const { helpText } = await helper();
  for (const folder of ['plain-1.6.5', 'R&D', 'a$&b', 'my tools', "it's", 'a;b', '$HOME', '`x`', '(old)']) {
    const file = path.join(root, folder, 'tool.mjs'), full = file.replace(/\\/g, '/');
    // 2026-12-22 (second read of 1.6.5): a path with an apostrophe is in double quotes, which PowerShell reads too.
    const word = folder === 'plain-1.6.5' && /^[\w:/.~-]+$/.test(full) ? full : folder === "it's" ? `"${full}"` : `'${full}'`;
    assert.equal(helpText(pathToFileURL(file).href, 'x\nExample: node {script} run {script}').split('\n')[1], `Example: node ${word} run ${word}`);
  }
});

// C13: "The supplied help example fails with `unknown role 'routing-boss'`." C14: "`missed-null-check` is absent from the
// bundled cases."
test('[C13] the models.mjs example names a role the tool accepts', async () => {
  const { ROLES } = await import(pathToFileURL(path.join(scripts, 'models.mjs')).href);
  const role = (/^Example: .* role (\S+)/m.exec((await runHelp('models.mjs')).stdout) || [])[1];
  assert.ok(Object.hasOwn(ROLES, role), `role ${role} is not one of ${Object.keys(ROLES).join(', ')}`);
});

test('[C14] the reviewer-test.mjs example names a case and a job that exist', async () => {
  const { loadCase } = await import(pathToFileURL(path.join(scripts, 'reviewer-test.mjs')).href);
  const out = (await runHelp('reviewer-test.mjs')).stdout;
  const m = /^Example: .* score (\S+) \S+ --job (\S+)/m.exec(out);
  assert.ok(m, out);
  assert.doesNotThrow(() => loadCase(m[1]), `the case ${m[1]} is not bundled`);
  assert.ok(/^Jobs: (.*)\.$/m.exec(out)[1].split(', ').includes(m[2]), `job ${m[2]}`);
});

test('[1.6.5 item 12] help after a subcommand word prints the same help; the help files go to the second PC with the run tools', async () => {
  const r = await runHelp('sanad.mjs', ['start', '--help']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Usage: node sanad\.mjs start /m);
  assert.deepEqual(r.after, r.before);
  // raised-run.mjs and win-command.mjs import the helper: remote-sync.sh copies it, and is-main.mjs, with them.
  const { raisedTools } = await import(pathToFileURL(path.join(scripts, 'raised-run.mjs')).href);
  const names = raisedTools(scripts);
  assert.ok(names.includes('help.mjs') && names.includes('is-main.mjs'), names.join(', '));
  const sync = fs.readFileSync(path.join(here, '..', '..', '..', 'scripts', 'remote', 'remote-sync.sh'), 'utf8');
  const line = sync.split('\n').find((l) => /\bcopy -q .*raised-run\.mjs/.test(l)) || '';   // its copy() is scp with the address kept out of the output
  for (const n of names) assert.match(line, new RegExp(`\\b${n.replace('.', '\\.')}\\b`), `${n} is copied`);
});
