// 2026-12-15 (owner, 1.5.0 item 44): "Reviewers wait for everything. Rule: the reviewers start on the product code as soon as
// it compiles and its first tests pass, while the remaining tests and the proofs are still being written. Their findings are
// fixed as they arrive. Whatever changes after a reviewer read it goes back to that reviewer as a diff only (item 3). The
// final reviewer still reads the final commit."
// The owner's test: "a walk for 44 where a reviewer starts before the last test exists and gets only the later diff."
// The builder does what `sanad.mjs next` prints, with the real tools, on a throwaway git repository: the plan stop, the
// product code and its first test in one commit, the own read, the first tests through the evidence helper (a passing run
// recorded on that tree), then the review step prints the early pin (review-brief.mjs --pin --early) and it runs: same seats,
// a read-only copy. The last test is written after the pin, in a commit of its own; while the early reviewers still read,
// the fix round prints no re-check; once they reported, it prints the re-check, whose brief holds only the later diff.
// Temp folders only: a home, a state folder, a temp folder and an empty git config of this test's own; no session id, and
// a Codex home that does not exist. No network, no spawn time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// The step table is loaded inside the test, so a table without the item's two reads fails an assert, never the load.
const stepsTable = () => import('../scripts/steps.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-early-review-'))));
test.after(() => {
  // The read-only copy's files are set read-only: make them writable so the temp folder goes.
  const open = (dir) => { try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, e.name); try { fs.chmodSync(full, 0o755); } catch { /* gone */ } if (e.isDirectory() && !e.isSymbolicLink()) open(full); } } catch { /* gone */ } };
  open(root);
  fs.rmSync(root, { recursive: true, force: true });
});
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
}
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`, SANAD_CODEX_HOME: `${root}/no-codex-home`,
});
const repo = `${root}/shop`, notes = `${root}/notes/limit`;

function tool(name, args) {
  const r = spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const ok = (r, what) => { assert.equal(r.code, 0, `${what}\n${r.out}`); return r.out; };
const git = (...a) => {
  const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// The words of one printed command line: plain words, '…' (the steps' own quoting, with '\'' for a quote) and "…".
function words(line) {
  const out = [];
  let cur = null, i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    cur ??= '';
    if (ch === "'") { const end = line.indexOf("'", i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '"') { const end = line.indexOf('"', i + 1); cur += line.slice(i + 1, end); i = end + 1; } else if (ch === '\\' && line[i + 1] === "'") { cur += "'"; i += 2; } else { cur += ch; i++; }
  }
  if (cur !== null) out.push(cur);
  return out;
}
function block(out, id) {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`STEP ${id} `));
  assert.ok(at >= 0, `STEP ${id} is printed\n${out}`);
  const rest = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('  ')) break; rest.push(l); }
  return rest;
}
const commands = (lines) => lines.filter((l) => /^ {2}(?:BACKGROUND )?\$ /.test(l)).map((l) => l.replace(/^ {2}(?:BACKGROUND )?\$ /, ''));
function runPrinted(line, fill = {}) {
  const w = words(line).map((x) => (x in fill ? fill[x] : x));
  assert.equal(w[0], 'node', line);
  const script = path.basename(w[1]);
  assert.equal(slash(path.dirname(w[1])), slash(scripts), `the printed command runs this plugin's own ${script}: ${line}`);
  return tool(script, w.slice(2));
}
const TICKET = 'The order limit comes from the ORDER_LIMIT setting.';
const testFile = (title, input, want) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { orderLimit } from './limit.mjs';\n// ${TICKET}\ntest('${title}', () => {\n  assert.equal(orderLimit(${input}), ${want});\n});\n`;

