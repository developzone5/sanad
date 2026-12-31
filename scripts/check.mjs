#!/usr/bin/env node
// check.mjs: builds, lints, checks types and runs the tests of what changed, with the project's own tools.
const USAGE = `use nothing, or --warm [<file> ...]   only the build and the types, of these files or of the change: before the work starts, and before the reviewers
--only <test file> ...   just these files, on the last commit; does not count for a push
--commands <folder> --tests "<cmd> {files}" --quick "<cmd>"   the project's own way for this part (. is all of it): tried once, then kept
   --tests: instead of what check would run. {files} is the place of the chosen test files; the output must name its tests
            With it check runs none of its own tools in this part, so give the type check and the lint as --quick
   --quick: a short check that CI or the rules files ask for, and more of them
   --slow "<names>": what stays with CI. --before "<cmd>": what must run first
   --compose <file>: a second compose file, {folder} in it is the part's own folder`;
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinModules } from 'node:module';
import * as lib from './lib.mjs';
import * as own from './own.mjs';
import { ciFor, reasons } from './ci.mjs';
import { copyOf } from './copy.mjs';
import { elsewhere } from './remote.mjs';
import { failuresOf, namesOf, resultOf } from './results.mjs';
import { useHalf } from './room.mjs';
import { timed } from './time.mjs';

const { dirty, git, JS, q, readJson, stateDir, win } = lib,
  { cannotStart, nextStep } = own;
const MANY = 60; // more test files than this: the nearest run first, and the rest only when CI does not run it
/** Groups of files that fit into one command: Windows takes about 8,000 characters. */
function groupsOf(files) {
  const groups = [];
  let size = Infinity;
  for (const f of files) {
    if ((size += f.length + 3) > 5000) {
      groups.push([]);
      size = f.length;
    }
    groups.at(-1).push(f);
  }
  return groups;
}
const list = (files) => (files.length > MANY ? '.' : files.map(q).join(' '));
export const PROSE = /\.(?:md|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|pdf)$|(^|\/)(?:LICENSE|\.git\w+|\.editorconfig)$/i;
const NET = /\.(?:cs|fs|razor|cshtml|csproj|fsproj|props|targets|slnx?)$/,
  PY = /\.py$/;
export const sameKind = (a, b) => [JS, NET, PY].some((kind) => kind.test(a) && kind.test(b));
const OTHER = /\.(?:go|rs|java|kt|swift|php|rb|dart|scala|c|cc|cpp|h|ex|exs)$/;
export const isCode = (f) => [JS, NET, PY, OTHER].some((kind) => kind.test(f));
const E2E = /(^|\/)(?:e2e|playwright|cypress)\/|\.(?:e2e|cy)\.[jt]sx?$/;
export const isTest = (f) => /(?:[._-](?:test|spec)|(?:^|\/)test_[^/]*|_test|Tests?)\.\w+$|(^|\/)__tests__\//.test(f);
const dirOf = (f) => path.posix.dirname(f) + '/',
  stem = (f) => path.posix.basename(f).replace(/\.\w+$/, '');
const any = (names, before = '(?<!\\w)', after = '(?!\\w)') =>
  names.length ? new RegExp(`${before}(?:${names.map((n) => n.replace(/\W/g, '\\$&')).join('|')})${after}`) : /(?!)/;
const declared = (text) =>
  [...text.matchAll(/\b(?:class|record|struct|interface|enum)\s+(?:struct\s+|class\s+)?([A-Z]\w+)/g)].map((m) => m[1]);

/**
 * The commands that prove a change of these files. Jobs of one lane run in order; lanes run side by side.
 * `parts` holds the project's own commands. Null: only choose the tests, whatever is installed here.
 * `alone`: only these files, not what uses them. `why(file)`: why CI does not run a test file, or ''. Then all such files run here.
 * `same`: the files whose code runs as before. They are linted, and choose no test.
 * `texts`: the files that got only other texts, each with the texts that stood there.
 * `starts`: the files that start a .NET app and only got other services, each with the changed lines.
 */
export function planFor(
  top,
  changed,
  { alone = false, parts = own.partsOf(top), why, same = new Set(), texts: only = new Map(), starts = new Map() } = {},
) {
  const known = parts ?? {},
    inPart = Map.groupBy(changed, (f) => own.partOf(known, f)),
    all = changed;
  changed = changed.filter((f) => !known[own.partOf(known, f)]?.tests);
  const texts = new Map(),
    has = (f) => fs.existsSync(path.join(top, f));
  const read = (f) => {
    if (!texts.has(f)) texts.set(f, lib.textOf(path.join(top, f)));
    return texts.get(f);
  };
  /** The nearest folder above a file that passes the test: '' is the top, null is none. */
  const up = (file, test) => {
    for (let d = path.posix.dirname(file); ; d = path.posix.dirname(d)) {
      const dir = d === '.' ? '' : d + '/';
      if (test(dir)) return dir;
      if (!dir) return null;
    }
  };
  const plan = {
    top,
    has,
    read,
    up,
    tracked: git(top, ['ls-files', '-z']).split('\0').filter(Boolean),
    lanes: [],
    tests: [],
    left: [], // to CI
    rest: [], // those that CI does not run
    missing: [],
    server: [],
    unknown: changed.filter((f) => OTHER.test(f)),
    later: all.filter((f) => E2E.test(f)),
    ownTests: [],
    bare: !parts,
    works: (files) => files.filter((f) => !same.has(f)),
    texts: only,
    starts,
  };
  /** One lane of its own. Several groups of tests run one after the other in it. */
  plan.add = (dir, kind, cmd, groups = [undefined]) =>
    plan.lanes.push(
      groups.map((files, i) => ({
        kind,
        cmd: files ? cmd(files) : cmd,
        cwd: path.join(top, dir),
        folder: dir,
        name: `${kind} ${dir}`.trim() + (i ? ` ${i + 1}` : ''),
        files,
        first: !i && groups.length > 1,
      })),
    );
  /**
   * The tests of the change, as groups that run one after the other. Too many: first the changed ones and those named after a changed
   * class or file, then the rest that CI does not run.
   */
  plan.choose = (near, files) => {
    if (alone) near = near.filter((f) => files.includes(f));
    const names = files.filter((f) => !isTest(f)).map((f) => stem(f).toLowerCase()),
      named = near.filter((f) => files.includes(f) || names.some((n) => stem(f).toLowerCase().startsWith(n)));
    const run = near.length <= MANY ? near : named.length ? named : near.slice(0, MANY),
      later = !alone && run.length - named.length > 7 ? run.filter((f) => !named.includes(f)) : []; // what a change breaks first is told first
    const others = near.filter((f) => !run.includes(f)),
      rest = why ? others.filter((f) => why(f)) : [];
    plan.left.push(...others.filter((f) => !rest.includes(f)));
    plan.rest.push(...rest);
    plan.tests.push(...run, ...rest);
    return [
      ...(alone ? groupsOf(run.filter(has)) : [run.filter((f) => has(f) && !later.includes(f)), later.filter(has)]),
      ...groupsOf(rest.filter(has)),
    ].filter((group) => group.length);
  };
  const each = (type, home, what) => {
    const mine = changed.filter((f) => type.test(f) && !E2E.test(f));
    for (const [dir, files] of Map.groupBy(mine, home))
      if (dir === null) plan.unknown.push(...files);
      else what(plan, dir, files);
  };
  each(new RegExp(`${JS.source}|(^|/)(?:package(?:-lock)?|tsconfig[^/]*)\\.json$`), (f) => up(f, (d) => has(d + 'package.json')), node);
  each(NET, () => '', dotnet);
  const PY_HOME = ['pyproject.toml', 'setup.cfg', 'setup.py', 'pytest.ini', 'requirements.txt'];
  each(PY, (f) => up(f, (d) => PY_HOME.some((n) => has(d + n))) ?? '', python);

  if (plan.bare)
    for (const [end, files] of Map.groupBy(plan.unknown, (f) => path.extname(f))) {
      plan.server.push(...files);
      plan.choose(
        near(plan, '', files, (f) => f.endsWith(end)),
        files,
      );
    }

  for (const [folder, part] of Object.entries(known)) {
    const files = inPart.get(folder) ?? [];
    if (!files.length) continue;
    let tests = [];
    if (part.tests) {
      const chosen = planFor(top, files, { alone, parts: null, why, same, texts: only, starts }); // as for any other project of this kind
      for (const list of ['tests', 'left', 'rest', 'server']) plan[list].push(...chosen[list]);
      const nearest = [...new Set(chosen.tests)].filter((f) => has(f) && !chosen.rest.includes(f));
      tests = [nearest, ...groupsOf([...new Set(chosen.rest)].filter(has))];
      plan.ownTests.push(part.tests);
    }
    plan.lanes.push(...own.jobsOf(top, folder, part, tests));
  }
  return plan;
}
/** The tests of a folder that changed themselves, or that name a changed file. */
function near({ tracked, read }, dir, files, mine) {
  const about = any(files.filter((f) => !isTest(f) && stem(f) !== '__init__').map(stem));
  return tracked.filter((f) => f.startsWith(dir) && mine(f) && isTest(f) && (files.includes(f) || about.test(read(f))));
}

