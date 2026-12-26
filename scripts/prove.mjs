#!/usr/bin/env node
// prove.mjs: takes a rule out of the code in a throwaway copy. If no test fails there, nothing protects that rule.
const USAGE = 'prove.mjs <file>:<first line>-<last line> [--with "<code instead>"] [<file>:<lines> ...]'; // all in one copy: one build, one database
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attempt, baseOf, dirty, finish, git, inRepo, MISSING_THERE, topOf } from './lib.mjs';
import { changedSince, fitsHere, planFor, runPlan, sameKind } from './check.mjs';
import { cannotStart, hold, release } from './own.mjs';
import { elsewhere } from './remote.mjs';

const BROKEN =
  /SyntaxError|ReferenceError|ERR_MODULE_NOT_FOUND|IndentationError|ImportError|ModuleNotFoundError|NameError|Transform failed|Failed to resolve/;
const top = topOf(process.cwd()),
  place = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sanad-prove-')),
  copy = path.join(place, 'copy');

/** Runs the tests of these files in the copy: null when there are none, else the jobs that failed. */
async function failing(files) {
  const lanes = planFor(copy, files).lanes.filter((lane) => lane.some((j) => j.kind === 'test'));
  return lanes.length ? (await runPlan(lanes, path.join(place, 'run'))).filter((j) => j.code !== 0) : null;
}
/** With every rule in place these tests must pass, or a failure says nothing. */
async function mustPass(files) {
  const failed = (await failing(files)) ?? [],
    gone = failed.map(cannotStart).find(Boolean),
    why = gone
      ? `the tests cannot start here: ${gone}`
      : 'the tests fail in the copy before any rule is taken out, so nothing can be proven';
  if (failed.length) throw Object.assign(new Error(why), gone && process.env.SANAD_THERE && { exit: MISSING_THERE });
}

/** The tests that this branch added or changed. None without a shared branch to compare with. */
const ownTests = () =>
  attempt(() => {
    const changed = changedSince(top, baseOf(top).sha);
    return planFor(top, changed).tests.filter((f) => changed.includes(f));
  }, []);

/** Tries one rule and puts the file back. Gives what to say, and 0: proven, 1: not proven, 2: this shows nothing. */
async function tryRule({ file, from, to, instead, choices }, used) {
  const where = path.join(copy, file),
    before = fs.readFileSync(where, 'utf8'),
    lines = before.split('\n'),
    answer = (code, text) => ({ code, text: `prove: ${file}:${from}-${to} ${text}` });
  if (from < 1 || to < from || to > lines.length) return answer(2, 'has no such lines');
  lines.splice(from - 1, to - from + 1, ...(instead ? [instead] : []));
  let tests = false;
  for (const files of choices) {
    used.set(files.join(), files);
    fs.writeFileSync(where, lines.join('\n'));
    const failed = await failing(files),
      broken = failed?.find((j) => j.kind === 'build' || j.hung || !j.ran || BROKEN.test(j.text));
    fs.writeFileSync(where, before);
    if (failed?.some(cannotStart)) await mustPass(files); // it says what is missing here
    tests ||= !!failed;
    const linesWith = (re) => (broken ?? failed[0]).text.split('\n').filter((l) => re.test(l));
    if (broken) {
      const errors = linesWith(/error/i).slice(0, 3).join('\n');
      return answer(2, 'shows nothing: the code does not run without it. Put a wrong rule in its place: --with "<code>"\n' + errors);
    }
    if (failed?.length) {
      const [test = ''] = linesWith(/not ok|\[FAIL\]|✗|×|✖|●|^FAILED|^\s*Failed /);
      return answer(0, 'is proven. Without it a test fails: ' + test.trim().slice(0, 200));
    }
  }
  const why = tests ? 'every test still passes without this rule. Write the test that needs it.' : 'no test belongs to this file';
  return answer(1, 'NOT PROVEN: ' + why);
}
/** Tries all rules, and last the tests with every rule in place: so they pass also on what the runs before left in the database. */
async function tryAll(rules) {
  const used = new Map(),
    answers = [];
  for (const rule of rules) answers.push(await tryRule(rule, used));
  for (const files of used.values()) await mustPass(files);
  return answers;
}

async function main(args) {
  const rules = [],
    links = [],
    all = args.map((a, i) => (args[i - 1] === '--with' || a === '--with' ? a : inRepo(top, a))); // as seen from the top
  while (args.length) {
    const a = args.shift(),
      m = /^(.+):(\d+)(?:-(\d+))?$/.exec(a);
    if (a === '--with' && rules.length) rules.at(-1).instead = args.shift();
    else if (m) rules.push({ file: inRepo(top, m[1]), from: Number(m[2]), to: Number(m[3] ?? m[2]) });
    else throw new Error(USAGE);
  }
  if (!rules.length) throw new Error(USAGE);
  if (dirty(top).length) throw new Error('commit first: the copy is made from the last commit');
  const fits = () =>
      fitsHere(
        top,
        rules.map((r) => r.file),
      ),
    there = await elsewhere('prove', all, { fits });
  if (there !== null) return there;
  // The branch's own tests first; the wider choice only when none of them needs the rule.
  const own = ownTests();
  for (const rule of rules) rule.choices = [own.filter((t) => sameKind(t, rule.file)), [rule.file]].filter((f) => f.length);
  git(top, ['worktree', 'add', '-q', '--detach', copy, 'HEAD']);
  try {
    // The packages are borrowed, not copied.
    const files = git(top, ['ls-files', '-z']).split('\0'),
      homes = files.filter((f) => /(?:^|\/)(?:package\.json|pyproject\.toml|requirements\.txt)$/.test(f)).map((f) => path.dirname(f));
    for (const packages of homes.flatMap((home) => ['node_modules', '.venv', 'venv'].map((name) => path.join(home, name)))) {
      const link = path.join(copy, packages),
        real = path.join(top, packages);
      if (!fs.existsSync(real) || fs.existsSync(link)) continue;
      fs.symlinkSync(real, link, 'junction');
      links.push(link);
    }
    const held = hold();
    const answers = await tryAll(rules).catch(async (e) => {
      if (!held.size || e.exit) throw e;
      release(); // what a run left in the shared database may be the reason: once more, with a new one for every run
      await mustPass(rules[0].choices[0]);
      return tryAll(rules);
    });
    for (const { text } of answers) console.log(text);
    return Math.max(...answers.map((a) => a.code));
  } finally {
    release();
    for (const link of links) fs.unlinkSync(link); // the link only; the real packages stay
    git(top, ['worktree', 'remove', '--force', copy]);
  }
}
await finish('prove', main(process.argv.slice(2)));
if (fs.existsSync(copy)) console.log(`prove: ${copy} is still there`);
else fs.rmSync(place, { recursive: true, force: true });
