// 2026-12-15 (owner, 1.5.0 item 48): "On a real task the change promised 'the password never appears in a log, a response
// or an error report'. … An outside reviewer then found the password in the final error text after the retries run out.
// … Rule, general for every task: the plan states the change's promises as plain lines … Each promise gets at least one
// test. For a promise about a value that must stay hidden or a rule that must always hold, the plan lists every path the
// value or the request travels … A path with no test is named 'not tested' at the plan stop. The preferred design is the
// one where the value does not travel at all. One reviewer gets only the final code and the list of promises … and has one
// job: break a promise. It runs beside the other reviewers. A broken promise blocks 'ready'. Test: a walk where the change
// holds a secret and has a retried job shows the path list at the plan stop with the 'retries run out' path on it; a walk
// where the promise-breaker finds a break blocks 'ready' (pr2-walk.test.mjs, [1.5.0 48]); page tests that the plan, the
// reviewer brief and the checklist say the rule."
// The tool reads the marks only, never what a promise means. The walk runs the real `sanad.mjs next` on a throwaway git
// repository with a home, a state folder, a temp folder and an empty git config of this test's own; no session id, no
// network, no time limit.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PATHS, readPromises, checkLines, notCheckedLine, readReport, breakerWhy, buildBreakerBrief, BREAKER_ROLE, launchBlock, promisesHash, breakerLaunch } from '../scripts/promises.mjs';
import { buildLaunch, buildRecheckLaunch } from '../scripts/review-brief.mjs';
import { PLAN_SHAPE, PLAN_HEADINGS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const plugin = path.join(here, '..', '..', '..');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-promises-')))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const HEAD = '# What this change promises\n';
const SECRET = '- [hidden] the SMTP password never appears in a log, a response or an error report | test: src/mail.test.mjs, the password test';
// Every path of the password, the retried job's failure paths to their end; the last failure after the retries is not tested.
const pathsOf = (mark = {}) => PATHS.map((name) => `  - path: ${name} | ${mark[name] || `test: src/mail.test.mjs, the ${name} case`}`).join('\n');
const SECRET_FILE = `${HEAD}${SECRET}\n${pathsOf({ 'retries run out': 'not tested', 'queue or job data': 'does not travel: the job holds the account id, the worker reads the password from the vault' })}\n- only the mail worker sends mail | test: src/mail.test.mjs, the sender test\n`;

test('[1.5.0 48] the promises are read by their marks only: no test, a missing path, a path under a plain promise and a bad mark are refused', () => {
  const dir = `${root}/unit`;
  fs.mkdirSync(dir, { recursive: true });
  let r = readPromises(dir);
  assert.equal(r.exists, false);
  assert.match(r.errors[0], /the plan states no promises/);
  write(`${dir}/promises.md`, `${HEAD}- the password never appears in a log\n`);
  assert.match(readPromises(dir).errors.join('\n'), /P1 needs one " \| test: <the test that proves it>"/);
  write(`${dir}/promises.md`, `${HEAD}${SECRET}\n${pathsOf().split('\n').filter((l) => !/retries run out/.test(l)).join('\n')}\n`);
  assert.match(readPromises(dir).errors.join('\n'), /P1 \[hidden\] has no path line for: retries run out/, 'a hidden value must name the last failure after the retries');
  write(`${dir}/promises.md`, `${HEAD}- only the mail worker sends mail | test: src/mail.test.mjs, the sender test\n  - path: logs | not tested\n`);
  assert.match(readPromises(dir).errors.join('\n'), /line 3 is a path line with no \[hidden\] or \[always\] promise above it/);
  write(`${dir}/promises.md`, `${HEAD}${SECRET}\n${pathsOf({ timeout: 'maybe later' })}\n`);
  assert.match(readPromises(dir).errors.join('\n'), /P1: line \d+ must be "  - path: <where> \| test: <the test>", "\| not tested" or "\| does not travel: <why>"/);
  write(`${dir}/promises.md`, `What it promises\n${SECRET}\n${pathsOf()}\n`);
  assert.match(readPromises(dir).errors.join('\n'), /its first line must be "# What this change promises"/);
  // Read plainly: a path with no test is named, never refused.
  write(`${dir}/promises.md`, SECRET_FILE);
  r = readPromises(dir);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.promises.map((p) => [p.n, p.kind]), [[1, 'hidden'], [2, 'plain']]);
  assert.deepEqual(r.untested, [{ n: 1, name: 'retries run out' }]);
  const out = checkLines(dir, { plan: true });
  assert.equal(out.ok, true);
  assert.equal(out.out[0], 'PROMISES: 2 promises, each with its test; 1 must stay hidden or always hold, with 10 path(s): 8 tested, 1 not tested, 1 the value does not travel');
  assert.ok(out.out.includes('PROMISE PATH NOT TESTED: P1 retries run out — the plan stop names it under NOT CHECKED; add its test, or the owner accepts it'), out.out.join('\n'));
  assert.ok(out.out.includes('PROMISES: the preferred design is the one where the hidden value does not travel at all'), out.out.join('\n'));
  assert.equal(notCheckedLine(dir), 'promise paths with no test: retries run out');
});

