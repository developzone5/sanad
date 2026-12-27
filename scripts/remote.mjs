#!/usr/bin/env node
// remote.mjs: the second PC (git config sanad.remoteHost). When it answers, check, prove, the app and single commands run there,
// in Sanad's own folder ~/sanad-2/<project>. Else they run here, and one line says so.
const USAGE = `remote.mjs run "<command>"   one command on the last commit
remote.mjs app   starts the app with the start file of the project, and keeps it up until this command ends
remote.mjs app wait   brings the last commit to the running app, waits until it answers, and says its addresses`;
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as lib from './lib.mjs';
import * as own from './own.mjs';
import { claim, fullHere, fullThere, roomHere } from './room.mjs';

const { git, readJson, sleep, tryGit, win, writeJson } = lib,
  ME = fileURLToPath(import.meta.url),
  SSH = JSON.parse(process.env.SANAD_SSH ?? '["ssh"]'), // the tests put a stand-in here
  MARK = '\u0001sanad '; // before each answer, because a login there may print lines of its own
const LOCKS = { 'package-lock.json': 'npm ci', 'pnpm-lock.yaml': 'pnpm i --frozen-lockfile', 'yarn.lock': 'yarn --frozen-lockfile' };
const commandOf = (args) => args[0].replace('{tools}', path.dirname(ME));

// ---- This PC ----

/** Runs one command there and gives all it printed. A `job` keeps the line open while it runs, and `answer` answers its one question. */
function ssh(to, command, { input, job, answer, options = [], signal, show }) {
  const fixed = '-o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=15 -o ExitOnForwardFailure=yes'.split(' ');
  const line = spawn(SSH[0], [...SSH.slice(1), ...fixed, ...to.way, ...options, to.host, command], { windowsHide: true, signal });
  let said = '';
  line.stdout.setEncoding('utf8').on('data', (text) => {
    said = show ? (said + text).slice(-1e6) : said + text;
    show?.(text.replace(/\u0001sanad .*\n?/g, ''));
    const asked = answer && said.includes(MARK) && said.endsWith('\n') && answerOf(said).known;
    if (!asked) return;
    line.stdin.write(JSON.stringify(answer(asked)) + '\n');
    answer = null;
  });
  line.stderr.on('data', (text) => show?.(text));
  line.stdin.on('error', () => {});
  if (job) line.stdin.write(JSON.stringify(job) + '\n');
  else line.stdin.end(input);
  return new Promise((done) => line.on('error', () => done('')).on('close', () => done(said)));
}
const answerOf = (said) => (said.includes(MARK) ? JSON.parse(said.split(MARK).at(-1).split('\n')[0]) : null);

/**
 * Sent there as text: makes our folder in the home folder, with an empty repository that the commits are sent to, writes this
 * version of the tools once, and says how full that PC is.
 */
async function moveIn({ project, owner, version, tools }, mark) {
  const fs = require('fs'),
    home = `${require('os').homedir().replace(/\\/g, '/')}/sanad-2/${project}`,
    place = `${home}/tools/${version}`,
    answer = { home, tool: place + '/remote.mjs' };
  // Fills a folder aside and then gives it its name: two runs that begin together never see half a folder, and one of them wins.
  const once = async (target, fill) => {
    if (fs.existsSync(target)) return;
    const own = target + '-' + process.pid;
    fs.mkdirSync(own, { recursive: true });
    fill(own);
    for (let i = 0; i < 50 && !fs.existsSync(target); i++) {
      try {
        fs.renameSync(own, target);
      } catch {
        await new Promise((go) => setTimeout(go, 100)); // a virus scanner may still read the new files
      }
    }
    fs.rmSync(own, { recursive: true, force: true, maxRetries: 9 });
  };
  await once(home, (own) => {
    require('child_process').spawnSync('git', ['init', '-q', '--bare', own + '/commits.git'], { windowsHide: true });
    fs.writeFileSync(own + '/sanad.txt', project);
  });
  const mine = fs.existsSync(home + '/sanad.txt') && fs.readFileSync(home + '/sanad.txt', 'utf8') === project;
  if (!mine) answer.here = home + ' there is not the folder of this project';
  else
    await once(place, (own) => {
      for (const name of Object.keys(tools)) fs.writeFileSync(own + '/' + name, tools[name]);
    });
  if (!answer.here) answer.room = await (await import(require('url').pathToFileURL(place + '/room.mjs'))).roomThere(home, owner);
  console.log(mark + JSON.stringify(answer));
}

