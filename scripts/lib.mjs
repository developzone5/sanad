// lib.mjs: what the guard and the tools share.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..').replace(/\\/g, '/');

/** What the developer set for their own eyes must not change what the tools read. */
const PLAIN = ['-c', 'log.showSignature=false', '-c', 'color.ui=false', '-c', 'core.quotePath=false'];
/** Runs git without a shell. Gives its output, or throws with git's own first line. */
export function git(cwd, args, { input, timeout, env } = {}) {
  const r = spawnSync('git', [...PLAIN, ...args], {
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
/** The names of branches that a team shares. */
export const SHARED = /^(?:main|master|staging|develop|dev|prod|production|release(?:[/_-].*)?)$/i;
/** Asks once which branch this project opens with. Then: is a branch that one, or has it such a name? */
export function sharedIn(cwd) {
  const first = tryGit(cwd, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  return (branch) => SHARED.test(branch) || first === 'refs/remotes/origin/' + branch;
}
/** Those of these commits that this clone has. */
export const inClone = (cwd, commits) =>
  [...git(cwd, ['cat-file', '--batch-check'], { input: commits.join('\n') + '\n' }).matchAll(/^(\w+) (?:commit|tag) \d+$/gm)].map(
    (m) => m[1],
  );
/** For `--stdin` of git: what these commits hold and none of the others that this clone knows. */
export const onlyIn = (cwd, commits, others) => [...commits, ...inClone(cwd, others).map((id) => '^' + id)].join('\n') + '\n';
/** The files of a page or a server in JavaScript or TypeScript. */
export const JS = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
/** The lines that git gives. */
export const linesOf = (cwd, args, opts) => git(cwd, args, opts).split('\n').filter(Boolean);
/** The files that differ between two commits or trees. */
export const differing = (cwd, a, b) => linesOf(cwd, ['diff', '--no-renames', '--name-only', a, b]);
/** The same commits, the newest first: the id, the title, and whether the developer is author and committer. */
export function commitsOnlyIn(cwd, commits, others, ...more) {
  const me = /<(.+)>/.exec(tryGit(cwd, ['var', 'GIT_COMMITTER_IDENT']))?.[1].toLowerCase(),
    log = ['log', '--topo-order', '--format=%H%x00%ae%x00%ce%x00%h %s (%an)', '--stdin', ...more];
  return linesOf(cwd, log, { input: onlyIn(cwd, commits, others) })
    .map((line) => line.split('\0'))
    .map(([id, author, committer, title]) => ({ id, title, mine: [author, committer].every((mail) => mail.toLowerCase() === me) }));
}
/** The name of a file as git writes it. */
export const inRepo = (top, file) => path.relative(top, path.resolve(file)).replace(/\\/g, '/');
/**
 * The files that are not committed, new ones too. A result counts only when there are none. A new picture that no code names is none: a
 * helper left it there.
 */
export const dirty = (cwd) =>
  linesOf(cwd, ['status', '--porcelain', '--untracked-files=all']).filter(
    (line) =>
      !/^\?\? .*\.(?:png|jpe?g|webp)"?$/i.test(line) ||
      tryGit(cwd, ['grep', '-lwF', '-e', path.basename(line.slice(3).replaceAll('"', ''))]),
  );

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

/** The branch that a pull request of HEAD goes into: a lower branch when it stands on one, else the shared one. */
export function intoOf(cwd) {
  if (process.env.SANAD_BASE) return baseOf(cwd).into ?? baseOf(cwd).name;
  const { known, bases, isThere } = onOrigin(cwd),
    isShared = sharedIn(cwd),
    names = [...known].filter(([name, commit]) => bases.includes(commit) && isThere(name)).map(([name]) => name);
  return !names.length || names.some(isShared) ? baseOf(cwd).name : names[0];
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
/** What app.mjs says about the app of this folder. */
export const appFile = (cwd) => path.join(stateDir(cwd), `app-${path.basename(topOf(cwd))}.json`);
export const running = (file) => {
  const app = readJson(file);
  return app && !app.ending && alive(app.pid) ? app : null;
};
export const appOf = (cwd) => running(appFile(cwd));
/**
 * Test data as a list of { service, name, place, text }; `place` stands for where its file lies. `project`: what every task needs.
 * `branch`: what this one needs. Else what the app of this folder has.
 */
export const dataFile = (cwd, whose) =>
  ({ project: path.join(stateDir(cwd), 'data.json'), branch: reviewFile(cwd).replace(/\.json$/, '-data.json') })[whose] ??
  path.join(stateDir(cwd), `data-${path.basename(topOf(cwd))}.json`);
const isSame = (it) => (one) => one.service === it.service && one.name === it.name;
/** Keeps data that a database took. The same file again takes its old place. */
export function keepData(file, it) {
  const kept = readJson(file) ?? [],
    old = kept.findIndex(isSame(it));
  kept.splice(old < 0 ? kept.length : old, 1, it);
  writeJson(file, kept);
}
const bothLists = (cwd) => ['project', 'branch'].map((whose) => readJson(dataFile(cwd, whose)) ?? []);
/** Keeps it for this branch, or for every task of the project. */
export function keepForLater(cwd, it, always) {
  if (!always) return keepData(dataFile(cwd, 'branch'), it);
  const [, branch] = bothLists(cwd);
  if (branch.some(isSame(it)))
    writeJson(
      dataFile(cwd, 'branch'),
      branch.filter((one) => !isSame(it)(one)),
    );
  keepData(dataFile(cwd, 'project'), it);
}
/** The data that comes back when the app starts: what every task needs (`always`), then that of this branch, which wins. */
export function allData(cwd) {
  const [project, branch] = bothLists(cwd);
  return [...project.map((it) => branch.find(isSame(it)) ?? { ...it, always: true }), ...branch.filter((it) => !project.some(isSame(it)))];
}
/** Is other data kept under this name, from a file in another place? */
export const isTaken = (cwd, it) =>
  bothLists(cwd)
    .flat()
    .some((one) => isSame(it)(one) && one.place !== it.place && one.text !== it.text);
/** Whether the second PC answered last, and when. */
export const secondFile = (cwd) => path.join(path.dirname(stateDir(cwd)), 'second-pc.json');
/** Is a second PC set, and not known to be off? What is older than 30 minutes says nothing. */
export function hasSecondPc(cwd) {
  const last = readJson(secondFile(cwd)),
    isOff = last?.off && Date.now() - last.at < 30 * 60_000;
  return !isOff && !!tryGit(cwd, ['config', '--get-all', 'sanad.remoteHost']);
}
export const checkFile = (cwd, tree) => path.join(stateDir(cwd), `check-${tree}.json`);
/** The newest code of this branch that passed its check, or where only named test files (`red`) failed. */
export function lastChecked(cwd, base) {
  const trees = git(cwd, ['log', '--first-parent', '--format=%T', base + '..HEAD']).split('\n'),
    isSeen = (check) => check?.ok || check?.red?.length;
  return trees.find((tree) => isSeen(readJson(checkFile(cwd, tree)))) ?? '';
}
/** What differs, for each file that is still there: its name, and its changed lines with their sign. */
export function diffOf(cwd, ...commits) {
  const how = ['-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/'];
  return git(cwd, ['-c', 'core.quotePath=false', 'diff', ...how, ...commits])
    .split(/^diff --git /m)
    .map((part) => {
      const [head, ...hunks] = part.split(/^@@.*\n/m);
      return { file: /^\+\+\+ b\/(.*?)\t?$/m.exec(head)?.[1] ?? '', lines: hunks.join('').split('\n').filter(Boolean) };
    });
}
/** The files that changed only in empty lines and in `//` comments. */
export function onlyRemarks(cwd, ...commits) {
  const same = diffOf(cwd, ...commits).filter(({ lines }) => lines.length && lines.every((line) => /^[+-]\s*(?:\/\/.*)?$/.test(line)));
  return new Set(same.map(({ file }) => file).filter((f) => /\.(?:cs|[cm]?[jt]sx?|go|java|kt|php|dart|swift)$/.test(f)));
}
/** The build and the types of this code passed. */
export const warmFile = (cwd, tree) => path.join(stateDir(cwd), `warm-${tree}.json`);
export const acceptFile = (cwd, tree) => path.join(stateDir(cwd), `accept-${tree}.json`);
export const reviewFile = (cwd) => path.join(stateDir(cwd), `review-${(branchOf(cwd) || 'no-branch').replace(/[^\w.-]/g, '_')}.json`);
/** Did this branch pass the gate of `review done`? A branch whose plan is older has none and is not held back. */
export const gateFile = (cwd) => reviewFile(cwd).replace(/\.json$/, '/gate.json');
/** What Sanad's browser opened in the app of this folder: the code, the links, the accounts. */
export const openedFile = (cwd) => path.join(stateDir(cwd), `opened-${path.basename(topOf(cwd))}.json`);
/** An address of this PC as `port 3000/path`: only what was opened is given as a link. */
export const noLink = (text) => text.replace(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/g, 'port $1');

/**
 * The newest commits of these branches that this commit holds. There is more than one only when none of them holds the others.
 * The names go in by `--stdin`: a command with many hundred of them is too long for Windows.
 */
function basesOf(cwd, commit, others) {
  const lines = attempt(() => linesOf(cwd, ['rev-list', '--boundary', '--stdin'], { input: onlyIn(cwd, [commit], others) }), []);
  if (!lines.length) return others.length ? [git(cwd, ['rev-parse', commit]).trim()] : []; // one of them holds it
  const edge = lines.filter((line) => line[0] === '-').map((line) => line.slice(1));
  return edge.length < 2 ? edge : linesOf(cwd, ['merge-base', '--independent', ...edge]);
}

/** Of these commits, those that hold at least one of the others. */
export function holding(cwd, commits, others) {
  const input = [...commits, ...others, ...others.map((id) => `^${id}^@`)].join('\n') + '\n',
    found = new Set(others);
  // The oldest first, so a commit is known before those that stand on it.
  for (const line of linesOf(cwd, ['rev-list', '--ignore-missing', '--parents', '--topo-order', '--reverse', '--stdin'], { input })) {
    const [commit, ...parents] = line.split(' ');
    if (parents.some((p) => found.has(p))) found.add(commit);
  }
  return commits.filter((id) => found.has(id));
}

/**
 * How commits came to this branch of origin, as this clone saw it: for each commit the step of git's log that brought it. A push from
 * here stands there as `update by push`, a fetch as something else. None when the log does not know, as in a new clone.
 * `outside`: commits that hold none of these, so git need not look below them.
 */
function arrivals(cwd, branch, commits, outside) {
  const came = new Map();
  if (!commits.length) return came;
  const log = tryGit(cwd, ['rev-parse', '--git-path', 'logs/refs/remotes/origin/' + branch]),
    steps = textOf(path.resolve(cwd, log)).split('\n').filter(Boolean),
    wereAt = steps.map((step) => step.slice(0, step.indexOf(' '))), // what the branch was until each step, or only zeros
    known = new Set(steps.length ? inClone(cwd, wereAt) : []),
    parents = parentsOf(cwd, [...known, ...commits.map((c) => c.id)], outside);
  let left = commits.map((c) => c.id);
  for (let at = steps.length - 1; at >= 0 && left.length; at--) {
    const isFirst = /^0+$/.test(wereAt[at]);
    if (!isFirst && !known.has(wereAt[at])) break;
    const old = isFirst ? new Set() : heldBy(parents, wereAt[at]);
    for (const id of left) if (!old.has(id)) came.set(id, { at, byPush: steps[at].endsWith('\tupdate by push') });
    left = left.filter((id) => old.has(id));
  }
  return came;
}
/** The parents of each commit that these hold and the others do not. Asked once: git is one process, not one for each. */
const parentsOf = (cwd, commits, others) =>
  new Map(
    linesOf(cwd, ['rev-list', '--parents', '--stdin'], { input: onlyIn(cwd, commits, others) }).map((line) => {
      const [id, ...parents] = line.split(' ');
      return [id, parents];
    }),
  );
/** This commit and all that it holds, as far as the map knows them. */
function heldBy(parents, commit) {
  const found = new Set([commit]);
  for (const id of found) for (const parent of parents.get(id) ?? []) found.add(parent);
  return found;
}

/** The log of a branch in this clone, the newest first: the commit, and what git says about the step. */
const stepsOf = (cwd, branch) =>
  tryGit(cwd, ['log', '-g', '--format=%H%x00%gs', 'refs/heads/' + branch])
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\0'));
/** Where these branches of origin once were, as this clone saw it: their commits, the newest first. */
function onceAt(cwd, names) {
  const were = new Map(names.map((name) => [name, []])),
    input = names.map((name) => `refs/remotes/origin/${name}\n`).join('');
  for (const line of names.length ? attempt(() => linesOf(cwd, ['log', '-g', '--format=%gD%x00%H', '--stdin'], { input }), []) : []) {
    const [step, commit] = line.split('\0');
    were.get(step.replace(/^refs\/remotes\/origin\/|@\{[^}]*\}$/g, ''))?.push(commit);
  }
  return were;
}
/** The pairs [base, commit] where the base has all the work of the commit already, as `<base> <commit>`. */
function taken(cwd, pairs) {
  if (!pairs.length) return new Set();
  const bases = [...new Set(pairs.map(([base]) => base))],
    trees = linesOf(cwd, ['cat-file', '--batch-check=%(objectname)'], { input: bases.map((base) => base + '^{tree}\n').join('') }),
    treeIn = new Map(bases.map((base, i) => [base, trees[i]])),
    merge = ['merge-tree', '--stdin', '--name-only', '--no-messages', '--allow-unrelated-histories'],
    all = tryGit(cwd, merge, { input: pairs.map((pair) => pair.join(' ') + '\n').join('') }).match(/[^\0]+(?:\0[^\0]+)*/g) ?? [],
    joined = all.map((one) => one.split('\0')[1]),
    // Git before 2.40 takes one pair at a time.
    treeOfBoth = (pair, i) => (joined.length === pairs.length ? joined[i] : tryGit(cwd, ['merge-tree', '--write-tree', ...pair]));
  return new Set(pairs.filter((pair, i) => treeOfBoth(pair, i) === treeIn.get(pair[0])).map((pair) => pair.join(' ')));
}

/**
 * The branches of origin that hold commits of this one and are still no base for it. `above`: built on what this branch has on origin.
 * `merged`: a lower branch whose work a shared branch already has, by a squash for example, with the name of that shared branch.
 */
function around(cwd, { there, now, team, shared }) {
  const above = new Set(),
    merged = new Map(),
    ids = linesOf(cwd, ['rev-list', '--stdin'], { input: onlyIn(cwd, ['HEAD'], shared) }),
    rest = now.filter((n) => !team.includes(n)),
    tips = rest.map(([, commit]) => commit);
  if (!ids.length || !rest.length) return { above, merged };
  const holders = new Set(holding(cwd, tips, ids)),
    near = rest.filter(([, commit]) => holders.has(commit)),
    parents = parentsOf(cwd, near.length ? near.map(([, commit]) => commit) : ids, shared);
  // By its first parents: a branch that merged this one is not built on it. One that this branch holds, or that once was exactly where this
  // one is on origin, is the lower one.
  const isBuiltOn = (commit) => {
    let at = commit;
    while (at && at !== there) at = parents.get(at)?.[0];
    return !!at;
  };
  const maybe = near.filter(([, commit]) => parents.has(there) && isBuiltOn(commit) && !ids.includes(commit)).map(([name]) => name),
    were = onceAt(cwd, maybe);
  for (const name of maybe) if (!were.get(name).includes(there)) above.add(name);
  const lower = near.filter(([name]) => !above.has(name)),
    has = taken(
      cwd,
      lower.flatMap(([, commit]) => shared.map((base) => [base, commit])),
    ),
    nearest = has.size ? baseOf(cwd).name : '';
  for (const [name, commit] of lower) {
    const into = team.filter(([, base]) => has.has(`${base} ${commit}`)).map(([shared]) => shared);
    if (into.length) merged.set(name, into.includes(nearest) ? nearest : into[0]);
  }
  return { above, merged };
}

/**
 * The branches of origin, seen from the current one, as this clone knows them. `heads`: those that origin has now. A branch that is gone
 * there still shows here what this one was built on.
 */
export function onOrigin(cwd, heads) {
  const branch = branchOf(cwd),
    format = '--format=%(refname:lstrip=3) %(objectname)',
    known = new Map(linesOf(cwd, ['for-each-ref', '--sort=-committerdate', format, 'refs/remotes/origin']).map((l) => l.split(' '))),
    there = known.get(branch); // the current branch itself, after its first push
  known.delete('HEAD');
  known.delete(branch);
  const isThere = (name) => !heads || heads.has('refs/heads/' + name),
    now = [...known].filter(([name]) => isThere(name)),
    // What somebody else put on this branch is never rewritten, wherever else it is too: the change goes on top. Only what a shared branch
    // holds is left out. A commit of somebody else that came there by a push from here may be replaced from here.
    isShared = sharedIn(cwd),
    team = now.filter(([name]) => isShared(name)),
    shared = team.map(([, commit]) => commit),
    strange = there === undefined ? [] : commitsOnlyIn(cwd, [there], shared).filter((c) => !c.mine),
    came = arrivals(cwd, branch, strange, shared),
    theirs = strange.filter((c) => !came.get(c.id)?.byPush);
  const { above, merged } = around(cwd, { there, now, team, shared }),
    others = now.filter(([name]) => !above.has(name) && !merged.has(name)).map(([, commit]) => commit);
  if (theirs.length) others.push(there);
  return { branch, known, there, isThere, others, theirs, above, merged, bases: basesOf(cwd, 'HEAD', others) };
}

/** Rule 3: a branch is one commit on top of another branch of origin, always. Null, or what is wrong and the way out. */
function notOne(cwd, { branch, known, there, isThere, others, theirs, above, merged, bases }) {
  // On top of somebody else's commit a merge of the shared branch stays as it is: it is no change of ours.
  const ours = commitsOnlyIn(cwd, ['HEAD'], others, ...(theirs.length ? ['--no-merges'] : []));
  if (ours.length < 2) return null;
  const base = theirs.length && bases.includes(there) ? there : bases.join(' or ') || '<the commit before them>',
    one = `git reset --soft ${base}, then one git commit`,
    titles = `The newest first: ${ours.map((c) => c.title).join('; ')}`,
    what = `${ours.length} commits instead of one`;
  // Was the lower branch rewritten or merged? Then its old commit is one of ours. It is one of the newest branches, so 30 are enough.
  const forks = new Map(),
    newest = [...known.keys()].filter((n) => !above.has(n)).slice(0, 30);
  // Git looks for the fork only where one of ours once was.
  for (const [name, were] of onceAt(cwd, newest))
    if (ours.some((c) => c.id === known.get(name) || were.includes(c.id)))
      forks.set(tryGit(cwd, ['merge-base', '--fork-point', 'refs/remotes/origin/' + name, 'HEAD']), name);
  const old = ours.slice(1).find((c) => forks.has(c.id));
  if (!old) {
    // The branch below is gone here too, as after a fetch that prunes. Then the log of this branch still says on which commit it was put.
    const steps = stepsOf(cwd, branch),
      put = new Set([steps.at(-1)?.[0], ...steps.map(([, how]) => /^(?:rebase|pull).* onto ([0-9a-f]{40,64})$/.exec(how)?.[1])]),
      began = ours.slice(1).find((c) => put.has(c.id));
    if (began)
      return {
        what,
        how: `this branch was put on ${began.id}, and no branch of origin holds that commit any more. Was the lower branch merged or rewritten? Then only your own commit moves: git rebase --onto origin/${baseOf(cwd).name} ${began.id}. All of them are your own? Then ${one}. ${titles}`,
      };
    return {
      what,
      how: `${one}. Some came from a lower branch that was rewritten or merged? Then git rebase --onto <new base> <its last commit here>. ${titles}`,
    };
  }
  const lower = forks.get(old.id),
    onto = merged.get(lower) ?? (isThere(lower) ? lower : baseOf(cwd).name);
  return {
    what,
    how: `the lower branch ${lower} was rewritten or merged, so only your own commit moves: git rebase --onto origin/${onto} ${old.id}. All of them are your own? Then ${one}. ${titles}`,
  };
}

/**
 * What a pull request into `base` would show, when that branch of origin is at `commit`: `shown`, and in `extra` what is not of this branch.
 * `lower` is the branch of origin that the extra commits come from.
 */
export function shownIn(cwd, base, commit, heads) {
  const { branch, known, isThere, theirs, above, merged } = onOrigin(cwd, heads),
    isBelow = (name) => known.has(name) && isThere(name) && name !== base && !above.has(name) && !merged.has(name),
    shown = commitsOnlyIn(cwd, ['HEAD'], [commit], ...(theirs.length ? ['--no-merges'] : []));
  let extra = shown.slice(1);
  if (theirs.length) {
    // The developer's own commits below those of somebody else stay there. Each push brings one: what came with it is not of this branch.
    const own = shown.filter((c) => !theirs.some((t) => t.id === c.id)),
      came = arrivals(cwd, branch, own, [commit]),
      stepOf = (c) => came.get(c.id)?.at;
    extra = own.filter((c, i) => stepOf(c) !== undefined && own.slice(0, i).some((newer) => stepOf(newer) === stepOf(c)));
  }
  if (!extra.length) return { shown, extra };
  const holdsIt = ['--contains', extra[0].id, '--no-contains', 'HEAD', 'refs/remotes/origin'],
    names = linesOf(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:lstrip=3)', ...holdsIt]).filter(isBelow),
    lower = names.find((name) => known.get(name) === extra[0].id) ?? names[0];
  // Without a lower branch they are the own commits, and rule 3 speaks about them. Below somebody else's commit nothing can move any more.
  return { shown, extra: lower ? extra : [], lower, canMove: !theirs.length };
}

/**
 * The steps in the log of a branch that can bring a newer base into the files too. All others, such as a reset, only put it below them.
 * For each file it still counts whether the step changed it: a merge can keep the own files as they are.
 */
const JOINS = /^(?:merge |pull|rebase|commit \(merge\))/;
/** `git switch -C` puts the branch and its files on another commit. */
const MOVES = /^branch: Reset to /;
/** Git picks a commit only when the files are those of the commit below: after a reset this shows that they came along. */
const PICKS = /^(?:cherry-pick|commit \(cherry-pick\))/;

/**
 * A commit holds all files. One that was only put on top of a newer base takes back what others changed there, and no check shows it,
 * because the files stay the same. So this looks for the step that put the branch on its base, and at the commit before that step.
 * Null, or what is taken back and the way out.
 */
function takenBack(cwd, { branch, there, others, bases }) {
  const read = (readJson(reviewFile(cwd))?.reads ?? []).map((r) => r.commit).reverse(),
    // The newest first. A new clone has no log: then what went out and what the reviewers read shows what the branch held.
    all = [...stepsOf(cwd, branch), ...[there, ...read].filter(Boolean).map((commit) => [commit, ''])];
  for (const newest of bases) {
    // A merge can hide an earlier wrong step, so the search goes on below each base.
    for (let base = newest, steps = all; base;) {
      const commits = steps.map(([commit]) => commit),
        holders = new Set(holding(cwd, commits, [base])),
        at = steps.findIndex(([commit]) => !holders.has(commit));
      if (at < 0) break;
      const before = steps[at][0],
        [onto, how] = steps[at - 1] ?? [],
        next = steps.slice(0, at).findLast(([commit]) => commit !== onto)?.[1] ?? '',
        held = tryGit(cwd, ['merge-base', before, base]);
      const joined = JOINS.test(how) ? onto : '',
        cameAlong = MOVES.test(how) || (!joined && PICKS.test(next)),
        back = cameAlong || !held ? [] : undone(cwd, { before, joined, held, base, newest });
      if (back.length) {
        const really = basesOf(cwd, before, others),
          // Did the work of a lower branch come into the base by another commit? Then the older base alone would put that work into this one.
          alone = !versions(cwd, before, really).some((v) => changes(cwd, held, base).includes(v));
        return {
          what: `this commit takes back what others changed in its base: ${back.join(', ')}`,
          how: `its files never took in ${base}. Put them on the base that they really hold: git reset --soft ${really.join(' or ')}, then one git commit. ${alone ? 'That is enough. To stand on the newer base' : 'To stand on the newer base again'}, then run git merge ${base} and the check, and make it one commit on that base`,
        };
      }
      steps = steps.slice(at);
      base = held;
    }
  }
  return null;
}
const RAW = ['--raw', '--no-abbrev', '--no-renames'];
/** Lines of git's raw form as `<version> <file>`. */
const versionsOf = (lines) => lines.map((l) => l.replace(/^:\S+ \S+ \S+ (\S+) \S+\t/, '$1 '));
/** What each file that differs became from one commit to another. */
const changes = (cwd, from, to) => versionsOf(linesOf(cwd, ['diff', ...RAW, from, to]));
/** Every version of a file that this commit went through since the others. */
const versions = (cwd, commit, others) => versionsOf(linesOf(cwd, ['log', '-m', '--format=', ...RAW, commit, '--not', ...others]));
/** Files as they are in commits, each named as `<commit>:<file>`: a question for its text, '' when it is not there. */
function textsIn(cwd, names) {
  const texts = new Map(),
    wanted = [...new Set(names)].filter((name) => !name.includes('\n')),
    input = wanted.map((name) => name + '\n').join(''),
    // The sizes are in bytes, so the output is cut before it becomes text.
    out = wanted.length ? spawnSync('git', ['cat-file', '--batch'], { cwd, input, windowsHide: true, maxBuffer: 1e9 }).stdout : null;
  for (let at = 0, i = 0; out && i < wanted.length && at < out.length; i++) {
    const end = out.indexOf(10, at),
      [, size] = /^[0-9a-f]+ blob (\d+)$/.exec(out.subarray(at, end).toString()) ?? [];
    at = end + 1;
    if (size === undefined) continue; // it is not there
    texts.set(wanted[i], out.subarray(at, at + Number(size)).toString());
    at += Number(size) + 1;
  }
  return (commit, file) => texts.get(`${commit}:${file}`) ?? '';
}
/** The files that got another name from one commit to another, by their old name. */
const renamed = (cwd, from, to) =>
  new Map(
    linesOf(cwd, ['diff', '-M', '--diff-filter=R', '--name-status', from, to]).map((line) => {
      const [, old, name] = line.split('\t');
      return [old, name];
    }),
  );
/** Does a file with a conflict lack more of the base than the lines in conflict, which a hand chose? */
function lacksMore(cwd, textIn, { held, base, file, name }) {
  const place = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-merge-')),
    now = textIn('HEAD', name);
  try {
    const files = [now, textIn(held, file), textIn(base, file)].map((content, i) => {
      fs.writeFileSync(path.join(place, String(i)), content);
      return path.join(place, String(i));
    });
    return attempt(() => git(cwd, ['merge-file', '-p', '--ours', ...files]) !== now, false); // it cannot merge a picture
  } finally {
    fs.rmSync(place, { recursive: true, force: true });
  }
}
/** How many words and signs differ between two texts, wherever they stand. */
function distance(a, b) {
  const counts = new Map();
  for (const [text, one] of [
    [a, 1],
    [b, -1],
  ])
    for (const [word] of text.matchAll(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu)) counts.set(word, (counts.get(word) ?? 0) + one);
  return [...counts.values()].reduce((sum, n) => sum + Math.abs(n), 0);
}
/**
 * Was a file with a conflict only put on the base? Not when each line that others brought is here and each that they took out is gone. Else
 * the file tells where it comes from: it is as near to what it was `before` the step as to the base, or nearer.
 */
function onlyPut(cwd, textIn, { before, held, base, file, name, wasName }) {
  const [old, theirs, was, now] = [
      [held, file],
      [base, file],
      [before, wasName],
      ['HEAD', name],
    ].map((it) => textIn(...it)),
    [oldLines, theirLines, nowLines] = [old, theirs, now].map((text) => new Set(text.split('\n'))),
    brought = [...theirLines].filter((l) => !oldLines.has(l)),
    out = [...oldLines].filter((l) => !theirLines.has(l));
  if (brought.length + out.length && brought.every((l) => nowLines.has(l)) && !out.some((l) => nowLines.has(l))) return false;
  return distance(now, was) <= distance(now, theirs);
}
/**
 * The files whose change from `held` to `base` is really missing in HEAD. `before` is the commit that the files of HEAD came from, and
 * `joined` the merge after it, if there was one. Two things are not taken back: a file that the branch once had in the version of the base,
 * and a file that the merge changed. What became of them later, the branch did by itself.
 */
function undone(cwd, { before, joined, held, base, newest }) {
  const had = new Set(versions(cwd, before, [held])),
    came = new Set(joined ? differing(cwd, before, joined) : []),
    ours = new Set(differing(cwd, newest, 'HEAD')),
    names = renamed(cwd, held, 'HEAD'),
    // What others changed, by the name that the file has here now.
    theirs = new Map(
      changes(cwd, held, base).map((version) => {
        const file = version.slice(version.indexOf(' ') + 1);
        return [names.get(file) ?? file, { file, known: had.has(version) }];
      }),
    );
  const canBe = (name) => {
    const it = theirs.get(name);
    if (!it) return !came.has(name); // a new file of others, in a folder that has another name here
    return !it.known && (ours.has(it.file) || ours.has(name)) && !came.has(it.file) && !came.has(name);
  };
  if (![...theirs.keys()].some(canBe)) return [];
  // What a merge of the base would still bring is missing. Without an answer, from a git before 2.40, each file is looked at like a conflict.
  const merge = ['merge-tree', '--write-tree', '--name-only', '--no-messages', '--merge-base=' + held, 'HEAD', base],
    merged = spawnSync('git', [...PLAIN, ...merge], { cwd, encoding: 'utf8', windowsHide: true }),
    [tree, ...conflicts] = String(merged.stdout ?? '')
      .split('\n')
      .filter(Boolean),
    missing = tree ? differing(cwd, tree, 'HEAD').filter((name) => !conflicts.includes(name)) : [],
    unclear = (tree ? conflicts : [...theirs.keys()]).filter(canBe),
    wasNames = unclear.length ? renamed(cwd, held, before) : new Map(),
    places = unclear.map((name) => {
      const file = theirs.get(name)?.file ?? name;
      return { before, held, base, file, name, wasName: wasNames.get(file) ?? file };
    }),
    textIn = textsIn(
      cwd,
      places.flatMap((it) => ['HEAD:' + it.name, `${held}:${it.file}`, `${base}:${it.file}`, `${before}:${it.wasName}`]),
    ),
    // In a folder that has another name here, git calls the new file of others a conflict.
    isAbsent = (name) => !theirs.has(name) && !textIn('HEAD', name),
    lacks = joined ? lacksMore : onlyPut;
  const found = [
    ...missing.filter(canBe),
    ...unclear.filter(isAbsent),
    ...places.filter((it) => theirs.has(it.name) && lacks(cwd, textIn, it)).map((it) => it.name),
  ];
  return [...new Set(found.map((name) => theirs.get(name)?.file ?? name))].sort();
}

/** What HEAD still needs before it may go out. Words typed before `since` answer nothing. The guard gives origin's branches of now. */
export function openPoints(cwd, heads) {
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
    if (review.grown) add('read', 'the task grew, and nobody read its new code', tool('review') + ' brief');
    else if (review.waiting.length) add('read', `no report yet from ${review.waiting.join(' and ')}`, 'wait for it');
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
  for (const { ask, text, at, words } of review?.against ?? [])
    points.push({
      id: ask,
      what: `a reviewer found something against the answer to ${ask}: ${text}`,
      how: `tell the developer now what it means for their answer, then ${tool('review')} accept ${ask} "<their words>"`,
      since: at,
      words, // what they typed stands with the review, so it holds for the next commit too
    });
  const gate = readJson(gateFile(cwd));
  if (gate && !gate.done)
    add(
      'done',
      'the hand-over did not pass its gate',
      `write the part "What was done" and run ${tool('review')} done <file>. It names what is missing`,
    );
  const origin = onOrigin(cwd, heads),
    many = notOne(cwd, origin),
    back = takenBack(cwd, origin);
  // Older words of the developer cannot be about this commit.
  const made = Number(git(cwd, ['log', '-1', '--format=%ct'])) * 1000;
  if (many) add('one', many.what, many.how, made);
  if (back) add('base', back.what, `${back.how}. Is it meant so? Then ${tool('review')} accept base "<their words>"`, made);
  return points;
}
export const isSmall = (note) => /^Small/i.test(note.text);
/** Blockers and Bugs of the second read that a later change fixed. */
const lateFixes = (review, tree) =>
  review.reads.at(-1)?.tree === tree ? [] : review.notes.filter((n) => n.late && !isSmall(n) && n.answer === 'fixed');
/** What changed after the second read: the push question names it. */
export function unreadChange(cwd) {
  const tree = treeOf(cwd),
    review = readJson(reviewFile(cwd)),
    last = review?.reads.at(-1);
  if (last?.who !== 'again' || last.tree === tree) return '';
  const late = lateFixes(review, tree).map((n) => `${n.id} (${n.text})`);
  return `Changed after the second read, and nobody read it: ${differing(cwd, last.tree, tree).join(', ')}.${late.length ? ` It fixes note ${late.join(', ')}.` : ''}`;
}

/** Where git looks for the tests and what they are built on. */
export const TEST_PLACES = [':(icase)*test*', ':(icase)*spec*', ':(icase)*fixture*'];
/** How code reads a setting from its environment; the last word is its name. */
export const READS = '(GetEnvironmentVariable\\("|process\\.env\\.|environ(\\.get)?[[(]["\']|getenv\\(["\'])[A-Za-z0-9_]+';
export const win = process.platform === 'win32';
/** One word of a shell command. */
export const q = (s) => (/^[\w./:@=+-]+$/.test(s) ? s : win ? `"${s}"` : `'${s.replace(/'/g, "'\\''")}'`);
export const sleep = (ms) => new Promise((go) => setTimeout(go, ms));
export const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    return e.code === 'EPERM'; // it is there, and another user started it
  }
};
/** Stops a program that Sanad started, with its children. */
export const killTree = (pid) =>
  win ? spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }) : process.kill(-pid, 'SIGKILL');
/** The exit code of check and prove when the second PC lacks a tool or a package: then they run on the first. */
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

/** Runs one command into a log file. Silent for `quiet` minutes: it is stopped with its children. */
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
