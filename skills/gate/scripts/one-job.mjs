#!/usr/bin/env node
// one-job.mjs — one job per PR (user rule 2026-11-15: "small prs all the time and each prs one thing";
// "some pr can not be 400 and its one job").
//
// A change over about 400 logic lines or 30 code files is named here: the user answers "Keep it as one job?" (no: split
// it) on the end list (2026-12-12: no stop in the middle of a task; the work goes on as one job meanwhile, and
// pre-review.mjs oneJobView saves that safe default as the builder's decision).
// Tests, texts, styles and generated files do not count (size-check.mjs counts the rest). A keep is saved on the
// branch with the user's exact words, and the PR text then needs a `One job:` line (check-pr-body.mjs). It is a
// question, never a size: the risk size does not change.
//
// Usage: node one-job.mjs [--repo <path>] [--base <ref>]                         check the change
//        node one-job.mjs [--repo <path>] --keep "<the user's exact words>"      save a keep for this branch
//   --base defaults to origin/<sanad.integration | staging>. --transcript <log>: the session log that holds the owner's
//   words (default: the repository's newest session). A reply (under 8 characters, or a plain yes/no word) counts only as
//   his plain yes to Sanad's own saved yes/no question (notes.mjs ownerApproval, 2026-12-16 Codex review PR 113, family 28).
// Exit 0: under the line, or kept. 1: over the line and not kept (pre-review.mjs turns it into a pass with the safe
// default saved; it is no question now). 2: usage error.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain, runMain } from './is-main.mjs';
import { sizeTask } from './size-check.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `one-job.mjs — one job per PR: a change over about 400 logic lines or 30 code files is named, or kept with the user's words.
Usage: node one-job.mjs [--repo <path>] [--base <ref>]                       check the change
       node one-job.mjs [--repo <path>] --keep "<the user's exact words>"   save a keep for this branch
--base defaults to origin/<sanad.integration | staging>; --transcript <log> names the session log that holds the owner's words.
Exit 0: under the line, or kept. 1: over the line and not kept. 2: usage error.
Example: node {script} --repo /work/shop --base origin/develop`);

export const MAX_LINES = 400;
export const MAX_FILES = 30;
const KEY = 'sanadOneJob';
const ONE_JOB_QUESTION = 'Keep it as one job?';

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function gitOr(repo, args) {
  try { return git(repo, args); } catch { return ''; }
}

// The user's saved words for this branch, or '' (also outside a repository or on a detached head).
export function keptWords(repo) {
  const branch = gitOr(repo, ['branch', '--show-current']);
  return branch ? gitOr(repo, ['config', '--get', `branch.${branch}.${KEY}`]) : '';
}

export function keep(repo, words) {
  const said = String(words || '').trim();
  // 2026-12-12 (owner, PR 2 FAST PATH item 5: "Accept the owner's short reply"): one word ("keep", "ok") is enough.
  if (!said) throw new Error('--keep needs the user\'s own words');
  const branch = gitOr(repo, ['branch', '--show-current']);
  if (!branch) throw new Error('not on a branch: a keep is saved per branch');
  git(repo, ['config', `branch.${branch}.${KEY}`, said]);
  return branch;
}

// 2026-12-12 (owner, PR 2 FAST PATH item 5: "No question in the middle of a task: questions come at the plan stop
// only"): the size is known only after the code, so the question is no stop any more. The safe default is to keep the
// work as one job (nothing is lost; the PR is a draft, and a split can still be made before it is merged). pre-review.mjs
// (oneJobView) records it as the builder's choice, and the owner answers "Keep it as one job?" (no: split it) on the end
// list. Exit 1 stays the signal "over the line, not kept" that pre-review reads.
export function verdict({ lines, codeFiles }, kept) {
  const measure = `${lines} logic lines in ${codeFiles} code files`;
  if (lines <= MAX_LINES && codeFiles <= MAX_FILES) return { code: 0, text: `ONE JOB: ${measure}` };
  if (kept) return { code: 0, text: `ONE JOB: ${measure}, kept as one job — the user: "${kept}". The PR text needs a "One job:" line.` };
  return {
    code: 1,
    text: `ONE JOB: ${measure}, over about ${MAX_LINES} lines or ${MAX_FILES} files. Not asked now (no question in the middle of a task): ` +
      `the work goes on as one job by default. ` +
      // 2026-12-16 (owner, 1.5.0 item 29): his short reply ("ok") keeps it only as his yes to the question saved for one-job.
      // 2026-12-17 (Codex review PR 113, round 4): the question asked is the one saved, word for word; a no, or "split it",
      // splits it.
      `END LIST: ask the user "${ONE_JOB_QUESTION}" with the other end-list questions. Keep → node one-job.mjs --keep "<the user's exact words>"; no or split → show the PR plan. ` +
      `A short reply counts as his yes to that question saved first: notes.mjs ask-yn --question "${ONE_JOB_QUESTION}" --for one-job --notes <notes>.`,
  };
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!['--repo', '--base', '--keep', '--transcript'].includes(k) || argv[i + 1] === undefined) throw new Error('Unknown or empty option: ' + k);
    o[k.slice(2)] = argv[i + 1];
  }
  if (o.keep !== undefined && o.base) throw new Error('--keep and --base do not go together');
  return o;
}

async function main(argv) {
  const o = args(argv);
  const repo = path.resolve(git(path.resolve(o.repo || '.'), ['rev-parse', '--show-toplevel']));
  if (o.keep !== undefined) {
    // Review F8 (2026-12-12): short words (under 8 characters, "ok", "keep") are checked in this repository's session
    // (notes.mjs shortWordsRefusal); longer words as before. 2026-12-16 (Codex review PR 113, family 28): a reply counts
    // only as the owner's plain yes to Sanad's own saved yes/no question ("Keep it as one job?"); "no", "keep" or a yes to
    // no saved question is not sure: nothing is saved.
    const { shortWordsRefusal } = await import('./notes.mjs');
    const why = shortWordsRefusal(o.keep, { repo, transcript: o.transcript, for: 'one-job' });
    if (why) throw new Error(`--keep not saved: ${why}`);
    const branch = keep(repo, o.keep);
    process.stdout.write(`ONE JOB: kept as one job on ${branch} — the user: "${o.keep.trim()}"\n`);
    return 0;
  }
  const base = o.base || 'origin/' + (gitOr(repo, ['config', '--get', 'sanad.integration']) || 'staging');
  const r = verdict(sizeTask({ repo, base }), keptWords(repo));
  process.stdout.write(r.text + '\n');
  return r.code;
}

if (isMain(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), (error) => {
    process.stderr.write('ONE JOB: ' + error.message + '\nUsage: node one-job.mjs [--repo <path>] [--base <ref>] | [--repo <path>] --keep "<the user\'s exact words>"\n');
    process.exitCode = 2;
  });
}
