#!/usr/bin/env node
// pr-link.mjs — the browser link that opens a pull request, for a machine without the GitHub CLI (gh).
//
// 2026-12-11 (owner, any machine): "The GitHub CLI is optional: without it Sanad works and gives the developer the link
// at the PR step." The link is GitHub's compare page of the branch against its base, with the PR form open
// (`?expand=1`). The developer sets it to draft there. It prints and decides nothing.
//
//   node pr-link.mjs --repo <path> --base <branch> [--branch <branch>] [--remote <name>]
//   exit 0: the link · 1: the remote is not a GitHub repository, or the branch is unknown · 2: a wrong call
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `pr-link.mjs — the browser link that opens a pull request, for a machine without the GitHub CLI (gh).
Usage: node pr-link.mjs --repo <path> --base <branch> [--branch <branch>] [--remote <name>]
Exit 0: the link. 1: the remote is not a GitHub repository, or the branch is unknown. 2: a wrong call.
Example: node {script} --repo /work/shop --base develop`);

/** owner, repo and host of a GitHub remote URL (https, ssh or scp form), or null. */
export function githubRepo(url) {
  const s = String(url || '').trim();
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/\s]+@)([^/:\s]+)(?::\d+)?[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(s);
  // GitHub itself, a GitHub Enterprise Server host (github.<company>…) or GitHub Enterprise Cloud (<company>.ghe.com).
  if (!m || !(/(^|\.)github\./i.test(m[1]) || /(^|\.)ghe\.com$/i.test(m[1]))) return null;
  // ssh.github.com is GitHub's ssh-over-443 host; the web pages are on github.com.
  const host = /^ssh\.github\.com$/i.test(m[1]) ? 'github.com' : m[1].toLowerCase();
  return { host, owner: m[2], repo: m[3] };
}

const segments = (branch) => String(branch).split('/').map(encodeURIComponent).join('/');

/** The compare link that opens the pull request form. */
export function prLink({ host, owner, repo }, base, branch) {
  return `https://${host}/${owner}/${repo}/compare/${segments(base)}...${segments(branch)}?expand=1`;
}

function git(repo, args) {
  try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim(); }
  catch { return ''; }
}

export function main(argv, print = (l) => process.stdout.write(l + '\n'), err = (l) => process.stderr.write(l + '\n')) {
  const o = { repo: '.', base: '', branch: '', remote: 'origin' };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!['--repo', '--base', '--branch', '--remote'].includes(k) || v === undefined || v === '') {
      err('usage: node pr-link.mjs --repo <path> --base <branch> [--branch <branch>] [--remote <name>]');
      return 2;
    }
    o[k.slice(2)] = v;
  }
  if (!o.base) { err('usage: node pr-link.mjs --repo <path> --base <branch> [--branch <branch>] [--remote <name>]'); return 2; }
  const branch = o.branch || git(o.repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch || branch === 'HEAD') { err('PR LINK: no branch (detached HEAD?): pass --branch <branch>'); return 1; }
  const gh = githubRepo(git(o.repo, ['remote', 'get-url', o.remote]));
  if (!gh) { err(`PR LINK: the remote "${o.remote}" is not a GitHub repository: open the pull request on its own site`); return 1; }
  print(`PR LINK: ${prLink(gh, o.base, branch)}`);
  print('Open it in the browser, choose "Create draft pull request", and keep the base as shown.');
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
