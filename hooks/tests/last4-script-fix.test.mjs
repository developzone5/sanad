import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-09 (owner, sanad-last-4 item 3; test 12 problem 3): "notes.mjs answer --fixed" asks git whether code changed
// after the note, so a fix made through a script counts like one made with the Edit tool. In test 12 two fixes were
// written by `cd <repo> && python - <<'EOF' … EOF` and `answer --fixed N4,N5` was refused twice. The scanner (which the
// answer command, the stop gate and the push guard all read) now credits such a script run when git shows a code file of
// its repository changed while it ran. Fixtures only: a repository of this test's own temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'last4-script-fix-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const slash = (p) => p.replace(/\\/g, '/');
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
};
const repo = slash(path.join(root, 'shop'));
fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
git(repo, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(repo, 'src', 'Topbar.tsx'), 'export const role = (r) => r;\n');
fs.writeFileSync(path.join(repo, 'NOTES.md'), '# notes\n');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'base');
const other = slash(path.join(root, 'handoff'));   // a folder that is no repository
fs.mkdirSync(other, { recursive: true });

const T0 = Date.UTC(2026, 11, 9, 6, 0, 0);
const at = (n) => new Date(T0 + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), cwd: repo, ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
const say = (text, n) => msg('assistant', [{ type: 'text', text }], n);
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'x' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const REVIEWER = { subagent_type: 'independent-reviewer', prompt: 'You are the independent reviewer (read-only). Review the diff.' };
const GAP = 'RECOMMEND: FAIL\n\nNOTES:\nGap | src/Topbar.tsx:1 | a saved role of 7 | toLowerCase throws\nEND NOTES';
const reviewed = () => [call('rv-call', 'Agent', { description: 'x', run_in_background: true, ...REVIEWER }, 1),
  result('rv-call', 'Async agent launched successfully.', 1, { isAsync: true, status: 'async_launched', agentId: 'rv' }), handBack('rv', GAP, 2)];
let k = 0;
const shell = (command, content, n) => { k++; return [call('s' + k, 'Bash', { command }, n), result('s' + k, content, n)]; };
// The form test 12 used: a Python script fed a heredoc, from the repository's folder.
const script = (dir, n) => shell(`cd ${dir} && python - <<'EOF'\nimport io\np='src/Topbar.tsx'\ns=io.open(p,encoding='utf-8').read()\nio.open(p,'w',encoding='utf-8').write(s.replace('r;', 'String(r);'))\nEOF`, '', n);
const pass = (n) => shell('dotnet test', 'Passed!  - Failed:     0, Passed:     3', n);   // as last2-notes-hooks.test.mjs
const FIXED = 'NOTE 1: fixed — the role is read as text before toLowerCase; test Topbar [C1] a role of 7 shows Admin';
const scanOf = (entries) => {
  const f = path.join(root, 't' + (++k) + '.jsonl');
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
};
const touch = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));

test('[item 3] a fix written by a script after the note, with a passing test after it, closes the note when git shows a code file changed while it ran', () => {
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0 + 6000);   // the file the script wrote, at the script's time
  const r = scanOf([...reviewed(), ...script(repo, 6), ...pass(7), say(FIXED, 9)]);
  assert.deepEqual(r.reviewNotes.map((x) => x.outcome), ['fixed'], JSON.stringify(r.reviewNotes));
  // The answer command, the stop gate and the push guard read the same rule (openNotesAfter / openReviewNotes).
  const open = scanOf([...reviewed(), ...script(repo, 6), ...pass(7)]);
  assert.deepEqual(scan.openNotesAfter(open, FIXED), [], 'notes.mjs answer --fixed reads it as closed');
  assert.deepEqual(r.openReviewNotes, [], 'the push guard reads no open note');
});

test('[item 3] a script run that changed no code file of a repository still closes nothing, and the refusal says what git showed', () => {
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0 - 3600 * 1000);   // no code file changed while the script ran
  const r = scanOf([...reviewed(), ...script(repo, 6), ...pass(7), say(FIXED, 9)]);
  assert.deepEqual(r.reviewNotes.map((x) => x.outcome), [null]);
  assert.match(r.reviewNotes[0].problem, /a fixed line needs a code change and a passing test after the note; .*; git shows no code file changed while the 1 script run\(s\) after the note ran$/);
  // A script in a folder that is no repository, a script before the note, and a script with no passing test after it.
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0 + 6000);
  assert.deepEqual(scanOf([...reviewed(), ...script(other, 6), ...pass(7), say(FIXED, 9)]).reviewNotes.map((x) => x.outcome), [null], 'no repository');
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0);
  assert.deepEqual(scanOf([...script(repo, 0), ...reviewed(), ...pass(7), say(FIXED, 9)]).reviewNotes.map((x) => x.outcome), [null], 'before the note');
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0 + 6000);
  assert.deepEqual(scanOf([...reviewed(), ...pass(5), ...script(repo, 6), say(FIXED, 9)]).reviewNotes.map((x) => x.outcome), [null], 'no pass after it');
  // Only a doc changed while it ran: a text-only fix still needs the note check or the user's words.
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0 - 3600 * 1000);
  touch(path.join(repo, 'NOTES.md'), T0 + 6000);
  assert.deepEqual(scanOf([...reviewed(), ...script(repo, 6), ...pass(7), say(FIXED, 9)]).reviewNotes.map((x) => x.outcome), [null], 'a doc only');
  // Review by Codex (2026-12-09, note 4): a script that writes docs through a path it finds at run time (so the scanner
  // counts it as a write) while something else (a watcher) touches a code file: the code file is not one the script
  // names, so it never counts for the script.
  touch(path.join(repo, 'src', 'Topbar.tsx'), T0 + 6000);
  const docScript = shell(`cd ${repo} && python - <<'EOF'\nimport io, glob\nfor p in glob.glob('*.md'):\n    io.open(p,'w',encoding='utf-8').write('x')\nEOF`, '', 6);
  assert.deepEqual(scanOf([...reviewed(), ...docScript, ...pass(7), say(FIXED, 9)]).reviewNotes.map((x) => x.outcome), [null], 'a watcher touched the code');
});