test('[1.5.0 44] a reviewer starts before the last test exists (an early pin after the first passing tests) and gets only the later diff', () => {
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "shop", "type": "module" }\n');
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return 10;\n}\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feat/order-limit');
  const next = () => ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next');

  // The start, the second look, the places and the plan stop, as next prints them.
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/limit.mjs', '--', 'node', '--test', 'src/limit.test.mjs']), 'start');
  write(`${notes}/ticket-text.md`, TICKET + '\n');
  write(`${notes}/design.md`, 'orderLimit reads ORDER_LIMIT from the env it is given.\nIts callers stay as they are.\nNo new file.\nNOT: a fixed number in the code — it cannot differ per server\n');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'orderLimit']), 'start --names');
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place reads the limit\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'name:orderLimit=C1']), 'places close');
  const plan = next();
  const sizeLine = commands(block(plan, 'size')).find((c) => /sanad\.mjs size /.test(c));
  ok(runPrinted(sizeLine, { 'PLANNED-FILES': 'src/limit.mjs', NAMES: 'orderLimit' }), 'size');
  write(`${notes}/rests-on.md`, '# What this change rests on\n- [rests on it] the order limit is read from the env object the caller passes | checked: src/limit.mjs line 1\n');
  write(`${notes}/promises.md`, '# What this change promises\n- an order over the limit is refused | test: src/limit.test.mjs, the over limit test\n');

  // The code step names the early review, with the evidence command of the first tests.
  let out = next();
  const fixStep = block(out, 'tests-fix').join('\n');
  const early = /EARLY REVIEW: as soon as the product code compiles and its first tests pass, commit them .*?so a passing run is recorded on that tree: (node .+?)\. The review then starts on that commit \(the review step prints review-brief\.mjs --pin --early: the same seats, a read-only copy\), while you write the remaining tests and the proofs; fix each finding as it arrives, test first; whatever changes after the reviewers read goes back to them as a diff only \(the fix round's re-check\); the final reviewer still reads the final commit/.exec(fixStep);
  assert.ok(early, fixStep);
  const firstTests = early[1];
  assert.match(firstTests, /evidence\.mjs --spec /, firstTests);

  // The product code and its FIRST test only, one commit; the own read.
  write(`${repo}/src/limit.mjs`, 'export function orderLimit(env) {\n  return Number(env.ORDER_LIMIT);\n}\n');
  write(`${repo}/src/limit.test.mjs`, testFile('[C1] the order limit comes from the ORDER_LIMIT setting', "{ ORDER_LIMIT: '25' }", 25));
  git('add', 'src/limit.mjs', 'src/limit.test.mjs');
  git('commit', '-qm', 'feat: read the order limit from ORDER_LIMIT');
  const first = git('rev-parse', 'HEAD');
  out = next();
  ok(runPrinted(commands(block(out, 'self-read')).find((c) => /sanad\.mjs self-read /.test(c)), { FOUND: 'none' }), 'self-read');

  // Before the first tests ran: the review is the usual one (--pin, not early).
  out = next();
  const before = commands(block(out, 'review')).find((c) => /review-brief\.mjs --pin/.test(c));
  assert.ok(before && !/ --early\b/.test(before), `no passing test run yet: the pin is the usual one\n${out}`);

  // The first tests through the evidence helper: a passing run recorded on this tree.
  ok(runPrinted(firstTests), 'the first tests through the evidence helper');
  out = next();
  const review = block(out, 'review');
  const pinLine = commands(review).find((c) => /review-brief\.mjs --pin --early /.test(c));
  assert.ok(pinLine, `the first tests passed on this commit: the review starts early\n${out}`);
  assert.ok(review.some((l) => /^ {2}EARLY REVIEW: the reviewers read the read-only copy of this commit, so write the remaining tests and the proofs now/.test(l)), review.join('\n'));
  assert.ok(!review.some((l) => /no edit while the reviewers read, test files included/.test(l)), 'the early review lets the remaining tests be written');
  assert.doesNotMatch(out, /RED-PROOF: PROVED/, 'no proof ran yet');
  const pinned = ok(runPrinted(pinLine), 'early pin');
  assert.match(pinned, /^EARLY: round 1 starts before the remaining tests and the proofs; they read the read-only copy/m, pinned);
  const pin = JSON.parse(fs.readFileSync(`${notes}/review-pin.json`, 'utf8')).pins[0];
  assert.equal(pin.commit, first);
  assert.equal(pin.early, true);
  assert.deepEqual(pin.seats, ['fresh eyes', 'other engine'], 'the early round keeps the seats of its size');
  assert.ok(pin.frozen && fs.existsSync(`${pin.frozen}/src/limit.mjs`), `the early round has a read-only copy: ${pin.frozen}`);

  // The LAST test is written after the pin: it does not exist in the commit the reviewers read.
  const LAST = 'src/limit-missing.test.mjs';
  assert.equal(spawnSync('git', ['cat-file', '-e', `${first}:${LAST}`], { cwd: repo, env, windowsHide: true }).status === 0, false, 'the last test is not in the pinned commit');
  write(`${repo}/${LAST}`, testFile('[C1] a missing ORDER_LIMIT gives NaN, read from the setting', '{}', 'NaN'));
  git('add', LAST);
  git('commit', '-qm', 'test: the missing setting');
  const last = git('rev-parse', 'HEAD');
  out = next();
  ok(runPrinted(commands(block(out, 'self-read')).find((c) => /sanad\.mjs self-read /.test(c)), { FOUND: 'none' }), 'self-read of the later commit');

  // While the early reviewers still read, the fix round sends them nothing yet.
  out = next();
  const waiting = block(out, 'fix-round');
  assert.ok(waiting.some((l) => /^ {2}the re-check waits: the early review of round 1 has not reported yet \(0 of 2\); once it has, whatever changed after its read goes back to it as a diff only/.test(l)), waiting.join('\n'));
  assert.ok(!commands(waiting).some((c) => /review-brief\.mjs --recheck/.test(c)), 'no re-check while the early review reads');

  // The two reviewers report on the pinned commit; then the later diff goes back to them as the re-check.
  const after = new Date(Date.parse(pin.at) + 2000);
  write(`${notes}/claude-fresh.md`, 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
  write(`${notes}/second-review.md`, 'RECOMMEND: PASS\n\nNOTES:\nnone\nEND NOTES\n\nNOT VERIFIED: none\n');
  for (const f of ['claude-fresh.md', 'second-review.md']) fs.utimesSync(`${notes}/${f}`, after, after);
  out = next();
  const reported = block(out, 'fix-round');
  assert.ok(!reported.some((l) => /the early review of round 1 has not reported yet/.test(l)), `once the early review reported, it waits no more\n${reported.join('\n')}`);
  // This walk has no session log, so the notes are not read here and the fix round names that instead of the re-check
  // (the step table's own test below shows the re-check line once the notes are read). The re-check is the same printed
  // brief command as the pin, with --recheck in place of --pin --early (steps.mjs brief()).
  const recheckLine = commands(reported).find((c) => /review-brief\.mjs --recheck /.test(c)) || pinLine.replace(' --pin --early ', ' --recheck ');
  assert.notEqual(recheckLine, pinLine);
  const rechecked = ok(runPrinted(recheckLine), 'recheck');
  assert.match(rechecked, new RegExp(`^RECHECK: round 2 · git diff ${first.slice(0, 12)} ${last.slice(0, 12)} · 1 file\\(s\\)`, 'm'), rechecked);
  const brief = fs.readFileSync(`${notes}/brief-recheck-2.md`, 'utf8');
  assert.match(brief, new RegExp(`Read only the change since the last review: \`git diff ${first} ${last}\``), brief);
  const files = brief.split('## Files the fix changed')[1].split('\n## ')[0];
  assert.match(files, new RegExp(`- ${LAST.replace(/\./g, '\\.')} \\(new in this fix: read the whole file\\)`), files);
  assert.doesNotMatch(files, /src\/limit\.mjs|src\/limit\.test\.mjs/, 'the reviewer gets only the later diff, never the commit it already read');
  const pins = JSON.parse(fs.readFileSync(`${notes}/review-pin.json`, 'utf8')).pins;
  assert.deepEqual(pins.map((p) => [p.kind, p.commit, Boolean(p.short)]), [['full', first, false], ['recheck', last, false]], 'the later diff is a re-check round of its own, read by the re-check reviewer, not a short check');
});