/** The second PC, ready for work. Null: none is set. Throws the reason to work here. */
async function reach(top) {
  const all = (key) => tryGit(top, ['config', '--get-all', 'sanad.' + key]).match(/.+/g) ?? [],
    host = all('remoteHost').at(-1);
  if (!host || process.env.SANAD_THERE) return null;
  // The name first, then each saved address. Each has 5 seconds to answer.
  let to;
  for (const way of [[], ...all('remoteAddress').map((a) => ['-o', 'HostName=' + a])]) {
    to = { host, way };
    if ((await ssh(to, 'echo sanad', { signal: AbortSignal.timeout(5000) })).includes('sanad')) break;
    to = null;
  }
  if (!to) throw new Error('the second PC does not answer');
  const folder = path.dirname(ME),
    tools = Object.fromEntries(fs.readdirSync(folder).map((name) => [name, lib.textOf(path.join(folder, name))])),
    version = createHash('sha256').update(JSON.stringify(tools)).digest('hex').slice(0, 12),
    about = JSON.stringify({ project: path.basename(lib.stateDir(top)), owner: top, version, tools });
  const place = answerOf(await ssh(to, 'node -', { input: `(${moveIn})(${about}, ${JSON.stringify(MARK)})` }));
  if (!place || place.here) throw new Error(place?.here ?? 'the second PC cannot start node');
  return { ...to, ...place };
}

/** Which PC takes this job. Only a check or a prove may stay here, and only when there is clear room. */
async function choose(top, room, fits) {
  const told = JSON.parse(process.env.SANAD_ROOM ?? '{}'), // the tests invent the numbers
    there = told.there ?? room,
    full = fullThere(there);
  if (!full) return { why: `it has room, ${there.free.toFixed(1)} GB of memory is free` };
  const no =
    (!fits && 'this kind of job stays there') ||
    fullHere(told.here ?? (await roomHere())) ||
    (!fits() && 'something it needs is missing here') ||
    (!claim(path.join(path.dirname(lib.stateDir(top)), 'here.json')) && 'one such job already runs here');
  if (no) return { less: true, why: `with less in parallel: ${full}, and this PC does not help: ${no}` };
  process.env.SANAD_LESS = '1';
  return { here: `the second PC is nearly full: ${full}. It takes half of the processor` };
}

/** The last commit, as a bundle of what is missing there. */
function bundleOf(top, known) {
  const input = lib.onlyIn(top, ['HEAD'], known),
    make = () => spawnSync('git', ['bundle', 'create', '-q', '-', '--stdin'], { cwd: top, input, maxBuffer: 1e9, windowsHide: true });
  return git(top, ['rev-list', '-n1', '--stdin'], { input }).trim() && make().stdout.toString('base64');
}

/** Runs a tool or a command there, as a whole. Gives its exit code, or null: run it here. */
export async function elsewhere(kind, args, more = {}) {
  const top = lib.topOf(process.cwd()),
    start = Date.now();
  try {
    // The app of this task gives the tests its settings: the address of their database, for example.
    if (kind !== 'run') Object.assign(process.env, lib.appOf(top)?.tests);
    const to = await reach(top);
    if (!to) return null;
    if (kind !== 'run' && lib.dirty(top).length) throw new Error('not everything is committed');
    const { here, why, less } = kind === 'run' ? {} : await choose(top, to.room, more.fits);
    if (here) throw new Error(here);
    const names = tryGit(top, ['grep', '-hoE', lib.READS, '--', ':(icase)*test*', ':(icase)*spec*', ':(icase)*fixture*']).match(/\w+$/gm);
    const base = lib.baseOf(top),
      inState = (name) => path.join(lib.stateDir(top), name),
      kept = ['commands.json', `check-${lib.lastPassed(top, base.sha)}.json`].filter((name) => fs.existsSync(inState(name)));
    if (kind === 'run') console.log('run: on the second PC, with the last commit. It ends there when this command ends here.');
    const said = await ssh(to, `node "${to.tool}" there`, {
      show: kind !== 'run' ? null : (text) => process.stdout.write(text),
      options: (more.ports ?? []).flatMap(([, p]) => ['-L', `127.0.0.1:${p}:127.0.0.1:${p}`]),
      answer: (known) => bundleOf(top, known),
      job: {
        ...more,
        less,
        kind,
        base,
        commit: git(top, ['rev-parse', 'HEAD']).trim(),
        eol: tryGit(top, ['config', 'core.autocrlf']) || 'false',
        home: to.home,
        owner: top,
        folder: kind === 'run' ? lib.inRepo(top, '.') : '', // the tools name files as seen from the top
        args,
        names: kind === 'run' ? [] : names?.filter((name) => process.env[name]), // the settings that tests read and that are set here, never a value
        kept: Object.fromEntries(kept.map((name) => [name, readJson(inState(name))])),
      },
    });
    const answer = answerOf(said);
    more.said = said;
    if (answer?.here) throw new Error(answer.here);
    if (answer?.code === undefined) throw new Error('the connection to the second PC broke');
    if (kind === 'run') return answer.code;
    const text = said.split(MARK).at(-2).replace(/^.*\n/, '').trim();
    if (answer.code === lib.MISSING_THERE) throw new Error('it cannot start there: ' + /cannot start here: (.*)/.exec(text)?.[1]);
    if (answer.result) writeJson(lib.checkFile(top, lib.treeOf(top, answer.commit)), answer.result);
    console.log(`${text}\n(on the second PC, ${Math.round((Date.now() - start) / 1000)} s in all; ${why})`);
    return answer.code;
  } catch (e) {
    console.log(`${kind}: runs on this PC, because ${e.message}.`);
    return null;
  }
}

