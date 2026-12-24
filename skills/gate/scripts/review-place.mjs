#!/usr/bin/env node
// review-place.mjs — where a PR review's heavy work runs: the second PC, or this PC inside its limits.
//
// 2026-12-15 (owner, 1.6.0 item 6): "The review uses the second PC from the start when the owner's setting allows the bot
// to use it and it answers. It starts no containers and no heavy run on the owner's PC then. When the second PC is not
// allowed or does not answer, the work runs on the owner's PC inside the one-PC core limit and the heavy-job lock, and one
// line says so." On 2026-12-15 a review started Docker on the owner's PC while a second PC was free and allowed.
//
// Whether the second PC is allowed is scripts/remote/second-pc.mjs secondPc(), unchanged: in a bot session, the owner's
// typed "the bot may use the second PC" (by 'bot-setting'); in any other session, his own words for this task. Whether it
// answers is one ssh call that cannot wait for a password (BatchMode). The answer is read once, at the start of the review.
//
//   node review-place.mjs where [--repo <worktree>] [--json]     prints the PLACE: line
//   node review-place.mjs run [--repo <worktree>] -- <command>   on this PC: the command under the core limit and the
//        heavy-job lock (test-machine-lock.mjs runHeld); with the second PC in use: refused, exit 4, nothing runs here
// Exit 0: done (run: the command's own code). 2: a wrong call. 4: a heavy run refused on this PC.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { secondPc } from '../../../scripts/remote/second-pc.mjs';
import { coreLimit } from './cores.mjs';
import { isMain } from './is-main.mjs';
import { realSshInTest } from './test-ssh.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `review-place.mjs — where a PR review's heavy work runs: the second PC, or this PC inside its limits.
Usage: node review-place.mjs where [--repo <worktree>] [--json]     prints where the heavy work runs
       node review-place.mjs run [--repo <worktree>] -- <command>   on this PC: the command under the core limit and the heavy-job lock
Exit 0: done (run: the command's own code). 2: a wrong call. 4: a heavy run refused on this PC (the second PC is in use).
Example: node {script} where --repo /work/review/pr-77`);

/** The default check that the second PC answers: one ssh call that never waits for a password. */
export function sshAnswers(host) {
  if (realSshInTest()) return false;   // 2026-12-22 (owner, 1.6.5): no test touches the real second PC
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'exit 0'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], timeout: 30000 });
  return !r.error && r.status === 0;
}

/**
 * Where the review's heavy work runs. { where: 'second-pc', host, by, line } or { where: 'this-pc', host: '', why,
 * cores, total, line }. `probe(host)`: true when the second PC answers (tests hand their own; default sshAnswers).
 */
export function reviewPlace({ top = process.cwd(), env = process.env, notes, probe = sshAnswers, pc } = {}) {
  let p = pc;
  if (!p) { try { p = secondPc(top, { notes, env }); } catch { p = { on: false, host: '', why: 'no-setting' }; } }
  let why;
  if (p.on) {
    let answers = false;
    try { answers = probe(p.host) === true; } catch { answers = false; }
    if (answers) {
      const by = p.by === 'bot-setting' ? 'allowed by the owner\'s standing setting for bot sessions' : p.by === 'default' ? 'used by default (1.6.4 item 6)' : 'asked for by the owner in this task';
      return { where: 'second-pc', host: p.host, by: p.by || 'owner-words', line: `PLACE: second PC (${p.host}) — ${by}; it answered. Tests, builds, proofs and services run there; no container and no heavy run starts on this PC` };
    }
    why = `the second PC (${p.host}) did not answer`;
  } else if (p.why === 'no-setting') why = 'no second PC is set';
  else if (p.why === 'owner-off') why = `the owner said not to use the second PC (${p.host}) in this task`;
  else why = `the second PC (${p.host}) is not allowed for this review (in a bot session the owner's setting is off; in any other session there is no task for this work folder)`;
  const limit = coreLimit({ cwd: top, env, here: true });
  return { where: 'this-pc', host: '', why, cores: limit.cores, total: limit.total, line: `PLACE: this PC — ${why}; heavy runs use at most ${limit.cores} of ${limit.total} cores and wait for the heavy-job lock (one at a time)` };
}

/**
 * Runs one heavy command where the place allows. This PC: the core limit and the heavy-job lock (runHeld), with the second
 * PC never counted (SANAD_SUITES=here). Second PC in use: nothing runs here; returns 4 and says where it goes instead.
 * 2026-12-16 (Codex review of PR 114, family 52): the command runs in the reviewed worktree `top` (--repo), never in the
 * caller's folder: runHeld starts it in this process's folder, so that folder becomes `top` first.
 * 2026-12-16 (Codex check s114): the folder is the whole process's, and runHeld waits for the heavy-job lock before it
 * starts the command, so two runs at once moved each other's folder. Runs of this process now go one at a time (the
 * heavy-job lock lets only one run anyway); each sets its folder, runs, and puts the caller's folder back.
 */
let queue = Promise.resolve();
export function runAtPlace(place, words, opts = {}) {
  const mine = queue.then(() => runOne(place, words, opts));
  queue = mine.catch(() => {});
  return mine;
}
async function runOne(place, words, { top = process.cwd(), say = (l) => process.stderr.write(l + '\n'), env = process.env, runHeld } = {}) {
  if (place.where === 'second-pc') {
    say(`PLACE: refused on this PC — the second PC (${place.host}) is in use for this review; run the command there (evidence.mjs or red-proof.mjs send it), never here`);
    return 4;
  }
  say(place.line);
  env.SANAD_SUITES = 'here';
  const run = runHeld || (await import('./test-machine-lock.mjs')).runHeld;
  const before = process.cwd();
  process.chdir(top);
  try { return await run(words, { say, tool: 'review' }); } finally { try { process.chdir(before); } catch { /* the caller's folder is gone */ } }
}

export const USAGE = 'usage: review-place.mjs where [--repo <worktree>] [--json]\n       review-place.mjs run [--repo <worktree>] -- <command>';

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const dash = argv.indexOf('--');
  const head = dash < 0 ? argv.slice(1) : argv.slice(1, dash);
  const ri = head.indexOf('--repo');
  const top = path.resolve(ri >= 0 && head[ri + 1] ? head[ri + 1] : process.cwd());
  if (cmd === 'where') {
    const p = reviewPlace({ top });
    process.stdout.write((head.includes('--json') ? JSON.stringify(p) : p.line) + '\n');
  } else if (cmd === 'run' && dash > 0 && argv.length > dash + 1) {
    process.exitCode = await runAtPlace(reviewPlace({ top }), argv.slice(dash + 1), { top });
  } else { process.stderr.write(USAGE + '\n'); process.exitCode = 2; }
}
