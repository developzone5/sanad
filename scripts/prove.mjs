#!/usr/bin/env node
// prove.mjs: takes a rule out of the code in a throwaway copy. If no test fails there, nothing protects that rule.
const USAGE = `prove.mjs <access|money|data|migration> <file>:<first line>-<last line> [--with "<code instead>"] [<file>:<lines> ...] [--wide]
   The first word says what the rule protects. prove is only for these four: who gets in, what something costs, what is saved, a migration.
   All rules in one call share one copy. It runs the tests of this branch; --wide also runs the nearest others that use the file`;
import fs from 'node:fs';
import path from 'node:path';
import { attempt, baseOf, dirty, git, inRepo, MISSING_THERE, start, topOf } from './lib.mjs';
import { changedSince, fitsHere, isCode, planFor, runPlan, sameKind, withServices } from './check.mjs';
import { copyOf } from './copy.mjs';
import { cannotStart, hold, release } from './own.mjs';
import { elsewhere } from './remote.mjs';
import { failuresOf } from './results.mjs';
import { timed } from './time.mjs';

const BROKEN =
  /SyntaxError|ReferenceError|ERR_MODULE_NOT_FOUND|IndentationError|ImportError|ModuleNotFoundError|NameError|Transform failed|Failed to resolve/;

/** Runs these test files in the copy, with one build: null when none of them can run, else the jobs that failed. */
async function failing({ dir, runs }, tests) {
  const lanes = planFor(dir, tests, { alone: true }).lanes.filter((lane) => lane.some((j) => j.kind === 'test'));
  return lanes.length ? (await runPlan(lanes, runs)).filter((j) => j.code !== 0) : null;
}
/** With every rule in place these tests must pass, or a failure says nothing. */
async function mustPass(copy, tests) {
  const failed = (await failing(copy, tests)) ?? [],
    gone = failed.map(cannotStart).find(Boolean),
    why = gone
      ? `the tests cannot start here: ${gone}`
      : 'the tests fail in the copy with every rule in place too, so nothing can be proven and no answer above counts';
  if (failed.length) throw Object.assign(new Error(why), gone && process.env.SANAD_THERE && { exit: MISSING_THERE });
}

/** The tests that this branch added or changed. None without a shared branch to compare with. */
const ownTests = (top) =>
  attempt(() => {
    const changed = changedSince(top, baseOf(top).sha);
    return planFor(top, changed).tests.filter((f) => changed.includes(f));
  }, []);

/**
 * What must stay when these lines go out in the middle of a statement: the brackets whose other half stands outside them, and the end of the
 * statement that began above them. So the code still builds, and the rule alone is gone.
 */
