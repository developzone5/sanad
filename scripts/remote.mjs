#!/usr/bin/env node
// remote.mjs: the second PC (git config sanad.remoteHost). When it answers, check, prove, the app and single commands run there,
// in Sanad's own folder ~/sanad-2/<project>. Else they run here, and one line says so.
const USAGE = `remote.mjs run "<command>"   one command on the last commit
remote.mjs app   starts the app with the start file of the project, and keeps it up until this command or its session ends
remote.mjs app wait [<role> <path> "<words that only this page shows>"] ...   brings the last commit to the running app, waits until it
   answers, signs in, opens each page in its role, and gives its link. The role - is a visitor who is not signed in
remote.mjs app fill [<service>] <file> [--always] [--instead]   puts the data of this file into a throwaway database of the running app, without a
   restart. It comes back when the app starts again; with --always for every task of this project.
   --instead: it takes the place of other data that is kept under the same name`;
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as lib from './lib.mjs';
import * as own from './own.mjs';
import { claim, freeThere, fullHere, fullThere, jobsThere, LIMITS, measure, roomHere, tooFull } from './room.mjs';
import { timed } from './time.mjs';

const { git, readJson, sleep, tryGit, win, writeJson } = lib,
  ME = fileURLToPath(import.meta.url),
  SSH = JSON.parse(process.env.SANAD_SSH ?? '["ssh"]'), // the tests put a stand-in here
  MARK = '\u0001sanad '; // before each answer, because a login there may print lines of its own
const BEAT = 30_000; // how often this PC says over the open line that it is still here
const LOCKS = { 'package-lock.json': 'npm ci', 'pnpm-lock.yaml': 'pnpm i --frozen-lockfile', 'yarn.lock': 'yarn --frozen-lockfile' };
/** A command that builds or tests. Nobody knows yet what it takes, so it waits for its turn as a check does. */
const BIG =
  /\b(?:dotnet|msbuild|gradlew?|mvnw?|cargo|vitest|jest|tsc|vite|webpack|pytest|(?:npm|pnpm|yarn|bun|go|docker)\b.*\b(?:build|test))\b/;
const commandOf = (args) => args[0].replace('{tools}', path.dirname(ME));

// ---- This PC ----

/**
 * Runs one command there and gives all it printed. A `job` keeps the line open while it runs, and `answer` answers its one question.
 * `until` gets the way to end the job from here.
 */
function ssh(to, command, { input, job, answer, options = [], signal, show, until }) {
  const fixed = '-o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=15 -o ExitOnForwardFailure=yes'.split(' ');
  const line = spawn(SSH[0], [...SSH.slice(1), ...fixed, ...to.way, ...options, to.host, command], { windowsHide: true, signal });
  let said = '';
  line.stdout.setEncoding('utf8').on('data', (text) => {
    said = (said + text).slice(job?.kind === 'run' ? -1e6 : -1e9);
    show?.(text);
    const asked = answer && said.includes(MARK) && said.endsWith('\n') && answerOf(said).known;
    if (!asked) return;
    line.stdin.write(JSON.stringify(answer(asked)) + '\n');
    answer = null;
  });
  line.stderr.on('data', (text) => job?.kind === 'run' && process.stdout.write(text));
  line.stdin.on('error', () => {});
  if (job) line.stdin.write(JSON.stringify(job) + '\n');
  else line.stdin.end(input);
  const beat = job && setInterval(() => line.stdin.writable && line.stdin.write('\n'), BEAT);
  until?.(() => line.stdin.end());
  return new Promise((done) => line.on('error', () => done('')).on('close', () => done(said))).finally(() => clearInterval(beat));
}
const answerOf = (said) => (said.includes(MARK) ? JSON.parse(said.split(MARK).at(-1).split('\n')[0]) : null);
/** Shows at once what a job says there: why it waits, what a command prints, each answer of a prove. */
function showing(kind, begins = () => {}) {
  let rest = '',
    begun = false,
    waited = false;
  return (text) => {
    rest += text;
    for (let end; (end = rest.indexOf('\n') + 1);) {
      const line = rest.slice(0, end),
        [before, more] = line.split(MARK),
        answer = more && JSON.parse(more);
      rest = rest.slice(end);
      if (kind !== 'check' && (begun || kind === 'run')) process.stdout.write(before);
      if (answer?.began) begins((begun = true));
      if (answer?.began && waited) console.log(`${kind}: runs there now.`);
      waited ||= !!answer?.wait;
      if (answer?.wait) console.log(`${kind}: waits on the second PC: ${answer.wait}.`);
    }
    if (kind !== 'run' || rest.includes(MARK[0])) return;
    process.stdout.write(rest); // a line that is not ready yet
    rest = '';
  };
}

