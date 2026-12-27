// lib.mjs: what the guard and the tools share.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..').replace(/\\/g, '/');

/** Runs git without a shell. Gives its output, or throws with git's own first line. */
export function git(cwd, args, { input, timeout, env } = {}) {
  const r = spawnSync('git', args, {
    cwd,
    input,
    timeout,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env },
  });
  if (r.error || r.status !== 0)
    throw new Error('git ' + args[0] + ': ' + (r.error ? r.error.code : String(r.stderr).trim().split('\n')[0] || 'exit ' + r.status));
  return r.stdout;
}
/** What the work gives, or the other value when it throws. */
export const attempt = (work, other) => {
  try {
    return work();
  } catch {
    return other;
  }
};
export const tryGit = (cwd, args, opts) => attempt(() => git(cwd, args, opts).trim(), '');

export const topOf = (cwd) => path.resolve(git(cwd, ['rev-parse', '--show-toplevel']).trim());
export const branchOf = (cwd) => tryGit(cwd, ['symbolic-ref', '-q', '--short', 'HEAD']);
export const treeOf = (cwd, commit = 'HEAD') => git(cwd, ['rev-parse', commit + '^{tree}']).trim();
/** For `--stdin` of git: HEAD without all that these commits hold, those that this clone knows. */
export const headWithout = (cwd, commits) => {
  const kinds = git(cwd, ['cat-file', '--batch-check'], { input: commits.join('\n') + '\n' }).matchAll(/^(\w+) (?:commit|tag) \d+$/gm);
  return ['HEAD', ...[...kinds].map((m) => '^' + m[1])].join('\n') + '\n';
};
/** The name of a file as git writes it. */
export const inRepo = (top, file) => path.relative(top, path.resolve(file)).replace(/\\/g, '/');
/** The files that are not committed, new ones too. A result counts only when there are none. */
export const dirty = (cwd) => git(cwd, ['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean);

/** The shared branch this work left, and at which commit: the nearest one on origin. */
export function baseOf(cwd, commit = 'HEAD') {
  if (process.env.SANAD_BASE) return JSON.parse(process.env.SANAD_BASE); // on the second PC: as it is on the first
  const main = tryGit(cwd, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  let best = null;
  for (const name of new Set(['origin/staging', 'origin/develop', 'origin/dev', main, 'origin/main', 'origin/master'].filter(Boolean))) {
    const sha = tryGit(cwd, ['merge-base', name, commit]);
    if (!sha) continue;
    const ahead = Number(tryGit(cwd, ['rev-list', '--count', `${sha}..${commit}`]));
    if (!best || ahead < best.ahead) best = { name: name.replace(/^origin\//, ''), sha, ahead };
  }
  if (!best) throw new Error('no branch on origin to compare with; run `git fetch origin` first');
  return best;
}

const commonDirs = new Map(); // it is asked often, and it never moves while a tool runs
/** Sanad's own folder for this repository, inside Claude's folder and never inside the project. */
export function stateDir(cwd) {
  if (!commonDirs.has(cwd)) commonDirs.set(cwd, path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir']).trim()));
  const common = commonDirs.get(cwd);
  const id = path.basename(path.dirname(common)) + '-' + createHash('sha256').update(common.toLowerCase()).digest('hex').slice(0, 10);
  const home =
    process.env.SANAD_STATE || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'state', 'sanad-2');
  return path.join(home, id);
}
/** The text of a file, or '' when there is none. */
export const textOf = (file) => attempt(() => fs.readFileSync(file, 'utf8'), '');
export const parse = (text) => attempt(() => JSON.parse(text), null);
export const readJson = (file) => parse(textOf(file));
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
/** What app.mjs says about the app of this folder: its commit, its failure, its addresses, the settings for the tests. */
export const appFile = (cwd) => path.join(stateDir(cwd), `app-${path.basename(topOf(cwd))}.json`);
export const appOf = (cwd) => {
  const app = readJson(appFile(cwd));
  return app && !app.ending && alive(app.pid) ? app : null;
};
export const checkFile = (cwd, tree) => path.join(stateDir(cwd), `check-${tree}.json`);
/** The newest code of this branch that passed its check: its tree, or ''. */
export function lastPassed(cwd, base) {
  const trees = git(cwd, ['log', '--first-parent', '--format=%T', base + '..HEAD']).split('\n');
  return trees.find((tree) => readJson(checkFile(cwd, tree))?.ok) ?? '';
}
export const acceptFile = (cwd, tree) => path.join(stateDir(cwd), `accept-${tree}.json`);
export const reviewFile = (cwd) => path.join(stateDir(cwd), `review-${(branchOf(cwd) || 'no-branch').replace(/[^\w.-]/g, '_')}.json`);
/** Did this branch pass the gate of `review done`? The first plan makes it. A branch whose plan is older has none and is not held back. */
export const gateFile = (cwd) => reviewFile(cwd).replace(/\.json$/, '/gate.json');
/** What Sanad's browser opened in the app of this folder: the code it ran, the links, and the accounts. */
export const openedFile = (cwd) => path.join(stateDir(cwd), `opened-${path.basename(topOf(cwd))}.json`);
/** An address of this PC as `port 3000/path`: only what was opened is given as a link. */
export const noLink = (text) => text.replace(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/g, 'port $1');

/** What HEAD still needs before it may go out. Words typed before `since` answer nothing. */
export function openPoints(cwd) {
  const tree = treeOf(cwd),
    tool = (name) => `node "${ROOT}/scripts/${name}.mjs"`,
    points = [];
  const check = readJson(checkFile(cwd, tree)),
    review = readJson(reviewFile(cwd));
  const add = (id, what, how, since = review?.at ?? 0) => points.push({ id, what, how, since });
  if (!check) add('check', 'no check of exactly this code', tool('check'));
  else if (!check.ok) add('check', 'the check did not pass: ' + check.why, 'fix it, commit, then ' + tool('check'), check.at);
  if (!review) add('read', 'no review of this branch', tool('review') + ' brief');
  else {
    const late = lateFixes(review, tree);
    if (review.waiting.length) add('read', `no report yet from ${review.waiting.join(' and ')}`, 'wait for it');
    else if (!review.reads.some((r) => r.tree === tree || r.who === 'again'))
      add('read', 'the code changed after the last read', tool('review') + ' brief --again');
    for (const n of review.notes) {
      if (n.closed || isSmall(n) || late.includes(n)) continue;
      add(
        String(n.id),
        `note ${n.id} is open: ${n.text}`,
        n.late
          ? `fix it with a test and ${tool('review')} answer ${n.id} fixed, or tell the developer and ${tool('review')} accept ${n.id} "<their words>"`
          : n.answer
            ? tool('review') + ' brief --again'
            : `${tool('review')} answer ${n.id} fixed, or refused "<file>:<line> <why>"`,
        n.at,
      );
    }
  }
  const gate = readJson(gateFile(cwd));
  if (gate && !gate.done)
    add(
      'done',
      'the hand-over did not pass its gate',
      `write the part "What was done" and run ${tool('review')} done <file>. It names what is missing`,
    );
  // Rule 3. A branch that is on origin already is never rewritten, and one with an older plan is not held back: it has no pictures.
  const own = gate?.pictures && !tryGit(cwd, ['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + branchOf(cwd)]),
    commits = own ? Number(tryGit(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin'])) : 1;
  if (commits > 1) add('one', `${commits} commits instead of one`, 'git reset --soft <the commit before them>, then one git commit');
  return points;
}
export const isSmall = (note) => /^Small/i.test(note.text);
/** Blockers and Bugs of the second read that a later change fixed. */
const lateFixes = (review, tree) =>
  review.reads.at(-1)?.tree === tree ? [] : review.notes.filter((n) => n.late && !isSmall(n) && n.answer === 'fixed');
/** Nobody reads a change after the second read, so the push question names its files and the notes it fixed. */
export function unreadChange(cwd) {
  const tree = treeOf(cwd),
    review = readJson(reviewFile(cwd)),
    last = review?.reads.at(-1);
  if (last?.who !== 'again' || last.tree === tree) return '';
  const files = git(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', last.tree, tree]).trim().split('\n'),
    late = lateFixes(review, tree).map((n) => `${n.id} (${n.text})`);
  return `Changed after the second read, and nobody read it: ${files.join(', ')}.${late.length ? ` It fixes note ${late.join(', ')}.` : ''}`;
}

/** How code reads a setting from its environment; the last word is its name. */
export const READS = '(GetEnvironmentVariable\\("|process\\.env\\.|environ(\\.get)?[[(]["\']|getenv\\(["\'])[A-Za-z0-9_]+';
export const win = process.platform === 'win32';
/** One word of a shell command. */
export const q = (s) => (/^[\w./:@=+-]+$/.test(s) ? s : win ? `"${s}"` : `'${s.replace(/'/g, "'\\''")}'`);
export const sleep = (ms) => new Promise((go) => setTimeout(go, ms));
export const alive = (pid) => attempt(() => process.kill(pid, 0), false);
/** Stops a program that Sanad started, with its children. */
export const killTree = (pid) =>
  win ? spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }) : process.kill(-pid, 'SIGKILL');
/** The exit code of check and prove on the second PC when a tool or a package is missing there: then they run on the first. */
export const MISSING_THERE = 3;
/** Ends a tool with the code of its work, or with 2 and one line. */
export const finish = (name, work) =>
  work.then(
    (code) => (process.exitCode = code),
    (e) => {
      console.log(`${name}: ${e.message}`);
      process.exitCode = e.exit ?? 2;
    },
  );

/** Runs a tool when its file was started, not when another tool only takes something from it. */
export const start = (name, url, main) => {
  if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url)))
    finish(name, main(process.argv.slice(2)));
};

/** Runs one command into a log file, however long it takes. Silent for `quiet` minutes: it is stopped with its children. */
export const runToLog = (cmd, { cwd, env = process.env, log, quiet = 10 }) =>
  new Promise((done) => {
    const out = fs.openSync(log, 'w');
    const child = spawn(cmd, { cwd, env, shell: true, windowsHide: true, detached: !win, stdio: ['ignore', out, out] });
    let size = 0,
      since = Date.now(),
      hung = false;
    const watch = setInterval(
      () => {
        const now = fs.statSync(log).size;
        if (now !== size) {
          size = now;
          since = Date.now();
        } else if (!hung && Date.now() - since > quiet * 60_000) {
          hung = true;
          killTree(child.pid);
        }
      },
      Math.min(5000, quiet * 10_000),
    );
    child.on('close', (code) => {
      clearInterval(watch);
      fs.closeSync(out);
      done({
        code: hung ? 1 : (code ?? 1),
        hung,
        text: (hung ? `error: stopped, it printed nothing for ${quiet} minutes\n` : '') + textOf(log),
      });
    });
  });