test('[1.5.0 44] the early start is read from the records only: a passing run on this tree, the own read, no proof yet, no pin yet', async () => {
  const { earlyStart, earlyReading, STEPS } = await stepsTable();
  assert.equal(typeof earlyStart, 'function', 'steps.mjs reads the early start');
  assert.equal(typeof earlyReading, 'function', 'steps.mjs reads an early review that still reads');
  const f = {
    lane: 'small', quick: null, pins: [], lastPin: null, pinAtHead: false, selfRead: 'h1',
    git: { head: 'h1', clean: true, ahead: 1 }, suite: { focused: { runId: 'r1' } }, proof: { done: false },
  };
  assert.equal(earlyStart(f), true);
  assert.equal(earlyStart({ ...f, suite: { focused: null } }), false, 'no passing test run on this tree');
  assert.equal(earlyStart({ ...f, selfRead: '' }), false, 'no own read of this commit');
  assert.equal(earlyStart({ ...f, git: { ...f.git, clean: false } }), false, 'uncommitted work');
  assert.equal(earlyStart({ ...f, pins: [{ kind: 'full' }] }), false, 'a review already read a commit');
  assert.equal(earlyStart({ ...f, quick: { words: 'go quick' } }), false, '"go quick" has no review');
  assert.equal(earlyStart({ ...f, proof: { done: true } }), false, 'the proof is done: the review is the usual one');
  const read = { lastPin: { kind: 'full', round: 1, early: true }, pinAtHead: false, reviewSeats: { need: 2, have: 1 } };
  assert.equal(earlyReading(read), true);
  assert.equal(earlyReading({ ...read, reviewSeats: { need: 2, have: 2 } }), false, 'reported: the re-check goes');
  assert.equal(earlyReading({ ...read, lastPin: { kind: 'full', round: 1 } }), false, 'a usual round keeps its fix round as it was');
  assert.equal(earlyReading({ ...read, pinAtHead: true }), false, 'nothing changed after the read');
  // The step table keeps one review step.
  assert.equal(STEPS.filter((s) => s.id === 'review').length, 1);
  // The fix round after an early round: while it reads, no re-check and the notes hold nothing; once it reported and its
  // notes are read with none open, the re-check of the later diff is printed, as after any round.
  const fix = STEPS.find((s) => s.id === 'fix-round');
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', size: 'small', sides: [{ name: 'app', cwd: '', test: 'node --test a.test.mjs', fixFiles: ['a.mjs'] }] };
  const facts = (seats, known) => ({
    lane: 'small', size: 'small', quick: null, switches: {}, has: { breaks: false }, riskSignals: [], testsOnly: false,
    pins: [{ kind: 'full', round: 1, early: true, commit: 'p1' }], lastPin: { kind: 'full', round: 1, early: true, commit: 'p1' }, pinAtHead: false,
    reviewSeats: seats, git: { head: 'h2', clean: true, ahead: 2 }, selfRead: 'h2', checks: { beforeProof: true },
    proof: { done: false }, proofLogs: [], suite: {}, notes: { known, all: [], open: [], recheckWait: [] },
  });
  const reading = fix.lines(c, facts({ need: 2, have: 0 }, false)).map((l) => l.text).join('\n');
  assert.match(reading, /the re-check waits: the early review of round 1 has not reported yet \(0 of 2\)/);
  assert.doesNotMatch(reading, /review-brief\.mjs --recheck|notes could not be read/);
  assert.match(reading, /red-proof\.mjs /, 'the proof of the remaining tests goes on while the early review reads');
  const done = fix.lines(c, facts({ need: 2, have: 2 }, true)).map((l) => l.text).join('\n');
  assert.match(done, /review-brief\.mjs --recheck /);
  assert.doesNotMatch(done, /has not reported yet/);
});