test('[1.5.0 48] the promise breaker\'s report counts only for the final tree: none, unfinished, another tree and a break hold "ready"; a held report does not', () => {
  const dir = `${root}/report`;
  const tree = 'a'.repeat(40);
  assert.equal(breakerWhy(dir, tree), '', 'no promises.md: nothing waits (an older task keeps working)');
  write(`${dir}/promises.md`, SECRET_FILE);
  // Round 3 (family 5): "ready" reads only the receipt `promises.mjs run` writes; the report text is read by run itself.
  assert.match(breakerWhy(dir, tree, { repo: '/r', base: 'origin/main' }), /^the promise breaker has not reported \(no receipt of its run\): run it beside the reviewers: node "\S+promises\.mjs" run --notes "\S+" --repo "\/r" --base "origin\/main" \(Bash, run_in_background\)$/);
  write(`${dir}/promise-breaker.md`, 'I looked at the code.\n');
  assert.equal(readReport(dir, tree).state, 'broken');
  // 2026-12-16 (Codex review PR 113, family 5): the tree line names the tree AND the sha256 of promises.md, and only the
  // exact report counts. Round 2: a report of any other shape counts as broken (there is no "unfinished" any more).
  const sha = promisesHash(dir);
  assert.match(sha, /^[0-9a-f]{64}$/);
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${tree} ${sha}\n`);
  assert.equal(readReport(dir, tree).state, 'broken', 'a tree line with no verdict is not the exact report');
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${tree}\nPROMISES: none broken\n`);
  assert.equal(readReport(dir, tree).state, 'broken', 'a tree line without the promises hash is not the exact report');
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${'b'.repeat(40)} ${sha}\nPROMISES: none broken\n`);
  assert.equal(readReport(dir, tree).state, 'other tree');
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${tree} ${'c'.repeat(64)}\nPROMISES: none broken\n`);
  assert.equal(readReport(dir, tree).state, 'other promises', 'a report on other promises holds none of these');
  assert.notEqual(breakerWhy(dir, tree), '');
  write(`${dir}/promise-breaker.md`, `\`\`\`\nPROMISES TREE: ${tree} ${sha}\nPROMISE BROKEN: P1 | src/mail.mjs:14 | after the last retry the error text holds the job's data with the password\nPROMISES: none broken\n\`\`\`\n`);
  assert.equal(readReport(dir, tree).state, 'broken', 'a break beside a verdict line counts as broken');
  assert.notEqual(breakerWhy(dir, tree), '', 'and it holds "ready"');
  write(`${dir}/promise-breaker.md`, `\`\`\`\nPROMISES TREE: ${tree} ${sha}\nPROMISE BROKEN: P1 | src/mail.mjs:14 | after the last retry the error text holds the job's data with the password\n\`\`\`\n`);
  assert.equal(readReport(dir, tree).state, 'broken');
  write(`${dir}/promise-breaker.md`, `\`\`\`\nPROMISES TREE: ${tree} ${sha}\nPROMISES: none broken\n\`\`\`\n`);
  assert.equal(readReport(dir, tree).state, 'held');
  assert.notEqual(breakerWhy(dir, tree), '', 'the held report text alone, with no receipt of a run, holds "ready"');
  // The receipt of a run (as runBreaker writes it) decides: held on this tree and these promises, or broken with its lines.
  const receipt = (r) => write(`${dir}/promise-breaker-receipt.json`, JSON.stringify({ tree, sha, at: '2026-12-16T10:00:00.000Z', exit: 0, breaks: [], ...r }));
  receipt({ state: 'held' });
  assert.equal(breakerWhy(dir, tree), '');
  receipt({ state: 'held', tree: 'b'.repeat(40) });
  assert.match(breakerWhy(dir, tree), /the promise breaker's run was for another tree \(bbbbbbbbbb\), not this one/);
  receipt({ state: 'held', sha: 'c'.repeat(64) });
  assert.match(breakerWhy(dir, tree), /read other promises/);
  receipt({ state: 'broken', breaks: ['PROMISE BROKEN: P1 | src/mail.mjs:14 | after the last retry the error text holds the job\'s data with the password'] });
  assert.match(breakerWhy(dir, tree), /^the promise breaker's run on this tree counts as broken \(PROMISE BROKEN: P1 \| src\/mail\.mjs:14 \| .*\): fix each break with a test, commit, and run it again/);
});