/**
 * Sent there as text: makes our folder in the home folder, with an empty repository that the commits are sent to, writes this
 * version of the tools once, and says how full that PC is.
 */
async function moveIn({ project, owner, version, tools }, mark) {
  const fs = require('fs'),
    home = `${require('os').homedir().replace(/\\/g, '/')}/sanad-2/${project}`,
    place = `${home}/tools/${version}`,
    answer = { home, tool: place + '/remote.mjs' };
  // Fills a folder aside and then gives it its name: two runs that begin together never see half a folder.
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
  writeJson(lib.secondFile(top), { off: !to, at: Date.now() }); // the guard reads it, and it holds no name and no address
  if (!to) throw new Error('the second PC does not answer');
  const folder = path.dirname(ME),
    tools = Object.fromEntries(fs.readdirSync(folder).map((name) => [name, lib.textOf(path.join(folder, name))])),
    version = createHash('sha256').update(JSON.stringify(tools)).digest('hex').slice(0, 12),
    about = JSON.stringify({ project: path.basename(lib.stateDir(top)), owner: top, version, tools });
  const place = answerOf(await ssh(to, 'node -', { input: `(${moveIn})(${about}, ${JSON.stringify(MARK)})` }));
  if (!place || place.here) throw new Error(place?.here ?? 'the second PC cannot start node');
  return { ...to, ...place };
}

/** Which PC takes this job. Only a check or a prove may stay here, with clear room. */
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
    began = Date.now();
  try {
    const to = await reach(top);
    if (!to) return null;
    const loose = kind === 'run' ? [] : lib.dirty(top);
    if (loose.length) {
      const files = loose.slice(0, 5).map((line) => line.slice(3));
      console.log(`${kind}: nothing ran. The second PC takes only a commit. Commit first, all become one later: ${files.join(', ')}`);
      return 2;
    }
    const { here, why, less } = kind === 'run' ? {} : await choose(top, to.room, more.fits),
      start = lib.textOf(own.startFile(top)); // a check starts the services of its tests from it
    if (here) throw new Error(here);
    const names = tryGit(top, ['grep', '-hoE', lib.READS, '--', ...lib.TEST_PLACES]).match(/\w+$/gm);
    const base = { ...lib.baseOf(top), into: lib.intoOf(top) },
      inState = (name) => path.join(lib.stateDir(top), name),
      kept = ['commands.json', ...[lib.lastChecked(top, base.sha), lib.treeOf(top)].map((tree) => `check-${tree}.json`)].filter((name) =>
        fs.existsSync(inState(name)),
      );
    const commit = git(top, ['rev-parse', 'HEAD']).trim();
    let watch,
      moved = false;
    /** A check that still waits takes a newer commit when one comes. */
    const follow = (end) => {
      more.until?.(end);
      if (kind !== 'check' || args.length) return; // `--only` is about one commit
      watch = setInterval(() => {
        if (tryGit(top, ['rev-parse', 'HEAD']).trim() === commit || lib.dirty(top).length) return;
        moved = true;
        end();
      }, 2000);
    };
    if (kind === 'run' && !more.beside)
      console.log('run: on the second PC, with the last commit. It ends there when this command ends here.');
    const said = await ssh(to, `node "${to.tool}" there`, {
      show: showing(kind, () => clearInterval(watch)),
      until: follow,
      options: (more.ports ?? []).flatMap(([, p]) => ['-L', `127.0.0.1:${p}:127.0.0.1:${p}`]),
      answer: (known) => bundleOf(top, known),
      job: {
        ...more,
        services: kind === 'run' ? '' : start,
        less,
        kind,
        base,
        commit,
        eol: tryGit(top, ['config', 'core.autocrlf']) || 'false',
        home: to.home,
        owner: top,
        folder: kind === 'run' ? lib.inRepo(top, '.') : '', // the tools name files as seen from the top
        args,
        names: kind === 'run' ? [] : names?.filter((name) => process.env[name]), // the settings that tests read and that are set here, never a value
        kept: Object.fromEntries(kept.map((name) => [name, readJson(inState(name))])),
      },
    }).finally(() => clearInterval(watch));
    if (moved) {
      console.log('check: a newer commit came while it waited. It takes that one now.');
      return await elsewhere(kind, args, more);
    }
    const answer = answerOf(said);
    more.said = said;
    if (answer?.here) throw new Error(answer.here);
    if (answer?.code === undefined) throw new Error('the connection to the second PC broke');
    if (kind === 'run') return answer.code;
    const text = said.split(MARK).at(-2).replace(/^.*\n/, '').trim();
    if (answer.code === lib.MISSING_THERE) throw new Error('it cannot start there: ' + /cannot start here: (.*)/.exec(text)?.[1]);
    if (answer.result) writeJson(lib.checkFile(top, lib.treeOf(top, answer.commit)), answer.result);
    if (kind === 'check') console.log(text);
    console.log(`(on the second PC, ${Math.round((Date.now() - began) / 1000)} s in all; ${why})`);
    return answer.code;
  } catch (e) {
    if (more.ended) return 0; // its session is over: nothing starts here now
    console.log(`${kind}: runs on this PC, because ${e.message}.`);
    return null;
  }
}