/**
 * Who uses a file of this folder: by the address in the import, the mock or the lazy import, not by its name. An address that nobody can
 * follow, such as an unknown short form, counts for every file of that name: rather one test too many. A type disappears when the code
 * runs: the type check covers it.
 */
function usersOf({ has, read, up, tracked }, dir, code, pkg) {
  const known = new Set(code),
    users = new Map(),
    byName = Map.groupBy(code, (f) => (stem(f) === 'index' ? path.posix.basename(dirOf(f)) : stem(f)).replace(/\.d$/, '')),
    outside = new Set([...builtinModules, ...Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })]),
    ENDS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'].flatMap((end) => [end, '/index' + end]),
    short = [];
  for (const f of tracked.filter(
    (it) => /(^|\/)[tj]sconfig[^/]*\.json$/.test(it) && (dirOf(it) === './' ? '' : dirOf(it)).startsWith(dir),
  )) {
    const home = dirOf(f),
      text = read(f),
      base = /"baseUrl"\s*:\s*"([^"]*)"/.exec(text)?.[1] ?? '.';
    for (const [, from, to] of text.matchAll(/"([^"\n]*)"\s*:\s*\[\s*"(\.{0,2}[^"\n]*)"/g))
      if (from.endsWith('*') === to.endsWith('*'))
        short.push([from.replace(/\*$/, ''), path.posix.join(home, base, to.replace(/\*$/, '')), from.endsWith('*')]);
  }
  const fileAt = (at) => {
      const bare = at.replace(/^\.\//, '').replace(/\/$/, ''),
        js = bare.replace(/\.([cm]?)js(x?)$/, '.$1ts$2'); // TypeScript names the file that will be there
      return (
        ENDS.map((end) => bare + end).find((f) => known.has(f)) ??
        (known.has(js) ? js : js.endsWith('.ts') && known.has(js + 'x') ? js + 'x' : null)
      );
    },
    /** The files behind one address. `isImport`: it stands where only an address can stand. */
    behind = (user, address, isImport) => {
      const at = address.replace(/(?<=.)[?#].*$/, '');
      if (/^\.{1,2}(?:\/|$)/.test(at)) {
        const to = path.posix.join(dirOf(user), at);
        return to.includes('*') ? code.filter((f) => f.startsWith(to.slice(0, to.indexOf('*')))) : [fileAt(to)];
      }
      const ways = short.filter(([from, , more]) => (more ? at.startsWith(from) && (from || isImport) : at === from));
      if (ways.length) {
        const found = ways.map(([from, to]) => fileAt(to + at.slice(from.length))).filter(Boolean);
        if (found.length) return found;
      }
      if (!isImport) return [];
      const name = at
        .split('/')
        .slice(0, at.startsWith('@') ? 2 : 1)
        .join('/');
      if (
        outside.has(name) ||
        /^(?:node|https?|data|virtual):/.test(at) ||
        (!/^[@~#$/]/.test(at) && !has('packages/' + name) && up(dir + 'x', (d) => has(d + 'node_modules/' + name)) !== null)
      )
        return [];
      return byName.get(path.posix.basename(at).replace(/\.\w+$/, '')) ?? [];
    };
  for (const user of code) {
    const text = read(user).replace(/^[ \t]*(?:import|export)\s+type\s[^;'"]*?from\s*['"][^'"\n]+['"]/gm, '');
    const add = (address, isImport) => {
      for (const f of behind(user, address, isImport)) if (f && f !== user) users.set(f, (users.get(f) ?? new Set()).add(user));
    };
    for (const [, address] of text.matchAll(
      /(?:\bfrom|\bimport|\bimport\s*\(|\brequire(?:\.\w+)?\s*\()\s*(?:\/\*[^]*?\*\/\s*)?['"`]([^'"`\n]+)['"`]/g,
    ))
      add(address, true);
    for (const [, address] of text.matchAll(/['"`]([^'"`\n\s]+)['"`]/g))
      if (/^[.@~#$]/.test(address) || short.some(([from]) => from && address.startsWith(from))) add(address, false);
    // A script that is started, by its path or its name.
    for (const [, address] of text.matchAll(/['"`]([^'"`\n\s]+\.[cm]?[jt]sx?)['"`]/g)) {
      const at = address.replace(/^.*\}/, '').replace(/^\.?\//, ''),
        started = known.has(dir + at) ? [dir + at] : at.includes('/') ? [] : (byName.get(at.replace(/\.\w+$/, '')) ?? []);
      for (const f of started) if (f !== user) users.set(f, (users.get(f) ?? new Set()).add(user));
    }
  }
  // Any other file, such as package.json, counts by its name.
  return (f) => (known.has(f) ? (users.get(f) ?? []) : code.filter((user) => read(user).includes(path.posix.basename(f))));
}

function node(plan, dir, files) {
  const { top, has, read, up } = plan,
    text = read(dir + 'package.json'),
    pkg = JSON.parse(text),
    scripts = pkg.scripts ?? {},
    rel = (f) => f.slice(dir.length),
    add = (kind, cmd) => plan.add(dir, kind, cmd);
  const needs = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length;
  if (!plan.bare && needs && up(dir + 'x', (d) => has(d + 'node_modules')) === null) {
    plan.missing.push(
      `the packages of ${dir || 'the project'} are not installed here. Install them first. ${nextStep(dir, 'Or the project tests this part another way')}`,
    );
    return;
  }
  const bin = (name) => {
    const file = `node_modules/.bin/${name}${win ? '.cmd' : ''}`,
      d = up(dir + 'x', (at) => has(at + file));
    return d === null ? '' : q(path.join(top, d, file));
  };
  const pm = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'].find((l) => has(l) || has(dir + l))?.match(/^\w+/)[0] ?? 'npm',
    alive = files.filter((f) => JS.test(f) && has(f)).map(rel),
    page = /"(?:react|vue|svelte|preact|solid-js|@angular\/core)"/.test(text);
  plan.server.push(...files.filter((f) => /\.[cm]?[jt]s$/.test(f) && (!page || /(^|\/)(?:api|server)\//.test(f))));

  if (alive.length && bin('eslint')) add('lint', `${bin('eslint')} ${list(alive)}`);
  else if (scripts.lint) add('lint', `${pm} run lint`);
  const config = read(dir + 'tsconfig.json'),
    typed = ['typecheck', 'type-check', 'types', 'check-types'].find((s) => scripts[s]);
  if (typed) add('types', `${pm} run ${typed}`);
  else if (config && bin('tsc')) add('types', `${bin('tsc')} ${/"references"/.test(config) ? '-b' : '--noEmit'}`);
  else if (scripts.build) add('build', `${pm} run build`);

  const code = plan.tracked.filter((f) => f.startsWith(dir) && JS.test(f) && !E2E.test(f)),
    usedBy = usersOf(plan, dir, code, pkg),
    works = plan.works(files),
    texts = works.filter((f) => plan.texts.has(f)),
    seen = new Set(works.filter((f) => !plan.texts.has(f)));
  for (const f of seen) for (const user of usedBy(f)) seen.add(user);
  // Of a file that got other texts only: the tests that hold an old text, and those about the texts, such as "each language has each key".
  const old = texts.flatMap((f) => plan.texts.get(f));
  for (const f of code)
    if (isTest(f) && (files.includes(f) || (texts.length && (TEXTS.test(f) || old.some((text) => read(f).includes(text)))))) seen.add(f);
  const groups = plan.choose([...seen].filter(isTest), files),
    names = (some) => some.map((f) => q(rel(f))).join(' '),
    test = scripts.test ?? '';
  const how = bin('vitest')
    ? `${bin('vitest')} run --reporter=verbose`
    : bin('jest')
      ? `${bin('jest')} --verbose --runTestsByPath`
      : /\bnode\b.*--test\b/.test(test)
        ? `node ${(test.match(/(?:--import|--require|-r)[ =]\S+/g) ?? []).join(' ')} --test --test-reporter=tap`
        : '';
  if (groups.length && how) plan.add(dir, 'test', (some) => `${how} ${names(some)}`, groups);
  else if (groups.length && test) plan.add(dir, 'test', () => `${pm} test`, [groups.flat()]); // it takes no names, and runs them all
}

/** C# without its comments. A text keeps its `//`. */
const uncommented = (text) => text.replace(/("(?:\\.|[^"\\\n])*")|\/\*[^]*?\*\/|\/\/[^\n]*/g, (_, kept) => kept ?? ' ');
/** The addresses of the controllers in this code. `/users` alone also stands in the address of another service. */
function routesOf(text) {
  return [...text.matchAll(/\bclass\s+(\w+)Controller\b/g)].map(([, name]) => {
    const route = /\[Route\(\s*@?"([^"]+)"/.exec(text)?.[1] ?? '/[controller]',
      parts = route.replace(/^~?\/?/, '').replace(/\[controller\]/gi, name);
    return new RegExp(
      `["'/]` + // a client may leave out the first `/`
        parts
          .split(/\{[^}]*\}/)
          .map((it) => it.replace(/[^\w/]/g, '\\$&'))
          .join('[^/"]+') +
        '(?![\\w-])',
      'i',
    );
  });
}

function dotnet(plan, _, files) {
  const { top, has, read, tracked } = plan,
    projects = tracked.filter((f) => /\.(?:cs|fs)proj$/.test(f)),
    hasTests = (f) => f.endsWith('.cs') && /\[(?:\w+\.)?\w*(?:Fact|Theory|Test|TestCase|TestMethod)\b/.test(read(f));
  const home = (f) => projects.filter((x) => f.startsWith(dirOf(x)) || dirOf(x) === './').sort((a, b) => b.length - a.length)[0];
  const refs = new Map(
    projects.map((x) => [
      x,
      [...read(x).matchAll(/<ProjectReference\s+Include="([^"]+)"/g)].map((m) => path.posix.normalize(dirOf(x) + m[1].replace(/\\/g, '/'))),
    ]),
  );
  const touched = new Set(files.some((f) => /\.(?:props|targets|slnx?)$/.test(f)) ? projects : files.map(home).filter(Boolean));
  if (!touched.size) {
    plan.unknown.push(...files);
    return;
  }
  const reaches = (x, seen = new Set()) => touched.has(x) || (refs.get(x) ?? []).some((r) => !seen.has(r) && reaches(r, seen.add(r)));
  const suites = projects.filter((x) => /NET\.Test\.Sdk|<IsTestProject>true|xunit|nunit|mstest/i.test(read(x)) && reaches(x));
  const tools = read('.config/dotnet-tools.json') || read('dotnet-tools.json'),
    code = files.filter((f) => f.endsWith('.cs') && has(f)),
    product = files.filter((f) => !suites.includes(home(f)));
  if (/"csharpier"/.test(tools) && code.length)
    plan.add('', 'lint', `dotnet csharpier ${/"csharpier"\s*:\s*\{\s*"version"\s*:\s*"0\./.test(tools) ? '--' : ''}check ${list(code)}`);
  plan.server.push(...product.filter((f) => /\.[cf]s$/.test(f)));

  const helpers = code.filter((f) => !product.includes(f) && !hasTests(f)), // what the tests themselves are built on
    works = plan.works([...product, ...helpers]),
    types = new Set(tracked.filter((f) => f.endsWith('.cs')).map(stem)),
    names = [
      ...new Set(
        works.flatMap((f) =>
          plan.starts.has(f)
            ? (plan.starts.get(f).match(/\b[A-Z]\w+/g) ?? []).filter((n) => types.has(n))
            : [...declared(read(f)), stem(f)],
        ),
      ),
    ],
    about = any(names),
    routes = works.flatMap((f) => routesOf(read(f)));
  const covered = new Set(suites); // what the test projects build along with them
  for (const x of covered) for (const r of refs.get(x) ?? []) covered.add(r);
  const lane = [],
    job = (kind, x, cmd, more) => lane.push({ kind, name: `${kind} ${stem(x)}`, cwd: top, cmd: `dotnet ${cmd}`, ...more });
  for (const x of [...suites, ...[...touched].filter((t) => !covered.has(t))]) job('build', x, `build ${q(x)} -c Release -nologo -v m`); // not Debug: the running app locks its files there
  for (const s of suites) {
    const own = tracked.filter((f) => f.startsWith(dirOf(s)) && hasTests(f));
    const near = own.filter((f) => {
      const text = files.includes(f) || uncommented(read(f)); // a name in a comment uses nothing
      return text === true || about.test(text) || routes.some((r) => r.test(text));
    });
    const groups = plan.choose(near, files);
    for (const [i, run] of groups.entries()) {
      const classes = new Set(
        run.flatMap((f) => {
          const all = declared(read(f)),
            tests = all.filter((c) => /Tests?|Specs?|Should/.test(c));
          return tests.length ? tests : all;
        }),
      );
      for (const [k, some] of groupsOf([...classes].map((c) => 'FullyQualifiedName~' + c)).entries())
        job(
          'test',
          s,
          `test ${q(s)} -c Release --no-build -nologo --filter ${q(some.join('|'))} --logger ${q('console;verbosity=normal')}`,
          {
            files: run,
            first: !i && groups.length > 1,
            ...((i || k) && { name: `test ${stem(s)} ${[i + 1, ...(k ? [k + 1] : [])].join('.')}` }),
          },
        );
    }
  }
  plan.lanes.push(lane);
}

function python(plan, dir, files) {
  const { top, has, read } = plan,
    rel = (f) => f.slice(dir.length),
    config = ['pyproject.toml', 'setup.cfg', 'requirements.txt', 'requirements-dev.txt'].map((n) => read(dir + n)).join('\n');
  const venv = ['.venv', 'venv'].map((v) => `${dir}${v}/${win ? 'Scripts/python.exe' : 'bin/python'}`).find(has),
    alive = files.filter(has).map(rel);
  const tool = ['uv', 'poetry'].find((name) => has(`${dir}${name}.lock`)),
    plain = win ? 'python' : 'python3',
    py = venv ? q(path.join(top, venv)) : tool ? tool + ' run python' : plain;
  plan.server.push(...files);
  if ((/\bruff\b/.test(config) || has(dir + 'ruff.toml')) && alive.length) plan.add(dir, 'lint', `${py} -m ruff check ${list(alive)}`);
  if ((/\bmypy\b/.test(config) || has(dir + 'mypy.ini')) && alive.length) plan.add(dir, 'types', `${py} -m mypy ${list(alive)}`);
  const groups = plan.choose(
    near(plan, dir, files, (f) => PY.test(f)),
    files,
  );
  // The end of its output names each failed and each skipped test, with the reason.
  if (groups.length) plan.add(dir, 'test', (some) => `${py} -m pytest -q -rfEs ${some.map((f) => q(rel(f))).join(' ')}`, groups);
}

/** Can this PC do what these files need? Asked before it takes a job from a full second PC. */
export function fitsHere(top, files) {
  const { missing, lanes } = planFor(top, files),
    commands = lanes.flat().map((j) => j.cmd);
  if (missing.length || commands.some((cmd) => /^python3? -m /.test(cmd))) return false; // no packages of this project here
  return !(own.usesDocker({ quick: commands }) || own.testcontainers(top)) || own.dockerRuns();
}

let halved = false,
  given; // the settings of the services that these tests need
/** Runs this work with the services that the start file gives these tests. They start beside the build, and end with the work. */
export async function withServices(top, tests, work) {
  const said = lib.textOf(own.startFile(top)),
    files = lib.tryGit(top, ['grep', '-nE', lib.READS, '--', ...lib.TEST_PLACES]).split('\n'),
    isRead = (line) =>
      tests.some((f) => sameKind(line.split(':')[0], f)) && said.includes(new RegExp(lib.READS).exec(line)?.[0].match(/\w+$/)[0]),
    services = tests.length && /\btests\(/.test(said) && files.filter(Boolean).some(isRead) ? own.servicesOfTests(top) : null;
  given = services?.settings;
  try {
    return await work();
  } finally {
    given = null;
    await services?.end();
  }
}
export async function runPlan(lanes, reports) {
  fs.rmSync(reports, { recursive: true, force: true });
  fs.mkdirSync(reports, { recursive: true });
  const less = process.env.SANAD_LESS;
  if (less && !halved) useHalf();
  halved = true;
  if (!process.env.SANAD_THERE) lib.attempt(() => os.setPriority(10)); // the children take it over, so this PC stays usable
  const waiting = [...lanes],
    done = [],
    begun = new Set(), // the containers of the project's own commands
    env = { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', DOTNET_CLI_UI_LANGUAGE: 'en', MSBUILDDISABLENODEREUSE: '1' };
  delete env.NODE_TEST_CONTEXT;
  const worker = async () => {
    for (let lane; (lane = waiting.shift());)
      for (const job of lane) {
        if (job.kind === 'test') Object.assign(env, await given);
        const log = path.join(reports, job.name.replace(/[^\w.-]/g, '_') + '.log'),
          set = (await job.ready?.(env, reports)) ?? { env };
        begun.add(set);
        const from = Date.now();
        if (set.failed) fs.writeFileSync(log, set.failed);
        const out = set.failed
            ? { code: 1, text: set.failed }
            : await lib.runToLog(job.run ?? job.cmd, { cwd: job.cwd, env: set.env, log }),
          r = { ...job, log, took: Math.round((Date.now() - from) / 1000), ...out };
        done.push(job.kind === 'test' ? { ...r, ...resultOf(r) } : r);
        if (r.code !== 0 && r.kind === 'build') break;
        if (r.code !== 0 && job.first) {
          done.unrun = [...(done.unrun ?? []), lane.slice(lane.indexOf(job) + 1)];
          break; // what the change broke is known: that comes first
        }
      }
  };
  try {
    const side = Math.floor(os.cpus().length / 4);
    await Promise.all(Array.from({ length: less ? Math.max(1, Math.floor(side / 2)) : Math.max(2, side) }, worker));
  } finally {
    for (const set of begun) set.done?.();
  }
  return done;
}

const REAL_DB = /Testcontainers|UseNpgsql|UseSqlServer|UseMySql|DATABASE_URL|ConnectionStrings?\b|(?:postgres(?:ql)?|mysql|mongodb):\/\//i;
const RAW_SQL =
  /\b(?:ExecuteUpdate|ExecuteDelete|FromSql\w*|ExecuteSql\w*|SqlQuery\w*)(?:Async)?\s*[<(]|\bmigrationBuilder\.|\$(?:query|execute)Raw|sequelize\.query|\bknex\.raw\(|\bcursor\.execute\(/;
/** Did a chosen test use a real database, by its own text or through a fixture it names? */
function usesDatabase({ tracked, read, tests }) {
  const fixtures = tracked.filter((f) => /\.(?:cs|py|[cm]?[jt]s)$/.test(f) && /test|spec|fixture/i.test(f) && REAL_DB.test(read(f))),
    names = any(fixtures.flatMap((f) => [...declared(read(f)), stem(f)]));
  return tests.some((f) => REAL_DB.test(read(f)) || names.test(read(f)));
}
/** The first of these files whose code changed, not only its texts and comments. */
function logicChanged(top, sha, files) {
  if (!files.length) return undefined;
  const parts = lib.diffOf(top, sha),
    bare = (l) => l.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*|^\s*[#*].*|\s+/g, '');
  return files.find((f) => {
    const lines = parts.find((part) => part.file === f)?.lines ?? [],
      side = (sign) => lines.filter((l) => l[0] === sign).map((l) => bare(l.slice(1)));
    return side('+').join('') !== side('-').join('');
  });
}

/** Where the texts of a page lie, for each language, and the tests about them. */
const TEXTS = /(?:^|[/._-])(?:i18n|locales?|lang(?:uage)?s?|translations?|messages)(?=[/._-])/i;
/** The files that start a .NET app where only services came in or went out: they concern these services, not each test that starts the app. */
function startsOf(top, from) {
  const LINE = /^.\s*(?:using\s[\w.= ]+;|\/\/.*|(?:[\w.]*\.)?(?:Try)?Add(?:Keyed)?(?:Scoped|Singleton|Transient|HostedService)\b.*;|)\s*$/;
  return new Map(
    lib
      .diffOf(top, from)
      .filter(({ file, lines }) => /(?:^|\/)(?:Program|Startup)\.cs$/.test(file) && lines.length && lines.every((l) => LINE.test(l)))
      .map(({ file, lines }) => [file, lines.join('\n')]),
  );
}
/** Files where only texts changed or came in, such as those of a language: each with the texts of the lines that went out. */
function textsOnly(top, from) {
  const LINE = /^\s*(?:['"]?[\w$.-]+['"]?\s*:\s*)?(['"`])((?:\\.|(?!\1|\$\{).)*)\1\s*[,;]?\s*(?:\/\/.*)?$/,
    only = new Map();
  for (const { file, lines } of lib.diffOf(top, from)) {
    const moved = lines.filter((l) => /^[+-]/.test(l) && l.slice(1).trim());
    if (TEXTS.test(file) && !isTest(file) && moved.length && moved.every((l) => LINE.test(l.slice(1))))
      only.set(
        file,
        moved
          .filter((l) => l[0] === '-')
          .map((l) => LINE.exec(l.slice(1))[2].replace(/\\(.)/g, '$1'))
          .filter((text) => text.length > 3),
      );
  }
  return only;
}

const firstLines = (text) => {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()),
    hot = lines.findIndex((l) => /\berror\b|\bfail|not ok|✗|✖|×|exception/i.test(l));
  return lines
    .slice(hot < 0 ? -12 : hot)
    .slice(0, 12)
    .map((l) => '    ' + l.slice(0, 220))
    .join('\n');
};
function failure(j, old = []) {
  const gone = cannotStart(j),
    kept = j.ready ? 'These commands were kept for this part and no longer start' : 'The project may run this another way';
  if (/docker/i.test(gone) && /connect/i.test(gone)) return `${j.name} cannot start here: ${own.DOCKER_OFF}`;
  if (gone) return `${j.name} cannot start here: ${gone}\n    ${nextStep(j.folder, kept)}\n    whole output: ${j.log}`;
  const named = j.kind === 'test' ? failuresOf(j.text).filter((it) => ![...old, ...(j.late ?? [])].includes(it.name)) : [];
  return `${j.name} failed: ${j.cmd.slice(0, 160)}\n${named.length ? namesOf(named) : firstLines(j.text)}\n    whole output: ${j.log}`;
}

const SETTING = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g;
/** Each skipped test with the setting that it lacks. */
function skippedLines(skipped, { tracked, read, tests }) {
  const reads = (f) => (read(f).match(new RegExp(lib.READS, 'g')) ?? []).map((r) => r.match(/\w+$/)[0]),
    helpers = tracked.filter((f) => isCode(f) && /test|spec|fixture/i.test(f) && !tests.includes(f) && reads(f).length);
  const needs = (name) => {
    const said = name.match(SETTING);
    if (said) return said;
    const word = name
        .split(/ # | \(|: | > /)[0]
        .split(/[.:/]/)
        .at(-1)
        .trim(),
      mine = tests.filter((f) => word && read(f).includes(word)),
      used = mine.flatMap((f) => [f, ...helpers.filter((h) => any([stem(h), ...declared(read(h))]).test(read(f)))]);
    return used.flatMap(reads).filter((setting) => !process.env[setting]);
  };
  const lines = skipped.slice(0, 10).map((name) => {
    const settings = [...new Set(needs(name))].join(', ');
    return `    ${name.slice(0, 200)}${settings ? `\n        needs ${settings}. A throwaway one goes into the start file: tests({ NAME: value })` : ''}`;
  });
  return [...lines, ...(skipped.length > 10 ? [`    and ${skipped.length - 10} more`] : [])].join('\n');
}

const LATE = /time[d ]*-?out/i,
  LOST = /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|time[d ]*-?out|connection|connect to/i;
/** The jobs with tests, for these files alone. */
const testLanes = (top, files, parts) =>
  planFor(top, files, { alone: true, parts }).lanes.filter((lane) => lane.some((j) => j.kind === 'test'));
/** Is it a test of this file? .NET names only the class. */
const isIn = (it, f) => (it.file ? it.file.replaceAll('\\', '/').endsWith(f) || f.endsWith(it.file) : it.name.includes(stem(f)));
/**
 * A test that hit its time limit beside all others runs once more, alone. So does a red one in a file that the branch did not change, as
 * long as there are few. What passes then is no failure: `late` names it.
 */
async function runAgain(top, jobs, reports, changed) {
  const named = (j) => (j.kind === 'test' && !j.hung && failuresOf(j.text).length === j.failed ? failuresOf(j.text) : []),
    others = (j, it) => (j.files ?? []).some((f) => isIn(it, f) && !changed.includes(f)),
    all = jobs.flatMap((j) => named(j).filter((it) => others(j, it))),
    late = new Map(jobs.map((j) => [j, named(j).filter((it) => LATE.test(it.why) || (all.length < 6 && others(j, it)))])),
    files = jobs.flatMap((j) => (j.files ?? []).filter((f) => late.get(j).some((it) => isIn(it, f))));
  if (!files.length) return;
  const again = (await runPlan(testLanes(top, files), reports)).filter((j) => j.kind === 'test' && j.ran && !j.hung),
    red = again.flatMap((j) => failuresOf(j.text)).map((it) => it.name);
  for (const j of jobs) {
    const mine = late.get(j).filter((it) => !red.includes(it.name) && again.some((one) => one.files.some((f) => isIn(it, f))));
    if (!mine.length) continue;
    j.late = mine.map((it) => it.name);
    j.failed = Math.max(0, j.failed - mine.length);
    if (!j.failed) j.code = 0;
  }
}
/**
 * The names of the failed tests, for each job, that fail in the same way on the commit that the branch began on. They run there in a
 * copy that also has what git ignores. A lost connection excuses nothing. `proven`: what a check of this code found already.
 */
async function redBefore(top, sha, jobs, ignored, proven) {
  const same = (one) => one.why.replace(/\(?\d+(?:\.\d+)? ?m?s\)?|0x[0-9a-f]+|[0-9a-f]{8}-[0-9a-f-]{27}|(?:\w:)?[\\/]\S+/gi, ''),
    isProven = (it) => proven.some((old) => old.name === it.name && old.why === same(it)),
    named = (j) => failuresOf(j.text).filter((it) => !j.late?.includes(it.name)),
    open = jobs.filter((j) => j.kind === 'test' && !j.hung && j.files?.length && j.failed && named(j).length === j.failed),
    asked = open.filter((j) => named(j).some((it) => !isProven(it) && !LOST.test(it.why))),
    there = new Set(git(top, ['ls-tree', '-r', '--name-only', '-z', sha]).split('\0')),
    filesOf = (j) => (redFilesOf(j).length ? redFilesOf(j) : j.files), // one that shows no file: all of its job
    files = [...new Set(asked.flatMap(filesOf))].filter((f) => there.has(f));
  let why = jobs.some((j) => j.kind === 'test') && !open.length ? 'the output of the tests does not name each failed one' : '';
  if (files.length) {
    const folders = ignored.filter((f) => f.endsWith('/')),
      copy = copyOf(top, sha, folders);
    try {
      for (const f of ignored)
        if (!f.endsWith('/') && !isBig(top, f)) fs.cpSync(path.join(top, f), path.join(copy.dir, f), { force: false });
      const then = (await runPlan(testLanes(copy.dir, files, own.partsOf(top)), copy.runs)).filter((j) => j.kind === 'test');
      if (!testsIn(then))
        why =
          'they did not start there: ' + (then.map(cannotStart).find(Boolean) ?? then[0]?.text.trim().split('\n')[0] ?? 'the build failed');
      for (const it of then.flatMap((j) => failuresOf(j.text))) if (!isProven(it)) proven.push({ name: it.name, why: same(it) });
    } finally {
      copy.end();
    }
  }
  const names = (j) => named(j).flatMap((it) => (isProven(it) && !LOST.test(it.why) ? [it.name] : []));
  return { old: new Map(open.map((j) => [j, names(j)]).filter(([, some]) => some.length)), why };
}
/** What git ignores and a tool makes again. */
const AGAIN =
  /(?:^|\/)(?:node_modules|venv|dist|build|bin|obj|out|target|coverage|logs?|tmp|TestResults|test-results|htmlcov|playwright-report|[\w.-]+\.egg-info|__pycache__|\.(?!env)[\w-]+)\/$|\.(?:log|tsbuildinfo|pyc|user|suo)$|(?:^|\/)(?:\.DS_Store|Thumbs\.db|\.eslintcache|next-env\.d\.ts)$/i;
const onlyHere = (top) => lib.linesOf(top, ['ls-files', '-o', '-i', '--exclude-standard', '--directory']).filter((f) => !AGAIN.test(f));
const isBig = (top, f) => lib.attempt(() => fs.statSync(path.join(top, f)).size, Infinity) > 5_000_000;
/** The files of the tests that failed. */
const redFiles = ({ files = [], text }) =>
  failuresOf(text).flatMap((it) => files.filter((f) => f.endsWith(it.file) || it.file.replaceAll('\\', '/').endsWith(f)));
/** The files of the tests that failed here and not before this change. None: the output does not say all of them. */
function redFilesOf(j, old = []) {
  const named = j.kind === 'test' && !j.hung ? failuresOf(j.text).filter((it) => !j.late?.includes(it.name)) : [],
    files = named.filter((it) => !old.includes(it.name)).map((it) => (j.files ?? []).filter((f) => isIn(it, f)));
  return named.length === j.failed && files.every((some) => some.length) ? files.flat() : [];
}
/** Does a test, or a file that it names, use this ignored thing? */
function unknownTo(tests, top, f) {
  const code = () => lib.linesOf(top, ['ls-files', '-o', '-i', '--exclude-standard', '--', f]).some(isCode);
  if (f.endsWith('/') ? !code() : !isBig(top, f)) return false;
  const name = path.posix.basename(f),
    users = lib.tryGit(top, ['grep', '-lwF', '-e', name]).split('\n').filter(isCode),
    uses = any([name, ...users.map(stem)]);
  return tests.some((t) => uses.test(lib.textOf(path.join(top, t))));
}
const testsIn = (done) => done.reduce((n, j) => n + (j.ran ?? 0), 0);
/** The exit code. Something is missing on the second PC: the first one tries it then. */
const exitOf = (problems, done) => (!problems.length ? 0 : process.env.SANAD_THERE && done.some(cannotStart) ? lib.MISSING_THERE : 1);
/** The files that differ from a commit or tree, new ones too, without texts and pictures. */
export const changedSince = (top, rev) => [
  ...new Set(
    (git(top, ['diff', '--no-renames', '--name-only', '-z', rev]) + git(top, ['ls-files', '-o', '--exclude-standard', '-z']))
      .split('\0')
      .filter((f) => f && !PROSE.test(f)),
  ),
];

/** Tries the project's own commands for one part once, there or here, and keeps them only when they ran. */
async function keep(top, [folder, ...options]) {
  const part = { before: [], quick: [], compose: '' },
    where = lib.inRepo(top, folder),
    dir = where && where + '/';
  while (options.length) {
    const [option, value] = options.splice(0, 2);
    if (!value || !['--tests', '--quick', '--slow', '--before', '--compose'].includes(option)) throw new Error(USAGE);
    if (option === '--tests' || option === '--slow') part[option.slice(2)] = value;
    else if (option === '--compose') part.compose = fs.readFileSync(value, 'utf8');
    else part[option.slice(2)].push(value);
  }
  if ((!part.tests && !part.quick.length) || !fs.existsSync(path.join(top, dir))) throw new Error(USAGE);
  const wrong = own.refusal(top, dir, part);
  if (wrong) throw new Error(wrong);
  const file = own.keptFile(top),
    before = own.partsOf(top);
  part.ci = own.ciOf(top, dir);
  lib.writeJson(file, { ...before, [dir]: { ...part, trying: true } });
  const code = (await elsewhere('check', ['--try', dir || '.'])) ?? (await tryOut(top, dir));
  lib.writeJson(file, code === 0 ? { ...before, [dir]: { ...part, at: Date.now() } } : before);
  if (code === 0) console.log(`Kept for ${dir || 'the whole project'}. Every later task uses them.`);
  return code;
}
/** Runs the commands of one part once. */
async function tryOut(top, dir) {
  const part = readJson(own.keptFile(top))[dir],
    changed = changedSince(top, lib.baseOf(top).sha).filter((f) => f.startsWith(dir)),
    plan = planFor(top, changed, { parts: null }),
    code = (f) => f.startsWith(dir) && isTest(f) && !E2E.test(f) && isCode(f),
    folders = Map.groupBy(plan.tracked.filter(code), (f) => f.slice(dir.length).split('/')[0]), // one that lies alone may be a leftover that CI never runs
    [most = []] = [...folders.values()].sort((a, b) => b.length - a.length),
    first = most.find((f) => /\btest/i.test(plan.read(f))),
    tests = [...new Set(plan.tests)].filter(plan.has),
    done = await runPlan(
      own.jobsOf(top, dir, part, [tests.length ? tests : first ? [first] : []]),
      path.join(stateDir(top), 'try-' + path.basename(top)),
    );
  const problems = done.flatMap((j) => {
    if (cannotStart(j)) return [failure(j)];
    if (j.kind === 'test' && !j.ran) return [`its output names no test. Let it name them, or ${failure(j)}`];
    return [];
  });
  if (part.tests && !done.some((j) => j.kind === 'test')) problems.push('there is no test file to try the tests on');
  const red = done.filter((j) => j.code && !problems.length).map((j) => 'They start, and this is red now: ' + failure(j)),
    ran = testsIn(done);
  console.log(
    [`check: ${problems.length ? 'NOT kept' : 'tried'}, ${done.length} command(s), ${ran} test(s) ran.`, ...problems, ...red].join('\n- '),
  );
  return exitOf(problems, done);
}

async function main(args) {
  const top = lib.topOf(process.cwd()),
    state = stateDir(top),
    start = Date.now(),
    tree = lib.treeOf(top),
    reports = path.join(state, 'run-' + path.basename(top)),
    few = (all) => all.slice(0, 8).join('; ');
  if (args[0] === '--commands' && args.length > 1) return keep(top, args.slice(1));
  if (args[0] === '--commands') {
    const all = Object.entries(own.partsOf(top)).map(([folder, part]) => `  ${folder || '.'}: ${own.namesOf(part)}`);
    console.log(`${USAGE}\nKept so far:${all.length ? '\n' + all.join('\n') : ' nothing'}`);
    return 0;
  }
  if (args[0] === '--try' && process.env.SANAD_THERE) return tryOut(top, args[1] === '.' ? '' : args[1]);
  if (args.length && args[0] !== '--warm' && (args[0] !== '--only' || !args[1])) throw new Error(USAGE);
  const isWarm = args[0] === '--warm',
    named = isWarm && !args[1] ? changedSince(top, lib.baseOf(top).sha) : args.slice(1).map((f) => lib.inRepo(top, f)),
    /** This code builds: the reviewers and the app may start on it. The second PC has exactly this commit; here no changed file may lie beside it. */
    builds = (code, exact) => {
      if (isWarm && code === 0 && (exact || dirty(top).every((l) => l.startsWith('??'))))
        lib.writeJson(lib.warmFile(top, tree), { at: Date.now() });
      return code;
    };
  if (args[0] === '--only' && dirty(top).length) throw new Error('commit first: --only runs the last commit');
  const fits = () => fitsHere(top, args.length ? named : changedSince(top, lib.baseOf(top).sha)),
    there = await elsewhere('check', [...args.slice(0, 1), ...named], isWarm ? {} : { fits });
  if (there !== null) return builds(there, true);
  if (args.length) {
    const warm = isWarm,
      plan = planFor(top, named, { alone: !warm }),
      lanes = plan.lanes.map((lane) => lane.filter((j) => (warm ? /^(?:build|types)$/.test(j.kind) : lane.some((x) => x.kind === 'test')))),
      done = await withServices(top, warm ? [] : plan.tests, () => runPlan(lanes, reports + args[0])),
      ran = testsIn(done),
      problems = [...plan.missing, ...done.filter((j) => j.code !== 0).map((j) => failure(j))];
    if (!warm && !ran && !problems.length) problems.push('no test ran: none of these files holds one that I know');
    const first = `check: ${problems.length ? 'FAILED' : 'passed'}, ${done.length} command(s), ${ran} test(s) ran.`;
    console.log([first, ...problems, 'This does not count for a push.'].join('\n- '));
    return builds(exitOf(problems, done));
  }
  const base = lib.baseOf(top),
    loose = dirty(top),
    parts = own.partsOf(top);
  // What a passed check saw needs no second run. It saw no commands that were kept later, and not what CI leaves out for another base.
  const into = lib.intoOf(top),
    before = lib.lastChecked(top, base.sha),
    seenOn = (code) => {
      const seen = readJson(lib.checkFile(top, code));
      return seen?.into === into && !Object.values(parts).some((part) => part.at > seen.at) ? seen : null;
    },
    last = seenOn(before) ? before : '',
    redThen = seenOn(before)?.red ?? [], // what that check saw is green but these
    { proven = [] } = (!loose.length && seenOn(tree)) || {}, // what a check of exactly this code found, though it did not pass
    changed = changedSince(top, base.sha),
    fresh = last ? changedSince(top, last) : changed,
    since = (rev) => new Set([...lib.onlyRemarks(top, rev)].filter((f) => !isTest(f))), // a comment may set up a test
    texts = new Map(),
    ci = ciFor(top, {
      base: into,
      changed,
      tracked: git(top, ['ls-files', '-z']).split('\0').filter(Boolean),
      read: (f) => texts.get(f) ?? texts.set(f, lib.textOf(path.join(top, f))).get(f),
    }),
    whole = planFor(top, changed, { why: ci, same: since(base.sha), texts: textsOnly(top, base.sha), starts: startsOf(top, base.sha) }),
    plan = last
      ? planFor(top, [...new Set([...fresh, ...redThen])], {
          why: ci,
          same: since(last),
          texts: textsOnly(top, last),
          starts: startsOf(top, last),
        })
      : whole;
  const byCommand = whole.ownTests.length > 0;
  if (plan.unknown.length) {
    const folder = plan.unknown[0].split('/').slice(0, -1)[0] ?? '';
    console.log(`check: ${nextStep(folder, 'I do not know how to check ' + few(plan.unknown))}`);
    return 2;
  }

  const { done, red, lacks, old, apart, unrun } = await withServices(top, plan.tests, async () => {
    const done = plan.missing.length ? [] : await runPlan(plan.lanes, reports);
    await runAgain(
      top,
      done.filter((j) => j.code),
      reports + '-again',
      changed,
    );
    const { unrun = [] } = done;
    // It failed only beside the others: then nothing is broken, and the rest runs now.
    if (unrun.length && !done.some((j) => j.code !== 0)) {
      done.push(...(await runPlan(unrun, reports + '-rest')));
      unrun.length = 0;
    }
    const red = done.filter((j) => j.code !== 0),
      ignored = red.some((j) => j.kind === 'test') ? onlyHere(top) : [],
      lacks = ignored.filter((f) => unknownTo(red.flatMap(redFiles), top, f)),
      compared = red.length && !lacks.length && !red.some(cannotStart),
      { old, why: apart } = compared ? await redBefore(top, base.sha, red, ignored, proven) : { old: new Map(), why: '' };
    return { done, red, lacks, old, apart, unrun: unrun.flat() };
  });
  const failed = red.filter((j) => !old.has(j) || old.get(j).length < j.failed), // one test that is red only here is enough
    tests = done.filter((j) => j.kind === 'test');
  const ran = testsIn(tests),
    skipped = tests.flatMap((j) => j.skipped),
    problems = [...plan.missing, ...failed.map((j) => failure(j, old.get(j)))],
    notes = [],
    waiting = unrun.flatMap((j) => j.files ?? []);
  if (waiting.length)
    problems.push(
      `${waiting.length} more test file(s) did not run yet, because a test nearest to the change is red. The next check runs them`,
    );
  const why = lacks.length ? `it uses ${few(lacks)}, which git ignores` : apart && apart + '. The next check tries only that again';
  if (why) notes.push('Whether a red test was red before this change too, nobody can say: ' + why);
  const late = done.flatMap((j) => j.late ?? []);
  if (late.length) notes.push(`${late.length} test(s) failed beside the others and passed alone: ${few(late)}`);
  const oldRed = [...old.values()].flat(),
    names = [...new Set([...oldRed, ...((last && !fresh.length && seenOn(last).before) || [])])]; // the same code again: old faults are still there
  if (names.length)
    notes.push(
      `For the hand-over: ${names.length} test(s) are red before this change too, in the same way on ${base.sha.slice(0, 8)}: ${few(names)}`,
    );
  // Green must stand on something that passed.
  if (old.size && ran <= oldRed.length) problems.push('no test that covers the change passed: all of them are red before this change too');
  if (skipped.length) problems.push(`${skipped.length} test(s) that cover the change were skipped:\n${skippedLines(skipped, whole)}`);
  for (const j of tests)
    if (j.code === 0 && !j.ran && !j.skipped.length) problems.push(`${j.name} was started and no test ran in it: its output names none`);
  const chosen = whole.tests.length || whole.ownTests.some((cmd) => !cmd.includes('{files}'));
  if (!chosen && !problems.length && changed.length) {
    const logic = logicChanged(
      top,
      base.sha,
      whole.server.filter((f) => !isTest(f)),
    );
    if (logic) problems.push(`no test covers this change of logic in ${logic}`);
    else notes.push('For the hand-over: no test covers this change');
  }
  const raw = lib.diffOf(top, base.sha).some(({ lines }) => lines.some((l) => RAW_SQL.test(l))) && 'raw SQL in the change',
    sql = changed.find((f) => /\.sql$|(^|\/)migrations?\//i.test(f)) ?? raw;
  if (sql && !byCommand && !usesDatabase(whole)) problems.push(`no test against a real database ran, and the change needs one (${sql})`);
  if (whole.left.length)
    notes.push(
      `${whole.left.length} more test file(s) use the changed code and are left to CI, which runs them for a pull request into ${into}`,
    );
  if (plan.rest.length) notes.push(`${plan.rest.length} more test file(s) ran here too, because CI does not run them`);
  const alone = reasons(ci, [...new Set(whole.tests)]);
  if (alone.length) notes.push('CI does not run these tests: ' + few(alone));
  for (const [folder, part] of Object.entries(parts)) {
    if (!changed.some((f) => own.partOf(parts, f) === folder)) continue;
    const moved = own.ciChanged(top, folder, part);
    notes.push(`For the hand-over, the project's own commands for ${folder || 'it'}: ${own.namesOf(part)}`);
    if (part.slow) notes.push(`For the hand-over, left to CI: ${part.slow}`);
    if (moved.length) notes.push(`${few(moved)} changed since these commands were kept. ${nextStep(folder, 'They may be out of date')}`);
  }
  if (whole.later.length) notes.push('Not run here, tell the developer: ' + few(whole.later));

  const long = done.filter((j) => j.took > 30).sort((a, b) => b.took - a.took);
  if (long.length) notes.push(`The longest: ${few(long.map((j) => `${j.name} ${j.took} s`))}`);
  const ok = !problems.length,
    // Nothing is wrong but tests whose files are known: the next check needs only these, and what changes until then.
    reds = failed.map((j) => redFilesOf(j, old.get(j))),
    isOnly = problems.length === failed.length + (waiting.length ? 1 : 0) && reds.every((files) => files.length);
  if (!loose.length && !dirty(top).length && lib.treeOf(top) === tree)
    lib.writeJson(lib.checkFile(top, tree), {
      ok,
      why: problems.map((x) => x.split('\n')[0]).join('; '),
      into,
      at: Date.now(),
      ...(isOnly && { red: [...new Set([...reds.flat(), ...waiting])] }),
      before: names,
      proven,
    });
  else
    notes.push(
      `This result does NOT count for a push: ${loose.length ? 'not committed: ' + few(loose.map((l) => l.slice(3))) : 'the code changed while it ran'}. Commit, then run it again.`,
    );
  console.log(
    [
      `check: ${ok ? 'passed' : 'FAILED'} in ${Math.round((Date.now() - start) / 1000)} s, ${last ? `${fresh.length} changed file(s) since the last ${redThen.length ? `check, where ${redThen.length} test file(s) failed` : 'passed check'}, ${changed.length} on the branch` : `${changed.length} changed file(s) since ${base.name}`}, ${ran} test(s) ran: ${done.map((j) => j.name).join(', ') || 'nothing to build or test'}.`,
      ...problems,
      ...notes,
    ].join('\n- '),
  );
  return exitOf(problems, done);
}

lib.start('check', import.meta.url, timed('check', main));