function endOf(lines, from, to) {
  const bare = (line) =>
      line
        .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '')
        .replace(/\/\/.*$/, '')
        .trim(),
    out = lines
      .slice(from - 1, to)
      .map(bare)
      .join(' '),
    above =
      lines
        .slice(0, from - 1)
        .map(bare)
        .filter(Boolean)
        .at(-1) ?? '',
    open = [];
  let closes = '';
  for (const sign of out.match(/[()[\]{}]/g) ?? [])
    if ('([{'.includes(sign)) open.push(sign);
    else if (!open.pop()) closes += sign;
  const isInside = above && !/[;{}]$/.test(above);
  return closes + open.join('') + (isInside && !open.length ? (/;$/.exec(out)?.[0] ?? '') : '');
}
/** Tries one rule and puts the file back. Gives what to say, and 0: proven, 1: not proven, 2: this shows nothing. */
async function tryRule(copy, { file, from, to, instead, tests }) {
  const where = path.join(copy.dir, file),
    before = fs.readFileSync(where, 'utf8'),
    lines = before.split('\n'),
    answer = (code, text) => ({ code, text: `prove: ${file}:${from}-${to} ${text}` });
  if (from < 1 || to < from || to > lines.length) return answer(2, 'has no such lines');
  if (!tests.length) return answer(1, 'NOT PROVEN: no test of this branch belongs to it. Write the test, or look wider with --wide');
  const rest = instead ?? endOf(lines, from, to);
  lines.splice(from - 1, to - from + 1, ...(rest ? [rest] : []));
  fs.writeFileSync(where, lines.join('\n'));
  const failed = await failing(copy, tests),
    broken = failed?.find((j) => j.kind === 'build' || j.hung || !j.ran || BROKEN.test(j.text));
  fs.writeFileSync(where, before);
  if (failed?.some(cannotStart)) await mustPass(copy, tests); // it says what is missing here
  if (broken) {
    const errors = broken.text.split('\n').filter((l) => /error/i.test(l));
    return answer(
      2,
      'shows nothing: the code does not run without it. Put a wrong rule in its place: --with "<code>"\n' + errors.slice(0, 3).join('\n'),
    );
  }
  if (!failed?.length) return answer(1, 'NOT PROVEN: every test still passes without this rule. Write the test that needs it.');
  const [test] = failed.flatMap((j) => failuresOf(j.text)),
    line = failed[0].text.split('\n').find((l) => /not ok|\[FAIL\]|✗|×|✖|●|^FAILED|^\s*Failed /.test(l)) ?? '';
  return answer(0, 'is proven. Without it a test fails: ' + (test?.name ?? line.trim()).slice(0, 200));
}
/** Tries all rules, and last the tests with every rule in place: they pass also on what the runs before left behind. */
async function tryAll(copy, rules) {
  const codes = [];
  for (const rule of rules) {
    const { code, text } = await tryRule(copy, rule);
    console.log(text);
    codes.push(code);
  }
  const used = [...new Set(rules.flatMap((rule) => rule.tests))];
  if (used.length) await mustPass(copy, used);
  return Math.max(...codes);
}

async function main(args) {
  const [kind, ...rest] = args,
    top = topOf(process.cwd()),
    rules = [];
  if (!/^(?:access|money|data|migration)$/.test(kind ?? ''))
    throw new Error(
      `say first what the rule protects: access, money, data or migration. Any other rule needs no prove, its test is enough\n${USAGE}`,
    );
  const wide = rest.some((a, i) => a === '--wide' && rest[i - 1] !== '--with'),
    words = rest.filter((a, i) => a !== '--wide' || rest[i - 1] === '--with');
  while (words.length) {
    const a = words.shift(),
      m = /^(.+):(\d+)(?:-(\d+))?$/.exec(a);
    if (a === '--with' && rules.length) rules.at(-1).instead = words.shift();
    else if (m) rules.push({ file: inRepo(top, m[1]), from: Number(m[2]), to: Number(m[3] ?? m[2]) });
    else throw new Error(USAGE);
  }
  if (!rules.length) throw new Error(USAGE);
  if (dirty(top).length) throw new Error('commit first: the copy is made from the last commit');
  const named = rules.flatMap((r) => [`${r.file}:${r.from}-${r.to}`, ...(r.instead === undefined ? [] : ['--with', r.instead])]), // as seen from the top
    files = rules.map((r) => r.file),
    there = await elsewhere('prove', [kind, ...named, ...(wide ? ['--wide'] : [])], { fits: () => fitsHere(top, files) });
  if (there !== null) return there;
  const own = ownTests(top),
    nearest = (file) => (wide ? planFor(top, [file]).tests : []),
    // SQL or a settings file has no tests of its own language: any test of the branch may be about it.
    fits = (test, file) => !isCode(file) || sameKind(test, file) || path.extname(test) === path.extname(file);
  for (const rule of rules) rule.tests = [...new Set([...own.filter((t) => fits(t, rule.file)), ...nearest(rule.file)])];
  const copy = copyOf(top);
  try {
    const held = hold();
    const all = [...new Set(rules.flatMap((rule) => rule.tests))];
    return await withServices(top, all, () =>
      tryAll(copy, rules).catch(async (e) => {
        if (!held.size || e.exit) throw e;
        release(); // what a run left in the shared database may be the reason: once more, with a new one for every run
        console.log('prove: once more, each run with new containers. The answers above do not count.');
        await mustPass(copy, all);
        return tryAll(copy, rules);
      }),
    );
  } finally {
    release();
    copy.end();
  }
}
start('prove', import.meta.url, timed('prove', main));
