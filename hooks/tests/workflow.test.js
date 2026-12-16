'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(__dirname, '..');
// The plugin's own scripts folder, by its absolute path: the only evidence.mjs and sanad.mjs the guards trust.
const SCRIPTS = path.resolve(root, '..', 'skills', 'gate', 'scripts').replace(/\\/g, '/');
const script = (name) => /\s/.test(SCRIPTS) ? '"' + SCRIPTS + '/' + name + '"' : SCRIPTS + '/' + name;
const repo = 'C:/repos/example';
const transcriptPath = 'C:/virtual/transcript.jsonl';
const source = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const msg = (role, content, rest = {}) => ({ type: role, message: { role, content }, ...rest });
const call = (id, name, input) => msg('assistant', [{ type: 'tool_use', id, name, input }]);
const result = (id, content = '', is_error = false, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error }], { toolUseResult });
const edit = (file = repo + '/src/App.cs') => [call('edit', 'Edit', { file_path: file }), result('edit', 'File updated.')];
const command = (id, command, content = 'Completed.', isError = false, extra) => [call(id, 'PowerShell', { command }), result(id, content, isError, extra)];
const verdict = (text) => msg('assistant', [{ type: 'text', text }]);
// A completed independent reviewer run as this host records it: an Agent launch
// whose prompt carries the reviewer marker, its async result with the agent id,
// then the task-notification attachment when the agent finishes.
let reviewerCount = 0;
const reviewerRun = (id = 'reviewer' + (++reviewerCount), status = 'completed', prompt = 'You are the independent reviewer (read-only). Review the diff.') => [
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: id + '-call', name: 'Agent', input: { description: 'Independent review', prompt } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id + '-call', content: 'Async agent launched successfully.', is_error: false }] }, toolUseResult: { isAsync: true, status: 'async_launched', agentId: id } },
  { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<status>' + status + '</status>\n<summary>Agent "Independent review" ' + status + '</summary>\n</task-notification>' } },
];
const reviewedPass = () => [...reviewerRun(), verdict('REVIEW: PASS')];
const reviewHead = 'a'.repeat(40);
// Happy paths use a source-bound evidence check; the independent review is the
// written REVIEW verdict that must follow the last edit and precede the gate.
const boundCheck = (id = 'bound') => command(id, evidenceCommand(id), 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()));
const reviewReason = r => r.output.hookSpecificOutput?.permissionDecisionReason || '';

// Execute the installed hook code with a synthetic transcript. No child process,
// repository mutation, or network operation is allowed by this harness.
function invoke(hook, entries, options = {}) {
  const transcript = entries.map(JSON.stringify).join('\n');
  const input = { cwd: repo, transcript_path: transcriptPath, hook_event_name: hook === 'stop-gate.js' ? 'Stop' : 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'git push origin feature/check' }, ...options.input };
  // The scan reads files by descriptor, in pieces (2026-11-12). Open files: the transcript and, with
  // options.subagents ({ 'agent-x.jsonl': entries }), helper transcripts in <transcript>/subagents/.
  const helperFolder = transcriptPath.replace(/\.jsonl$/, '') + '/subagents';
  const openable = new Map([[transcriptPath, Buffer.from(transcript)]]);
  for (const [name, list] of Object.entries(options.subagents || {})) openable.set(helperFolder + '/' + name, Buffer.from(list.map(JSON.stringify).join('\n') + '\n'));
  const fakeFs = {
    openSync(p) { if (!openable.has(String(p))) throw Error('Unexpected open: ' + p); return String(p); },
    fstatSync(fd) { return { size: openable.get(fd).length }; },
    readSync(fd, buf, offset, length, position) { const src = openable.get(fd); const n = Math.max(0, Math.min(length, src.length - position)); src.copy(buf, offset, position, position + n); return n; },
    closeSync() {},
    readdirSync(p) { if (String(p) === helperFolder && options.subagents) return Object.keys(options.subagents); throw Object.assign(Error('ENOENT: ' + p), { code: 'ENOENT' }); },
    readFileSync(p) { if (p === 0) return JSON.stringify(input); if (p === transcriptPath) return transcript; if (options.outputFiles && Object.hasOwn(options.outputFiles, String(p))) return options.outputFiles[p]; if (String(p).replace(/\\/g, '/') === 'C:/checks/run/metadata.json') { if (options.missingCheckRecord) throw Error('Missing check record'); return JSON.stringify(checkRecord(options.savedCheckChange)); } if (options.tsconfig && path.resolve(p) === path.resolve(options.configCwd || repo, 'tsconfig.json')) return JSON.stringify(options.tsconfig); throw Error('Unexpected read: ' + p); },
    existsSync(p) { return p === transcriptPath; },
    statSync(p) { if (options.tsconfig && path.resolve(p) === path.resolve(options.configCwd || repo, 'tsconfig.json')) return { isDirectory: () => false, isFile: () => true }; if (options.tsconfig && path.resolve(p) === path.resolve(options.configCwd || repo)) return { isDirectory: () => true, isFile: () => false }; if (p !== transcriptPath) throw Error('Unexpected stat'); return { size: Buffer.byteLength(transcript), isFile: () => true }; },
  };
  const verificationTarget = { exports: {} };
  if (fs.existsSync(path.join(root, 'lib/verification-target.cjs'))) vm.runInNewContext(source('lib/verification-target.cjs'), { require: n => n === 'fs' ? fakeFs : require(n), module: verificationTarget }, { timeout: 1000 });
  const shellCommand = { exports: {} };
  vm.runInNewContext(source('lib/shell-command.cjs'), { require: n => n === 'path' ? path : n === './verification-target.cjs' ? verificationTarget.exports : assert.fail('Unexpected shell-command require: ' + n), module: shellCommand }, { timeout: 1000 });
  // 2026-11-18: the one file rule (lib/code-paths.cjs) is shared by the scanner and the push guard; loaded with the same fake fs.
  const codePaths = { exports: {} };
  vm.runInNewContext(source('lib/code-paths.cjs'), { require: n => n === 'fs' ? fakeFs : require(n), module: codePaths }, { timeout: 1000 });
  const module = { exports: {} };
  vm.runInNewContext(source('lib/transcript-scan.js'), { require: n => n === 'fs' ? fakeFs : n === './verification-target.cjs' ? verificationTarget.exports : n === './shell-command.cjs' ? shellCommand.exports : n === './code-paths.cjs' ? codePaths.exports : n === './session-root.cjs' ? require(path.join(root, 'lib', 'session-root.cjs')) : require(n), module, Buffer, __dirname: path.join(root, 'lib') }, { timeout: 1000 });
  let stdout = '';
  const halt = Symbol('exit');
  const gitReads = [];
  try {
    vm.runInNewContext(source(hook), {
      __dirname: root, Buffer,
      require(n) {
        if (n === 'fs') return fakeFs;
        if (n === 'path') return path;
        if (n === 'os') return { homedir: () => 'C:/Users/example', tmpdir: () => 'C:/Users/example/AppData/Local/Temp' };
        if (n.endsWith('verification-target.cjs')) return verificationTarget.exports;
        if (n.endsWith('shell-command.cjs')) return shellCommand.exports;
        if (n.endsWith('transcript-scan.js')) return module.exports;
        if (n.endsWith('code-paths.cjs')) return codePaths.exports;
        if (n === 'child_process') return { execFileSync(exe, args, opts) {
          assert.equal(exe, 'git'); gitReads.push({ args, cwd: opts.cwd });
          if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return repo;
          if (args[0] === 'rev-parse' && args[1] === 'HEAD') return options.reviewHead || reviewHead;
          if (args[0] === 'ls-tree') return '100644 blob ' + '2'.repeat(40) + '\t' + args.at(-1);
          if (options.diffError && args[0] === 'diff') throw Error('Git diff failed.');
          if (args[0] === 'diff' && args.includes('--name-only')) return (options.codePaths || ((options.codeCwd ? path.resolve(opts.cwd) !== path.resolve(options.codeCwd) : options.docsOnly) ? ['README.md'] : ['src/App.cs'])).join('\0') + '\0';
          if (args[0] === 'diff' && args.includes('--binary')) return options.reviewPatch || '';
          if (options.alternateSource && args[0] === 'rev-parse' && args[2] === options.alternateSource + '^{commit}') return 'another-commit';
          if (args[0] === 'rev-parse' && args[2]?.endsWith('^{commit}')) return options.reviewHead || reviewHead;
          if (args[0] === 'rev-parse' && args[1]?.endsWith('^{tree}')) return options.changedTree ? args[1] : '1'.repeat(40);
          if (args[0] === 'diff' && args.includes('--unified=0')) return options.relationalPatch || (options.relationalDiff ? '+++ b/src/App.cs\n+        await rows.ExecuteUpdateAsync(u => u);' : '');
          if (args[0] === 'diff' && options.smallDiff) return '10\t0\tsrc/App.cs';
          if (args[0] === 'diff') return (options.codeCwd ? path.resolve(opts.cwd) !== path.resolve(options.codeCwd) : options.docsOnly) ? '10\t0\tREADME.md' : '100\t0\tsrc/App.cs';
          if (args[0] === 'status') { if (options.clean === undefined) throw Error('Unexpected git call: status'); return options.clean ? '' : ' M src/App.cs\n'; }
          if (args[0] === 'config' && args[1] === '--get') { if (args[2] === 'sanad.integration') return options.integration || ''; if (args[2] === 'sanad.lane') return options.lane || ''; }
          if (args[0] === 'merge-base') return 'synthetic-base';
          if (args[0] === 'rev-parse') return 'origin/feature/check';
          throw Error('Unexpected git call: ' + args.join(' '));
        } };
        throw Error('Unexpected require: ' + n);
      },
      process: { env: { SANAD_STOP_NOTES: '1' }, cwd: () => repo, stdout: { write: (s) => { stdout += s; } }, exit: () => { throw halt; } },
    }, { timeout: 1000 });
  } catch (e) { if (e !== halt) throw e; }
  const output = stdout ? JSON.parse(stdout) : {};
  return { decision: output.decision || output.hookSpecificOutput?.permissionDecision || 'allow', output, gitReads };
}