// ---- The second PC ----

/** One job there. It ends with its line, and then nothing it started stays behind. */
async function there() {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator](),
    next = async () => JSON.parse((await lines.next()).value),
    job = await next(),
    { home, kind, owner, commit } = job,
    record = `${home}/runs/${process.pid}.json`,
    places = ['code', 'code-2', 'code-3'].map((name) => home + '/' + name); // one for each task at work
  let child, code;
  const tell = (answer) => new Promise((done) => process.stdout.write(MARK + JSON.stringify(answer) + '\n', done));
  const end = async () => {
    child?.stdin.end(); // app.mjs takes its services down now
    for (const start = Date.now(); child && job.start && Date.now() - start < 30_000;) await sleep(100);
    if (child) {
      lib.killTree(child.pid);
      await sleep(500);
      if (kind !== 'run') lib.attempt(() => own.sweep(lib.stateDir(code))); // containers do not end with the command that started them
    }
    fs.rmSync(record, { force: true });
    process.exit();
  };
  process.stdin.on('end', end);
  process.stdout.on('error', () => {}); // the line is gone, and there is still something to take down
  const run = (program, args, shell) => {
    child = spawn(program, args, { cwd: path.join(code, job.folder), shell, detached: !win, windowsHide: true, stdio: ['pipe', 1, 1] });
    if (!job.start) child.stdin.end();
    return new Promise((done) => child.on('close', (n) => done((child = null) ?? n ?? 1)));
  };
  /** The other jobs at work here. One that cannot be read is being written at this moment. */
  const others = () => {
    const files = fs.readdirSync(home + '/runs').filter((f) => f.endsWith('.json')),
      jobs = files.map((f) => readJson(`${home}/runs/${f}`) ?? { pid: parseInt(f, 10) });
    return jobs.filter((r) => r.pid !== process.pid && lib.alive(r.pid));
  };
  /** One job at a time chooses its folder or writes its record. */
  const alone = async (work) => {
    const lock = home + '/runs/lock';
    while (!lib.attempt(() => (fs.mkdirSync(lock), true), false)) {
      await sleep(50);
      lib.attempt(() => Date.now() - fs.statSync(lock).mtimeMs > 10_000 && fs.rmdirSync(lock)); // its job was stopped
    }
    try {
      return work();
    } finally {
      lib.attempt(() => fs.rmdirSync(lock));
    }
  };
  /** The work folder for this job. None: it waits, because this task is at work on another commit in all that others leave. */
  const folderFor = (jobs) => {
    const mine = jobs.filter((r) => r.owner === owner),
      without = (some) => places.filter((place) => !some.some((r) => r.code === place)),
      others = jobs.filter((r) => r.owner !== owner),
      free = without([...others, ...mine.filter((r) => r.commit !== commit && (r.first || r.kind !== 'run'))]),
      app = mine.find((r) => r.kind === 'run')?.code;
    if (jobs.some((r) => !r.code)) return '';
    if (!without(others).length) throw new Error('three other tasks use the second PC');
    if (kind !== 'prove' && app && (kind === 'run' || free.includes(app))) return free.find((place) => place === app);
    const rest = free.filter((place) => place !== app), // a prove takes long, and the app gets its next commit in its own folder
      best = [(p) => mine.some((r) => r.code === p), (p) => lib.textOf(p + '.txt') === owner, fs.existsSync, () => true];
    return best.map((fits) => rest.find((p) => fits(p))).find(Boolean) ?? free[0];
  };
  Object.assign(process.env, { SANAD_THERE: '1', SANAD_STATE: home + '/state', SANAD_BASE: JSON.stringify(job.base) });
  if (job.less) process.env.SANAD_LESS = '1';
  fs.mkdirSync(home + '/runs', { recursive: true });
  try {
    const me = { pid: process.pid, owner, commit, kind };
    let before; // the jobs that were there first
    const take = () => {
      code = folderFor((before = others()));
      if (code) writeJson(record, { ...me, code, first: true });
      return code;
    };
    while (!(await alone(take))) await sleep(500);
    fs.writeFileSync(code + '.txt', owner);
    // One of them makes the copy in this folder now: this one waits for it.
    const makers = before.filter((r) => r.code === code && r.first).map((r) => r.pid);
    while (await alone(() => others().some((r) => r.first && makers.includes(r.pid)))) await sleep(500);
    const mine = (await alone(others)).filter((r) => r.owner === owner && !r.first);
    job.shared = mine.some((r) => r.code === code && r.kind !== 'run');
    // All work folders take their commits from the one repository, so nothing is sent twice.
    const commits = home + '/commits.git',
      sent = code + '.bundle';
    await tell({ known: git(commits, ['for-each-ref', '--format=%(objectname)']).split('\n') });
    const bundle = await next();
    if (bundle) {
      fs.writeFileSync(sent, bundle, 'base64');
      git(commits, ['fetch', '-q', '-f', sent, `HEAD:refs/heads/${path.basename(code)}`]);
      fs.rmSync(sent);
    }
    if (fs.existsSync(code)) git(code, ['fetch', '-q', 'origin']);
    else git(home, ['clone', '-q', '--no-checkout', commits, code]);
    // The running app of this task gives the tests their settings, also from another folder.
    if (kind !== 'run') for (const r of mine) Object.assign(process.env, lib.appOf(r.code)?.tests);
    const lost = job.names?.find((name) => !process.env[name]);
    if (lost) throw new Error(`the setting ${lost} is only set here`);
    await prepare(job, code);
    await alone(() => writeJson(record, { ...me, code }));
  } catch (e) {
    await tell({ here: e.message });
    return end();
  }
  const began = Date.now();
  await tell({ began });
  const exit = await (kind === 'run'
    ? run(commandOf(job.args), [], true)
    : run(process.execPath, [path.join(path.dirname(ME), kind + '.mjs'), ...job.args], false));
  const result = kind === 'check' && readJson(lib.checkFile(code, lib.treeOf(code)));
  await tell({ code: exit, commit, result: result?.at >= began ? result : null });
  end();
}

