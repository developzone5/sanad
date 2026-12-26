// app.mjs: called by remote.mjs. With "wait" it waits until the app of this folder answers on the last commit. Else it runs the
// start file of the project (README.md shows its form) and keeps the app up until the command that started it ends,
// or for two hours after the last commit or "wait".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { appFile, appOf, git, killTree, noLink, q, sleep, stateDir, topOf, win, writeJson } from './lib.mjs';

const top = topOf(process.cwd()),
  mine = appFile(top),
  headOf = () => git(top, ['rev-parse', 'HEAD']).trim(),
  port = Object.fromEntries(process.argv.slice(2).map((p) => p.split('='))),
  app = { pid: process.pid, ending: false, commit: '', failed: '', tests: {}, said: ['ports: ' + JSON.stringify(port)] },
  running = new Set(),
  containers = [],
  images = [],
  parts = []; // the programs and the services: how to begin each one, also again, and whether it runs

function start(command, { cwd = '.', env = {} } = {}, stdio = 'inherit') {
  const options = { cwd: path.resolve(top, cwd), env: { ...process.env, ...env }, shell: true, detached: !win, windowsHide: true };
  const child = spawn(command, { ...options, stdio: ['ignore', stdio, stdio] });
  running.add(child);
  child.on('close', () => running.delete(child));
  return child;
}
/** Runs a command to its end. Did it go well? */
const sh = (command, how, stdio = 'ignore') => new Promise((done) => start(command, how, stdio).on('close', (code) => done(code === 0)));

async function answers(what, still = () => true) {
  const asked = async () => (await fetch(what, { signal: AbortSignal.timeout(10_000) }).catch(() => null))?.status < 500;
  for (const end = Date.now() + 300_000; Date.now() < end && still(); await sleep(300))
    if (await (typeof what === 'function' ? what : asked)()) return;
  throw new Error('no answer from ' + what);
}

/** Puts files into a container: { path there: text }. Docker gets them from us, because it may not be able to read a folder of ours. */
async function copyInto(id, copy) {
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-copy-')),
    names = Object.keys(copy).map((name) => name.replace(/^\/+/, ''));
  for (const [i, text] of Object.values(copy).entries()) {
    fs.mkdirSync(path.dirname(path.join(from, names[i])), { recursive: true });
    fs.writeFileSync(path.join(from, names[i]), text);
  }
  const done = await sh(`tar -cf - ${names.map(q).join(' ')} | docker cp - ${id}:/`, { cwd: from }); // only files, so no folder there changes its owner
  fs.rmSync(from, { recursive: true });
  return done;
}

/**
 * A throwaway container. Gives its name. A PC may stop it when nobody uses it; then it starts again.
 * With `build` its image is made from a folder of the commit, without what git ignores.
 */
async function service(name, args, { build = '', run = '', copy, files, needs, env = {}, url } = {}) {
  const id = `${path.basename(stateDir(top))}-${path.basename(top)}-${name}`.replace(/[^\w.-]/g, ''),
    image = id.toLowerCase(),
    [, options, folder] = /^(.*?)(\S+)$/.exec(build) ?? [],
    settings = Object.keys(env).map((key) => `-e ${key} `); // their values stand in no command
  let turn = 0,
    up = false;
  const begin = async () => {
    const mine = ++turn;
    await sh('docker rm -f -v ' + id); // the old one, also when a PC left it behind that went off
    if (build) await sh('docker image rm ' + image);
    const code = `git -c core.autocrlf=false archive HEAD:${folder === '.' ? '' : folder}`;
    if (build && !(await sh(`${code} | docker build -q -t ${image} ${options}-`, {}, 'inherit')))
      throw new Error(`the image of ${name} cannot be built`);
    await needs;
    const all = `docker create --name ${id} ${settings.join('')}${args}${build ? ` ${image} ${run}` : ''}`;
    if (!((await sh(all, { env }, 'inherit')) && (!copy || (await copyInto(id, copy))) && (await sh('docker start ' + id, {}, 'inherit'))))
      throw new Error(`the service ${name} does not start`);
    const keep = async () => {
      while ((await sh('docker wait ' + id)) && turn === mine && !app.ending) if (!(await sh('docker start ' + id))) break;
      if (turn === mine) up = false;
    };
    up = true;
    keep();
    if (!url) return;
    await answers(url, () => up).catch(async (e) => {
      await sh('docker logs --tail 40 ' + id, {}, 'inherit');
      throw e;
    });
  };
  containers.push(id);
  if (build) images.push(image);
  parts.push({ name, files, begin, runs: () => up });
  await begin();
  return id;
}

