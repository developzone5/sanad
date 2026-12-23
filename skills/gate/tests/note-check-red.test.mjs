// 2026-12-07 (owner, speed part 2 tasks 1 and 3; test 9 problems 6 and 8).
//  - Task 1: the note check reads only the notes that have no failing test. A note whose test failed on the reviewed
//    code (the newest review pin) is confirmed and is not sent to it. A fix made while the check runs does not void its
//    answer for a note the fix did not touch (a changed line within 3 lines of a cited line, or a file cited with no line).
//  - Task 3: no hand-made red probe. The red run of a note's test goes through the proof tool, in its own copy of the
//    old code (`note-check.mjs --red N<n> --notes <dir>`); the work folder is never touched. The printed step gives the
//    exact command as one plain node call (no cd, no &&, no $( ), no git stash).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'note-check.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'note-check-red-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, env });

let n = 0;
// A task repository: the reviewed commit (the pin) holds the bug (app.cjs gives 1, the total needs 2); after it the
// author wrote the note's test and its fix. check.cjs is a runner that names its failures, as vitest does.
function fixture({ fix = true } = {}) {
  const dir = path.join(root, 'case' + (++n));
  const repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false');
  // fix: false — the reviewed code already gives 2: the note's test cannot fail there.
  fs.writeFileSync(path.join(repo, 'app.cjs'), fix ? 'module.exports = 1;\n' : 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'long.cjs'), Array.from({ length: 40 }, (_, i) => `// line ${i + 1}`).join('\n') + '\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'if (require("./app.cjs") !== 2) { console.log(" FAIL  app.test.cjs > app > keeps the total\\nAssertionError: expected 1 to be 2"); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', 'app.cjs', 'long.cjs', 'app.test.cjs', 'check.cjs'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n  it('keeps the total', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'app.cjs'), fix ? 'module.exports = 2;\n' : 'module.exports = 2; // touched\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: [{ name: 'node', cwd: repo, testCommand: [process.execPath, 'check.cjs'], server: false, fixFiles: [] }], base: pin, branch: 'main' }));
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString(), round: 1 }] }));
  return { repo, notes, pin, git };
}
const bytes = (repo) => ['app.cjs', 'app.test.cjs', 'check.cjs', 'long.cjs'].map((f) => fs.readFileSync(path.join(repo, f), 'utf8')).join('\u0000');

