import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-12 (Codex review PR 109, F20 F23 F24 F25): the scan's write targets and the stop gate's runs meant to fail.
//  - F20: a glob a shell command writes through (`sed -i … src/*.js`) names the files it matches on disk, not nothing;
//  - F23: a stash bundle excuses only a check that ran between the stash and its pop, not one after the pop;
//  - F24: an interrupted proof proved nothing: it is a failed check until it reruns, not a run red on purpose;
//  - F25: a helper still running that edited code after the last pass keeps the stop waiting quietly.
// The real stop-gate.js in a child process; real git repositories; state in a temp folder.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const redProof = path.resolve(hooks, '..', 'skills', 'gate', 'scripts', 'red-proof.mjs').replace(/\\/g, '/');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr1-codex-scan-'))).replace(/\\/g, '/');
const repo = root + '/repo', state = root + '/state', globs = root + '/globs';
for (const d of [repo + '/src', state, globs + '/src/deep']) fs.mkdirSync(d, { recursive: true });
execFileSync('git', ['init', '-q', repo], { windowsHide: true });
execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '--allow-empty', '-m', 'x'], { windowsHide: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];
process.env.SANAD_STATE_DIR = state;   // the in-process scans below

let seq = 0;
const at = () => new Date(Date.now() - 600000 + (++seq) * 1000).toISOString();
const call = (id, name, input, cwd = repo) => ({ type: 'assistant', cwd, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const done = (id, content, isError = false, toolUseResult, cwd = repo) => ({ type: 'user', cwd, timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...(toolUseResult ? { toolUseResult } : {}) });
const edit = () => { const id = 'e' + ++seq; fs.writeFileSync(repo + '/src/App.ts', 'export const a = ' + seq + ';\n'); return [call(id, 'Edit', { file_path: repo + '/src/App.ts' }), done(id, 'File updated.')]; };
const shell = (command, output, { error = false, result } = {}) => { const id = 'b' + ++seq; return [call(id, 'Bash', { command }), done(id, output, error, result)]; };
const NPM_PASS = '# tests 4\n# pass 4\n# fail 0';

let runs = 0;
function write(entries, helperEntries) {
  const file = path.join(root, 'transcript-' + ++runs + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  if (helperEntries) {
    const folder = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
    fs.mkdirSync(folder, { recursive: true });
    for (const [id, list] of Object.entries(helperEntries)) fs.writeFileSync(path.join(folder, 'agent-' + id + '.jsonl'), list.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  }
  return file;
}
function stop(entries, last = 'Done.', helperEntries, notes = false) {
  const file = write(entries, helperEntries);
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env: notes ? { ...env, SANAD_STOP_NOTES: '1' } : env, cwd: repo, windowsHide: true, timeout: 60000,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'cs' + runs, transcript_path: file, cwd: repo, stop_hook_active: false, last_assistant_message: last }) });
  assert.equal(r.status, 0, r.stderr);
  const o = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  return { decision: o.decision || 'allow', text: o.reason || o.systemMessage || '', raw: r.stdout };
}

test('[codex 109 F20] a glob in sed -i names the files it matches on disk; a plain path keeps its old answer', () => {
  for (const n of ['a.js', 'b.js', '.hidden.js', 'c.txt']) fs.writeFileSync(globs + '/src/' + n, 'x');
  fs.writeFileSync(globs + '/src/deep/d.js', 'x');
  const opts = { cwd: globs, tool: 'Bash', home: os.homedir(), tmp: os.tmpdir() };
  const names = (cmd) => scan.shellWriteTargets(cmd, opts).map((t) => path.relative(globs, t.path).replace(/\\/g, '/')).sort();
  assert.deepEqual(names("sed -i 's/old/new/g' src/*.js"), ['src/a.js', 'src/b.js'], 'the matching files, not the hidden one or another extension');
  assert.deepEqual(names("sed -i 's/old/new/g' src/?.js src/*/*.js"), ['src/a.js', 'src/b.js', 'src/deep/d.js']);
  assert.deepEqual(names("sed -i 's/old/new/g' src/[ab].js"), ['src/a.js', 'src/b.js']);
  // Shown as the files themselves, so a refusal names a real file.
  assert.deepEqual(scan.shellWriteTargets("sed -i 's/a/b/' src/*.txt", opts).map((t) => t.shown), ['src/c.txt']);
  // Controls: a glob that matches nothing names nothing; a variable stays unresolved; a plain path is as before.
  assert.deepEqual(names("sed -i 's/a/b/' src/*.py"), []);
  // A real name with brackets that the pattern does not match is passed on as written, as Bash does.
  fs.mkdirSync(globs + '/app/[id]', { recursive: true });
  fs.writeFileSync(globs + '/app/[id]/page.tsx', 'x');
  assert.deepEqual(names("sed -i 's/a/b/' app/[id]/page.tsx"), ['app/[id]/page.tsx']);
  assert.deepEqual(names("sed -i 's/a/b/' $DIR/*.js"), []);
  assert.deepEqual(names("sed -i 's/a/b/' src/a.js"), ['src/a.js']);
  assert.deepEqual(names("sed -i 's/a/b/' src/new.js"), ['src/new.js'], 'a plain path that does not exist yet still counts');
  // The count is capped.
  const many = root + '/many';
  fs.mkdirSync(many, { recursive: true });
  for (let i = 0; i < 300; i++) fs.writeFileSync(many + '/f' + i + '.js', 'x');
  const capped = scan.shellWriteTargets("sed -i 's/a/b/' *.js", { ...opts, cwd: many });
  assert.ok(capped.length > 0 && capped.length <= 100, 'capped: ' + capped.length);
});