test('[1.5.0 48] the launch file runs the promise breaker beside the reviewers, first round and re-check; none without promises', () => {
  const dir = `${root}/launch`;
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, SANAD_STATE_DIR: `${root}/launch-state`, SANAD_CODEX_HOME: `${root}/no-codex-home`, SANAD_ACCOUNT_MODELS: 'opus,sonnet' };
  const args = { brief: `${dir}/brief.md`, fresh: `${dir}/brief-fresh.md`, repo: '/r', branch: 'b', size: 'small', env, base: 'origin/main' };
  assert.doesNotMatch(buildLaunch(args), /Promise breaker/, 'no promises: no breaker');
  assert.deepEqual(launchBlock({ repo: '/r', notes: dir, base: 'origin/main', env }), []);
  write(`${dir}/promises.md`, SECRET_FILE);
  const plan = buildLaunch(args);
  assert.match(plan, /^## Promise breaker — Bash, run_in_background, beside the reviewers above$/m, plan);
  // Round 3 (family 5): one command writes the brief, runs the breaker and keeps the receipt "ready" reads.
  assert.match(plan, /^node "\S+promises\.mjs" run --notes "\S+\/launch" --repo "\/r" --base "origin\/main" --engine claude$/m, plan);
  const launch = breakerLaunch({ repo: '/r', notes: dir, env });
  assert.match(launch, /^cd "\/r" && claude -p --plugin-dir "\S+" --agent sanad:second-reviewer --permission-mode plan "You are the PROMISE BREAKER\. Read and follow only the brief at \S+\/promise-breaker-brief\.md\./, launch);
  assert.match(launch, /> "\S+\/promise-breaker\.md" 2> /, 'its report is the file run reads');
  assert.ok(plan.indexOf('## Promise breaker') > plan.indexOf('## Fresh eyes'), 'after the reviewers, in the same file');
  const recheck = buildRecheckLaunch({ brief: `${dir}/brief-recheck-2.md`, repo: '/r', round: 2, risk: {}, files: [], env, base: 'origin/main' });
  assert.match(recheck, /^## Promise breaker — Bash, run_in_background, beside the reviewers above$/m, 'it runs again on the commit after a fix\n' + recheck);
  const codex = breakerLaunch({ repo: '/r', notes: dir, engine: 'codex', env });
  assert.match(codex, /codex exec -s read-only .* -o "\S+\/promise-breaker\.md"/, codex);
});

test('[1.5.0 48] the promise breaker\'s brief holds the role, the final tree, the promises and the change: not the notes, the fixes or the other reviews', () => {
  const repo = `${root}/brief-repo`, notes = `${root}/brief-notes`;
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/brief-gitconfig` } }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  fs.writeFileSync(`${root}/brief-gitconfig`, '');
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com'); git('config', 'core.autocrlf', 'false');
  write(`${repo}/src/mail.mjs`, 'export const send = (job) => job.to;\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'fix/mail');
  write(`${repo}/src/mail.mjs`, 'export const send = (job) => { throw new Error(`gave up on ${job.to}`); };\n');
  git('add', '-A'); git('commit', '-qm', 'fix: retry the mail');
  write(`${notes}/promises.md`, SECRET_FILE);
  write(`${notes}/claude-fresh.md`, 'RECOMMEND: PASS\n\nNOTES:\nOTHER-REVIEW-TEXT\nEND NOTES\n');
  write(`${notes}/notes.md`, 'NOTE 1: fixed — FIX-LIST-TEXT\n');
  const run = (args) => spawnSync(process.execPath, [path.join(scripts, 'promises.mjs'), ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: `${root}/brief-state`, SANAD_CODEX_HOME: `${root}/no-codex-home`, SANAD_ACCOUNT_MODELS: 'opus,sonnet' } });
  const r = run(['brief', '--notes', notes, '--repo', repo, '--base', 'main']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tree = git('rev-parse', 'HEAD^{tree}');
  assert.match(r.stdout, new RegExp(`^PROMISE BREAKER BRIEF: \\S+/promise-breaker-brief\\.md · tree ${tree}$`, 'm'), r.stdout);
  const brief = fs.readFileSync(`${notes}/promise-breaker-brief.md`, 'utf8');
  assert.ok(brief.startsWith(BREAKER_ROLE), brief);
  assert.match(brief, /You have one job: break a promise\./);
  assert.match(brief, /retries run out/);
  // 2026-12-16 (Codex review PR 113, family 5): the tree line the breaker copies names the promises' sha256 too.
  assert.ok(brief.includes(`PROMISES TREE: ${tree} ${promisesHash(notes)}`), brief);
  assert.ok(brief.includes(SECRET), 'the promises, as the plan states them');
  assert.ok(brief.includes('+export const send = (job) => { throw new Error(`gave up on ${job.to}`); };'), 'the change, whole');
  assert.doesNotMatch(brief, /OTHER-REVIEW-TEXT|FIX-LIST-TEXT/, 'not the other reviews, not the notes or the fixes');
  // Only the final commit: uncommitted work is refused.
  write(`${repo}/src/mail.mjs`, 'export const send = () => 1;\n');
  const dirty = run(['brief', '--notes', notes, '--repo', repo, '--base', 'main']);
  assert.equal(dirty.status, 1);
  assert.match(dirty.stdout, /^PROMISE BREAKER: refused — the work tree has uncommitted or untracked work/m);
  assert.equal(buildBreakerBrief({ repo: '/r', tree: 't', range: 'a HEAD', promisesText: SECRET_FILE, diff: '' }).includes('- no change in git yet'), true);
});

// --- the walk: the real `sanad.mjs next`, a change that holds a secret and has a retried job, up to the first code step.
const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^GIT_(?:AUTHOR|COMMITTER)_|^EMAIL$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
}
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '');
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`, SANAD_CODEX_HOME: `${root}/no-codex-home`,
});

test('[1.5.0 48] walk: a change that holds a secret and has a retried job shows the path list at the plan stop, with "retries run out" on it', () => {
  const repo = `${root}/mailer`, notes = `${root}/notes-mailer`;
  const tool = (script, args) => {
    const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
  };
  const ok = (r, what) => { assert.equal(r.code, 0, `${what}\n${r.out}`); return r.out; };
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`); };
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'base', repo], { env, windowsHide: true }).status, 0);
  git('config', 'user.name', 'Walk Owner'); git('config', 'user.email', 'owner@example.com');
  git('config', 'core.autocrlf', 'false'); git('config', 'sanad.suiteInCi', 'yes'); git('config', 'sanad.engine', 'claude');
  write(`${repo}/package.json`, '{ "name": "mailer", "type": "module" }\n');
  write(`${repo}/src/mail.mjs`, 'export async function sendMail(job, smtp) {\n  return smtp.send(job.to, job.body);\n}\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'fix/mail-retry');
  const next = () => ok(tool('sanad.mjs', ['next', '--repo', repo, '--notes', notes]), 'next');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'src/mail.mjs', '--', 'node', '--test', 'src/mail.test.mjs']), 'start');
  next();
  write(`${notes}/ticket-text.md`, 'A failed mail send is retried three times. The SMTP password never appears in a log, a response or an error report.\n');
  write(`${notes}/design.md`, 'sendMail retries three times, then fails with a plain error.\nThe job holds the account id; the worker reads the password from the vault.\nNo new file.\nNOT: the password in the job — any place that prints the job would leak it\n');
  ok(tool('sanad.mjs', ['start', '--repo', repo, '--notes', notes, '--names', 'sendMail']), 'start --names');
  // The seeded check lines repeat the ticket; the plan needs the result that proves each (2026-12-20, Codex attack on PR 117).
  const seeded = fs.readFileSync(`${notes}/check.md`, 'utf8');
  write(`${notes}/check.md`, seeded.replace('A failed mail send is retried three times.', 'With a mail server that always refuses, send is called four times').replace('The SMTP password never appears in a log, a response or an error report.', 'After the last failure no log line, answer or report holds the password'));
  write(`${notes}/siblings-report.md`, 'SIBLINGS: none\nSAME JOB: none\nDESIGN: agree — one place sends mail\n');
  ok(tool('siblings.mjs', ['--record', `${notes}/siblings-report.md`, '--notes', notes]), 'second look record');
  assert.match(next(), /^STEP places-closed /m);
  ok(tool('places.mjs', ['--close', `${notes}/places.md`, '--set', 'name:sendMail=C1']), 'places close');
  const plan = next();
  assert.match(plan, /^STEP size /m, plan);
  // The plan's shape asks for the promises and every path of a hidden value, with the failure paths to their end.
  assert.match(plan, /^ {2}5\. WHAT THIS CHANGE PROMISES: each promise as a plain line .*first failure, each retry, retries run out, timeout, crash.*a path with no test is named "not tested" at the plan stop/m, plan);
  assert.match(plan, /^ {2}write the promises in \S+\/promises\.md: first line "# What this change promises"/m, plan);
  const check = plan.split(/\r?\n/).find((l) => /promises\.mjs"? check --notes \S+ --plan$/.test(l));
  assert.ok(check, plan);
  ok(tool('sanad.mjs', ['size', '--repo', repo, '--notes', notes, '--files', 'src/mail.mjs', '--names', 'sendMail']), 'size');
  ok(tool('plan-places.mjs', ['--save', '--notes', notes, '--repo', repo]), 'plan places save');
  write(`${notes}/rests-on.md`, '# What this change rests on\n- [rests on it] the vault gives the worker the password by account id | checked: src/vault.mjs, the only reader\n');
  // No promises yet: the task stops before any code.
  let out = next();
  assert.match(out, /^STEP promises /m, out);
  assert.match(out, /STOP before any code: the promises are missing or do not read plainly/, out);
  assert.doesNotMatch(out, /^STEP (?:tests-fix|commit|proof|review) /m, 'no code step without the promises');
  // The planner's promises: the password, every path, the last failure after the retries not tested yet.
  write(`${notes}/promises.md`, SECRET_FILE);
  const listed = ok(tool('promises.mjs', ['check', '--notes', notes, '--plan']), 'promises check --plan');
  for (const name of PATHS) assert.match(listed, new RegExp(`^ {4}path: ${name} \\| `, 'm'), `the path list names ${name}\n${listed}`);
  assert.match(listed, /^ {4}path: retries run out \| not tested$/m, listed);
  assert.match(listed, /^PROMISE PATH NOT TESTED: P1 retries run out — the plan stop names it under NOT CHECKED/m, listed);
  // The plan stop: NOT CHECKED names the path, in plain words; the full plan file holds the whole path list.
  // 2026-12-16 (Codex review PR 113, family 22): plan.md holds each of the seven headings once, with text under it.
  write(`${notes}/plan.md`, PLAN_HEADINGS.map((h) => `## ${h}\n${h === 'TASK' ? '"A failed mail send is retried three times."' : `${h.toLowerCase()} in plain words`}\n`).join('\n'));
  write(`${notes}/plan-short.md`, '## WHAT I WILL DO\n- retry a failed mail three times, without the password in the job\n## WHAT CAN STOP IT\n## WHAT BREAKS ON DEPLOY\n## NOT CHECKED\n- whether the vault answers within the timeout\n## ADDED BY ME (NEEDS YOUR YES)\n## MY RECOMMENDATIONS\n');
  const shown = ok(tool('plan-stop.mjs', ['show', '--notes', notes]), 'plan-stop show').trimEnd().split(/\r?\n/);
  const at = shown.indexOf('NOT CHECKED');
  // 1.6.5 item 10: each line under a heading is a "- " line.
  assert.deepEqual(shown.slice(at, at + 3), ['NOT CHECKED', '- promise paths with no test: retries run out', '- whether the vault answers within the timeout'], shown.join('\n'));
  const full = fs.readFileSync(`${notes}/plan-full.md`, 'utf8');
  assert.match(full, /^ {2}- path: retries run out \| not tested$/m, full);
  assert.match(full, /^ {2}- path: queue or job data \| does not travel: /m, full);
  // With the promises read plainly, the task goes on to the code.
  out = next();
  assert.match(out, /^STEP tests-fix /m, out);
});

test('[1.5.0 48] pages: the plan, the reviewer brief, the checklist and the loop say the rule', () => {
  const shape = PLAN_SHAPE.join('\n');
  assert.match(shape, /WHAT THIS CHANGE PROMISES: each promise as a plain line \("X never appears in Y", "only Z may do W"\), each with at least one test/);
  assert.match(shape, /memory, queue or job data, logs, error reports, responses, and each failure path to its end \(first failure, each retry, retries run out, timeout, crash\)/);
  assert.match(shape, /The preferred design is the one where the value does not travel at all/);
  assert.match(shape, /the promise breaker, gets only the final code and these promises, runs beside the other reviewers, and a broken promise blocks "ready"/);
  assert.match(BREAKER_ROLE, /You get only the final code and the change's promises: not the notes, not the list of fixes, not the other reviews\. You have one job: break a promise\./);
  assert.match(BREAKER_ROLE, /retries run out/);
  const ref = path.join(plugin, 'skills', 'sanad', 'reference');
  const checklist = fs.readFileSync(path.join(ref, 'review-checklist.md'), 'utf8');
  assert.match(checklist, /^- `PROMISES:` each promise the change makes .* retries run out, timeout, crash\)\. A path where the promise breaks is a `Blocker`; a promise or a path with no test is a `Gap`/m);
  assert.match(checklist, /The promise breaker gets only the final code and the promises, and a broken promise holds "ready"\./);
  const rare = fs.readFileSync(path.join(ref, 'loop-rare-cases.md'), 'utf8');
  assert.match(rare, /^## Promises \(loop\.md Step 1, item 8; Step 3\.5, item 3\)$/m);
  assert.match(rare, /A path with no test is named "not tested" at the plan stop/);
  assert.match(rare, /One reviewer, the promise breaker, gets only the final code and the list of promises: not the notes, not the list of fixes, not the other reviews\. Its one job is to break a promise\. It runs beside the other reviewers/);
  assert.match(rare, /A broken promise, or no report for the final tree, holds "ready"/);
  const loop = fs.readFileSync(path.join(ref, 'loop.md'), 'utf8');
  assert.match(loop, /`WHAT THIS CHANGE PROMISES:` \(`promises\.mjs check`\)/);
  assert.match(loop, /Also the promise breaker \(rare cases, Promises\)\./);
});
