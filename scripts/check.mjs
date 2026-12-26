#!/usr/bin/env node
// check.mjs: builds, lints, checks types and runs the tests of what changed, with the project's own tools.
const USAGE = `use nothing, or --warm <file> ...   only the first .NET build for these files, before the work starts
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
import * as lib from './lib.mjs';
import * as own from './own.mjs';
import { elsewhere } from './remote.mjs';
import { useHalf } from './room.mjs';

const { dirty, git, q, readJson, stateDir, win } = lib,
  { cannotStart, nextStep } = own;
const MANY = 60; // more test files than this: the nearest run, the rest is left to CI
const list = (files) => (files.length > MANY ? '.' : files.map(q).join(' '));
export const PROSE = /\.(?:md|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|pdf)$|(^|\/)(?:LICENSE|\.git\w+|\.editorconfig)$/i;
const JS = /\.(?:[cm]?[jt]sx?|vue|svelte)$/,
  NET = /\.(?:cs|fs|razor|cshtml|csproj|fsproj|props|targets|slnx?)$/,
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
 */
export function planFor(top, changed, alone = false, parts = own.partsOf(top)) {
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
    left: [],
    missing: [],
    server: [],
    unknown: changed.filter((f) => OTHER.test(f)),
    later: all.filter((f) => E2E.test(f)),
    ownTests: [],
    bare: !parts,
  };
  plan.add = (dir, kind, cmd) => plan.lanes.push([{ kind, cmd, cwd: path.join(top, dir), folder: dir, name: `${kind} ${dir}`.trim() }]);
  /** The tests of the change. Too many: the changed ones and those named after a changed class or file. */
  plan.choose = (near, files) => {
    if (alone) near = near.filter((f) => files.includes(f));
    const names = files.filter((f) => !isTest(f)).map((f) => stem(f).toLowerCase()),
      named = near.filter((f) => files.includes(f) || names.some((n) => stem(f).toLowerCase().startsWith(n)));
    const run = near.length <= MANY ? near : named.length ? named : near.slice(0, MANY);
    plan.left.push(...near.filter((f) => !run.includes(f)));
    plan.tests.push(...run);
    return run.filter(has);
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
      const chosen = planFor(top, files, alone, null); // as for any other project of this kind
      for (const list of ['tests', 'left', 'server']) plan[list].push(...chosen[list]);
      tests = [...new Set(chosen.tests)].filter(has);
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
    seen = new Set(files);
  for (let wave = files; wave.length;) {
    // who imports it, who imports that, and so on
    const from = any(
      wave.map((f) => (stem(f) === 'index' ? path.posix.basename(dirOf(f)) : stem(f))),
      '["\'`/]',
      '(?:/index)?(?:\\.\\w+)?["\'`]',
    );
    wave = code.filter((f) => !seen.has(f) && from.test(read(f)));
    wave.forEach((f) => seen.add(f));
  }
  const chosen = plan.choose([...seen].filter(isTest), files),
    run = chosen.map((f) => q(rel(f))).join(' '),
    test = scripts.test ?? '';
  const how = bin('vitest')
    ? `${bin('vitest')} run --reporter=verbose`
    : bin('jest')
      ? `${bin('jest')} --verbose --runTestsByPath`
      : /\bnode\b.*--test\b/.test(test)
        ? `node ${(test.match(/(?:--import|--require|-r)[ =]\S+/g) ?? []).join(' ')} --test --test-reporter=tap`
        : '';
  if (run && (how || test)) add('test', how ? `${how} ${run}` : `${pm} test`);
}