// A session log with one review of two notes, as the host records it, and the report file of that review.
let seq = 0;
const at = () => new Date(Date.UTC(2026, 11, 7, 7, 0, 0) + (++seq) * 1000).toISOString();
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:';
function session(dir, report) {
  const entry = (role, content, rest = {}) => ({ type: role, cwd: dir, message: { role, content }, timestamp: at(), ...rest });
  const rows = [
    { type: 'user', cwd: dir, message: { role: 'user', content: 'go' }, timestamp: at(), origin: { kind: 'human' }, userType: 'external' },
    entry('assistant', [{ type: 'tool_use', id: 'rv-call', name: 'Agent', input: { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.', run_in_background: true } }]),
    entry('user', [{ type: 'tool_result', tool_use_id: 'rv-call', content: 'Async agent launched successfully.', is_error: false }], { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'rv' } }),
    { type: 'attachment', cwd: dir, timestamp: at(), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true, origin: { kind: 'peer', from: 'rv', senderTaskId: 'rv', name: 'independent-reviewer' },
      prompt: '<agent-message from="rv">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } },
  ];
  const file = path.join(path.dirname(dir), 'session.jsonl');
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  return file;
}
const REPORT = 'RECOMMEND: FAIL\n\nNOTES:\nBug | app.cjs:1 | a total of two items | gives 1\nGap | long.cjs:30 | the long list | is not sorted\nEND NOTES\n';
function reviewed(f) {
  const report = path.join(f.notes, 'review-fresh.md');
  fs.writeFileSync(report, REPORT);
  return { report, transcript: session(f.repo, REPORT) };
}

test('task 1+3: --red runs the note\'s test on the reviewed code in the proof tool\'s copies, and records it', () => {
  const f = fixture();
  const before = bytes(f.repo), status = f.git('status', '--porcelain');
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED RUN: NOTE 1 — the reviewed code [0-9a-f]{12} with 1 fix file\(s\) put back, in the proof tool's own copies/m);
  assert.match(r.stdout, /^RED-PROOF: RED ✓/m);
  assert.match(r.stdout, /^CONFIRMED BY A TEST: NOTE 1 — its test \(app\.test\.cjs > app > keeps the total\) failed on the reviewed code/m);
  const saved = JSON.parse(fs.readFileSync(path.join(f.notes, 'note-red.json'), 'utf8')).runs;
  assert.deepEqual(saved.map((x) => [x.notes, x.pin, x.files]), [[[1], f.pin, ['app.cjs']]]);
  assert.equal(bytes(f.repo), before, 'the work folder is never touched');
  assert.equal(f.git('status', '--porcelain'), status);
  assert.equal(f.git('stash', 'list'), '', 'nothing stashed');
  assert.equal(fs.readdirSync(f.notes).some((x) => /^proof.*\.log$/.test(x)), false, 'the log is no proof*.log of the task');
});

test('task 1: a test that does not fail on the reviewed code keeps the note in the note check', () => {
  const f = fixture({ fix: false });
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^NOT RED: NOTE 1 — no test failed on the reviewed code .*the note stays in the note check$/m);
  assert.equal(fs.existsSync(path.join(f.notes, 'note-red.json')), false);
});

test('task 1: --red is refused with no review pin, with no fix, and with a bad note mark', () => {
  const f = fixture();
  fs.rmSync(path.join(f.notes, 'review-pin.json'));
  assert.match(run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]).stderr, /no review pin in .*the note stays in the note check/);
  const g = fixture();
  fs.writeFileSync(path.join(g.repo, 'app.cjs'), 'module.exports = 1;\n');
  assert.match(run(['--red', 'N1', '--test', 'keeps the total', '--notes', g.notes]).stderr, /no file but tests changed since the reviewed commit/);
  assert.match(run(['--red', 'x1', '--test', 't', '--notes', g.notes]).stderr, /--red takes one of the guards' note numbers/);
  // review round 1: one note per run, and its own test named
  assert.match(run(['--red', 'N1,N2', '--test', 't', '--notes', g.notes]).stderr, /--red takes one of the guards' note numbers/);
  assert.match(run(['--red', 'N1', '--notes', g.notes]).stderr, /--red needs --test/);
  assert.match(run(['--red', 'N1', '--test', '<the title of its test>', '--notes', g.notes]).stderr, /--red needs --test/);
});

test('task 1: --brief leaves out a note with a red run on the newest pin, and keeps it for another pin', () => {
  const f = fixture();
  const { report, transcript } = reviewed(f);
  // 2026-12-22 (third read of 1.6.5): a run that names no round needs a time after its round began.
  fs.writeFileSync(path.join(f.notes, 'note-red.json'), JSON.stringify({ version: 1, runs: [{ notes: [1], pin: f.pin, files: ['app.cjs'], tests: ['keeps the total'], log: 'x.log', at: new Date(Date.now() + 1000).toISOString() }] }));
  const b = run(['--brief', '--notes', f.notes, '--reports', report, '--repo', f.repo, '--transcript', transcript]);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.match(b.stdout, /^LEFT OUT: NOTE 1 — its test failed on the reviewed code/m);
  const brief = fs.readFileSync(path.join(f.notes, 'note-check-brief.md'), 'utf8');
  assert.doesNotMatch(brief, /^NOTE 1 · /m);
  assert.match(brief, /^NOTE 2 · Gap · /m);
  // a red run for an older pin is not a run on the code the reviewer read now
  fs.writeFileSync(path.join(f.notes, 'note-red.json'), JSON.stringify({ version: 1, runs: [{ notes: [1], pin: '0'.repeat(40), files: ['app.cjs'], tests: [], log: 'x.log' }] }));
  run(['--brief', '--notes', f.notes, '--reports', report, '--repo', f.repo, '--transcript', transcript]);
  assert.match(fs.readFileSync(path.join(f.notes, 'note-check-brief.md'), 'utf8'), /^NOTE 1 · Bug · /m);
});

test('task 3: --record prints the exact red run of each confirmed note; run as printed, it confirms the note', () => {
  const f = fixture();
  const { report, transcript } = reviewed(f);
  const b = run(['--brief', '--notes', f.notes, '--reports', report, '--repo', f.repo, '--transcript', transcript]);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.match(b.stdout, /^RED RUN for a note you fix now \(.*never stash or revert the fix by hand\): node \S+note-check\.mjs --red N<n> --test "<the title of its test>" --notes \S+$/m);
  const id = /^First line of your answer: (.+)$/m.exec(fs.readFileSync(path.join(f.notes, 'note-check-brief.md'), 'utf8'))[1];
  const answer = path.join(f.notes, 'note-check-report.md');
  fs.writeFileSync(answer, `${id}\nCONFIRMED 1 — app.cjs:1 gives 1 for two items\nUNSURE 2 — long.cjs:30 order not known\n`);
  const r = run(['--record', answer, '--notes', f.notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const line = /^RED RUN — NOTE 1 \(.*\): (.+)$/m.exec(r.stdout);
  assert.ok(line, r.stdout);
  assert.doesNotMatch(r.stdout, /RED RUN — NOTE 2/, 'an UNSURE note gets no red run line');
  const command = line[1];
  // One plain node call: nothing a permission prompt stops on, and no hand-made probe.
  assert.doesNotMatch(command, /&&|\|\||;|\$\(|`|\bcd\b|\bgit\b|stash|checkout|revert/);
  // The builder fills in the one blank, the title of the test written for the note.
  const [exe, ...args] = command.replace('<the title of its test>', 'keeps the total').match(/"[^"]*"|\S+/g).map((w) => w.replace(/^"|"$/g, ''));
  assert.equal(exe, 'node');
  const before = bytes(f.repo);
  const ran = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, env });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /^CONFIRMED BY A TEST: NOTE 1/m);
  assert.equal(bytes(f.repo), before);
  // The next brief has only note 2.
  run(['--brief', '--notes', f.notes, '--reports', report, '--repo', f.repo, '--transcript', transcript]);
  const brief = fs.readFileSync(path.join(f.notes, 'note-check-brief.md'), 'utf8');
  assert.doesNotMatch(brief, /^NOTE 1 · /m);
  assert.match(brief, /^NOTE 2 · /m);
});

test('task 1: a fix far from every cited line keeps a refutation; a fix near one voids it (--record)', () => {
  const f = fixture();
  // The reviewed state, uncommitted at --brief: long.cjs gets a 41st line before the check.
  fs.appendFileSync(path.join(f.repo, 'long.cjs'), '// line 41\n');
  const { report, transcript } = reviewed(f);
  const brief = () => {
    const b = run(['--brief', '--notes', f.notes, '--reports', report, '--repo', f.repo, '--transcript', transcript]);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    const id = /^First line of your answer: (.+)$/m.exec(fs.readFileSync(path.join(f.notes, 'note-check-brief.md'), 'utf8'))[1];
    const answer = path.join(f.notes, 'note-check-report.md');
    fs.writeFileSync(answer, `${id}\nCONFIRMED 1 — app.cjs:1 gives 1\nREFUTED 2 — long.cjs:30 already sorts the list, and :38-39 keeps the order\n`);
    return answer;
  };
  const lines = fs.readFileSync(path.join(f.repo, 'long.cjs'), 'utf8').split('\n');
  const change = (at) => { const copy = lines.slice(); copy[at - 1] = '// changed ' + at; fs.writeFileSync(path.join(f.repo, 'long.cjs'), copy.join('\n')); };
  // Far: line 5 of long.cjs (a fix of another note in the same file).
  let answer = brief();
  change(5);
  let r = run(['--record', answer, '--notes', f.notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /THE AUTHOR MAY NOW WRITE: NOTE 2: refuted/);
  assert.doesNotMatch(r.stdout, /CHANGED SINCE THE BRIEF/);
  // Near: line 32 (within 3 of :30), and line 41 (within 3 of :38-39, in the line that was uncommitted at --brief).
  for (const near of [32, 41]) {
    fs.writeFileSync(path.join(f.repo, 'long.cjs'), lines.join('\n'));
    answer = brief();
    change(near);
    r = run(['--record', answer, '--notes', f.notes]);
    assert.match(r.stdout, /^CHANGED SINCE THE BRIEF: NOTE 2 /m, 'line ' + near);
  }
});

// ---- review round 1 (2026-12-07): the other engine's findings ----
test('review round 1: only the note\'s own test proves it; another note\'s failing test does not', () => {
  const f = fixture();
  const r = run(['--red', 'N2', '--test', 'sorts the long list', '--notes', f.notes]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^NOT RED: NOTE 2 — no test named "sorts the long list" failed on the reviewed code \(failed: app\.test\.cjs > app > keeps the total\)/m);
  assert.equal(fs.existsSync(path.join(f.notes, 'note-red.json')), false);
});

test('review round 1: a red run that is not red any more removes the earlier one of that note', () => {
  const f = fixture();
  assert.equal(run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]).status, 0);
  // The fix is changed so that the test no longer passes now: not red, and the earlier record of N1 is gone.
  fs.writeFileSync(path.join(f.repo, 'app.cjs'), 'module.exports = 3;\n');
  const again = run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]);
  assert.equal(again.status, 1, again.stdout + again.stderr);
  assert.match(again.stdout, /^NOT RED: NOTE 1 — /m);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.notes, 'note-red.json'), 'utf8')).runs, []);
});

test('review round 1: with two sides and no --side, each side is tried and the red one counts', () => {
  const f = fixture();
  const task = JSON.parse(fs.readFileSync(path.join(f.notes, 'task.json'), 'utf8'));
  fs.writeFileSync(path.join(f.repo, 'pass.cjs'), 'process.exit(0);\n');
  task.sides = [{ name: 'frontend', cwd: f.repo, testCommand: [process.execPath, 'pass.cjs'], server: false, fixFiles: [] }, { ...task.sides[0], name: 'backend' }];
  fs.writeFileSync(path.join(f.notes, 'task.json'), JSON.stringify(task));
  const r = run(['--red', 'N1', '--test', 'keeps the total', '--notes', f.notes]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED RUN: NOTE 1 \(side frontend\)/m);
  assert.match(r.stdout, /^RED RUN: NOTE 1 \(side backend\)/m);
  assert.match(r.stdout, /^CONFIRMED BY A TEST: NOTE 1/m);
});

test('review round 1 (--record): lines added above a cited line widen it, and a cut evidence counts its file whole', () => {
  const f = fixture();
  const { report, transcript } = reviewed(f);
  const brief = (evidence) => {
    const b = run(['--brief', '--notes', f.notes, '--reports', report, '--repo', f.repo, '--transcript', transcript]);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    const id = /^First line of your answer: (.+)$/m.exec(fs.readFileSync(path.join(f.notes, 'note-check-brief.md'), 'utf8'))[1];
    const answer = path.join(f.notes, 'note-check-report.md');
    fs.writeFileSync(answer, `${id}\nCONFIRMED 1 — app.cjs:1 gives 1\nREFUTED 2 — ${evidence}\n`);
    return answer;
  };
  const lines = fs.readFileSync(path.join(f.repo, 'long.cjs'), 'utf8').split('\n');
  // The checker read the file after 5 lines were added at the top: its :30 is the old line 25. A change there voids it.
  let answer = brief('long.cjs:30 already sorts the list');
  fs.writeFileSync(path.join(f.repo, 'long.cjs'), [...Array(5).fill('// added'), ...lines.slice(0, 24), '// changed 25', ...lines.slice(25)].join('\n'));
  let r = run(['--record', answer, '--notes', f.notes]);
  assert.match(r.stdout, /^CHANGED SINCE THE BRIEF: NOTE 2 /m);
  // An evidence long enough to have been cut: a far change voids it too.
  fs.writeFileSync(path.join(f.repo, 'long.cjs'), lines.join('\n'));
  answer = brief('long.cjs:30 already sorts the list ' + 'and keeps the order of every item '.repeat(8) + 'as long.cjs:2 shows');
  const far = lines.slice(); far[9] = '// changed 10';
  fs.writeFileSync(path.join(f.repo, 'long.cjs'), far.join('\n'));
  r = run(['--record', answer, '--notes', f.notes]);
  assert.match(r.stdout, /^CHANGED SINCE THE BRIEF: NOTE 2 /m);
});