async function program(name, how) {
  let child;
  const begin = async () => {
    const old = child;
    child = null;
    if (running.has(old)) killTree(old.pid);
    if (how.build && !(await sh(how.build, how, 'inherit'))) throw new Error(`the build of ${name} failed`);
    await how.needs;
    const mine = (child = start(how.run, how));
    mine.on('close', (code) => app.ending || child !== mine || console.log(`app: ${name} ended with ${code}`));
    if (how.url) await answers(how.url, () => running.has(mine));
  };
  parts.push({ name, files: how.files, begin, runs: () => running.has(child) });
  await begin();
}

/** Starts again on this commit what it changed, and what does not run. */
async function follow(commit) {
  const files = git(top, ['diff', '--no-renames', '--name-only', app.commit, commit]).split('\n');
  app.failed = '';
  for (const it of parts) {
    if (it.runs() && !files.some((f) => it.files?.test(f))) continue;
    console.log(`app: ${it.name} starts again`);
    await it.begin().catch((e) => (app.failed = e.message));
  }
}

function end(code) {
  if (app.ending) return;
  app.ending = true;
  writeJson(mine, app);
  for (const child of running) killTree(child.pid);
  const quiet = { shell: true, windowsHide: true, stdio: 'ignore' };
  if (containers.length) spawnSync(`docker rm -f -v ${containers.join(' ')}`, quiet);
  if (images.length) spawnSync(`docker image rm ${images.join(' ')}`, quiet);
  process.exit(code);
}

async function wait() {
  for (let seen = Date.now(), now; Date.now() - seen < 15_000; await sleep(300)) {
    if ((now = appOf(top))) seen = Date.now();
    const commit = headOf(); // each time: a check may bring a newer commit into this folder
    if (now?.commit !== commit) continue;
    fs.utimesSync(mine, new Date(), new Date());
    console.log([`app: ${now.failed || 'it runs'} on ${commit.slice(0, 8)}`, ...now.said].join('\n'));
    return now.failed ? 1 : 0;
  }
  console.log('app: none runs for this task. If one was started, its output says why it ended.');
  return 1;
}

if (process.argv[2] === 'wait' || appOf(top)) process.exit(await wait());
process.stdin.on('end', () => end(0)).resume(); // the command that started it is gone
process.stdout.on('error', () => {});
process.on('uncaughtException', (e) => {
  console.log('app: ' + e.message);
  end(1);
});
writeJson(mine, app);
const first = headOf(),
  log = path.resolve(top, git(top, ['rev-parse', '--git-path', 'logs/HEAD']).trim()), // git writes it after the files
  say = (line) => app.said.push(noLink(line)),
  // The docs page of a server that has no page of its own, for browser.mjs. `login`: { username, password }
  docs = (address, login) => app.said.push('docs: ' + JSON.stringify({ at: noLink(address).replace(/^port /, ''), ...login })),
  tests = (settings) => Object.assign(app.tests, settings);
const { default: go } = await import(pathToFileURL(path.join(stateDir(top), 'start.mjs')));
await go({ port, service, program, answers, sh, tests, say, docs });
app.commit = first;
console.log(['app: it runs', ...app.said].join('\n'));
for (let seen = 0; ; await sleep(300)) {
  const { mtimeMs } = fs.statSync(log);
  if (mtimeMs === seen) {
    if (Date.now() - fs.statSync(mine).mtimeMs < 2 * 3_600_000) continue;
    console.log('app: stopped by itself, two hours after the last commit or `app wait`');
    end(0);
  }
  seen = mtimeMs;
  const commit = headOf();
  if (commit !== app.commit) await follow(commit);
  app.commit = commit;
  writeJson(mine, app);
}
