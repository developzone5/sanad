import { RUNNER_ENV } from '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-08 (owner, install scope part 3): "no false alerts on my screen. ... the stop hook asks git whether a tracked
// code file of the task's repo changed since the last passing run it can see, the runs made inside the round job
// included; a file outside the repo, a notes file or an untracked helper script is never "code edited". A real code
// edit with no run after it still alerts, and a script that edits code is still seen through git. Show me the three
// alerts this removes and one real case that still alerts."
// Each case is one stop of a real session of 2026-12-07 (~/.claude/projects/
// <Larkspur kestrel work tree>/<session>.jsonl:<line>), rebuilt small: real git repositories
// (the session's folder and the task's work tree), a handoff folder outside every repository, the commands run for real
// in Git Bash at the time their rows are stamped (so the files' times on disk are real), and the real stop-gate.js in a
// child process. A build/test run is recorded with its output, as the other stop gate tests do.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const slash = (p) => p.replace(/\\/g, '/');
// The plugin root: two folders above this test.
const plugin = slash(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
// Not under the temp folder: a script written there is never code (code-paths.cjs). The handoff folder has to be a
// folder outside every repository, as the owner's handoff folder beside the repositories is. safe-env's home is inside
// the temp folder, so the world is made in the runner's own home (a fresh folder, removed after the file).
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(RUNNER_ENV.HOME || os.homedir(), 'sanad-git-judge-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const skip = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, windowsHide: true }).status === 0
  ? 'the home folder is inside a git work tree: no folder outside every repository here' : false;

fs.writeFileSync(root + '/empty.gitconfig', '');
fs.mkdirSync(root + '/state');
const env = {
  ...process.env, SANAD_STATE_DIR: root + '/state', GIT_CONFIG_GLOBAL: root + '/empty.gitconfig', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
for (const k of ['SANAD_STOP_NOTES', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, args.join(' ') + '\n' + r.stderr); };
// The clock moves on between two rows, so a file written between them has a time of its own on disk.
const now = () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); return new Date().toISOString(); };

const HELPERS = 'larkspur-frontend/src/utils/role-helpers.ts', STORE_TEST = 'larkspur-frontend/src/stores/ui-store.language-fail.test.ts';
// One session: kestrel (the folder it started in), bench10-sanad (the task's work tree), the handoff folder; each
// repository committed before the session's first row.
let worlds = 0;
function world() {
  const dir = root + '/w' + ++worlds;
  const w = { session: dir + '/kestrel', task: dir + '/bench10-sanad', handoff: dir + '/_handoff', rows: [], n: 0 };
  w.notes = w.handoff + '/bench10/sanad/notes';
  const files = {
    [w.session]: { 'Larkspur/Larkspur.Api/Program.cs': 'class Program {}\n', 'larkspur-frontend/src/main.tsx': 'export {};\n', 'README.md': '# Larkspur\n' },
    [w.task]: { [HELPERS]: 'export const roleLabel = (role: string) => role;\n', [STORE_TEST]: "describe('UI store — a failed words load', () => {});\n", 'README.md': '# Larkspur\n' },
  };
  for (const [repo, list] of Object.entries(files)) {
    for (const [name, text] of Object.entries(list)) put(repo + '/' + name, text);
    git(repo, 'init', '-q');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'base');
  }
  put(w.handoff + '/sanad-speed-3/make-release.sh', '#!/usr/bin/env bash\nB=cadc3f6\nmkdir -p "$(dirname "$0")/release" && echo "$B" > "$(dirname "$0")/release/base.txt"\n');
  put(w.notes + '/places.md', 'P19 → C1\nP46 → C1\n');
  row(w, { type: 'user', message: { role: 'user', content: 'Show the role in the top bar in the page language.' } });
  return w;
}
function row(w, o) { w.rows.push({ type: o.type, cwd: w.session, sessionId: 'git-judge', timestamp: now(), message: o.message }); }
// An Edit or a Write, done on disk between its two rows.
function write(w, file, text, tool = 'Write') {
  const id = 't' + ++w.n;
  row(w, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input: tool === 'Write' ? { file_path: file, content: text } : { file_path: file, old_string: '', new_string: text } }] } });
  put(file, text);
  row(w, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'The file ' + file + ' has been updated successfully.' }] } });
}
// A Bash call in the session's folder, run for real between its two rows. `run`: the part that runs, when the rest of
// the command is recorded with `said` (its output).
function shell(w, command, { run = command, said } = {}) {
  const id = 't' + ++w.n;
  row(w, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  let out = said ?? '';
  if (run) {
    // The log keeps the command as it was typed (GNU sed). macOS sed reads the word after a bare -i as a backup suffix,
    // so there it runs with an empty one (2026-12-11, the macOS run).
    const real = process.platform === 'darwin' ? run.replace(/\bsed -i /g, "sed -i '' ") : run;
    const r = spawnSync(bash, ['-c', real], { cwd: w.session, env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, run + '\n' + r.stdout + r.stderr);
    if (said === undefined) out = `${r.stdout}${r.stderr}`.trim();
  }
  row(w, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: out, is_error: false }] } });
}
const passingRun = (w) => shell(w, `cd ${w.task}/larkspur-frontend && node node_modules/vitest/vitest.mjs run src/stores/ui-store.language-fail.test.ts src/utils/role-helpers.test.ts`,
  { run: '', said: ' ✓ src/stores/ui-store.language-fail.test.ts (3 tests) 9ms\n ✓ src/utils/role-helpers.test.ts (4 tests) 6ms\n\n Test Files  2 passed (2)\n      Tests  7 passed (7)' });