const PYTHON = /^(?:python3?|py|uv|poetry|uvicorn|gunicorn|celery|flask|alembic|pytest) |^\S*\.venv\b/,
  NODE = /^(?:node|npm|npx|pnpm|yarn|bun) /,
  LITERAL = /`(?:\\[^]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;
/**
 * What a command or a start file needs, from its own words alone. The files that changed say nothing here: they may run in a
 * container. So does all that stands behind the word docker.
 */
export function needsOf(command, start = '', folder = '') {
  // The name of a service, and what it builds and runs, say nothing about this PC.
  const inside = (call) => call.replace(/^service\([^,)]*/, '').replace(/\b(?:build|run):\s*(["'`])[^]*?\1/g, ''),
    words = start.replace(/\bservice\((?:(?!\b(?:program|service|sh)\()[^])*/g, inside).match(LITERAL) ?? [],
    texts = words.map((s) => s.slice(1, -1)),
    begun = (start ? texts : [command])
      .flatMap((text) => text.replace(/"[^"]*"|'[^']*'/g, '""').split(/&&|\|\||[;|&]/))
      .map((part) => part.trim().replace(/^(?:\w+=\S*\s+)+/, '')),
    some = (type) => begun.some((part) => type.test(part));
  const places = [folder, ...texts],
    tools = begun.filter((part) => NODE.test(part) || PYTHON.test(part) || /^cd /.test(part)),
    named = (dir) => dir === '.' || places.some((p) => (p + '/').startsWith(dir + '/')) || tools.some((part) => part.includes(dir));
  return {
    net: some(/^dotnet /),
    docker: some(/^docker(?:-compose)? /) || /\bservice\(/.test(start),
    python: (dir) => some(PYTHON) && named(dir),
    node: (dir) => some(NODE) && named(dir),
  };
}

/** What a check or a prove needs, from the files that it looks at. A part that the project tests in containers needs only Docker. */
function needsOfFiles(code, parts, touched, args) {
  const mine = touched.concat(args).filter((f) => !own.onlyDocker(parts[own.partOf(parts, f)])),
    under = (dir, type) => mine.some((f) => type.test(f) && (dir === '.' || f.startsWith(dir + '/'))),
    inContainers = touched.some((f) => own.usesDocker(parts[own.partOf(parts, f)] ?? {}));
  return {
    files: mine,
    net: under('.', /\.(?:cs|fs)(?:proj)?\b/),
    docker: inContainers || own.testcontainers(code),
    python: (dir) => under(dir, /\.py\b/),
    node: (dir) => dir === '.' || under(dir, /./),
  };
}

/** Puts exactly the sent code into the work folder. Throws when something that this run needs is missing there. */
async function prepare({ home, kind, commit, base, eol, kept, args, folder, start = '', shared }, code) {
  const lacks = (command) => spawnSync(command, { cwd: code, shell: true, windowsHide: true, stdio: 'ignore' }).status !== 0;
  const exact = () => {
    // A check or prove of this commit is at work here: what is not committed belongs to it.
    if (tryGit(code, ['rev-parse', 'HEAD']) === commit && (shared || !lib.dirty(code).length)) return;
    git(code, ['checkout', '-q', '-f', '--detach', commit]);
    git(code, ['clean', '-fdq']); // what git ignores stays, so the next build is warm
    if (lib.dirty(code).length) throw new Error('the code there is not the same');
  };
  git(code, ['config', 'core.autocrlf', eol]); // the same line endings as here
  git(code, ['config', 'core.longpaths', 'true']);
  exact();
  fs.mkdirSync(lib.stateDir(code), { recursive: true });
  for (const name of Object.keys(kept)) writeJson(path.join(lib.stateDir(code), name), kept[name]);
  const startFile = path.join(lib.stateDir(code), 'start.mjs');
  if (start) fs.writeFileSync(startFile, start);

  const tracked = git(code, ['ls-files']).split('\n'),
    touched = git(code, ['diff', '--name-only', base.sha, commit]).split('\n');
  if (args[0] === '--try') touched.push(...tracked.filter((f) => f.startsWith(args[1] === '.' ? '' : args[1])));
  const needs =
    kind === 'run'
      ? needsOf(args[0], args[0].includes('/app.mjs"') ? lib.textOf(startFile) : '', folder)
      : needsOfFiles(code, kept['commands.json'] ?? {}, touched, args);
  if (needs.net && lacks('dotnet --version')) throw new Error('no .NET there fits this project');
  if (needs.docker && lacks('docker info')) throw new Error('Docker does not run there');
  await pythonPackages(code, tracked, needs.python);
  if (needs.files?.some((f) => /\.py$/.test(f) && fs.existsSync(`${code}/${f}`) && !hasVenv(code, f)))
    throw new Error('its Python packages are not there');
  for (const lock of tracked) {
    const dir = path.posix.dirname(lock),
      install = LOCKS[path.posix.basename(lock)],
      stamp = `${code}/${dir}/node_modules/.sanad`;
    if (!install || !needs.node(dir)) continue;
    const manager = install.split(' ')[0],
      wish = readJson(`${code}/${dir}/package.json`)?.packageManager ?? readJson(code + '/package.json')?.packageManager ?? '';
    if (manager !== 'npm' && lacks(manager + ' --version')) {
      // Not on that PC: the version that the project names, in our own folder and only for us.
      const own = `${home}/managers/${manager}`,
        [version = manager] = wish.match(`^${manager}@[\\d.]+`) ?? [];
      process.env.PATH = path.join(own, 'node_modules', '.bin') + path.delimiter + process.env.PATH;
      fs.mkdirSync(own, { recursive: true });
      if (lacks(manager + ' --version') && (await lib.runToLog(`npm i --prefix "${own}" ${version}`, { cwd: own, log: own + '.log' })).code)
        throw new Error(manager + ' is not there');
    }
    const id = git(code, ['rev-parse', 'HEAD:' + lock]);
    if (lib.textOf(stamp) === id) continue;
    if ((await lib.runToLog(install, { cwd: `${code}/${dir}`, log: code + '-packages.log' })).code)
      throw new Error(`the packages of ${dir} cannot be installed there`);
    fs.mkdirSync(path.dirname(stamp), { recursive: true });
    fs.writeFileSync(stamp, id);
    exact(); // packages may rewrite files of the project
  }
}

/** Is there a .venv for this file, beside it or in a folder above? */
const hasVenv = (code, file) => {
  const dir = path.posix.dirname(file);
  return fs.existsSync(`${code}/${dir}/.venv`) || (dir !== '.' && hasVenv(code, dir));
};
/** A .venv for each Python part that is needed, from its lock or requirements file. Again only when that file changes. */
async function pythonPackages(code, tracked, needed) {
  const exclude = code + '/.git/info/exclude',
    said = lib.textOf(exclude);
  if (!said.includes('.venv')) fs.writeFileSync(exclude, said + '\n.venv/\n');
  const NEEDS = /^(?:uv\.lock|poetry\.lock|(?:(?:dev|test)-)?requirements(?:[-_.](?:dev|tests?|local|ci))?\.txt)$/,
    homes = Object.groupBy(
      tracked.filter((f) => NEEDS.test(path.posix.basename(f))),
      (f) => path.posix.dirname(f),
    );
  for (const [dir, needs] of Object.entries(homes)) {
    const cwd = `${code}/${dir}`,
      stamp = cwd + '/.venv/.sanad',
      id = needs.map((f) => git(code, ['rev-parse', 'HEAD:' + f]).trim()).join();
    if (!needed(dir) || lib.textOf(stamp) === id) continue;
    fs.mkdirSync(cwd + '/.venv', { recursive: true });
    fs.writeFileSync(stamp, 'begun');
    const tool = ['uv', 'poetry'].find((name) => needs.some((f) => f.endsWith(name + '.lock'))),
      python = win ? '.venv\\Scripts\\python.exe' : '.venv/bin/python',
      lists = needs.map((f) => '-r ' + path.posix.basename(f)).join(' ');
    const install = {
      uv: 'uv sync --frozen --all-extras',
      poetry: 'poetry install --no-interaction --all-extras',
      undefined: `${win ? 'python' : 'python3'} -m venv .venv && ${python} -m pip install -q ${lists}`,
    }[tool];
    const env = { ...process.env, POETRY_VIRTUALENVS_IN_PROJECT: 'true' };
    if ((await lib.runToLog(install, { cwd, env, log: code + '-packages.log' })).code)
      throw new Error(`the Python packages of ${dir} cannot be installed there`);
    fs.writeFileSync(stamp, id);
  }
}

async function main([kind, ...args]) {
  if (kind === 'there') return there();
  const more = {},
    top = lib.topOf(process.cwd()),
    tree = lib.treeOf(top),
    wait = kind === 'app' && args.join() === 'wait';
  if (wait || (kind === 'app' && !args.length)) {
    const file = path.join(lib.stateDir(top), 'start.mjs');
    if (!fs.existsSync(file))
      throw new Error(`no start file yet for this project. Write ${file}. Its form stands in ${lib.ROOT}/README.md`);
    if (!args.length) {
      more.start = lib.textOf(file);
      let port = 20_000 + Math.floor(Math.random() * 20_000); // two apps at once do not meet
      more.ports = (/^\/\/ ports: (.*)/m.exec(more.start)?.[1].match(/\w+/g) ?? []).map((name) => [name, port++]);
    }
    args = [[`node "{tools}/app.mjs"`, ...args, ...(more.ports ?? []).map((p) => p.join('='))].join(' ')];
  } else if (kind !== 'run' || args.length !== 1) throw new Error(USAGE);
  let code = await elsewhere('run', args, more);
  if (code === null) {
    if (needsOf(args[0], more.start).docker && !own.dockerRuns()) throw new Error(own.DOCKER_OFF);
    const child = spawn(commandOf(args), { shell: true, stdio: [more.start ? 'pipe' : 'inherit', 'inherit', 'inherit'] });
    code = await new Promise((done) => child.on('close', (n) => done(n ?? 1)));
  }
  if (!wait || code) return code;
  // The browser is always on this PC, also when the app is not.
  const { ready } = await import('./browser.mjs'),
    said = more.said ?? lib.appOf(top).said.join('\n'),
    line = (name) => lib.parse(new RegExp(`^${name}: (.*)`, 'm').exec(said)?.[1]);
  return ready(line('ports'), line('docs'), tree);
}

lib.start('remote', import.meta.url, main);