function dotnet(plan, _, files) {
  const { top, has, read, tracked } = plan,
    projects = tracked.filter((f) => /\.(?:cs|fs)proj$/.test(f)),
    hasTests = (f) => f.endsWith('.cs') && /\[(?:\w+\.)?(?:Fact|Theory|Test|TestCase|TestMethod|DataTestMethod)\b/.test(read(f));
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
    names = [...new Set([...product, ...helpers].flatMap((f) => [...declared(read(f)), stem(f)]))],
    about = any(names),
    routes = names.filter((n) => /Controller$/.test(n)).map((n) => '/' + n.slice(0, -10).toLowerCase());
  const covered = new Set(suites); // what the test projects build along with them
  for (const x of covered) for (const r of refs.get(x) ?? []) covered.add(r);
  const lane = [],
    job = (kind, x, cmd) => lane.push({ kind, name: `${kind} ${stem(x)}`, cwd: top, cmd: `dotnet ${cmd}` });
  for (const x of [...suites, ...[...touched].filter((t) => !covered.has(t))]) job('build', x, `build ${q(x)} -c Release -nologo -v m`); // not Debug: the running app locks its files there
  for (const s of suites) {
    const own = tracked.filter((f) => f.startsWith(dirOf(s)) && hasTests(f));
    const near = own.filter((f) => files.includes(f) || about.test(read(f)) || routes.some((r) => read(f).toLowerCase().includes(r))),
      run = plan.choose(near, files);
    const classes = new Set(
      run.flatMap((f) => {
        const all = declared(read(f)),
          tests = all.filter((c) => /Tests?|Specs?|Should/.test(c));
        return tests.length ? tests : all;
      }),
    );
    if (run.length)
      job(
        'test',
        s,
        `test ${q(s)} -c Release --no-build -nologo --filter ${q([...classes].map((c) => 'FullyQualifiedName~' + c).join('|'))} --logger ${q('console;verbosity=normal')}`,
      );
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
  const run = plan
    .choose(
      near(plan, dir, files, (f) => PY.test(f)),
      files,
    )
    .map((f) => q(rel(f)));
  if (run.length) plan.add(dir, 'test', `${py} -m pytest -q -rs ${run.join(' ')}`);
}

/** What the output of a test tool says: how many ran, and which were skipped, and why. */
export function resultOf({ text, code, cmd }) {
  const TOTALS =
      /^(?:\s*Tests:?\s+\d.*|=*\s*\d+ (?:passed|failed|skipped|errors?)\b.*\bin [\d.]+.*|# (?:pass|fail|skipped|todo) \d+| *(?:Passed|Failed|Skipped): +\d+|(?:Passed|Failed|Skipped)! .*|Ran \d+ tests? in .*|(?:OK|FAILED) \(.*\)|test result: .*|\s+\d+ (?:passing|failing|pending)\b.*)\s*$/gm,
    totals = (text.match(TOTALS) ?? []).join('\n');
  const count = (words, from = totals) =>
    [...from.matchAll(new RegExp(`(\\d+) (?:${words})|(?:${words})[:=]? *(\\d+)`, 'gi'))].reduce((n, m) => n + Number(m[1] ?? m[2]), 0);
  const reasonOf = (name) => {
    const next = text.split(name + ' [SKIP]')[1]?.split('\n')[1]; // xUnit says it on the next line
    return next ? ` (${next.replace(/^\[.*?\]/, '').trim()})` : '';
  };
  const SKIPPED =
      /^\s*(?:ok \d+ - (.*? # (?:SKIP|TODO)\b.*)|SKIPPED \[\d+\] (.*)|[↓○] (?:skipped |todo )?(.*)|Skipped (.*?) \[.*|--- SKIP: (\S+).*)$/gm,
    skips = [...text.matchAll(SKIPPED)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[5] ?? m[4] + reasonOf(m[4])).trim()),
    skipped = [...new Set(skips)];
  let n = count('skipped|todo|pending|ignored'),
    failed = count('failed|fail'),
    ran = count('passed|pass|ran') + failed;
  if (!ran) {
    // Go names each test. Others say how many there were, and then how many of them went wrong: the last such line counts.
    const go = (word) => text.match(new RegExp(`^\\s*--- ${word}: `, 'gm'))?.length ?? 0,
      ALL =
        /^\W*(?:\w+\W+)?(?:Tests run: |Tests: |OK \(|Executed )?(\d+)(?: (?:tests?|examples?|specs?)(?:,| completed)|, (?:Failures|Assertions)).*$/gm,
      [line = '', all] = [...text.matchAll(ALL)].at(-1) ?? [];
    failed = go('FAIL') + count('failures?|failed|errors?', line);
    n ||= count('pending|skipped|ignored', line);
    ran = go('PASS') + go('FAIL') + Math.max(0, Number(all ?? 0) - n);
  }
  // A run that names no test ran none, whatever its exit code says.
  return {
    ran,
    code: code || Number(failed > 0),
    skipped: skipped.length || !n ? skipped : [`${n} of \`${cmd.slice(0, 80)}\``],
  };
}

/** Can this PC do what these files need? Asked before it takes a job from a full second PC. */
export function fitsHere(top, files) {
  const { missing, lanes } = planFor(top, files),
    commands = lanes.flat().map((j) => j.cmd);
  if (missing.length || commands.some((cmd) => /^python3? -m /.test(cmd))) return false; // no packages of this project here
  return !(own.usesDocker({ quick: commands }) || own.testcontainers(top)) || own.dockerRuns();
}

let halved = false;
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
        const log = path.join(reports, job.name.replace(/[^\w.-]/g, '_') + '.log'),
          set = (await job.ready?.(env, reports)) ?? { env };
        begun.add(set);
        if (set.failed) fs.writeFileSync(log, set.failed);
        const out = set.failed
            ? { code: 1, text: set.failed }
            : await lib.runToLog(job.run ?? job.cmd, { cwd: job.cwd, env: set.env, log }),
          r = { ...job, log, ...out };
        done.push(job.kind === 'test' ? { ...r, ...resultOf(r) } : r);
        if (r.code !== 0 && r.kind === 'build') break;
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
/** Those of the tests that the project's CI does not run, each with the reason. */
export function notInCi({ tracked, read }, tests) {
  const files = tracked.filter((f) => own.CI_FILE.test(f)),
    ci = files.map(read).join('\n');
  if (!/\b(?:test|pytest|vitest|jest)\b/.test(ci)) return tests.length ? ['all of them: no CI file here runs tests'] : [];
  const leaves = [...ci.matchAll(/Category!=(\w+)/g)].map((m) => m[1]);
  return tests.flatMap((f) => {
    const category = leaves.find((c) => new RegExp(`Category"?\\s*[,(]\\s*"${c}"`).test(read(f)));
    const reads = read(f).match(new RegExp(lib.READS, 'g')) ?? [],
      gate = reads.map((r) => r.match(/\w+$/)[0]).find((n) => !/^(?:CI|NODE_ENV|HOME|PATH|TE?MP)$/.test(n) && !ci.includes(n));
    const why = category ? `leaves out ${category}` : gate && `does not set ${gate}`;
    return why ? [`${f} (CI ${why})`] : [];
  });
}
/** Did the code of this file change, not only its texts and comments? */
function logicChanged(top, sha, f) {
  const lines = git(top, ['diff', '--no-renames', '-U0', sha, '--', f]).split('\n'),
    bare = (l) => l.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*|^\s*[#*].*|\s+/g, ''),
    side = (sign) => lines.filter((l) => l[0] === sign && !/^(?:\+\+\+|---) /.test(l)).map((l) => bare(l.slice(1)));
  return side('+').join('') !== side('-').join('');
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
function failure(j) {
  const gone = cannotStart(j),
    kept = j.ready ? 'These commands were kept for this part and no longer start' : 'The project may run this another way';
  if (/docker/i.test(gone) && /connect/i.test(gone)) return `${j.name} cannot start here: ${own.DOCKER_OFF}`;
  if (gone) return `${j.name} cannot start here: ${gone}\n    ${nextStep(j.folder, kept)}\n    whole output: ${j.log}`;
  return `${j.name} failed: ${j.cmd.slice(0, 160)}\n${firstLines(j.text)}\n    whole output: ${j.log}`;
}
const testsIn = (done) => done.reduce((n, j) => n + (j.ran ?? 0), 0);
/** The exit code. On the second PC, when something is missing there: the first PC tries it then. */
const exitOf = (problems, done) => (!problems.length ? 0 : process.env.SANAD_THERE && done.some(cannotStart) ? lib.MISSING_THERE : 1);
/** The files that differ from a commit or a tree, new ones too, without texts and pictures. */
export const changedSince = (top, rev) => [
  ...new Set(
    (git(top, ['diff', '--no-renames', '--name-only', '-z', rev]) + git(top, ['ls-files', '-o', '--exclude-standard', '-z']))
      .split('\0')
      .filter((f) => f && !PROSE.test(f)),
  ),
];

/** Reads the project's own commands for one part, tries them once, there or here, and keeps them only when they ran. */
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
/** Runs the commands of one part once: on the tests of the change, else on a test file from the folder that holds most of them. */
async function tryOut(top, dir) {
  const part = readJson(own.keptFile(top))[dir],
    changed = changedSince(top, lib.baseOf(top).sha).filter((f) => f.startsWith(dir)),
    plan = planFor(top, changed, false, null),
    code = (f) => f.startsWith(dir) && isTest(f) && !E2E.test(f) && isCode(f),
    folders = Map.groupBy(plan.tracked.filter(code), (f) => f.slice(dir.length).split('/')[0]), // one that lies alone may be a leftover that CI never runs
    [most = []] = [...folders.values()].sort((a, b) => b.length - a.length),
    first = most.find((f) => /\btest/i.test(plan.read(f))),
    tests = [...new Set(plan.tests)].filter(plan.has),
    done = await runPlan(
      own.jobsOf(top, dir, part, tests.length ? tests : first ? [first] : []),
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
  if (args.length && (!['--warm', '--only'].includes(args[0]) || !args[1])) throw new Error(USAGE);
  const named = args.slice(1).map((f) => lib.inRepo(top, f));
  if (args[0] === '--only' && dirty(top).length) throw new Error('commit first: --only runs the last commit');
  const fits = () => fitsHere(top, args.length ? named : changedSince(top, lib.baseOf(top).sha)),
    there = await elsewhere('check', [...args.slice(0, 1), ...named], args[0] === '--warm' ? {} : { fits });
  if (there !== null) return there;
  if (args.length) {
    const warm = args[0] === '--warm',
      plan = planFor(top, named, !warm),
      lanes = plan.lanes.map((lane) => lane.filter((j) => (warm ? /^dotnet build/.test(j.cmd) : lane.some((x) => x.kind === 'test')))),
      done = await runPlan(lanes, reports + args[0]),
      ran = testsIn(done),
      problems = [...plan.missing, ...done.filter((j) => j.code !== 0).map(failure)];
    if (!warm && !ran && !problems.length) problems.push('no test ran: none of these files holds one that I know');
    const first = `check: ${problems.length ? 'FAILED' : 'passed'}, ${done.length} command(s), ${ran} test(s) ran.`;
    console.log([first, ...problems, 'This does not count for a push.'].join('\n- '));
    return exitOf(problems, done);
  }
  const base = lib.baseOf(top),
    loose = dirty(top),
    parts = own.partsOf(top);
  // What a passed check saw needs no second run, but it did not see commands that were kept later.
  // What is said about the change still looks at the whole branch.
  const passed = lib.lastPassed(top, base.sha),
    seen = readJson(lib.checkFile(top, passed))?.at ?? 0,
    last = Object.values(parts).some((part) => part.at > seen) ? '' : passed,
    changed = changedSince(top, base.sha),
    fresh = last ? changedSince(top, last) : changed,
    whole = planFor(top, changed),
    plan = last ? planFor(top, fresh) : whole;
  const byCommand = whole.ownTests.length > 0;
  if (plan.unknown.length) {
    const folder = plan.unknown[0].split('/').slice(0, -1)[0] ?? '';
    console.log(`check: ${nextStep(folder, 'I do not know how to check ' + few(plan.unknown))}`);
    return 2;
  }

  const done = plan.missing.length ? [] : await runPlan(plan.lanes, reports),
    failed = done.filter((j) => j.code !== 0),
    tests = done.filter((j) => j.kind === 'test');
  const ran = testsIn(tests),
    skipped = tests.flatMap((j) => j.skipped),
    problems = [...plan.missing, ...failed.map(failure)],
    notes = [];
  if (skipped.length) problems.push(`${skipped.length} test(s) that cover the change were skipped: ${few(skipped)}`);
  for (const j of tests)
    if (j.code === 0 && !j.ran && !j.skipped.length) problems.push(`${j.name} was started and no test ran in it: its output names none`);
  const chosen = whole.tests.length || whole.ownTests.some((cmd) => !cmd.includes('{files}'));
  if (!chosen && !problems.length && changed.length) {
    const logic = whole.server.find((f) => !isTest(f) && logicChanged(top, base.sha, f));
    if (logic) problems.push(`no test covers this change of logic in ${logic}`);
    else notes.push('For the hand-over: no test covers this change');
  }
  const lines = git(top, ['diff', '-U0', base.sha]).split('\n'),
    raw = lines.some((l) => /^[+-]/.test(l) && RAW_SQL.test(l)) && 'raw SQL in the change',
    sql = changed.find((f) => /\.sql$|(^|\/)migrations?\//i.test(f)) ?? raw;
  if (sql && !byCommand && !usesDatabase(whole)) problems.push(`no test against a real database ran, and the change needs one (${sql})`);
  if (whole.left.length) notes.push(`${whole.left.length} more test file(s) use the changed code and are left to CI`);
  const ci = notInCi(whole, [...whole.tests, ...whole.left]);
  if (ci.length) notes.push('CI does not run these tests: ' + few(ci));
  for (const [folder, part] of Object.entries(parts)) {
    if (!changed.some((f) => own.partOf(parts, f) === folder)) continue;
    const moved = own.ciChanged(top, folder, part);
    notes.push(`For the hand-over, the project's own commands for ${folder || 'it'}: ${own.namesOf(part)}`);
    if (part.slow) notes.push(`For the hand-over, left to CI: ${part.slow}`);
    if (moved.length) notes.push(`${few(moved)} changed since these commands were kept. ${nextStep(folder, 'They may be out of date')}`);
  }
  if (whole.later.length) notes.push('Not run here, tell the developer: ' + few(whole.later));

  const ok = !problems.length;
  if (!loose.length && !dirty(top).length && lib.treeOf(top) === tree)
    lib.writeJson(lib.checkFile(top, tree), { ok, why: problems.map((x) => x.split('\n')[0]).join('; '), at: Date.now() });
  else
    notes.push(
      `This result does NOT count for a push: ${loose.length ? 'not committed: ' + few(loose.map((l) => l.slice(3))) : 'the code changed while it ran'}. Commit, then run it again.`,
    );
  console.log(
    [
      `check: ${ok ? 'passed' : 'FAILED'} in ${Math.round((Date.now() - start) / 1000)} s, ${last ? `${fresh.length} changed file(s) since the last passed check, ${changed.length} on the branch` : `${changed.length} changed file(s) since ${base.name}`}, ${ran} test(s) ran: ${done.map((j) => j.name).join(', ') || 'nothing to build or test'}.`,
      ...problems,
      ...notes,
    ].join('\n- '),
  );
  return exitOf(problems, done);
}

lib.start('check', import.meta.url, main);