// The real stop-gate.js on the session's log. `notes`: the hook's plain notes on (SANAD_STOP_NOTES=1), to see which
// exit a quiet stop took; `active`: the repeated stop of the same turn.
let stops = 0;
function stop(w, { active = false, notes = false, last = 'The release copy and the install script are written.' } = {}) {
  row(w, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: last }] } });
  const file = w.session + '-' + ++stops + '.jsonl';
  fs.writeFileSync(file, w.rows.map((e) => JSON.stringify(e) + '\n').join(''));
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], {
    cwd: w.session, env: notes ? { ...env, SANAD_STOP_NOTES: '1' } : env, encoding: 'utf8', windowsHide: true,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'git-judge-' + stops, transcript_path: file, cwd: w.session, stop_hook_active: active, last_assistant_message: last }),
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout || '{}');
}
const AFTER_PASS = /^Git shows no tracked code file changed since the last passing build\/test: what was written since \(notes, scripts\) lies outside the repositories, so there is no code to rerun\./;
const editHelpers = (w) => write(w, w.task + '/' + HELPERS, "export const roleLabel = (t: (k: string) => string, role: string) => t('users.enums.roles.' + role.toLowerCase());\n", 'Edit');

test('removed alert 1 (6ea9f857-75bf-4788-a439-592200cccb92.jsonl:4753): release and install scripts written in the handoff folder after the passing run', { skip }, () => {
  const w = world();
  editHelpers(w);
  passingRun(w);
  write(w, w.handoff + '/sanad-speed-1/make-release.sh', '#!/usr/bin/env bash\nset -euo pipefail\nR="$(dirname "$0")/release"\nrm -rf "$R"; mkdir -p "$R/base"\n');
  write(w, w.handoff + '/sanad-speed-1/install.sh', '#!/usr/bin/env bash\nH="$(dirname "$0")"\nN="${1:?log number}"\necho "install $N started" >> "$H/TIMES.txt"\n');
  write(w, w.handoff + '/sanad-speed-1/PR-BODY.md', '## What changed\n\nThe stop hook asks git.\n');
  const seen = stop(w, { notes: true });
  assert.equal(seen.decision, undefined, JSON.stringify(seen));
  assert.match(String(seen.systemMessage), AFTER_PASS);
  assert.ok(!String(seen.systemMessage).includes('⛔'), seen.systemMessage);
  assert.deepEqual(stop(w), {}, 'nothing on the user\'s screen');
  // Must not change: a code file this session writes inside the work tree is an edit, tracked or new (a new source file
  // with no test run after it still alerts).
  write(w, w.task + '/scripts/check-roles.sh', '#!/usr/bin/env bash\ngrep -rn roleLabel larkspur-frontend/src\n');
  const held = stop(w, { last: 'Added a check script.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('(last edit: check-roles.sh, in ' + w.task + ')'), held.reason);
});

test('removed alert 2 (ee3a42b1-c172-4bca-b616-c84a29f89bd4.jsonl:3440): a release script changed with sed and an install script written by a heredoc, in the handoff folder', { skip }, () => {
  const w = world();
  editHelpers(w);
  passingRun(w);
  const H = w.handoff + '/sanad-speed-3';
  shell(w, `H=${H}; sed -i 's|B=cadc3f6|B=512fac3|' $H/make-release.sh && grep -n "B=" $H/make-release.sh | head -2 && bash $H/make-release.sh; echo "exit $?"`);
  shell(w, `H=${H}; cat > $H/install.sh <<'EOF'\nH=${H}\nN="\${1:?log number}"\necho "$(date '+%F %T') install $N started" >> $H/TIMES.txt\nEOF\necho written`);
  assert.equal(fs.readFileSync(H + '/release/base.txt', 'utf8').trim(), '512fac3', 'the commands ran for real');
  assert.match(fs.readFileSync(H + '/install.sh', 'utf8'), /install \$N started/);
  const seen = stop(w, { notes: true });
  assert.equal(seen.decision, undefined, JSON.stringify(seen));
  assert.match(String(seen.systemMessage), AFTER_PASS);
  assert.deepEqual(stop(w, { active: true }), {}, 'the repeated stop shows nothing either');
});

test('removed alert 3 (bb5d10f5-51d1-4f7f-aa0d-d1a782186eae.jsonl:481): only notes files written, one through node fed a heredoc, before any run', { skip }, () => {
  const w = world();
  const N = w.notes;
  shell(w, `N=${N}; cat > $N/design.md <<'EOF'\n# Design\n\n1. One shared roleLabel(t, role) in utils/role-helpers.ts.\nEOF`);
  shell(w, `N=${N}; node - "$N/places.md" <<'EOF'\nconst fs=require('fs');const f=process.argv[2];\nconst o={1:'C1, C2, C3',2:'none: the server picks the first role; it shows no text'};\nfs.writeFileSync(f, Object.entries(o).map(([k,v])=>'P'+k+' → '+v).join('\\n')+'\\n');\nEOF`);
  shell(w, `N=${N}; cat >> $N/check.md <<'EOF'\n- [change] The users export in Arabic names an Applicant account.\nEOF`);
  assert.match(fs.readFileSync(N + '/places.md', 'utf8'), /^P2 → none/m, 'the notes rewrite ran for real');
  const seen = stop(w, { notes: true });
  assert.equal(seen.decision, undefined, JSON.stringify(seen));
  assert.match(String(seen.systemMessage), /^Git shows no tracked code file changed in this session: what was written since \(notes, scripts\) lies outside the repositories, so there is no code to rerun\./);
  assert.deepEqual(stop(w, { active: true }), {}, 'the repeated stop (bb5d10f5:492) shows nothing either');
  // Must not change: when git cannot answer for the folder the notes command ran in, the old verdict stands.
  fs.renameSync(w.session + '/.git', w.session + '/.git-away');
  fs.mkdirSync(w.session + '/.git');
  const held = stop(w);
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.match(held.reason, /\(SG-UNVERIFIED\)/);
});

test('removed alert 4 (bb5d10f5-51d1-4f7f-aa0d-d1a782186eae.jsonl:1971 and 1980): a notes rewrite in the command that ran the round job, after the tests passed on the same tree', { skip }, () => {
  const w = world();
  const N = w.notes;
  write(w, w.task + '/' + STORE_TEST, "describe('UI store — a failed words load', () => { it('keeps the page language', () => {}); });\n", 'Edit');
  passingRun(w);
  const rewrite = `N=${N}; node - "$N/places.md" <<'EOF'\nconst fs=require('fs');const f=process.argv[2];let s=fs.readFileSync(f,'utf8');\ns=s.split('\\n').map(l=>/^P19\\b/.test(l)?l.replace(/→ .*$/,'→ C11'):l).join('\\n');fs.writeFileSync(f,s);\nEOF`;
  // The round job wrote its output, with its tests' receipts, to a log file, so the session saw none of them. It is not
  // run here: its printed lines are recorded as they came. The notes rewrite runs for real.
  shell(w, `${rewrite}\ngrep -n "^P19 " $N/places.md | cut -c1-200\nnode ${plugin}/skills/gate/scripts/sanad.mjs round --repo ${w.task} --notes $N > $N/round-8.log 2>&1; echo "round exit $?"; grep -E "RUN STEP .*exit|ROUND" $N/round-8.log | tail -25`,
    { run: rewrite, said: '1:P19 → C11\nround exit 0\nRUN STEP 3 (tests): exit 0\nROUND DONE: the checks passed on this tree' });
  assert.match(fs.readFileSync(N + '/places.md', 'utf8'), /^P19 → C11$/m);
  const first = stop(w, { notes: true });
  assert.equal(first.decision, undefined, 'the block at bb5d10f5:1971 is gone: ' + JSON.stringify(first));
  assert.match(String(first.systemMessage), AFTER_PASS);
  assert.deepEqual(stop(w, { active: true }), {}, 'no "Gate NOT verified" (bb5d10f5:1980) on the user\'s screen');
});

test('kept alert (bb5d10f5-51d1-4f7f-aa0d-d1a782186eae.jsonl:1875): a tracked test file changed with sed after the passing run still blocks, named in its own work tree', { skip }, () => {
  const w = world();
  write(w, w.task + '/' + STORE_TEST, "describe('UI store — a failed words load', () => { it('keeps the page language', () => {}); });\n", 'Edit');
  passingRun(w);
  shell(w, `cd ${w.task} && sed -i "s/describe('UI store — a failed words load'/describe('UI store, a failed words load'/" ${STORE_TEST} && git add ${STORE_TEST} && git commit -q --amend --no-edit`);
  assert.match(fs.readFileSync(w.task + '/' + STORE_TEST, 'utf8'), /UI store, a failed words load/, 'the sed ran for real');
  const held = stop(w, { last: 'Renamed the test group.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('(last edit: ui-store.language-fail.test.ts, in '), held.reason);
  assert.equal(/, in ([^)]+)\)/.exec(held.reason)[1], w.task, 'the task\'s work tree, not the session\'s folder the relative path was read in');
  assert.match(held.reason, /\(SG-UNVERIFIED\)/);
  assert.match(String(stop(w, { active: true }).systemMessage), /^⛔ Gate NOT verified/);
  // An install script written in the handoff folder afterwards is no code edit: the block still names the test file.
  write(w, w.handoff + '/sanad-speed-1/install.sh', '#!/usr/bin/env bash\necho install\n');
  const later = stop(w, { last: 'The install script is written.' });
  assert.equal(later.decision, 'block', JSON.stringify(later));
  assert.ok(later.reason.includes('(last edit: ui-store.language-fail.test.ts, in ' + w.task + ')'), later.reason);
  assert.doesNotMatch(later.reason, /install\.sh/);
});

test('a script written outside the repository that edits a tracked code file after the passing run still blocks, naming that file', { skip }, () => {
  const w = world();
  editHelpers(w);
  passingRun(w);
  write(w, w.handoff + '/fix.mjs', `import fs from 'node:fs';\nconst f = ${JSON.stringify(w.task + '/' + HELPERS)};\nfs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('role.toLowerCase()', 'role.trim().toLowerCase()'));\n`);
  shell(w, `node ${w.handoff}/fix.mjs`);
  assert.match(fs.readFileSync(w.task + '/' + HELPERS, 'utf8'), /role\.trim\(\)/, 'the script ran for real');
  const held = stop(w, { last: 'Fixed the helper.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('(role-helpers.ts in ' + w.task + ': git shows it changed since the last passing run began)'), held.reason);
  assert.doesNotMatch(held.reason, /fix\.mjs/, 'the script outside the repository is not the code edit');
  assert.match(held.reason, /\(SG-UNVERIFIED\)/);
});

test('a script that was there before the session edits a tracked code file after the passing run: git sees it, the stop blocks', { skip }, () => {
  const w = world();
  put(w.handoff + '/tools/fix.mjs', `import fs from 'node:fs';\nconst f = ${JSON.stringify(w.task + '/' + HELPERS)};\nfs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('role.toLowerCase()', 'role.trim().toLowerCase()'));\n`);
  editHelpers(w);
  passingRun(w);
  shell(w, `node ${w.handoff}/tools/fix.mjs`);
  const held = stop(w, { last: 'Fixed the helper.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('(role-helpers.ts in ' + w.task + ': git shows it changed after the last passing run)'), held.reason);
  assert.match(held.reason, /\(SG-UNVERIFIED\)/);
  // The same change on the next stop only warns (one block per change), and a run after it clears it.
  assert.match(String(stop(w, { active: true }).systemMessage), /^⛔ Gate NOT verified/);
  passingRun(w);
  assert.deepEqual(stop(w), {});
});

// Review (2026-12-08, Codex): the cases the first build let through.
test('review: a session with a passing run and no edit of its own, then a script edits a tracked code file: the stop blocks', { skip }, () => {
  const w = world();
  put(w.handoff + '/tools/fix.mjs', `import fs from 'node:fs';\nconst f = ${JSON.stringify(w.task + '/' + HELPERS)};\nfs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('=> role;', '=> role.trim();'));\n`);
  passingRun(w);
  shell(w, `node ${w.handoff}/tools/fix.mjs`);
  assert.match(fs.readFileSync(w.task + '/' + HELPERS, 'utf8'), /role\.trim\(\)/, 'the script ran for real');
  const held = stop(w, { last: 'Ran the fix tool.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('(role-helpers.ts in ' + w.task + ': git shows it changed after the last passing run)'), held.reason);
  // And with no such change, a session with a passing run and no edit stays quiet.
  const quiet = world();
  passingRun(quiet);
  assert.deepEqual(stop(quiet), {});
});

test('review: a script that removes a tracked code file with git rm after the passing run: the stop blocks', { skip }, () => {
  const w = world();
  editHelpers(w);
  shell(w, `cd ${w.task} && git commit -q -am "the helper"`);
  passingRun(w);
  put(w.handoff + '/tools/drop.sh', `#!/usr/bin/env bash\ncd ${JSON.stringify(w.task)} && git rm -q ${HELPERS}\n`);
  shell(w, `bash ${w.handoff}/tools/drop.sh`);
  assert.equal(fs.existsSync(w.task + '/' + HELPERS), false, 'the script ran for real');
  const held = stop(w, { last: 'Dropped the helper.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('role-helpers.ts in ' + w.task + ': git shows it changed after the last passing run'), held.reason);
});

test('review: tests passed in one repository, the last named edit was in another, then a script changed the first: the stop blocks', { skip }, () => {
  const w = world();
  editHelpers(w);
  // The last named edit is in the other repository (the session's folder); then the tests pass.
  write(w, w.session + '/Larkspur/Larkspur.Api/Program.cs', 'class Program { static void Main() {} }\n', 'Edit');
  passingRun(w);
  put(w.handoff + '/tools/fix.mjs', `import fs from 'node:fs';\nconst f = ${JSON.stringify(w.task + '/' + HELPERS)};\nfs.writeFileSync(f, fs.readFileSync(f, 'utf8') + '// changed\\n');\n`);
  shell(w, `node ${w.handoff}/tools/fix.mjs`);
  const held = stop(w, { last: 'Done.' });
  assert.equal(held.decision, 'block', JSON.stringify(held));
  assert.ok(held.reason.includes('role-helpers.ts'), held.reason);
});