test('[codex 109 F23] a check after the stash pop is no part of the bundle: its failure is a failed check', () => {
  const out = 'Saved working directory and index state WIP on main\nDropped refs/stash@{0} (0123456789abcdef0123456789abcdef01234567)\nFailed! - Failed: 1, Passed: 0\ndone';
  const after = stop([...edit(), ...shell('git stash push; git stash pop; dotnet test Backend.Tests.csproj; echo done', out)]);
  assert.equal(after.decision, 'block', after.text);
  assert.match(after.text, /\(SG-FAILED\)$/);
  // Control: the same check between the stash and its pop is still red on purpose.
  const inside = stop([...edit(), ...shell('git stash push; dotnet test Backend.Tests.csproj; git stash pop', 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nTEST_EXIT=1\nDropped refs/stash@{0} (0123456789abcdef0123456789abcdef01234567)\nCLEANUP_EXIT=0')]);
  assert.doesNotMatch(inside.raw, /SG-FAILED/, inside.text);
});

test('[codex 109 F24] an interrupted proof after a pass is a failed check, not a proof red on purpose', () => {
  const proofCmd = `node "${redProof}" "--repo" "${repo}" "--old" "HEAD" "--files" "src/App.ts" "--then-green" "--" "npm" "test"`;
  const s = stop([...edit(), ...shell('npm test', NPM_PASS), ...shell(proofCmd, 'red-proof: applying the old files…', { error: true, result: { interrupted: true } })]);
  assert.equal(s.decision, 'block', s.text);
  assert.match(s.text, /\(SG-FAILED\)$/);
  // Control: a proof red on purpose (NOT PROVED, not stopped) after the same pass is still no failed check.
  const red = stop([...edit(), ...shell('npm test', NPM_PASS), ...shell(proofCmd, 'Exit code 1\nRED-PROOF: NOT PROVED ✗ — the new test passes on the old code; files restored.', { error: true })]);
  assert.doesNotMatch(red.raw, /SG-FAILED/, red.text);
});

test('[codex 109 F25] a helper launched before the pass that edits code after it, still running, keeps the stop waiting quietly', () => {
  const launch = (id, status) => { const c = 'h' + ++seq; return [call(c, 'Agent', { description: 'Worker', prompt: 'Fix it.', run_in_background: status !== 'completed' }),
    done(c, status === 'completed' ? 'Done.' : 'Async agent launched successfully.', false, { status, agentId: id })]; };
  const session = (id, status) => [...edit(), ...launch(id, status), ...shell('npm test', NPM_PASS)];
  const helperEdit = () => { const id = 'he' + ++seq; fs.writeFileSync(repo + '/src/App.ts', 'export const a = ' + seq + ';\n'); return [call(id, 'Edit', { file_path: repo + '/src/App.ts' }), done(id, 'File updated.')]; };
  const s = session('w1', 'async_launched');
  const running = stop(s, 'Waiting for the worker.', { w1: helperEdit() }, true);   // the quiet notes shown, to read which rule passed
  assert.equal(running.decision, 'allow', running.text);
  assert.doesNotMatch(running.raw, /SG-FAILED|SG-UNVERIFIED|SG-CLAIM|NOT verified/, running.text);
  assert.match(running.text, /helper for this work is still running/);
  // Control: the same edit by a helper that has finished leaves the code unverified.
  const finished = stop(session('w2', 'completed'), 'Done.', { w2: helperEdit() });
  assert.equal(finished.decision, 'block', finished.text);
  assert.match(finished.text, /\(SG-UNVERIFIED\)$/);
});

// Codex re-check of PR 109 (2026-12-12): N13, N14 (glob patterns), N19 (stash bundles).
const bashOpts = () => ({ cwd: globs, tool: 'Bash', home: os.homedir(), tmp: os.tmpdir() });
const rel = (list) => list.map((t) => path.relative(globs, t.path).replace(/\\/g, '/')).sort();

test('[recheck 109 N13] an invalid glob range names nothing itself and never throws away the other targets', () => {
  fs.mkdirSync(globs + '/hooks', { recursive: true });
  fs.writeFileSync(globs + '/hooks/welcome.js', 'x');
  for (const cmd of ["echo x > hooks/welcome.js; echo y > 'hooks/[z-a].js'", 'echo x > hooks/welcome.js; echo y > hooks/[z-a].js', "sed -i 's/a/b/' hooks/[z-a].js hooks/welcome.js"]) {
    let got;
    assert.doesNotThrow(() => { got = scan.shellWriteTargets(cmd, bashOpts()); }, cmd);
    assert.ok(rel(got).includes('hooks/welcome.js'), cmd + ' -> ' + JSON.stringify(rel(got)));
  }
  // An unquoted reversed range matches no file (as in Bash); a valid range still matches.
  assert.deepEqual(rel(scan.shellWriteTargets('echo y > hooks/[z-a].js', bashOpts())), []);
  assert.deepEqual(rel(scan.shellWriteTargets('echo y > hooks/welcom[a-z].js', bashOpts())), ['hooks/welcome.js']);
  assert.doesNotThrow(() => scan.shellWriteTargets("Set-Content -Path 'hooks/[z-a].js' x; Set-Content -Path hooks/welcome.js y", { ...bashOpts(), tool: 'PowerShell' }));
});

test('[recheck 109 N14] a quoted glob character is a literal character of the name (Bash quoting)', () => {
  fs.mkdirSync(globs + '/hooks', { recursive: true });
  fs.writeFileSync(globs + '/hooks/welcome.js', 'x');
  // Quoted (single, double, part of the word) or escaped with a backslash: the literal file, not hooks/welcome.js.
  for (const cmd of ["echo x > 'hooks/welcom[e].js'", 'echo x > "hooks/welcom[e].js"', "echo x > hooks/'welcom[e]'.js", 'echo x > hooks/welcom\\[e\\].js', "sed -i 's/a/b/' 'hooks/welcom[e].js'"]) {
    const got = scan.shellWriteTargets(cmd, bashOpts());
    assert.deepEqual(rel(got), ['hooks/welcom[e].js'], cmd);
    assert.deepEqual(got.map((t) => t.shown), ['hooks/welcom[e].js'], cmd);
  }
  assert.deepEqual(rel(scan.shellWriteTargets("echo x > 'hooks/*.js'", bashOpts())), ['hooks/*.js']);
  // A quoted folder and an unquoted star: the star still matches.
  assert.deepEqual(rel(scan.shellWriteTargets('sed -i s/a/b/ "hooks"/*.js', bashOpts())), ['hooks/welcome.js']);
  // Controls: unquoted brackets still match on disk; PowerShell's -Path reads wildcards inside quotes too.
  assert.deepEqual(rel(scan.shellWriteTargets('echo x > hooks/welcom[e].js', bashOpts())), ['hooks/welcome.js']);
  assert.deepEqual(rel(scan.shellWriteTargets("Set-Content -Path 'hooks/welcom[e].js' -Value x", { ...bashOpts(), tool: 'PowerShell' })), ['hooks/welcome.js']);
});

test('[recheck 109 N19] each stash, check and pop group is matched with its own restore', () => {
  const drop = 'Dropped refs/stash@{0} (0123456789abcdef0123456789abcdef01234567)';
  const saved = 'Saved working directory and index state WIP on main';
  const red = 'Failed! - Failed: 1, Passed: 0';
  const two = 'git stash push; dotnet test Backend.Tests.csproj; git stash pop; git stash push; dotnet test Backend.Tests.csproj; git stash pop';
  const both = stop([...edit(), ...shell(two, [saved, red, drop, saved, red, drop].join('\n'))]);
  assert.doesNotMatch(both.raw, /SG-FAILED/, both.text);
  // Controls: a second pop that did not say it restored the code, and a check after a stash with no pop, stay failed checks.
  const oneBack = stop([...edit(), ...shell(two, [saved, red, drop, saved, red].join('\n'))]);
  assert.equal(oneBack.decision, 'block', oneBack.text);
  assert.match(oneBack.text, /\(SG-FAILED\)$/);
  const open = stop([...edit(), ...shell('git stash push; dotnet test Backend.Tests.csproj; git stash pop; git stash push; dotnet test Backend.Tests.csproj', [saved, red, drop, saved, red].join('\n'))]);
  assert.equal(open.decision, 'block', open.text);
  assert.match(open.text, /\(SG-FAILED\)$/);
});