// ---- The second PC ----

/** One job there. It ends with its line, and then nothing it started stays behind. */
async function there() {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const next = async () => {
    for (let line = ''; ; line = (await lines.next()).value) if (line.trim()) return JSON.parse(line); // an empty line only says: still here
  };
  const job = await next(),
    { home, kind, owner, commit } = job,
    record = `${home}/runs/${process.pid}.json`,
    places = ['code', 'code-2', 'code-3', 'code-4', 'code-5'].map((name) => home + '/' + name), // two for each task: its app, its tests
    came = Date.now();
  let child,
    code,
    ending = false;
  const tell = (answer) => new Promise((done) => process.stdout.write(MARK + JSON.stringify(answer) + '\n', done));
  const end = async () => {
    if (ending) return;
    ending = true;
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
  let silent = 0; // a line can break without an end: ten minutes without a word is one
  process.stdin.on('data', () => (silent = 0));
  setInterval(() => ++silent > 20 && end(), BEAT).unref();
  process.stdout.on('error', () => {}); // the line is gone, and there is still something to take down
  const run = (program, args, shell) => {
    child = spawn(program, args, { cwd: path.join(code, job.folder), shell, detached: !win, windowsHide: true, stdio: ['pipe', 1, 1] });
    if (!job.start) child.stdin.end(job.text);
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
  /** What app.mjs says about the app in this folder, or null. Asked often, so it starts no git. */
  const appIn = (folder) => lib.attempt(() => lib.running(path.join(lib.stateDir(folder), `app-${path.basename(folder)}.json`)), null),
    isApp = (r) => r.app || (r.kind === 'run' && !!r.code && !!appIn(r.code)),
    mine = () => others().filter((r) => r.owner === owner),
    isTesting = (r) => /^(?:check|prove)$/.test(r.kind) && !r.first && !r.waits,
    headOf = (folder) => lib.textOf(folder + '/.git/HEAD').trim(), // no branch is ever checked out here
    /** It runs, with its accounts and its data, on the code that lies in its folder now. */
    isReady = (r) => !r.first && !!headOf(r.code) && appIn(r.code)?.commit === headOf(r.code);
  /**
   * The work folder for this job. None: it waits. The app has one to itself as long as there is another: so no check waits for it, and it
   * follows a new commit while the tests of the old one run.
   */
  const folderFor = (jobs) => {
    const mine = jobs.filter((r) => r.owner === owner),
      without = (some) => places.filter((place) => !some.some((r) => r.code === place)),
      others = jobs.filter((r) => r.owner !== owner),
      free = without([...others, ...mine.filter((r) => r.commit !== commit && (r.first || r.kind !== 'run'))]),
      app = (mine.find((r) => r.app) ?? (!job.start && mine.find((r) => r.kind === 'run')) ?? {}).code;
    if (jobs.some((r) => !r.code)) return '';
    if (!without(others).length) throw new Error('other tasks use every work folder of the second PC');
    if (kind === 'run' && app) return free.find((place) => place === app);
    const isUsed = (place) => mine.some((r) => r.code === place),
      hasTests = (place) => mine.some((r) => r.code === place && r.kind !== 'run'),
      rest = free.filter((place) => place !== app && !(job.start && hasTests(place))),
      best = [isUsed, (p) => lib.textOf(p + '.txt') === owner, fs.existsSync, () => true];
    return best.map((fits) => rest.find((p) => fits(p))).find(Boolean) ?? free[0];
  };
  /** What this job waits for, or '': the app or the tests in the same folder, the check before its prove, and memory, for all tasks. */
  const waitsFor = () => {
    if (Date.now() - came > LONGEST) return ''; // whatever happened there: no job waits forever
    const beside = mine().filter((r) => r.code === code);
    if (job.start && beside.some((r) => r.app || isTesting(r))) return 'another job of this task uses its work folder';
    if (kind !== 'run') {
      if (beside.some((r) => isApp(r) && !isReady(r))) return 'the app builds in the same work folder, and no other one is free';
      const same = (which) => mine().some((r) => r.kind === which && r.commit === commit && (which === 'check' || isTesting(r)));
      if (kind === 'prove' && same('check')) return 'first the check of the same commit';
      if (kind === 'check' && same('prove')) return 'a prove of the same commit is at work';
    }
    if (job.quick) return '';
    const all = jobsThere(home).filter((r) => r.pid !== process.pid),
      busy = all.some((r) => !r.first && !r.waits && !(isApp(r) && (r.owner !== owner || isReady(r)))),
      // What began a moment ago has not taken its memory yet: two big jobs never start into the same free memory.
      soon = all.reduce((sum, r) => sum + (r.began > Date.now() - LIMITS.fresh ? r.need : 0), 0);
    return tooFull(freeThere() - soon, need(), busy);
  };
  /** The memory in GB that this kind of job took last time. */
  const need = () => readJson(needs)?.[key] ?? (job.start || kind !== 'run' || BIG.test(job.args[0]) ? LIMITS.fullThere - LIMITS.spare : 0);
  /** Waits for its turn, and says once why. */
  const turn = async () => {
    for (let said = ''; ; await sleep(1000)) {
      const why = await alone(() => {
        const wait = waitsFor();
        writeJson(record, { ...me, code, waits: wait, ...(!wait && { began: Date.now(), need: job.quick ? 0 : need() }) });
        return wait;
      });
      if (!why) return;
      const text = why.replace(/[\d.]+/g, '');
      if (text !== said) await tell({ wait: why });
      said = text;
    }
  };
  Object.assign(process.env, { SANAD_THERE: '1', SANAD_STATE: home + '/state', SANAD_BASE: JSON.stringify(job.base) });
  if (job.less) process.env.SANAD_LESS = '1';
  fs.mkdirSync(home + '/runs', { recursive: true });
  const me = { pid: process.pid, owner, commit, kind, app: !!job.start },
    needs = home + '/state/needs.json',
    key = job.start ? 'app' : kind === 'run' ? 'run ' + createHash('sha256').update(job.args[0]).digest('hex').slice(0, 12) : kind;
  if (job.beside) {
    // It only speaks with the running app: no new commit, and no wait.
    code = mine().find((r) => isApp(r) && !r.first)?.code;
    if (code) await tell({ code: await run(commandOf(job.args), [], true) });
    else {
      console.log('app: none runs for this task.');
      await tell({ code: 1 });
    }
    return end();
  }
  try {
    own.sweepApps(); // what an app left behind whose session is over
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
    job.shared = (await alone(mine)).some((r) => !r.first && r.code === code && r.kind !== 'run');
    const commits = home + '/commits.git',
      sent = code + '.bundle';
    await tell({ known: git(commits, ['for-each-ref', '--format=%(objectname)']).split('\n') });
    const bundle = await next();
    if (bundle) {
      fs.writeFileSync(sent, bundle, 'base64');
      git(commits, ['fetch', '-q', '-f', sent, `HEAD:refs/heads/${path.basename(code)}`]);
      fs.rmSync(sent);
    }
    /** Brings the commit into a work folder. */
    const bring = async (folder) => {
      if (fs.existsSync(folder)) git(folder, ['fetch', '-q', 'origin']);
      else git(home, ['clone', '-q', '--no-checkout', commits, folder]);
      await prepare(job, folder);
    };
    const lost = job.names?.find((name) => !process.env[name] && !job.services.includes(name)); // the start file gives the others
    if (lost) throw new Error(`the setting ${lost} is only set here`);
    await bring(code);
    if (kind === 'prove') {
      // Its check may be on the way: both are started in one message.
      writeJson(record, { ...me, code, waits: true });
      while (Date.now() - came < 5000 && !mine().some((r) => r.kind === 'check')) await sleep(200);
    }
    await turn();
  } catch (e) {
    await tell({ here: e.message });
    return end();
  }
  const began = Date.now();
  await tell({ began });
  const measured = job.quick
    ? () => {}
    : measure(
        needs,
        key,
        () => !jobsThere(home).some((r) => r.pid !== process.pid && !r.waits && !(isApp(r) && (r.owner !== owner || isReady(r)))),
      );
  if (job.start) appIsUp(() => appIn(code)?.commit).then(measured);
  const exit = await (kind === 'run'
    ? run(commandOf(job.args), [], true)
    : run(process.execPath, [path.join(path.dirname(ME), kind + '.mjs'), ...job.args], false));
  if (!job.start) measured();
  const result = kind === 'check' && readJson(lib.checkFile(code, lib.treeOf(code)));
  await tell({ code: exit, commit, result: result?.at >= began ? result : null });
  end();
}
const LONGEST = JSON.parse(process.env.SANAD_ROOM ?? '{}').there?.longest ?? 20 * 60_000; // no job waits longer, whatever it waits for
/** What an app takes is known when it is up. */
async function appIsUp(commit) {
  for (const end = Date.now() + LONGEST; !commit() && Date.now() < end;) await sleep(2000);
}

const PYTHON = /^(?:python3?|py|uv|poetry|uvicorn|gunicorn|celery|flask|alembic|pytest) |^\S*\.venv\b/,
  NODE = /^(?:node|npm|npx|pnpm|yarn|bun) /,
  LITERAL = /`(?:\\[^]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;
/** What a command or a start file needs, from its own words. */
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

/** What a check or a prove needs, from its files. A part that the project tests in containers needs only Docker. */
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
async function prepare({ home, kind, commit, base, eol, kept, args, folder, start = '', services = '', data, shared }, code) {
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
  const startFile = own.startFile(code);
  if (start || services) fs.writeFileSync(startFile, start || services);
  if (start) writeJson(lib.dataFile(code), data);

  const blobs = new Map(lib.linesOf(code, ['ls-files', '-s']).map((line) => [line.slice(line.indexOf('\t') + 1), line.split(' ')[1]])),
    tracked = [...blobs.keys()],
    touched = git(code, ['diff', '--name-only', base.sha, commit]).split('\n');
  if (args[0] === '--try') touched.push(...tracked.filter((f) => f.startsWith(args[1] === '.' ? '' : args[1])));
  const needs =
    kind === 'run'
      ? needsOf(args[0], args[0].includes('/app.mjs"') ? lib.textOf(startFile) : '', folder)
      : needsOfFiles(code, kept['commands.json'] ?? {}, touched, args);
  if (needs.net && lacks('dotnet --version')) throw new Error('no .NET there fits this project');
  if (needs.docker && lacks('docker info')) throw new Error('Docker does not run there');
  await pythonPackages(code, blobs, needs.python);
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
    const id = blobs.get(lock);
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
async function pythonPackages(code, blobs, needed) {
  const exclude = code + '/.git/info/exclude',
    said = lib.textOf(exclude);
  if (!said.includes('.venv')) fs.writeFileSync(exclude, said + '\n.venv/\n');
  const NEEDS = /^(?:uv\.lock|poetry\.lock|(?:(?:dev|test)-)?requirements(?:[-_.](?:dev|tests?|local|ci))?\.txt)$/,
    homes = Object.groupBy(
      [...blobs.keys()].filter((f) => NEEDS.test(path.posix.basename(f))),
      (f) => path.posix.dirname(f),
    );
  for (const [dir, needs] of Object.entries(homes)) {
    const cwd = `${code}/${dir}`,
      stamp = cwd + '/.venv/.sanad',
      id = needs.map((f) => blobs.get(f)).join();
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

/** Ends the app when the session that started it is gone, or when its commit was pushed. Claude Code names its own process. */
function untilOver(more, top) {
  const session = Number(process.env.CLAUDE_PID),
    isOut = () => {
      const there = tryGit(top, ['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + lib.branchOf(top)]);
      return !!there && there === tryGit(top, ['rev-parse', 'HEAD']);
    };
  let wasOut = isOut(); // work on a pull request begins with a commit that is out already
  return (stop) => {
    const watch = setInterval(() => {
      const isOver = session && !lib.alive(session),
        out = isOut();
      if (!isOver && (wasOut || !out)) return (wasOut = out);
      clearInterval(watch);
      console.log(`app: stops, because its ${isOver ? 'session is over' : 'commit is pushed'}`);
      more.ended = true;
      stop();
    }, 3000).unref();
  };
}

/** `app fill`: the service ('' for the only one), the file, and whether every task needs it. */
function fillOf(args, top) {
  const always = args.includes('--always'),
    words = args.filter((a) => !/^--(?:always|instead)$/.test(a)),
    [service, file] = words.length > 1 ? words : ['', words[0]];
  if (!file || words.length > 2 || !/^\w*$/.test(service)) throw new Error(USAGE);
  const text = lib.textOf(path.resolve(file));
  if (!text.trim()) throw new Error(`${file} is not there, or it is empty`);
  const hash = (it) => createHash('sha256').update(it).digest('hex').slice(0, 10),
    base = path.basename(file),
    plain = base.replace(/[^\w.-]/g, '_'),
    inside = path.relative(top, path.resolve(file)).replaceAll('\\', '/'), // a file of the project is the same one in each of its folders
    place = hash(/^\.\.|^\/|:/.test(inside) ? path.resolve(file) : inside),
    it = { always, service, name: plain === base ? base : `${hash(base)}-${plain}`, place, text };
  if (!args.includes('--instead') && lib.isTaken(top, it))
    throw new Error(
      `nothing is filled in: other data is kept as ${base}, from another folder. This is the corrected file: add --instead. It is something else: give the file another name`,
    );
  return it;
}
/** `app wait`: the pages to open, each with its role and the words that only it shows. */
function pagesOf(words) {
  const pages = [];
  // Git Bash turns /loans into C:/Program Files/Git/loans.
  const own = (at) => at?.replace(/^[a-z]:\/.*?\/Git(?=\/)/i, '');
  for (let i = 0; i < words.length; i += 3) pages.push({ role: words[i], path: own(words[i + 1]), shows: words[i + 2] });
  const wrong = pages.find((page) => !/^\//.test(page.path ?? '') || !/[\p{L}\p{N}]/u.test(page.shows ?? ''));
  if (wrong) throw new Error(`a page to open needs three things: <role> <path that begins with /> "<words that only this page shows>"`);
  return pages;
}

async function main([kind, ...args]) {
  if (kind === 'there') return there();
  const more = {},
    top = lib.topOf(process.cwd()),
    tree = lib.treeOf(top),
    act = kind === 'app' ? (args.shift() ?? 'start') : '';
  let pages, fill;
  if (kind === 'app') {
    const file = own.startFile(top);
    if (!fs.existsSync(file))
      throw new Error(`no start file yet for this project. Write ${file}. Its form stands in ${lib.ROOT}/README.md`);
    if (act === 'start') {
      more.start = lib.textOf(file);
      more.data = lib.allData(top);
      more.until = untilOver(more, top);
      more.ports = own.portsOf(more.start);
      args = more.ports.map((p) => p.join('='));
    } else if (act === 'wait') {
      pages = pagesOf(args);
      more.quick = true;
      args = [act];
    } else if (act === 'fill') {
      fill = fillOf(args, top);
      Object.assign(more, { beside: true, text: fill.text });
      args = [act, fill.name, fill.service];
    } else throw new Error(USAGE);
    args = [['node "{tools}/app.mjs"', ...args].join(' ')];
  } else if (kind !== 'run' || args.length !== 1) throw new Error(USAGE);
  // An app that runs here is asked here, also when the second PC answers again.
  let code = act && act !== 'start' && lib.appOf(top) ? null : await elsewhere('run', args, more);
  if (code === null) {
    if (needsOf(args[0], more.start).docker && !own.dockerRuns()) throw new Error(own.DOCKER_OFF);
    if (more.start) writeJson(lib.dataFile(top), more.data);
    const mine = more.start || fill,
      child = spawn(commandOf(args), { shell: true, stdio: [mine ? 'pipe' : 'inherit', 'inherit', 'inherit'] });
    if (fill) child.stdin.end(fill.text);
    more.until?.(() => child.stdin.end());
    code = await new Promise((done) => child.on('close', (n) => done(n ?? 1)));
  }
  if (fill && !code) lib.keepForLater(top, { service: fill.service, name: fill.name, place: fill.place, text: fill.text }, fill.always);
  if (act !== 'wait' || code) return code;
  // The browser is always on this PC, also when the app is not.
  const { ready } = await import('./browser.mjs'),
    said = more.said ?? lib.appOf(top).said.join('\n'),
    line = (name) => lib.parse(new RegExp(`^${name}: (.*)`, 'm').exec(said)?.[1]);
  return ready(line('ports'), line('docs'), tree, pages);
}

lib.start('remote', import.meta.url, (args) => (args[0] === 'there' ? main(args) : timed('remote', main)(args)));