test('chat-only stop stays silent', () => assert.equal(invoke('stop-gate.js', []).decision, 'allow'));
test('unverified ordinary code blocks stop', () => assert.equal(invoke('stop-gate.js', edit()).decision, 'block'));
test('absolute worktree code blocks stop', () => assert.equal(invoke('stop-gate.js', edit(repo + '/.claude/worktrees/feature/src/App.cs')).decision, 'block'));
test('Windows worktree path blocks stop', () => assert.equal(invoke('stop-gate.js', edit('C:\\repos\\app\\.claude\\worktrees\\feature\\src\\App.cs')).decision, 'block'));
test('actual Claude config stays exempt', () => assert.equal(invoke('stop-gate.js', edit('C:/Users/example/.claude/hooks/example.js')).decision, 'allow'));
test('Codex config stays exempt', () => assert.equal(invoke('stop-gate.js', edit('C:/Users/example/.codex/config.toml')).decision, 'allow'));
test('completed build allows stop without claiming the full gate passed', () => {
  const r = invoke('stop-gate.js', [...edit(), ...command('build', 'dotnet build', 'Build succeeded.')]);
  assert.equal(r.decision, 'allow'); assert.doesNotMatch(r.output.systemMessage, /Gate: build\/test passed/);
});
test('later failing tests invalidate earlier passing build', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('build', 'dotnet build', 'Build succeeded.'), ...command('test', 'dotnet test', 'Test Run Failed.', true)]).decision, 'block'));
test('later passing build does not clear failing tests', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('test', 'dotnet test', 'Test Run Failed.', true), ...command('build', 'dotnet build', 'Build succeeded.')]).decision, 'block'));
test('passing retry clears the same failed test command', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('test1', 'dotnet test', 'Test Run Failed.', true), ...command('test2', 'dotnet test', 'Passed: 20')]).decision, 'allow'));
test('npm.cmd build is recognized', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('build', 'npm.cmd run build', 'Build completed.')]).decision, 'allow'));
test('quoted Windows executable is recognized', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('build', '& "C:\\Program Files\\dotnet\\dotnet.exe" build', 'Build succeeded.')]).decision, 'allow'));
test('an arbitrary script is not build or test evidence', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('script', 'node helper.js', 'ok')]).decision, 'block'));
test('starting a dev server is not verification', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('dev', 'npm run dev', 'Server ready')]).decision, 'block'));
const background = () => command('test', 'dotnet test', 'Command running in background with ID: task1', false, { backgroundTaskId: 'task1', stdout: '', stderr: '' });
// 2026-11-07: a live background check made every status reply repeat "still running"; the stop now
// waits with a note (not a pass), and the finish notice brings the gate back.
const waits = (r, what) => { assert.equal(r.decision, 'allow', what); assert.match(r.output.systemMessage, /still running in the background: `[^`]+`\. Not verified yet/, what); };
test('background launch waits, unverified', () => waits(invoke('stop-gate.js', [...edit(), ...background()])));
test('a failure wins over a running background check', () => {
  const r = invoke('stop-gate.js', [...edit(), ...command('red', 'dotnet test A.csproj', 'Failed!  - Failed: 1, Passed: 2', true), ...background()]);
  assert.equal(r.decision, 'block');
  assert.match(r.output.reason, /The failed check: `dotnet test A\.csproj`/);
});
test('completed successful background test counts', () => assert.equal(invoke('stop-gate.js', [...edit(), ...background(), call('wait', 'TaskOutput', { task_id: 'task1' }), result('wait', 'Passed: 20', false, { retrieval_status: 'success', task: { id: 'task1', status: 'completed', exitCode: 0, output: 'Passed: 20' } })]).decision, 'allow'));
test('background failure blocks despite earlier build', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('build', 'dotnet build', 'Build succeeded.'), ...background(), call('wait', 'TaskOutput', { task_id: 'task1' }), result('wait', '', false, { retrieval_status: 'success', task: { id: 'task1', status: 'failed', exitCode: 1, output: 'Tests failed.' } })]).decision, 'block'));
test('background timeout remains pending', () => waits(invoke('stop-gate.js', [...edit(), ...background(), call('wait', 'TaskOutput', { task_id: 'task1' }), result('wait', '', false, { retrieval_status: 'timeout', task: { id: 'task1', status: 'running' } })])));
test('background launched before a newer edit is stale', () => assert.equal(invoke('stop-gate.js', [...background(), ...edit(), call('wait', 'TaskOutput', { task_id: 'task1' }), result('wait', 'Passed: 20', false, { retrieval_status: 'success', task: { id: 'task1', status: 'completed', exitCode: 0 } })]).decision, 'block'));
test('structured nonzero exit code is failure', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('test', 'dotnet test', '', false, { exitCode: 1 })]).decision, 'block'));
test('an interrupted verification is not a pass', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('test', 'dotnet test', '', false, { interrupted: true })]).decision, 'block'));
test('stop only blocks once and then warns honestly', () => {
  const r = invoke('stop-gate.js', edit(), { input: { stop_hook_active: true } });
  assert.equal(r.decision, 'allow'); assert.match(r.output.systemMessage, /NOT verified/);
});
test('production push stays denied', () => assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git push origin main' } } }).decision, 'deny'));
test('unverified worktree push is denied', () => assert.equal(invoke('policy-guard.js', edit(repo + '/.claude/worktrees/feature/src/App.cs')).decision, 'deny'));
test('push with failed review or gate is denied', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), verdict('REVIEW: FAIL'), verdict('GATE: FAIL')]).decision, 'deny'));
test('push needs actual verification as well as written verdicts', () => assert.equal(invoke('policy-guard.js', [...edit(), ...reviewedPass(), verdict('GATE: PASS')]).decision, 'deny'));
test('new session with outgoing code needs fresh proof', () => assert.equal(invoke('policy-guard.js', []).decision, 'deny'));
test('successful verification and fresh review/gate allow feature push', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')]).decision, 'allow'));
test('docs-only push requires no code proof', () => assert.equal(invoke('policy-guard.js', [], { docsOnly: true }).decision, 'allow'));
test('quoted verdict examples do not satisfy the push gate', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), verdict('Example: REVIEW: PASS\nExample: GATE: PASS')]).decision, 'deny'));
test('gate written before completed tests is stale', () => assert.equal(invoke('policy-guard.js', [...edit(), ...reviewedPass(), verdict('GATE: PASS'), ...command('test', 'dotnet test')]).decision, 'deny'));
test('ordered review and gate in one message allow push', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), ...boundCheck(), ...reviewerRun(), verdict('REVIEW: PASS\nGATE: PASS')]).decision, 'allow'));
test('reverse-ordered verdicts in one message deny push', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), verdict('GATE: PASS\nREVIEW: PASS')]).decision, 'deny'));

// Redirections after the refspec are shell syntax, not a second source branch.
const proven = () => [...edit(), ...command('test', 'dotnet test'), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')];
test('stderr redirection after the refspec is not read as a push source', () => assert.equal(invoke('policy-guard.js', proven(), { input: { tool_input: { command: 'git push origin feature/check 2>&1' } } }).decision, 'allow'));
test('output redirection to a file after the refspec is not read as a push source', () => assert.equal(invoke('policy-guard.js', proven(), { input: { tool_input: { command: 'git push origin feature/check > push.log' } } }).decision, 'allow'));

// Relational code (ExecuteUpdate / raw SQL / migrations) needs a real-provider run after the last edit.
const smoke = (id = 'smoke') => command(id, "docker exec larkspur-mysql sh -c 'mysql -uroot larkspur -e \"SELECT COUNT(*) FROM Attendances WHERE SessionId = 5\"'", '8');
test('relational change without a provider run is denied', () => assert.equal(invoke('policy-guard.js', proven(), { relationalDiff: true }).decision, 'deny'));
test('relational change with a provider run after the edit allows push', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), ...smoke(), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')], { relationalDiff: true }).decision, 'allow'));
test('a failure-aware live API request counts as a provider run', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), ...command('api', 'curl --fail -s -o out.json -w "%{http_code}" http://localhost:5050/api/v1/groups/31/members', '200'), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')], { relationalDiff: true }).decision, 'allow'));
test('a provider run before the last edit does not count', () => assert.equal(invoke('policy-guard.js', [...smoke('early'), ...edit(), ...command('test', 'dotnet test'), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')], { relationalDiff: true }).decision, 'deny'));
test('a provider run that errored does not count', () => assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), ...command('smoke', "docker exec larkspur-mysql sh -c 'mysql -uroot -e \"SELECT 1\"'", 'ERROR 1045', true), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')], { relationalDiff: true }).decision, 'deny'));
test('non-relational code needs no provider run', () => assert.equal(invoke('policy-guard.js', proven(), { relationalDiff: false }).decision, 'allow'));
test('a connectivity probe is not provider proof of the changed feature', () => {
  for (const cmd of ["docker exec larkspur-mysql sh -c 'mysql -uroot larkspur -e \"SELECT 1\"'", 'mysql -uroot -h 127.0.0.1 -P 3307 -e "SELECT VERSION()"', "docker exec larkspur-mysql mysql -uroot -e 'SHOW TABLES; SELECT 1'", 'curl --fail http://localhost:5050/health', 'curl --fail http://localhost:5050/swagger/index.html']) {
    assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), ...command('probe', cmd, '1'), ...boundCheck(), ...reviewedPass(), verdict('GATE: PASS')], { relationalDiff: true }).decision, 'deny', cmd);
  }
});

// Git operations that replace working-tree content invalidate earlier evidence.
test('git merge, reset, stash pop and branch switches count as code changes', () => {
  const built = [...edit(), ...command('build', 'dotnet build', 'Build succeeded.')];
  for (const cmd of ['git merge --no-edit origin/staging', 'git pull', 'git reset --hard HEAD~1', 'git stash pop', 'git stash', 'git switch feature/other', 'git checkout feature/other', 'git -C C:/repos/example cherry-pick abc123', 'git rebase origin/staging']) {
    assert.equal(invoke('stop-gate.js', [...built, ...command('git', cmd)]).decision, 'block', cmd);
  }
  for (const cmd of ['git merge-base origin/staging HEAD', 'git status --short', 'git stash list', 'git log --oneline -3', 'git fetch origin', 'git diff --stat']) {
    assert.equal(invoke('stop-gate.js', [...built, ...command('git', cmd)]).decision, 'allow', cmd);
  }
  const r = invoke('policy-guard.js', [...checkedCode(), ...reviewedPass(), verdict('GATE: PASS'), ...command('merge', 'git merge --no-edit origin/staging', 'Merge made.')]);
  assert.equal(r.decision, 'deny', 'evidence and verdicts from before a merge are stale');
  const s = invoke('stop-gate.js', [...built, ...command('merge', 'git merge --no-edit origin/staging', 'Merge made.')]);
  assert.match(s.output.reason, /git merge\/reset\/switch\/stash/);
});

// The independent Claude reviewer's verdict is the written REVIEW line: it must follow the last edit and precede the gate.
const checkedCode = () => [...edit(), ...command('test', 'dotnet test'), ...boundCheck()];

test('same-tree memo: a git-only change that leaves HEAD identical to the verified tree needs no rerun', () => {
  const switched = [...checkedCode(), ...command('switch', 'git switch main', 'Switched to branch main')];
  const allowed = invoke('stop-gate.js', switched, { clean: true });
  assert.equal(allowed.decision, 'allow');
  assert.match(allowed.output.systemMessage, /identical to one a passing evidence check verified/);
  assert.equal(invoke('stop-gate.js', switched, { clean: false }).decision, 'block', 'a dirty worktree is not the verified tree');
  assert.equal(invoke('stop-gate.js', switched, { clean: true, changedTree: true }).decision, 'block', 'a different HEAD tree needs its own check');
  assert.equal(invoke('stop-gate.js', switched).decision, 'block', 'no git status answer: no memo');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('test', 'dotnet test'), ...command('switch', 'git switch main', 'ok')], { clean: true }).decision, 'block', 'a bare test run carries no tree: no memo');
  assert.equal(invoke('stop-gate.js', [...checkedCode(), ...edit(), ...command('switch', 'git switch main', 'ok')], { clean: true }).decision, 'block', 'a real edit after the check still needs verification');
  const published = [...checkedCode(), ...reviewedPass(), verdict('GATE: PASS'), ...command('switch', 'git switch main', 'ok')];
  assert.equal(invoke('policy-guard.js', published, { clean: true }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', published, { clean: false }).decision, 'deny');
  assert.equal(invoke('policy-guard.js', published, { clean: true, changedTree: true }).decision, 'deny');
});
// 2026-11-05: three shapes that held the stop with no real reason.
const bash = (id, cmd, content = 'Completed.', isError = false, extra) => [call(id, 'Bash', { command: cmd }), result(id, content, isError, extra)];
// 2026-11-06: a background launch whose result named its task only in its text was never matched to
// its finish and held every stop as "still running" for hours; the blocking check was also unnamed.
test('a background launch named only in its text is settled by its finish notice', () => {
  const launch = command('bgt', 'dotnet test Big.sln', 'Command running in background with ID: bgt9', false, {});
  const failed = invoke('stop-gate.js', [...edit(), ...launch, notification('bgt9', 'failed', 1)], { outputFiles: { 'C:/tasks/bgt9.output': 'Failed!  - Failed: 1, Passed: 9' } });
  assert.equal(failed.decision, 'block');
  assert.doesNotMatch(failed.output.reason, /still running/, 'its finish was matched');
  assert.match(failed.output.reason, /The failed check: `dotnet test Big\.sln`/);
});
// 2026-11-06: waiting for a helper right after a branch switch blocked every stop.
test('a helper launched after the last change lets the stop wait; its finish brings the gate back', () => {
  const helper = [call('h1', 'Agent', { description: 'Test designer', prompt: 'Seat: Test designer.' }), result('h1', 'Async agent launched successfully. agentId: aHelper1 (internal ID)')];
  const done = { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>aHelper1</task-id>\n<status>completed</status>\n<summary>Agent "Test designer" finished</summary>\n</task-notification>' } };
  const waiting = invoke('stop-gate.js', [...edit(), ...helper]);
  assert.equal(waiting.decision, 'allow');
  assert.match(waiting.output.systemMessage, /helper for this work is still running/);
  assert.equal(invoke('stop-gate.js', [...edit(), ...helper, done]).decision, 'block', 'once it reports, the check is owed again');
  assert.equal(invoke('stop-gate.js', [...helper, ...edit()]).decision, 'allow', 'a helper launched just before the change (a Test designer) still counts');
  const passed = command('pass', 'dotnet test', 'Passed!  - Failed: 0, Passed: 3');
  assert.equal(invoke('stop-gate.js', [...helper, ...passed, ...edit()]).decision, 'block', 'a helper older than a later passing check belongs to older work');
  const sync = [call('h2', 'Agent', { prompt: 'x' }), result('h2', 'Report text', false, { status: 'completed', agentId: 'aSync' })];
  assert.equal(invoke('stop-gate.js', [...edit(), ...sync]).decision, 'block', 'a helper that already answered is not running');
});
test('a launch never matched to its finish does not hold the stop as still running', () => {
  const orphan = command('bgx', 'dotnet test', 'Command running in background.', false, {}); // no task id anywhere
  const r = invoke('stop-gate.js', [...edit(), ...orphan]);
  assert.equal(r.decision, 'block', 'still no passing run after the edit');
  assert.doesNotMatch(r.output.reason, /still running/);
  assert.match(invoke('stop-gate.js', [...edit(), ...background()]).output.systemMessage, /still running in the background: `dotnet test`/, 'a known running one is named');
});
test('the stop names the failed check and hands a clear-line that retires it', () => {
  const red = command('suite', 'dotnet test Big.sln', 'Failed!  - Failed: 1, Passed: 9', true);
  const blocked = invoke('stop-gate.js', [...edit(), ...red]);
  assert.match(blocked.output.reason, /The failed check: `dotnet test Big\.sln`/);
  const line = /CHECK RETIRED: (\{.*\})$/m.exec(blocked.output.reason)[1];
  const filled = line.replace('<the rerun command>', 'dotnet test Big.sln --filter Slow').replace('<why>', 'a load timeout');
  const rerun = command('rerun', 'dotnet test Big.sln --filter Slow', 'Passed!  - Failed: 0, Passed: 1');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, verdict('CHECK RETIRED: ' + filled), ...rerun]).decision, 'allow');
});
test('a foreground verify whose result was lost does not hold the stop as still running', () => {
  const lost = call('lost', 'PowerShell', { command: 'dotnet test' }); // the host never wrote its result
  const blocked = invoke('stop-gate.js', [...edit(), lost]);
  assert.equal(blocked.decision, 'block', 'still no passing run after the edit');
  assert.doesNotMatch(blocked.output.reason, /still running/);
  assert.equal(invoke('stop-gate.js', [...edit(), lost, ...command('test', 'dotnet test', 'Passed: 20')]).decision, 'allow', 'a later passing run is enough');
  waits(invoke('stop-gate.js', [...edit(), ...background()]), 'a real background run makes the stop wait');
  const lostLaunch = invoke('stop-gate.js', [...edit(), call('bg-lost', 'PowerShell', { command: 'dotnet test', run_in_background: true })]);
  assert.equal(lostLaunch.decision, 'block', 'a background launch with no result and no task id can never report back');
  assert.match(lostLaunch.output.reason, /result was never collected.*: `dotnet test`/);
  assert.equal(invoke('policy-guard.js', [...checkedCode(), lost, ...reviewedPass(), verdict('GATE: PASS')]).decision, 'deny', 'the push guard keeps the strict count');
});
test('same-tree memo follows the folder the git change landed in, against any passing tree', () => {
  for (const cmd of ['git -C C:/repos/main checkout --detach abc1234', 'cd C:/repos/main && git checkout --detach abc1234']) {
    const r = invoke('stop-gate.js', [...checkedCode(), ...bash('switch', cmd, 'HEAD is now at abc1234')], { clean: true });
    assert.equal(r.decision, 'allow', cmd);
    assert.ok(r.gitReads.some((g) => g.args[0] === 'status' && String(g.cwd).replace(/\\/g, '/') === 'C:/repos/main'), 'status is read in the changed folder: ' + cmd);
    assert.equal(invoke('stop-gate.js', [...checkedCode(), ...bash('switch', cmd, 'ok')], { clean: true, changedTree: true }).decision, 'block', 'another tree needs its own check');
    assert.equal(invoke('stop-gate.js', [...checkedCode(), ...bash('switch', cmd, 'ok')], { clean: false }).decision, 'block', 'a dirty folder is not the verified tree');
  }
});
test('a build or test run over ssh on another machine is verification, judged by its output', () => {
  const remote = 'timeout 590 ssh pc2 "cd /d C:/repos/app && dotnet test"';
  assert.equal(invoke('stop-gate.js', [...edit(), ...bash('remote', remote, 'Passed!  - Failed:     0, Passed:   284, Skipped:     1')]).decision, 'allow');
  assert.equal(invoke('stop-gate.js', [...edit(), ...bash('remote', remote, 'Failed!  - Failed:     1, Passed:   283')]).decision, 'block', 'a failing remote run is still a failure');
  assert.equal(invoke('stop-gate.js', [...edit(), ...bash('remote', 'ssh -o ConnectTimeout=10 pc2 "dotnet build"', 'Build succeeded.')]).decision, 'allow', 'options before the host are skipped');
  assert.equal(invoke('stop-gate.js', [...edit(), ...bash('tunnel', 'ssh -N -L 3000:localhost:3000 pc2', '')]).decision, 'block', 'a tunnel runs nothing');
  assert.equal(invoke('stop-gate.js', [...edit(), ...bash('listing', 'ssh pc2 "dir C:/repos"', 'ok')]).decision, 'block', 'a remote listing is not a test');
});
test('a prose-only push needs no code proof even after session edits', () => {
  assert.equal(invoke('policy-guard.js', edit(), { docsOnly: true }).decision, 'allow');
});
test('a clone may name its integration branch; Claude may not set it', () => {
  const push = (opts) => invoke('policy-guard.js', [], { docsOnly: true, input: { tool_input: { command: 'git push origin main' } }, ...opts });
  assert.equal(push({}).decision, 'deny');
  assert.equal(push({ integration: 'main' }).decision, 'ask', 'a named integration branch: a direct push asks, like staging');
  const pr = (opts) => invoke('policy-guard.js', [], { docsOnly: true, input: { tool_input: { command: 'gh pr create --base main --draft --title "docs"' } }, ...opts });
  assert.equal(pr({}).decision, 'deny');
  assert.equal(pr({ integration: 'main' }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git config sanad.integration main' } } }).decision, 'ask');
  assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git config --local sanad.lane workflow' } } }).decision, 'ask');
  assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git config --get sanad.integration' } } }).decision, 'allow');
});
test('the workflow lane skips the reviewer but not the evidence receipt or the gate', () => {
  const unreviewed = [...checkedCode(), verdict('GATE: PASS')];
  assert.equal(invoke('policy-guard.js', unreviewed).decision, 'deny');
  assert.equal(invoke('policy-guard.js', unreviewed, { lane: 'workflow' }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', checkedCode(), { lane: 'workflow' }).decision, 'deny', 'GATE: PASS is still required');
  assert.equal(invoke('policy-guard.js', [...edit(), ...command('test', 'dotnet test'), verdict('GATE: PASS')], { lane: 'workflow' }).decision, 'deny', 'the evidence receipt is still required');
});
test('a REVIEW: PASS after the last edit and before the gate allows push', () => assert.equal(invoke('policy-guard.js', [...checkedCode(), ...reviewedPass(), verdict('GATE: PASS')]).decision, 'allow'));
test('verified code with a gate but no review verdict is denied for the review', () => {
  const r = invoke('policy-guard.js', [...checkedCode(), verdict('GATE: PASS')], { smallDiff: true });
  assert.equal(r.decision, 'deny'); assert.match(reviewReason(r), /REVIEW: PASS/);
});
test('a REVIEW: PASS written before the last edit is stale', () => {
  const r = invoke('policy-guard.js', [...reviewedPass(), ...checkedCode(), verdict('GATE: PASS')]);
  assert.equal(r.decision, 'deny'); assert.match(reviewReason(r), /REVIEW: PASS/);
});
test('a REVIEW: FAIL verdict is denied even with a passing gate', () => {
  const r = invoke('policy-guard.js', [...checkedCode(), verdict('REVIEW: FAIL'), verdict('GATE: PASS')]);
  assert.equal(r.decision, 'deny'); assert.match(reviewReason(r), /REVIEW: PASS/);
});
test('a review verdict after the gate is denied', () => {
  const r = invoke('policy-guard.js', [...checkedCode(), verdict('GATE: PASS'), ...reviewedPass()]);
  assert.equal(r.decision, 'deny'); assert.match(reviewReason(r), /REVIEW: PASS/);
});
test('a Codex helper command is no longer review evidence', () => {
  const codex = command('codex', 'node C:/Users/example/.claude/skills/codex-review/scripts/run-review.mjs --repo "' + repo + '" --request "C:/request.md" --risk deep', 'CODEX_COMPLETED {}');
  const r = invoke('policy-guard.js', [...checkedCode(), ...codex, verdict('GATE: PASS')]);
  assert.equal(r.decision, 'deny'); assert.match(reviewReason(r), /REVIEW: PASS/);
});
test('worktree locale JSON requires verification', () => assert.equal(invoke('stop-gate.js', edit(repo + '/.claude/worktrees/feature/src/i18n/ar.json')).decision, 'block'));
test('test in another directory cannot clear a failure', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('backend', 'cd backend; npm test', '1 failed', true), ...command('frontend', 'cd frontend; npm test', 'Tests passed.')]).decision, 'block'));
test('retrying only the last test in a bundle cannot clear its failure', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('both', 'dotnet test Backend.Tests.csproj; dotnet test Frontend.Tests.csproj', '1 failed'), ...command('front', 'dotnet test Frontend.Tests.csproj', 'Tests passed.')]).decision, 'block'));
test('one completed background test cannot hide another pending task', () => waits(invoke('stop-gate.js', [...edit(), ...background(), ...command('test2', 'dotnet test', 'Command running in background with ID: task2', false, { backgroundTaskId: 'task2' }), call('wait', 'TaskOutput', { task_id: 'task2' }), result('wait', 'Passed: 20', false, { task: { id: 'task2', status: 'completed', exitCode: 0 } })])));
test('git -C checks outgoing code in its target worktree', () => {
  // A drive path names nothing on Linux and macOS: there the target is spelled the way that machine spells it.
  const codeCwd = (process.platform === 'win32' ? repo : '/repos/example') + '/.claude/worktrees/code';
  const r = invoke('policy-guard.js', [], { codeCwd, input: { tool_input: { command: 'git -C "' + codeCwd + '" push origin feature/check' } } });
  assert.equal(r.decision, 'deny');
  assert.equal(path.resolve(r.gitReads.find(r => r.args[0] === 'diff').cwd), path.resolve(codeCwd));
});
test('push of another source branch cannot use current docs-only proof', () => assert.equal(invoke('policy-guard.js', [], { docsOnly: true, alternateSource: 'feature/code', input: { tool_input: { command: 'git push origin feature/code:feature/code' } } }).decision, 'deny'));
test('remote deletion retains its explicit approval without requiring code proof', () => assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git push origin --delete feature/obsolete' } } }).decision, 'ask'));
test('mixed deletion and publication still require code proof', () => assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git push origin :feature/obsolete HEAD:feature/new' } } }).decision, 'deny'));
test('colon deletion alone retains explicit approval', () => assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git push origin :feature/obsolete' } } }).decision, 'ask'));
test('matching-branch colon refspec is not treated as a deletion', () => assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git push origin :' } } }).decision, 'deny'));
test('forced matching-branch refspec is not treated as a deletion', () => assert.equal(invoke('policy-guard.js', [], { input: { tool_input: { command: 'git push origin +:' } } }).decision, 'deny'));

const preflight = (command, options = {}) => invoke('policy-guard.js', [], { ...options, input: { tool_input: { command } } });
test('unrelated node commands keep their existing behavior', () => assert.equal(preflight('node scripts/read-report.mjs').decision, 'allow'));
test('empty reference-root typecheck is rejected before wasting a run', () => assert.equal(preflight('npx tsc --noEmit', { tsconfig: { files: [], references: [{ path: './tsconfig.app.json' }] } }).decision, 'deny'));
test('typecheck preflight follows a preceding directory change', () => assert.equal(preflight('cd frontend && npx tsc --noEmit', { configCwd: path.resolve(repo, 'frontend'), tsconfig: { files: [], references: [{ path: './tsconfig.app.json' }] } }).decision, 'deny'));
test('explicit app and build-mode typechecks remain allowed', () => {
  for (const cmd of ['npx tsc --noEmit -p tsconfig.app.json', 'npx tsc -b']) assert.equal(preflight(cmd, { tsconfig: { files: [], references: [{ path: './tsconfig.app.json' }] } }).decision, 'allow');
});
test('ordinary projects can still use bare tsc', () => assert.equal(preflight('npx tsc --noEmit', { tsconfig: { include: ['src'] } }).decision, 'allow'));
test('listing compiler inputs is not a passing typecheck', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('files', 'npx tsc --listFilesOnly', 'src/App.ts')]).decision, 'block'));
test('printing compiler config is not a passing typecheck', () => assert.equal(invoke('stop-gate.js', [...edit(), ...command('config', 'npx tsc --showConfig', '{}')]).decision, 'block'));
const fullProof = () => [...checkedCode(), ...reviewedPass(), verdict('GATE: PASS')];
test('recorded compiler or linter exit failures cannot be masked by the display command', () => {
  for (const marker of ['TSC_EXIT=2', 'ESLINT_EXIT=1']) assert.equal(invoke('stop-gate.js', [...edit(), ...command('check', 'npx tsc --noEmit -p tsconfig.app.json', marker)]).decision, 'block');
});
test('compiler input inspection remains available on an empty root', () => assert.equal(preflight('npx tsc --listFilesOnly', { tsconfig: { files: [], references: [{ path: './tsconfig.app.json' }] } }).decision, 'allow'));

const rangeDiff = () => command('range-diff', 'git range-diff ' + 'b'.repeat(40) + '..' + 'c'.repeat(40) + ' ' + 'd'.repeat(40) + '..HEAD', '1:  1111111 = 1:  2222222 feat: example');
test('a reused review never waives current verification or production protection', () => {
  const reused = [...checkedCode(), ...rangeDiff(), verdict('REVIEW: PASS — original review reused; target context checked'), verdict('GATE: PASS')];
  // 2026-11-17 (audit F1): this fixture folder is no git repository, so the new side of the range-diff cannot be matched to the pushed commits: fail closed.
  // The allowed path, with real commits, is proven in review-reuse-equivalence.test.mjs.
  const failClosed = invoke('policy-guard.js', reused);
  assert.equal(failClosed.decision, 'deny');
  assert.match(reviewReason(failClosed), /commits being pushed/);
  assert.equal(invoke('policy-guard.js', [...reused, ...command('bad', 'dotnet test', '1 failed')]).decision, 'deny');
  assert.equal(invoke('policy-guard.js', reused, { input: { tool_input: { command: 'git push origin HEAD:main' } } }).decision, 'deny');
  assert.equal(invoke('policy-guard.js', [...checkedCode(), verdict('REVIEW: PASS — original review reused'), verdict('GATE: PASS')]).decision, 'deny', 'reuse needs a range-diff after the last change');
  assert.equal(invoke('policy-guard.js', [...rangeDiff(), ...checkedCode(), verdict('REVIEW: PASS — original review reused'), verdict('GATE: PASS')]).decision, 'deny', 'a range-diff before the last change is stale');
});

// The verdict must rest on a completed reviewer run after the last change.
test('REVIEW: PASS requires a completed reviewer run launched after the last change', () => {
  const needsReviewer = (entries) => {
    const r = invoke('policy-guard.js', entries);
    assert.equal(r.decision, 'deny');
    assert.match(reviewReason(r), /REVIEW: PASS/);
  };
  needsReviewer([...checkedCode(), verdict('REVIEW: PASS'), verdict('GATE: PASS')]);
  needsReviewer([...reviewerRun(), ...checkedCode(), verdict('REVIEW: PASS'), verdict('GATE: PASS')]);
  needsReviewer([...checkedCode(), ...reviewerRun().slice(0, 2), verdict('REVIEW: PASS'), verdict('GATE: PASS')]);
  needsReviewer([...checkedCode(), ...reviewerRun('rk', 'killed'), verdict('REVIEW: PASS'), verdict('GATE: PASS')]);
  needsReviewer([...checkedCode(), ...reviewerRun('rx', 'completed', 'Summarize this file for me.'), verdict('REVIEW: PASS'), verdict('GATE: PASS')]);
  needsReviewer([...checkedCode(), verdict('REVIEW: PASS'), ...reviewerRun(), verdict('GATE: PASS')]);
  assert.equal(invoke('policy-guard.js', [...checkedCode(), ...reviewerRun(), verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'allow');
});
test('a follow-up message to the same reviewer after a fix counts as a new run', () => {
  const first = reviewerRun('rv-follow');
  const followUp = [call('follow', 'SendMessage', { to: 'rv-follow', message: 'Re-check the fix diff.' }), result('follow', 'Message queued.'),
    { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>rv-follow</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>' } }];
  assert.equal(invoke('policy-guard.js', [...first, ...checkedCode(), ...followUp, verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...first, ...checkedCode(), ...followUp.slice(0, 2), verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'deny', 'the follow-up must finish');
});

// When the agent finishes while the user is typing, the host puts the same
// notice at the start of the user's next message instead of a separate entry.
test('a reviewer completion delivered inside the next user message counts', () => {
  const bundled = (id, status = 'completed', words = 'push it') => msg('user', '<task-notification>\n<task-id>' + id + '</task-id>\n<status>' + status + '</status>\n<summary>Agent "Independent review" finished</summary>\n</task-notification>\n' + words);
  const launch = reviewerRun('rv-bundle').slice(0, 2);
  assert.equal(invoke('policy-guard.js', [...checkedCode(), ...launch, bundled('rv-bundle'), verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...checkedCode(), ...launch, bundled('rv-bundle', 'running'), verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'deny', 'a running notice is not a completion');
  assert.equal(invoke('policy-guard.js', [...checkedCode(), ...launch, bundled('rv-other'), verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'deny', 'another task is not this reviewer');
  // A follow-up message to the same reviewer, answered by a bundled notice, is a new run after the fix.
  const first = reviewerRun('rv-again');
  const followUp = [call('again', 'SendMessage', { to: 'rv-again', message: 'Re-check the fix diff.' }), result('again', 'Message queued.')];
  assert.equal(invoke('policy-guard.js', [...first, ...checkedCode(), ...followUp, bundled('rv-again'), verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'allow');
  // Two notices in one message are both read.
  const two = msg('user', '<task-notification>\n<task-id>other-task</task-id>\n<status>completed</status>\n<summary>Background command finished (exit code 0)</summary>\n</task-notification>\n<task-notification>\n<task-id>rv-again</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>\ngo');
  assert.equal(invoke('policy-guard.js', [...first, ...checkedCode(), ...followUp, two, verdict('REVIEW: PASS'), verdict('GATE: PASS')]).decision, 'allow');
});

test('warnings-only ESLint exit zero is not a command failure', () => {
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('lint', 'npx eslint src', '✖ 2 problems (0 errors, 2 warnings)\nESLINT_EXIT=0')]).decision, 'allow');
});
test('ESLint errors and a warning-limit nonzero exit still block', () => {
  for (const output of ['✖ 2 problems (1 error, 1 warning)\nESLINT_EXIT=1', '✖ 2 problems (0 errors, 2 warnings)\nESLINT_EXIT=1']) {
    assert.equal(invoke('stop-gate.js', [...edit(), ...command('lint', 'npx eslint src', output)]).decision, 'block');
  }
});
// 2026-12-11 (owner, PR 1 item 5): changed on purpose. A stash bundle that ran the test on the code set aside, and surely
// put the code back, was red on purpose: the stop gate no longer counts it as a failed check, so the green run after the
// edit stands. The push guard still counts the bundle's failure (whole-command identity).
test('legacy compound failures stay unresolved for the push guard; a restored red bundle is no failed check at the stop', () => {
  const red = command('red', 'git stash push; dotnet test Backend.Tests.csproj; git stash pop', 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nTEST_EXIT=1\nCLEANUP_EXIT=0');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, ...command('green', 'dotnet test Backend.Tests.csproj', 'Passed: 1\nTEST_EXIT=0')]).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...red, ...fullProof()]).decision, 'deny', 'the push guard still counts the red bundle');
});
test('a red test never excuses failed or unproven restoration', () => {
  for (const [text, isError, extra] of [
    ['Failed! - Failed: 1, Passed: 0\nCONFLICT (content): Merge conflict', true],
    ['SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=1', false],
    ['SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=0', false, { interrupted: true }],
    ['Failed! - Failed: 1, Passed: 0', false],
  ]) assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'git stash push; dotnet test Backend.Tests.csproj; git stash pop', text, isError, extra),
    ...command('green', 'dotnet test Backend.Tests.csproj', 'Passed: 1')]).decision, 'block');
});
test('an identical complete retry clears an attributed compound failure', () => {
  const cmd = 'git stash push; dotnet test Backend.Tests.csproj; git stash pop';
  // The pop's exit code hides the test's (2026-11-12, audit H4): the green run proves itself by the runner's summary.
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('red', cmd, 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=0'), ...command('green', cmd, 'Passed!  - Failed:     0, Passed:     1')]).decision, 'allow');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('red', cmd, 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=0'), ...command('green', cmd, 'Passed: 1')]).decision, 'block', 'no summary: the hidden run proves nothing');
});
// 2026-12-11 (owner, PR 1 item 5): changed on purpose. The red run was a restored stash bundle, which the stop gate no
// longer counts (red on purpose); the identity rule is now shown with a plain red run. The push guard keeps the bundle.
test('environment overrides are part of the verification identity', () => {
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'ASPNETCORE_ENVIRONMENT=Integration dotnet test Backend.Tests.csproj', 'Failed! - Failed: 1, Passed: 0', true),
    ...command('green', 'dotnet test Backend.Tests.csproj', 'Passed: 1')]).decision, 'block');
  assert.equal(invoke('policy-guard.js', [
    ...command('red', 'git stash push; ASPNETCORE_ENVIRONMENT=Integration dotnet test Backend.Tests.csproj; git stash pop', 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=0'),
    ...command('green', 'dotnet test Backend.Tests.csproj', 'Passed: 1'), ...fullProof()]).decision, 'deny');
});
test('native setup and cleanup failures cannot be hidden by the final display', () => {
  for (const marker of ['SETUP_EXIT=1', 'CLEANUP_EXIT=1']) assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'dotnet test Backend.Tests.csproj', 'Failed! - Failed: 1, Passed: 0'),
    ...command('green', 'git stash push; dotnet test Backend.Tests.csproj; git stash pop', 'Passed: 1\nTEST_EXIT=0\n' + marker, false, { exitCode: 0 })]).decision, 'block');
});
const evidenceCommand = spec => 'node ' + script('evidence.mjs') + ' --spec "C:/checks/' + spec + '.json"';
const checkRecord = (overrides = {}) => ({ runId: '12345678-1234-1234-1234-123456789abc', cwd: repo, executable: 'dotnet', args: ['test', 'Backend.Tests.csproj'], status: 'passed', nativeExitCode: 0, signal: null, reason: null, runDir: 'C:/checks/run', source: { toplevel: repo, treeBefore: '1'.repeat(40), treeAfter: '1'.repeat(40) }, ...overrides });
test('saved native red and matching green use check identity across evidence files', () => {
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', evidenceCommand('red'), 'CHECK_COMPLETED ' + JSON.stringify(checkRecord({ status: 'failed', nativeExitCode: 1 })), true),
    ...command('green', evidenceCommand('green'), 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()))]).decision, 'allow');
});
// 2026-12-10 (plugin PR): the helper counts only as this plugin's own copy, by its absolute path; an old copy under a
// user's .claude folder is a stray script now.
test('the evidence helper counts only as this plugin\'s own copy, and a copy under a user\'s .claude folder does not', () => {
  // Windows accepts the path with backslashes; on Linux and macOS a backslash is part of a file name, so it is spelled with /.
  const ownScript = process.platform === 'win32' ? SCRIPTS.replace(/\//g, '\\') + '\\evidence.mjs' : SCRIPTS + '/evidence.mjs';
  const own = 'node "' + ownScript + '" --spec "C:/checks/green.json"';
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('green', own, 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()))]).decision, 'allow');
  for (const stray of ['node /home/dev/.claude/skills/gate/scripts/evidence.mjs --spec "/tmp/checks/green.json"',
    'node "C:\\Users\\Other User\\.claude\\skills\\gate\\scripts\\evidence.mjs" --spec "C:/checks/green.json"',
    'node ~/.claude/skills/gate/scripts/evidence.mjs --spec "C:/checks/green.json"',
    'node $env:CLAUDE_PLUGIN_ROOT/skills/gate/scripts/evidence.mjs --spec "C:/checks/green.json"',
    'node C:/tools/evidence.mjs --spec "C:/checks/green.json"']) {
    assert.equal(invoke('stop-gate.js', [...edit(), ...command('green', stray, 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()))]).decision, 'block', stray);
  }
});
test('saved native failures cannot be cleared by another check or directory', () => {
  for (const change of [{ cwd: 'C:/elsewhere' }, { args: ['build'] }, { args: ['test', 'Other.Tests.csproj'] }, { status: 'failed', nativeExitCode: 4 }]) {
    assert.equal(invoke('stop-gate.js', [...edit(),
      ...command('red', evidenceCommand('red'), 'CHECK_COMPLETED ' + JSON.stringify(checkRecord({ status: 'failed', nativeExitCode: 1 })), true),
      ...command('green', evidenceCommand('green'), 'CHECK_COMPLETED ' + JSON.stringify(checkRecord(change)))]).decision, 'block');
  }
});
test('echoed or malformed native receipts are not verification', () => {
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('fake', 'echo receipt', 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()))]).decision, 'block');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('fake', evidenceCommand('bad'), 'CHECK_COMPLETED {}')]).decision, 'block');
});
test('completed background evidence clears its own launch pending state', () => {
  const launch = command('check', evidenceCommand('background'), 'running in background', false, { backgroundTaskId: 'saved-check' });
  const collect = [call('collect', 'TaskOutput', { task_id: 'saved-check' }), result('collect', 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()), false, { task: { status: 'completed', exitCode: 0 } })];
  assert.equal(invoke('stop-gate.js', [...edit(), ...launch, ...collect]).decision, 'allow');
  const other = command('other', evidenceCommand('other'), 'running in background', false, { backgroundTaskId: 'other-check' });
  waits(invoke('stop-gate.js', [...edit(), ...launch, ...other, ...collect]), 'the other check still runs');
});
// This host reports a finished background command as a task-notification attachment
// (no TaskOutput call); the saved output file carries the command's result.
const notification = (id, status, exitCode, file = 'C:/tasks/' + id + '.output') => ({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification',
  prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<output-file>' + file + '</output-file>\n<status>' + status + '</status>\n<summary>Background command "check" ' + status + (exitCode === undefined ? '' : ' (exit code ' + exitCode + ')') + '</summary>\n</task-notification>' } });
const bgLaunch = command('bg', evidenceCommand('bg'), 'Command running in background with ID: bg1', false, { backgroundTaskId: 'bg1' });
const bgOutput = { 'C:/tasks/bg1.output': 'CHECK_COMPLETED ' + JSON.stringify(checkRecord()) };
test('a background evidence check is collected from its task notification', () => {
  assert.equal(invoke('stop-gate.js', [...edit(), ...bgLaunch, notification('bg1', 'completed', 0)], { outputFiles: bgOutput }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...edit(), ...bgLaunch, notification('bg1', 'completed', 0), ...claimedPass()], { outputFiles: bgOutput }).decision, 'allow');
});
test('a failed, foreign or exit-less task notification does not collect the check', () => {
  for (const note of [notification('bg1', 'completed', 1), notification('bg1', 'failed', 1), notification('bg1', 'killed'), notification('bg1', 'completed')]) {
    assert.equal(invoke('stop-gate.js', [...edit(), ...bgLaunch, note], { outputFiles: bgOutput }).decision, 'block', JSON.stringify(note.attachment.prompt));
  }
  waits(invoke('stop-gate.js', [...edit(), ...bgLaunch, notification('other', 'completed', 0)], { outputFiles: bgOutput }), 'a foreign notice leaves bg1 running');
  const exitless = invoke('stop-gate.js', [...edit(), ...bgLaunch, notification('bg1', 'completed')], { outputFiles: bgOutput });
  assert.match(exitless.output.reason, /finished or was launched but its result was never collected/, 'a finished run is not waited for: no later notice will come');
  assert.equal(invoke('stop-gate.js', [...edit(), ...bgLaunch, notification('bg1', 'completed', 0, 'C:/tasks/missing.output')], { outputFiles: bgOutput }).decision, 'block', 'An unreadable output file has no receipt.');
});
test('a background check launched before the last edit stays stale after its notification', () => {
  assert.equal(invoke('policy-guard.js', [...bgLaunch, ...edit(), notification('bg1', 'completed', 0), ...claimedPass()], { outputFiles: bgOutput }).decision, 'deny');
});
// A copy writes its destination only. Installing workflow files from a scratch
// variable path must not count as an application edit (2026-09-28 push block).
test('a copy counts its destination as the edit, never its source', () => {
  const built = [...edit(), ...command('build', 'dotnet build', 'Build succeeded.')];
  for (const cmd of ['cp "$W/tests/workflow.test.js" C:/Users/example/.claude/hooks/tests/workflow.test.js', 'cp ' + repo + '/src/App.cs C:/Users/example/AppData/Local/Temp/backup.cs', 'Copy-Item -Path ' + repo + '/src/App.cs -Destination C:/Users/example/AppData/Local/Temp/App.cs']) {
    assert.equal(invoke('stop-gate.js', [...built, ...command('copy', cmd)]).decision, 'allow', cmd);
  }
  for (const cmd of ['cp C:/Users/example/AppData/Local/Temp/new.cs ' + repo + '/src/App.cs', 'cp C:/Users/example/AppData/Local/Temp/New.cs ' + repo + '/src/Services/', 'Copy-Item C:/Users/example/AppData/Local/Temp/New.cs -Destination ' + repo + '/src/', 'cp -t ' + repo + '/src C:/Users/example/AppData/Local/Temp/New.cs', 'mv ' + repo + '/src/Old.cs C:/Users/example/AppData/Local/Temp/Old.cs', 'cp "$W/New.cs"', 'sudo cp C:/Users/example/AppData/Local/Temp/new.cs ' + repo + '/src/App.cs']) {
    assert.equal(invoke('stop-gate.js', [...built, ...command('copy', cmd)]).decision, 'block', cmd);
  }
});
test('variables assigned earlier in the same command resolve to their real location', () => {
  const built = [...edit(), ...command('build', 'dotnet build', 'Build succeeded.')];
  for (const cmd of ['B=C:/Users/example/.claude/backups/b; cp -p C:/Users/example/.claude/hooks/x.js "$B/tests/"', 'export T="C:/Users/example/AppData/Local/Temp/wf" && cp ' + repo + '/src/App.cs "${T}/App.cs"']) {
    assert.equal(invoke('stop-gate.js', [...built, ...command('copy', cmd)]).decision, 'allow', cmd);
  }
  for (const cmd of ['D=' + repo + '/src; cp C:/Users/example/AppData/Local/Temp/New.cs "$D/"', '$D = "' + repo + '/src"; Copy-Item C:/Users/example/AppData/Local/Temp/New.cs -Destination "$D/App.cs"', 'cp C:/Users/example/AppData/Local/Temp/New.cs "$UNKNOWN/"', 'D=C:/Users/example/AppData/Local/Temp; D=' + repo + '/src; cp C:/Users/example/AppData/Local/Temp/New.cs "$D/"','B=C:/Users/example/.claude/b; echo "$B/x.cs" > ' + repo + '/src/App.cs']) {
    assert.equal(invoke('stop-gate.js', [...built, ...command('copy', cmd)]).decision, 'block', cmd);
  }
});
test('a setup or cleanup failure is not erased by a successful test', () => {
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('setup', 'git stash push; dotnet test Backend.Tests.csproj; git stash pop', 'stash conflict', true),
    ...command('green', 'dotnet test Backend.Tests.csproj', 'Passed: 1')]).decision, 'block');
});

const claimedPass = () => [...reviewedPass(), verdict('GATE: PASS')];
const tested = () => [...edit(), ...command('test', 'dotnet test', 'Passed: 20')];
const providerProof = entries => [...tested(), ...entries, ...boundCheck(), ...claimedPass()];
const liveCurl = 'curl --fail-with-body -s http://localhost:5050/api/example';

test('regression: a reviewer launch or failed start is not a review verdict', () => {
  for (const launched of [result('legacy', 'Skill launched (running in the background).'), result('legacy', 'Skill failed to start.', true)]) {
    const r = invoke('policy-guard.js', [...checkedCode(), call('legacy', 'Skill', { skill: 'code-review' }), launched, verdict('GATE: PASS')]);
    assert.equal(r.decision, 'deny'); assert.match(reviewReason(r), /REVIEW: PASS/);
  }
});

test('deleted C# test files stay exempt from provider proof while production deletions require it', () => {
  const entries = [...tested(), ...boundCheck(), ...claimedPass()];
  for (const [file, expected] of [['Project.Tests/UpdateTests.cs', 'allow'], ['src/UpdateService.cs', 'deny']]) {
    const relationalPatch = '--- a/' + file + '\n+++ /dev/null\n- await rows.ExecuteUpdateAsync(u => u);';
    assert.equal(invoke('policy-guard.js', entries, { codePaths: [file], relationalPatch }).decision, expected, file);
  }
});
test('regression: HTTP 500 with curl exit zero does not prove the provider', () => {
  assert.equal(invoke('policy-guard.js', providerProof(command('api', 'curl -s -w "%{http_code}" http://localhost:5050/api/example', 'Internal Server Error\n500', false, { exitCode: 0 })), { relationalDiff: true }).decision, 'deny');
});
test('regression: uncollected provider task is pending', () => {
  assert.equal(invoke('policy-guard.js', providerProof(command('api', liveCurl, 'Command running in background with ID: provider-task', false, { backgroundTaskId: 'provider-task' })), { relationalDiff: true }).decision, 'deny');
});
test('regression: structured provider failure never earns credit', () => {
  assert.equal(invoke('policy-guard.js', providerProof(command('api', liveCurl, '', false, { exitCode: 7 })), { relationalDiff: true }).decision, 'deny');
});
test('provider evidence rejects interrupted, echoed and masked commands', () => {
  for (const [cmd, output, extra] of [[liveCurl, '', { interrupted: true }], ['echo ' + liveCurl, liveCurl, {}], [liveCurl + ' | echo ok', 'ok', {}], [liveCurl + '; echo ok', 'ok', {}], ['curl -H "--fail" http://localhost:5050/api/example', '500', {}], [liveCurl + ' --no-fail', '500', {}], [liveCurl + ' --next http://localhost:5050/health', '500\n200', {}]]) {
    assert.equal(invoke('policy-guard.js', providerProof(command('api', cmd, output, false, extra)), { relationalDiff: true }).decision, 'deny');
  }
});
test('provider failure survives an unrelated success and a later source edit', () => {
  const bad = command('bad-api', liveCurl, '', false, { exitCode: 7 });
  const other = command('health', 'curl --fail http://localhost:5050/health', 'healthy');
  assert.equal(invoke('policy-guard.js', providerProof([...bad, ...other]), { relationalDiff: true }).decision, 'deny');
  assert.equal(invoke('policy-guard.js', [...bad, ...providerProof(other)], { relationalDiff: true }).decision, 'deny');
});
test('same provider retry succeeds and completed background evidence is credited at launch', () => {
  const bad = command('bad-api', liveCurl, '', false, { exitCode: 7 });
  const good = command('good-api', liveCurl, 'ok');
  assert.equal(invoke('policy-guard.js', providerProof([...bad, ...good]), { relationalDiff: true }).decision, 'allow');
  const pending = command('api', liveCurl, 'running in background', false, { backgroundTaskId: 'provider-task' });
  const collect = [call('collect-api', 'TaskOutput', { task_id: 'provider-task' }), result('collect-api', 'ok', false, { task: { status: 'completed', exitCode: 0 } })];
  assert.equal(invoke('policy-guard.js', providerProof([...pending, ...collect]), { relationalDiff: true }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...pending, ...providerProof(collect)], { relationalDiff: true }).decision, 'deny');
});
test('a gate written before provider completion is stale', () => {
  const pending = command('api', liveCurl, 'running in background', false, { backgroundTaskId: 'provider-task' });
  const collect = [call('collect-api', 'TaskOutput', { task_id: 'provider-task' }), result('collect-api', 'ok', false, { task: { status: 'completed', exitCode: 0 } })];
  assert.equal(invoke('policy-guard.js', [...providerProof(pending), ...collect], { relationalDiff: true }).decision, 'deny');
});
test('an unreturned launch cannot reuse an earlier passing check', () => {
  assert.equal(invoke('policy-guard.js', [...fullProof(), call('verify', 'PowerShell', { command: 'dotnet test' }), ...claimedPass()]).decision, 'deny');
  assert.equal(invoke('policy-guard.js', [...providerProof(command('api', liveCurl, 'ok')), call('retry', 'PowerShell', { command: liveCurl }), ...claimedPass()], { relationalDiff: true }).decision, 'deny');
});

test('unreadable outgoing diff cannot allow publication', () => assert.equal(invoke('policy-guard.js', fullProof(), { diffError: true }).decision, 'deny'));
test('checked content must match the outgoing tree', () => {
  assert.equal(invoke('policy-guard.js', fullProof(), { reviewHead: 'b'.repeat(40), changedTree: true }).decision, 'deny');
  assert.equal(invoke('policy-guard.js', fullProof(), { reviewHead: 'b'.repeat(40) }).decision, 'allow');
});
test('changed configuration still requires verification', () => {
  for (const file of ['.github/workflows/ci.yml', 'settings.toml', 'web.config']) assert.equal(invoke('stop-gate.js', edit(repo + '/' + file)).decision, 'block');
});
test('multi-transfer curl and PowerShell error-suppression forms earn no provider credit', () => {
  for (const cmd of [liveCurl + ' localhost:5050/health', 'curl --fail http://localhost:5050/{bad,health}', 'Invoke-WebRequest http://localhost:5050/api -SkipHttpErrorCheck:$true', 'Invoke-WebRequest http://localhost:5050/api -SkipHttp:$true', 'Invoke-RestMethod http://localhost:5050/api -ea SilentlyContinue', 'Invoke-RestMethod http://localhost:5050/api -ErrorAction:Ignore', 'Invoke-RestMethod http://localhost:5050/api -ErrorA:Ignore']) {
    assert.equal(invoke('policy-guard.js', providerProof(command('probe', cmd, '500', false, { exitCode: 0 })), { relationalDiff: true }).decision, 'deny', cmd);
  }
  for (const cmd of ['curl --fail -H "X-Note: --fail" --max-time 5 http://localhost:5050/api', 'Invoke-RestMethod http://localhost:5050/api -ErrorAction Stop']) {
    assert.equal(invoke('policy-guard.js', providerProof(command('probe', cmd, '200')), { relationalDiff: true }).decision, 'allow', cmd);
  }
});
test('unrepeatable failures remain blocked with an explicit recovery path', () => {
  const typo = command('typo-test', 'dotnet test Missing.Tests.csproj', '', false, { exitCode: 1 });
  const rejected = invoke('policy-guard.js', [...typo, ...fullProof()]);
  assert.equal(rejected.decision, 'deny');
  assert.match(rejected.output.hookSpecificOutput.permissionDecisionReason, /recovery procedure.*command-evidence/);
  const lost = invoke('policy-guard.js', [call('orphan', 'PowerShell', { command: 'dotnet test' }), ...fullProof()]);
  assert.equal(lost.decision, 'deny');
  assert.equal(invoke('policy-guard.js', fullProof()).decision, 'allow', 'A fresh collected verification/review campaign is usable without copying old failed evidence.');
});
const probe = (cmd, reason = 'Proves the PR under review lets a supervisor edit a class.') => verdict('PROBE EXPECTED: ' + JSON.stringify({ command: cmd, reason }));
test('a declared review probe quiets the stop hook but never the push guard', () => {
  const red = command('probe-run', 'dotnet test --filter SupervisorProbe', 'Failed!  - Failed: 3', true);
  const allowed = invoke('stop-gate.js', [...edit(), ...red, probe('dotnet test --filter SupervisorProbe')]);
  assert.equal(allowed.decision, 'allow');
  assert.match(allowed.output.systemMessage, /probe/i);
  assert.equal(invoke('stop-gate.js', [...edit(), ...red]).decision, 'block', 'undeclared red run still blocks');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, verdict('PROBE EXPECTED: {"command":"dotnet test --filter SupervisorProbe"}')]).decision, 'block', 'a probe needs a reason');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, probe('dotnet test --filter Other')]).decision, 'block', 'only the named command is covered');
  assert.equal(invoke('stop-gate.js', [...edit(), probe('dotnet test --filter SupervisorProbe'), ...red]).decision, 'block', 'the declaration must follow the red run');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, probe('dotnet test --filter SupervisorProbe'), ...command('own', 'dotnet test --filter Mine', 'Failed: 1', true)]).decision, 'block', 'an undeclared failure still blocks');
  assert.equal(invoke('stop-gate.js', [...red, probe('dotnet test --filter SupervisorProbe'), ...edit()]).decision, 'block', 'an edit after the probe needs its own verification');
  assert.equal(invoke('policy-guard.js', [...red, probe('dotnet test --filter SupervisorProbe'), ...fullProof()]).decision, 'deny', 'push stays refused while a probe fails');
});
const retire = (failed, replacement, reason = 'The test project name was mistyped.') => verdict('CHECK RETIRED: ' + JSON.stringify({ failed, replacement, reason }));
test('a retired check clears only after its named replacement passes later', () => {
  const typo = command('typo-test', 'dotnet test Missing.Tests.csproj', '', false, { exitCode: 1 });
  assert.equal(invoke('policy-guard.js', [...typo, retire('dotnet test Missing.Tests.csproj', 'dotnet test'), ...fullProof()]).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...typo, ...fullProof(), retire('dotnet test Missing.Tests.csproj', 'dotnet test')]).decision, 'deny', 'the replacement must pass after the retirement line');
  assert.equal(invoke('policy-guard.js', [retire('dotnet test Missing.Tests.csproj', 'dotnet test'), ...typo, ...fullProof()]).decision, 'deny', 'a retirement cannot precede the failure');
  assert.equal(invoke('policy-guard.js', [...typo, retire('dotnet test Missing.Tests.csproj', 'dotnet test Real.Tests.csproj'), ...fullProof()]).decision, 'deny', 'the named replacement never ran');
  assert.equal(invoke('policy-guard.js', [...typo, verdict('CHECK RETIRED: {"failed":"dotnet test Missing.Tests.csproj","replacement":"dotnet test"}'), ...fullProof()]).decision, 'deny', 'a retirement needs a reason');
  assert.equal(invoke('policy-guard.js', [...typo, retire('dotnet test Other.Tests.csproj', 'dotnet test'), ...fullProof()]).decision, 'deny', 'only the named failure is retired');
  const running = command('bg', 'dotnet test Other.Tests.csproj', 'running in background', false, { backgroundTaskId: 'bg-x' });
  assert.equal(invoke('policy-guard.js', [...running, retire('dotnet test Other.Tests.csproj', 'dotnet test'), ...fullProof()]).decision, 'deny', 'a still-running check cannot be retired');
});

test('a source-bound receipt cannot certify a different tree or repository', () => {
  for (const source of [null, { toplevel: 'C:/other', treeBefore: '1'.repeat(40), treeAfter: '1'.repeat(40) }, { toplevel: repo, treeBefore: '2'.repeat(40), treeAfter: '1'.repeat(40) }, { toplevel: repo, treeBefore: '1'.repeat(40), treeAfter: '2'.repeat(40) }]) {
    const entries = [...edit(), ...command('bound', evidenceCommand('bound'), 'CHECK_COMPLETED ' + JSON.stringify(checkRecord({ source }))), ...claimedPass()];
    assert.equal(invoke('policy-guard.js', entries).decision, 'deny', JSON.stringify(source));
  }
});

// Display tails (| grep, | head, | tee …) and stream redirections change what is
// shown, not what was verified. The identity of a check ignores them, so a rerun
// with a different tail clears the same failure; a different test never does.
test('a different display tail or redirection does not keep an old failure alive', () => {
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'dotnet test Backend.Tests.csproj | head -5', 'Failed! - Failed: 1, Passed: 0', true),
    ...command('green', 'dotnet test Backend.Tests.csproj 2>&1 | grep -E "Passed|Failed" | head -20', 'Passed!  - Failed:     0, Passed:     1')]).decision, 'allow');
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'dotnet test Backend.Tests.csproj', 'Failed! - Failed: 1, Passed: 0', true),
    ...command('green', 'dotnet test Backend.Tests.csproj 2>&1', 'Passed: 1')]).decision, 'allow');
});
test('display tails never make a different check look like the failed one', () => {
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'dotnet test Backend.Tests.csproj | head -5', 'Failed! - Failed: 1, Passed: 0', true),
    ...command('green', 'dotnet test Other.Tests.csproj | head -5', 'Passed: 1')]).decision, 'block');
  assert.equal(invoke('stop-gate.js', [...edit(),
    ...command('red', 'git stash push; dotnet test Backend.Tests.csproj | head -5; git stash pop', 'SETUP_EXIT=0\nFailed! - Failed: 1, Passed: 0\nCLEANUP_EXIT=0'),
    ...command('green', 'dotnet test Backend.Tests.csproj | head -5', 'Passed: 1')]).decision, 'block');
});

// 2026-11-08: a checkout on the remote test machine, sent over ssh, blocked two stops here.
test('git commands sent over ssh change nothing here; a local checkout or a local redirect still counts', () => {
  const passed = [...edit(), ...command('test', 'dotnet test', 'Passed!  - Failed: 0, Passed: 3')];
  const remote = bash('remote', 'ssh -o HostName=10.0.0.5 pc2 "cd /d C:\\repos\\sanad && git fetch -q origin && git checkout -q main && git pull -q"', 'ok');
  assert.equal(invoke('stop-gate.js', [...passed, ...remote]).decision, 'allow');
  assert.equal(invoke('stop-gate.js', [...passed, ...bash('local', 'git checkout -q main', 'ok')]).decision, 'block', 'a local checkout still counts');
  assert.equal(invoke('stop-gate.js', [...passed, ...bash('out', 'ssh pc2 "type x" > ' + repo + '/src/App.cs', 'ok')]).decision, 'block', 'a local redirect into a code file still counts');
});

// 2026-11-09: a background check stopped with TaskStop never sends a finish notice, so it stayed
// "pending" for good and refused `gh pr create` long after a passing evidence check of the tree.
const stoppedCheck = (id = 'bgs1', cmd = 'dotnet test Big.sln') => [
  ...command('launch-' + id, cmd, 'Command running in background with ID: ' + id, false, { backgroundTaskId: id }),
  call('stop-' + id, 'TaskStop', { task_id: id }),
  result('stop-' + id, JSON.stringify({ message: 'Successfully stopped task: ' + id + ' (' + cmd + ')', task_id: id, task_type: 'local_bash', command: cmd }), false,
    { message: 'Successfully stopped task: ' + id + ' (' + cmd + ')', task_id: id, task_type: 'local_bash', command: cmd }),
];
test('a check stopped with TaskStop is cancelled: never a pass, never pending; a same-command pass or a later bound receipt clears it', () => {
  const stop = invoke('stop-gate.js', [...edit(), ...stoppedCheck()]);
  assert.equal(stop.decision, 'block', 'a stopped check is not a pass');
  assert.doesNotMatch(JSON.stringify(stop.output), /still running|never collected/, 'a stopped check is not running and owes no TaskOutput');
  assert.equal(invoke('stop-gate.js', [...edit(), ...stoppedCheck(), ...command('rerun', 'dotnet test Big.sln', 'Passed!  - Failed: 0, Passed: 9')]).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...edit(), ...stoppedCheck(), ...command('test', 'dotnet test', 'Passed: 3'), ...boundCheck(), ...claimedPass()]).decision, 'allow', 'a later bound receipt of the outgoing tree clears it');
  const after = invoke('policy-guard.js', [...checkedCode(), ...stoppedCheck(), ...claimedPass()]);
  assert.equal(after.decision, 'deny', 'stopped after the last receipt, never rerun: still unverified');
  assert.match(reviewReason(after), /the check `dotnet test Big\.sln` — stopped before it finished/);
  assert.equal(invoke('policy-guard.js', [...checkedCode(), ...stoppedCheck(), ...command('rerun', 'dotnet test Big.sln', 'Passed: 9'), ...claimedPass()]).decision, 'allow', 'a later pass of the same command clears it');
  assert.equal(invoke('policy-guard.js', [...edit(), ...stoppedCheck(), ...command('test', 'dotnet test', 'Passed: 3'), ...boundCheck(), ...claimedPass()], { changedTree: true }).decision, 'deny', 'a receipt of another tree clears nothing');
  const refused = [...command('launch-bgs1', 'dotnet test Big.sln', 'Command running in background with ID: bgs1', false, { backgroundTaskId: 'bgs1' }), call('stop-bgs1', 'TaskStop', { task_id: 'bgs1' }), result('stop-bgs1', 'No task found with ID: bgs1', true)];
  waits(invoke('stop-gate.js', [...edit(), ...refused]), 'a TaskStop that failed leaves the check running');
  const stoppedApi = stoppedCheck('api1', liveCurl);
  assert.equal(invoke('policy-guard.js', providerProof(stoppedApi), { relationalDiff: true }).decision, 'deny', 'a stopped provider run proves nothing');
  assert.equal(invoke('policy-guard.js', providerProof([...stoppedApi, ...command('api2', liveCurl, 'ok')]), { relationalDiff: true }).decision, 'allow', 'a later provider pass clears it');
});

// 2026-11-09: the host now also writes a copy of every API request into the transcript
// ("api-request-blob"). Its tool_use copies came back as new launches with no result (phantom
// pending checks), and copies of older results and verdicts could land after a newer edit.
const requestCopy = (entry) => ({ type: 'api-request-blob', sessionId: 's1', hash: 'h' + JSON.stringify(entry).length, message: entry.message });
test('request copies in the transcript are not new tool calls, results or verdicts', () => {
  const [testCall, testResult] = command('t1', 'dotnet test', 'Passed!  - Failed: 0, Passed: 3');
  assert.equal(invoke('policy-guard.js', [...fullProof(), requestCopy(testCall)]).decision, 'allow', 'a copied launch is not a pending check');
  assert.equal(invoke('stop-gate.js', [testCall, testResult, ...edit(), requestCopy(testCall), requestCopy(testResult)]).decision, 'block', 'a copied old pass does not verify a newer edit');
  const regated = [...checkedCode(), ...reviewedPass(), verdict('GATE: PASS'), ...edit(), ...command('t2', 'dotnet test'), ...boundCheck('b2'), ...reviewedPass()];
  assert.equal(invoke('policy-guard.js', [...regated, requestCopy(verdict('GATE: PASS'))]).decision, 'deny', 'a copied old gate line is not a new gate');
  assert.equal(invoke('policy-guard.js', [...regated, verdict('GATE: PASS')]).decision, 'allow');
});

// 2026-11-09: `CHECK RETIRED:` copied from the stop message never matched. The stop message shows the
// check without its quotes, so reading it again split the quoted ssh command at its `&&` and the sed
// script at its `;`; `N="C:/…/tuw238"` was shown as `tuw238`. The replacement was written the same way.
const remoteFull = 'cd C:/repos/example && N="C:/Users/example/AppData/Local/Temp/claude/h1/s1/scratchpad/t1" && ssh pc2 "cd /d C:\\repos\\app\\web && C:\\tools\\node20\\node.exe node_modules\\vitest\\vitest.mjs run 2>&1" > "$N/full.log" 2>&1; sed \'s/\\x1b\\[[0-9;]*m//g\' "$N/full.log" | grep -aE "Test Files|Tests  | FAIL " | head -8';
const remoteRerun = 'ssh pc2 "cd /d C:\\repos\\app\\web && C:\\tools\\node20\\node.exe node_modules\\vitest\\vitest.mjs run src/a.test.ts"';
test('a retirement copied from the stop message clears the failed check; the replacement must pass after the line', () => {
  const red = bash('full', remoteFull, ' FAIL  src/a.test.ts > slow case\n Test Files  1 failed | 104 passed (105)\n      Tests  1 failed | 1709 passed (1710)');
  const blocked = invoke('stop-gate.js', [...edit(), ...red]);
  assert.equal(blocked.decision, 'block');
  assert.doesNotMatch(blocked.output.reason, / ; t1 ; /, 'an assignment is shown as written, not as its last path part');
  const handed = JSON.parse(/CHECK RETIRED: (\{.*\})$/m.exec(blocked.output.reason)[1]);
  const line = (fields) => verdict('CHECK RETIRED: ' + JSON.stringify({ ...handed, reason: 'a 5000 ms timeout under load in a file this change does not touch', ...fields }));
  const rerun = bash('rerun', remoteRerun, ' Test Files  1 passed (1)\n      Tests  12 passed (12)');
  const shownRerun = 'ssh pc2 cd /d C:\\repos\\app\\web && C:\\tools\\node20\\node.exe node_modules\\vitest\\vitest.mjs run src/a.test.ts';
  for (const replacement of [remoteRerun, shownRerun]) {
    assert.equal(invoke('stop-gate.js', [...edit(), ...red, line({ replacement }), ...rerun]).decision, 'allow', replacement);
    assert.equal(invoke('stop-gate.js', [...edit(), ...red, ...rerun, line({ replacement })]).decision, 'block', 'a pass before the line retires nothing: ' + replacement);
  }
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, line({ failed: remoteFull, replacement: remoteRerun }), ...rerun]).decision, 'allow', 'the original command text still names the failed check');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, line({ replacement: remoteRerun.replace('src/a.test.ts', 'src/b.test.ts') }), ...rerun]).decision, 'block', 'only the named replacement counts');
  assert.equal(invoke('stop-gate.js', [...edit(), ...red, line({ failed: remoteRerun, replacement: remoteRerun }), ...rerun]).decision, 'block', 'only the named failure is retired');
});
test('a bare assignment runs nothing, so it is never a verification', () => {
  for (const cmd of ['T=C:/tools/vitest', 'J="C:/tools/jest"', 'N=C:/Users/example/AppData/Local/Temp/claude/h/s/scratchpad/tsc']) {
    assert.equal(invoke('stop-gate.js', [...edit(), ...bash('assign', cmd, '')]).decision, 'block', cmd);
  }
});

// 2026-11-08: a read-only SQL file in the session scratchpad, changed with `cd <scratchpad> && sed -i … find.sql`,
// counted as a code edit: the relative name was judged without the folder it was in.
const scratch = 'C:/Users/example/AppData/Local/Temp/claude/b9e0c17b/c3f67ad9/scratchpad/grading-q';
test('files in the session scratchpad or the temp folder are never code edits, also by cd and a relative name', () => {
  const built = [...edit(), ...command('build', 'dotnet build', 'Build succeeded.')];
  for (const cmd of [
    'cd "' + scratch + '" && sed -i -e \'s/FROM Assignments a/FROM Assignment a/\' find.sql',
    'cd /c/Users/example/AppData/Local/Temp/claude/b9e0c17b/c3f67ad9/scratchpad/q && echo "SELECT 1;" > find.sql',
    'N="' + scratch + '"; cd "$N" && cp base.sql find.sql',
    'cd /tmp/q && sed -i s/a/b/ find.sql',
    'cp ' + repo + '/src/App.cs "$TEMP/App.cs"',
    'Set-Location "' + scratch + '"; Set-Content -Path query.sql -Value "SELECT 1"',
  ]) {
    assert.equal(invoke('stop-gate.js', [...built, ...bash('scratch', cmd)]).decision, 'allow', cmd);
  }
  for (const file of [scratch.replace(/\//g, '\\') + '\\find.sql', scratch + '/spec.yaml']) {
    assert.equal(invoke('stop-gate.js', [...built, call('w', 'Write', { file_path: file }), result('w', 'File created.')]).decision, 'allow', file);
  }
  for (const cmd of ['cd C:/repos/example && sed -i s/a/b/ src/App.cs', 'cd "' + scratch + '" && sed -i s/a/b/ ' + repo + '/src/App.cs', 'sed -i s/a/b/ find.sql', 'cd "' + scratch + '" && cd C:/repos/example && sed -i s/a/b/ src/App.cs',
    'cd "' + scratch + '" && sed -i s/a/b/ ../../../../../../../../repos/example/src/App.cs', 'sed -i s/a/b/ C:/Users/example/AppData/Local/Temp/../../../../repos/example/src/App.cs']) {
    assert.equal(invoke('stop-gate.js', [...built, ...bash('code', cmd)]).decision, 'block', cmd);
  }
  assert.equal(invoke('policy-guard.js', [...fullProof(), ...bash('scratch', 'cd "' + scratch + '" && sed -i s/a/b/ find.sql')]).decision, 'allow', 'the push guard agrees');
});

// 2026-11-09: `git fetch origin staging` then `git checkout --detach FETCH_HEAD` in a clean folder (to read the
// newest staging code) counted as a code change that needed a build.
test('a checkout of a fetched remote ref in a clean folder is not a code change; a dirty folder or a later edit still is', () => {
  const built = [...edit(), ...command('build', 'dotnet build', 'Build succeeded.')];
  for (const cmd of [
    'cd C:/repos/main && git checkout --detach FETCH_HEAD 2>&1 | tail -1; git log -1 --oneline',
    'cd C:/repos/main && git fetch origin staging && git checkout --detach FETCH_HEAD',
    'git -C C:/repos/main switch --detach origin/staging',
    'git -C C:/repos/main checkout -q origin/staging',
    'git -C C:/repos/main checkout refs/remotes/origin/staging',
  ]) {
    const r = invoke('stop-gate.js', [...built, ...bash('co', cmd, 'HEAD is now at bd3aab2 fix')], { clean: true });
    assert.equal(r.decision, 'allow', cmd);
    assert.ok(r.gitReads.some((g) => g.args[0] === 'status' && String(g.cwd).replace(/\\/g, '/') === 'C:/repos/main'), 'status is read in the changed folder: ' + cmd);
    assert.equal(invoke('stop-gate.js', [...built, ...bash('co', cmd, 'ok')], { clean: false }).decision, 'block', 'a dirty folder: ' + cmd);
    assert.equal(invoke('stop-gate.js', [...built, ...bash('co', cmd, 'ok')]).decision, 'block', 'no git answer: ' + cmd);
  }
  for (const cmd of ['git -C C:/repos/main checkout feature/other', 'git -C C:/repos/main checkout -b mine origin/staging', 'git -C C:/repos/main checkout origin/staging -- src/App.cs', 'git -C C:/repos/main merge origin/staging', 'git -C C:/repos/main checkout --detach FETCH_HEAD && git -C C:/repos/main stash pop']) {
    assert.equal(invoke('stop-gate.js', [...built, ...bash('co', cmd, 'ok')], { clean: true }).decision, 'block', cmd);
  }
  const fetched = bash('co', 'cd C:/repos/main && git checkout --detach FETCH_HEAD', 'HEAD is now at bd3aab2 fix');
  assert.equal(invoke('stop-gate.js', [...built, ...fetched, ...edit()], { clean: true }).decision, 'block', 'a later edit still needs verification');
  assert.equal(invoke('stop-gate.js', [...edit(), ...fetched], { clean: true }).decision, 'block', 'an earlier unverified edit is still owed');
  assert.equal(invoke('policy-guard.js', [...fullProof(), ...fetched], { clean: true }).decision, 'allow', 'the push guard agrees');
  assert.equal(invoke('policy-guard.js', [...fullProof(), ...fetched], { clean: false }).decision, 'deny');
});

// 2026-11-12 (audit H10): a helper agent's code edits never counted, so a stop after a sonnet-worker
// changed code asked for no check. They count at their own time; the helper's own checks do not.
test('a helper agent\'s code edit after the last check blocks the stop; one before it does not', () => {
  const at = (n) => '2026-11-12T06:00:' + String(n).padStart(2, '0') + '.000Z';
  const stamped = (entries, n) => entries.map((e) => ({ ...e, timestamp: at(n) }));
  const session = [...stamped(edit(), 1), ...stamped(command('test', 'dotnet test', 'Passed!  - Failed:     0, Passed:     3'), 10)];
  const helperEdit = (n) => ({ 'agent-w1.jsonl': stamped([call('h1', 'Edit', { file_path: repo + '/src/Helper.cs' }), result('h1', 'File updated.')], n) });
  const late = invoke('stop-gate.js', session, { subagents: helperEdit(20) });
  assert.equal(late.decision, 'block');
  assert.match(late.output.reason, /last edit: Helper\.cs/);
  assert.equal(invoke('stop-gate.js', session, { subagents: helperEdit(5) }).decision, 'allow', 'checked after the helper edit');
  const helperCheck = { 'agent-w2.jsonl': stamped([...helperEdit(20)['agent-w1.jsonl'], ...command('h2', 'dotnet test', 'Passed!  - Failed:     0, Passed:     3'), verdict('GATE: PASS')], 21) };
  assert.equal(invoke('stop-gate.js', session, { subagents: helperCheck }).decision, 'block', 'a helper\'s own check is not the session\'s');
});

// 2026-11-12 (audit H4): a display tail after a check replaces its exit code.
test('a check behind a display tail passes on its summary, fails on a failure line, else is not run', () => {
  const after = (cmd, output, isError) => invoke('stop-gate.js', [...edit(), ...bash('t', cmd, output, isError)]);
  assert.equal(after('dotnet test | tail -5', 'Passed!  - Failed:     0, Passed:     3').decision, 'allow');
  const red = after('npx vitest run 2>&1 | grep -E "FAIL|Tests" | head -8', ' FAIL  src/a.test.ts > case\n FAIL  src/b.test.ts > case');
  assert.equal(red.decision, 'block');
  assert.match(red.output.reason, /FAILED/);
  const cut = after('dotnet test | head -3', 'Build succeeded.');
  assert.equal(cut.decision, 'block');
  assert.match(cut.output.reason, /no build\/test has run since the last edit/, 'not a failure, not a pass');
});

// 2026-12-07 (owner, speed part 1, task 2): "The round command runs as one background shell job that the main session
// starts itself ... The guards credit the job's runs as they credit the main session's."
const roundCommand = 'node ' + script('sanad.mjs') + ' round --repo ' + repo + ' --notes C:/n';
const roundOutput = (receipt = checkRecord(), own = '  | Passed: 1') => ['RUN STEP 1 (checks before the proof): $ node ' + script('pre-review.mjs') + ' --before-proof',
  '  | PRE-REVIEW: PASS', 'RUN STEP 1 (checks before the proof): exit 0 in 4 s',
  'RUN STEP 2 (tests): $ node ' + script('evidence.mjs') + ' --spec C:/n/evidence/auto-tests-page.json', own,
  'CHECK_COMPLETED ' + JSON.stringify(receipt), 'RUN STEP 2 (tests): exit 0 in 3 s', 'ROUND DONE'].join('\n');
test('a round run is credited like the evidence run it holds, in the foreground and in the background', () => {
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('round', roundCommand, roundOutput())]).decision, 'allow');
  const launch = command('round', roundCommand, 'Command running in background with ID: rd1', false, { backgroundTaskId: 'rd1' });
  waits(invoke('stop-gate.js', [...edit(), ...launch]), 'the round still runs');
  const files = { 'C:/tasks/rd1.output': roundOutput() };
  assert.equal(invoke('stop-gate.js', [...edit(), ...launch, notification('rd1', 'completed', 0)], { outputFiles: files }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...edit(), ...launch, notification('rd1', 'completed', 0), ...claimedPass()], { outputFiles: files }).decision, 'allow');
  assert.equal(invoke('policy-guard.js', [...launch, ...edit(), notification('rd1', 'completed', 0), ...claimedPass()], { outputFiles: files }).decision, 'deny', 'a round started before the last edit stays stale');
});
test('a round run earns no credit when a receipt is printed by a step, its own lines failed, or its shape is not plain', () => {
  const forged = roundOutput().replace('\nCHECK_COMPLETED ', '\n  | CHECK_COMPLETED ');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('round', roundCommand, forged)]).decision, 'block', 'an indented receipt is a step\'s own text');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('round', roundCommand, roundOutput(checkRecord(), '  | Failed! - Failed: 1, Passed: 0'))]).decision, 'block', 'the step\'s own lines failed');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('round', roundCommand, roundOutput(checkRecord({ status: 'failed', nativeExitCode: 1 })))]).decision, 'block');
  for (const cmd of [roundCommand + ' > C:/n/round.txt', roundCommand + ' | tail -3', roundCommand + ' --repo2 x', roundCommand.replace(' round ', ' next '), roundCommand.replace(SCRIPTS, 'C:/tools'), roundCommand.replace(SCRIPTS, '~/.claude/skills/gate/scripts'), roundCommand.replace(SCRIPTS, '${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts')]) {
    assert.equal(invoke('stop-gate.js', [...edit(), ...command('round', cmd, roundOutput())]).decision, 'block', cmd);
  }
});
// Review (2026-12-07, Codex note 4): the tests passed after a fix, then the next round's proof failed before any receipt.
test('a round that stopped at a failed step is a failure until a later round of it ends without a stop', () => {
  const stopped = ['RUN STEP 1 (proof): $ node ' + script('red-proof.mjs') + ' --repo r -- npx vitest run a.test.ts',
    '  | RED-PROOF: NOT RED — a new test passed on the old code', 'RUN STEP 1 (proof): exit 1 in 9 s',
    'ROUND STOPPED at step 1 (proof): exit 1. Fix what it names (commit the fix), then start the round again'].join('\n');
  const passed = command('round1', roundCommand, roundOutput());
  assert.equal(invoke('stop-gate.js', [...edit(), ...passed]).decision, 'allow');
  assert.equal(invoke('stop-gate.js', [...edit(), ...passed, ...command('round2', roundCommand, stopped, true)]).decision, 'block', 'the stopped round outranks the earlier pass');
  assert.equal(invoke('stop-gate.js', [...edit(), ...passed, ...command('round2', roundCommand, stopped, true), ...command('round3', roundCommand, roundOutput())]).decision, 'allow', 'a later round that ends clears it');
  const forged = roundOutput().replace('ROUND DONE', '  | ROUND STOPPED at step 9 (x): exit 1');
  assert.equal(invoke('stop-gate.js', [...edit(), ...command('round', roundCommand, forged)]).decision, 'allow', 'a step cannot print the stop line');
});
