// app.mjs: called by remote.mjs. "wait": until the app of this folder answers on the last commit. "fill": puts data into a database of
// the running app. "tests": only the services that the tests of one run need, until its input ends. Else it runs the start file of the project (README.md shows its form) and
// keeps the app up until the command that started it ends, or for two hours after the last commit or "wait".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  appFile,
  appOf,
  dataFile,
  git,
  keepData,
  killTree,
  noLink,
  onlyRemarks,
  q,
  readJson,
  sleep,
  stateDir,
  textOf,
  topOf,
  win,
  writeJson,
} from './lib.mjs';
import { APP, docker, HERE, sweepApps } from './own.mjs';

const top = topOf(process.cwd()),
  forTests = process.argv[2] === 'tests',
  mine = forTests ? appFile(top).replace(/app-([^/\\]*)$/, 'tests-$1') : appFile(top),
  headOf = () => git(top, ['rev-parse', 'HEAD']).trim(),
  port = Object.fromEntries(process.argv.slice(forTests ? 3 : 2).map((p) => p.split('='))),
  // `services`: { name: { id, ports, client } }, the containers of this app and how each takes data
  app = { pid: process.pid, ending: false, commit: '', failed: '', tests: {}, services: {}, said: ['ports: ' + JSON.stringify(port)] },
  running = new Set(),
  containers = [],
  images = [],
  took = [], // what each of them needed until it answered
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

/** Puts files into a container: { path there: text }. */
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

/** By the image: the command that reads data, and what makes all of it one step or none. */
const MYSQL = ['SET autocommit=0;\n', '\nCOMMIT;\n']; // also what comes after a statement that saves by itself, such as TRUNCATE, is one step
const CLIENTS = [
  [
    /postg|pgvector|timescale/,
    'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -X -q -1 -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}"',
  ],
  [
    /mariadb/,
    'MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" exec mariadb -uroot --default-character-set=utf8mb4 $MARIADB_DATABASE$MYSQL_DATABASE',
    MYSQL,
  ],
  [/mysql/, 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --default-character-set=utf8mb4 $MYSQL_DATABASE', MYSQL],
  [
    /mssql|azure-sql/,
    'exec $(ls /opt/mssql-tools*/bin/sqlcmd | tail -1) -C -b -X1 -f 65001 -S localhost -U sa -P "${MSSQL_SA_PASSWORD:-$SA_PASSWORD}" -i /dev/stdin',
    ['SET XACT_ABORT ON;\nBEGIN TRANSACTION;\nGO\n', '\nGO\nCOMMIT;\nGO\n'],
  ],
];
/** What a file of data could use to leave its database. */
const LEAVES =
  /\\(?:!|\.[ \t]+\S|(?:c|connect|cd|e|edit|ef|ev|i|ir|include|include_relative|o|out|g|gx|gexec|copy|s|w|write|setenv|lo_import|lo_export)(?=[\s\\|(]|$))|^\s*(?:source|system|connect)\s|^\s*(?::(?:connect|r|setvar)\b|:?!!)|\b(?:dblink\w*|\w+_fdw|openrowset|opendatasource|sp_addlinkedserver|xp_cmdshell)\b|\bprogram\s+'|\bcreate\s+(?:server|subscription)\b|\bengine\s*=\s*federated\b/im;

/** psql runs what stands in backquotes behind any of its own commands. */
const RUNS = /\\[a-z]\w*[^\n`]*`[^\n`]*`?/i;
/** Is this service the database of the tests? Their settings name its port. */
const ofTests = (app, { ports }) => ports.some((p) => Object.values(app.tests).some((value) => new RegExp(`\\b${p}\\b`).test(value)));
/** The service that data goes into, and the names of all that can take it. */
function goesInto(app, service) {
  const all = Object.entries(app.services),
    can = all.filter(([, it]) => it.client && !ofTests(app, it));
  return {
    names: can.map(([key]) => key).join(', ') || 'none',
    to: all.find(([key]) => key === service) ?? (!service && can.length === 1 ? can[0] : []),
  };
}
/** Puts data into a database of the running app: only into a container that this app made, and never into the one of the tests. */
function put(app, { service, name, text }) {
  const {
    names,
    to: [key, to],
  } = goesInto(app, service);
  if (!to) return `${service ? `this app has no service ${service}` : 'name the service'}. These take data: ${names}`;
  if (ofTests(app, to)) return `${key} is the database of the tests, and they make their own data. These take data: ${names}`;
  if (!to.client) return `nothing says how ${key} takes data. Give its service a \`fill\` in the start file: the command that reads it`;
  const leaves = (LEAVES.exec(text) ?? (/\bpsql\b/.test(to.client) && RUNS.exec(text)) ?? [])[0]?.trim();
  if (leaves) return `${name} holds \`${leaves}\`, which can leave this database. Only plain data goes in`;
  if (docker(['inspect', '--format', `{{index .Config.Labels "${APP}"}}`, to.id]).stdout?.trim() !== markOf(app.pid))
    return `${key} is not a container of this app`;
  const [before, after] = to.around ?? ['', ''],
    end = /^\nCOMMIT/.test(after) && !/;\s*$/.test(text) ? ';' : '', // the last one may stand without it
    r = docker(['exec', '-i', to.id, 'sh', '-c', to.client], { input: before + text + end + after });
  return r.status === 0
    ? ''
    : `${key} refused ${name}: ${String(r.stderr || r.stdout || r.error)
        .trim()
        .split('\n')
        .slice(0, 3)
        .join(' ')}`;
}
/** Whose container it is: the process that ends it, and its PC, because several can use one Docker. */
const markOf = (pid) => `${pid}@${HERE}`;
/** The data that is kept, in its order: what every task needs, as far as this one has no version of its own, and the rest. */
function dataKept() {
  const all = readJson(dataFile(top)) ?? [],
    end = all.findIndex((it) => !it.always);
  return end < 0 ? { first: all, rest: [] } : { first: all.slice(0, end), rest: all.slice(end) };
}
/** Puts back that data, `first` or `rest`, into all services or one. */
function fillAgain(which, only) {
  for (const it of dataKept()[which]) {
    const [key, to] = goesInto(app, it.service).to;
    if ((only && key !== only) || (which === 'first' && to?.isReady)) continue; // the ready copy holds it
    const why = put(app, it);
    console.log(why ? `app: data left out: ${why}` : `app: ${it.name} is filled in again`);
  }
}

const MEMORY = /--tmpfs[ =](\/[^\s:]+)\S*/;
/** A database of the tests lives for minutes: it stays in memory, and never waits until the disk has a line. */
const QUICK = [
  [
    /(?:^|[\s/])(?:mysql|mariadb)(?::\S+)?(?=\s|$)/,
    '--skip-log-bin --sync-binlog=0 --innodb-flush-log-at-trx-commit=0 --innodb-doublewrite=0',
  ],
  [
    /(?:^|[\s/])(?:postgres|postgis|pgvector|timescaledb)(?::\S+)?(?=\s|$)/,
    '-c fsync=off -c synchronous_commit=off -c full_page_writes=off',
  ],
];
/** The files that say how a database looks and what stands in it at first. */
const SHAPES = /migrat|seed|schema|fixture|initiali[sz]|demo|\.(?:sql|prisma)$/i;
/** The volume with the ready copy of a database. Its name changes with what goes in. */
function readyOf(name) {
  const lines = git(top, ['ls-files', '-s']).split('\n'),
    shapes = lines.filter((line) => SHAPES.test(line) && !TESTS.test(line)),
    from = [textOf(path.join(stateDir(top), 'start.mjs')), JSON.stringify(dataKept().first), ...(shapes.length ? shapes : lines)];
  const hash = createHash('sha256').update(from.join('\n')).digest('hex').slice(0, 16),
    all = `sanad-ready-${path.basename(stateDir(top))}-${name}-`.replace(/[^\w.-]/g, '');
  return { all, volume: all + hash };
}
/** Copies between a container that does not run and a ready copy, with the image of that container. Did it go well? */
function copyReady({ id, folder }, volume, command) {
  const image = docker(['inspect', '--format', '{{.Config.Image}}', id]).stdout?.trim();
  const how = ['run', '--rm', '--user', '0', '--entrypoint', 'sh', '--volumes-from', id, '-v', volume + ':/sanad-ready', image];
  return docker([...how, '-c', command.replaceAll('{folder}', folder)]).status === 0;
}
/** Keeps a copy of each database with `keep`: its tables and its first data. It stops for that moment. */
async function makeReady() {
  for (const [name, it] of Object.entries(app.services)) {
    if (!it.keep || it.isReady || !it.client || ofTests(app, it)) continue;
    const { all, volume } = readyOf(name);
    it.paused = true;
    const isCopied =
      docker(['stop', '-t', '60', it.id]).status === 0 &&
      copyReady(it, volume, 'mkdir -p /sanad-ready/data && cp -a {folder}/. /sanad-ready/data/ && touch /sanad-ready/done');
    if (!isCopied) docker(['volume', 'rm', volume]);
    it.paused = false;
    await answers(() => docker(['exec', '-i', it.id, 'sh', '-c', it.client], { input: '' }).status === 0);
    console.log(
      `app: ${isCopied ? `a ready copy of ${name} is kept, and the next start takes it` : `no ready copy of ${name} could be made`}`,
    );
    // Three are enough: tasks beside each other may have other tables.
    const old = docker(['volume', 'ls', '-q', '--filter', 'name=' + all]).stdout?.match(/\S+/g) ?? [],
      ages = old.map((v) => [docker(['volume', 'inspect', '--format', '{{.CreatedAt}}', v]).stdout, v]).sort();
    for (const [, v] of ages.slice(0, -3)) docker(['volume', 'rm', v]);
  }
}

/** The ports of this PC that a container gets. */
const portsIn = (args) => [...args.matchAll(/(?:-p|--publish)[ =](?:[\d.]+:)?(\d+):/g)].map((m) => m[1]);
const idOf = (name) => `${path.basename(stateDir(top))}-${path.basename(top)}-${name}${forTests ? '-tests' : ''}`.replace(/[^\w.-]/g, '');
/**
 * A throwaway container. Gives its name. A PC may stop it when nobody uses it; then it starts again.
 * With `build` its image is made from a folder of the commit, without what git ignores. `fill`: how it takes data, for `app fill`.
 * `--tmpfs` becomes a volume of the container, but for the tests: a database keeps its data when Docker starts it again. `keep`: each start takes its ready copy.
 */
async function service(name, args, { build = '', run = '', copy, files, needs, env = {}, url, fill, keep: isKept } = {}) {
  const id = idOf(name),
    image = id.toLowerCase(),
    [, options, folder] = /^(.*?)(\S+)$/.exec(build) ?? [],
    settings = Object.keys(env).map((key) => `-e ${key} `); // their values stand in no command
  const [, database] = (!build && MEMORY.exec(args)) || [];
  if (database && forTests) args = [args, QUICK.find(([image]) => image.test(args.replace(/-e \S+/g, '')))?.[1]].filter(Boolean).join(' ');
  else if (database) args = args.replace(MEMORY, '-v $1');
  const from = Date.now();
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
    const all = `docker create --name ${id} --label ${APP}=${markOf(process.pid)} ${settings.join('')}${args}${build ? ` ${image} ${run}` : ''}`;
    if (!((await sh(all, { env }, 'inherit')) && (!copy || (await copyInto(id, copy)))))
      throw new Error(`the service ${name} does not start`);
    const { volume } = isKept && database ? readyOf(name) : {};
    me.isReady =
      !!volume &&
      docker(['volume', 'inspect', volume]).status === 0 &&
      copyReady(me, volume, 'test -f /sanad-ready/done && cp -a /sanad-ready/data/. {folder}/');
    if (me.isReady) console.log(`app: ${name} starts from its ready copy`);
    if (!(await sh('docker start ' + id, {}, 'inherit'))) throw new Error(`the service ${name} does not start`);
    const keep = async () => {
      while ((await sh('docker wait ' + id)) && turn === mine && !app.ending) {
        while (me.paused) await sleep(200);
        if (!(await sh('docker start ' + id))) break;
      }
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
  const ports = portsIn(args);
  const [, client, around] = (!build && CLIENTS.find(([image]) => image.test(args))) || [];
  const me = { id, ports, client: fill ?? client, around: fill ? undefined : around, keep: isKept, folder: database };
  app.services[name] = me;
  containers.push(id);
  if (build) images.push(image);
  parts.push({ name, files, begin, runs: () => up });
  await begin();
  took.push(`${name} ${Math.round((Date.now() - from) / 1000)}`);
  return id;
}

async function program(name, how) {
  const from = Date.now();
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
  took.push(`${name} ${Math.round((Date.now() - from) / 1000)}`);
}

/** Code that only tests run. No data: a start file may use that. */
const TESTS = /(?:[._-](?:test|spec)|(?:^|\/)(?:test_[^/]*|(?:__tests__|[^/]+\.\w*Tests?)\/.*))\.(?:[cm]?[jt]sx?|cs|py|go|rb)$/;
/** Starts again on this commit what it changed, and what does not run. */
async function follow(commit) {
  const same = onlyRemarks(top, app.commit, commit),
    files = git(top, ['diff', '--no-renames', '--name-only', app.commit, commit])
      .split('\n')
      .filter((f) => !TESTS.test(f) && !same.has(f));
  app.failed = '';
  for (const it of parts) {
    if (it.runs() && !files.some((f) => it.files?.test(f))) continue;
    console.log(`app: ${it.name} starts again`);
    await it.begin().catch((e) => (app.failed = e.message));
    if (app.services[it.name]) for (const which of ['first', 'rest']) fillAgain(which, it.name);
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

/** `app fill`, called with the name of the file, the service or '', and the data as its input. */
async function fill([name, service = '']) {
  const text = fs.readFileSync(0, 'utf8'),
    it = { service, name, text };
  let now;
  while ((now = appOf(top)) && !now.commit) await sleep(300); // it still starts
  const why = now ? put(now, it) : 'none runs for this task';
  if (!why) keepData(dataFile(top), it);
  console.log(why ? `app: nothing is kept. ${why}.` : `app: ${name} is in the running app, and comes back when it starts again`);
  return why ? 1 : 0;
}

/**
 * Only the services whose ports stand in the settings of the tests. The start file runs twice: first nothing starts, and it says these
 * settings. Then those services start, and what it does with a program or with another service does nothing.
 */
async function onlyForTests(go) {
  const ports = {},
    wanted = () => Object.keys(ports).filter((name) => ofTests(app, { ports: ports[name] })),
    nothing = () => {},
    calls = { port, program: async () => {}, say: nothing, docs: nothing, tests: (settings) => Object.assign(app.tests, settings) };
  const noted = async (name, args) => ((ports[name] = portsIn(args)), idOf(name));
  await go({ ...calls, service: noted, answers: async () => {}, sh: async () => true });
  const names = wanted(),
    isOurs = (text) => names.some((name) => text.includes(idOf(name)) || ports[name].some((p) => text.includes(p)));
  await go({
    ...calls,
    service: async (name, ...how) => (names.includes(name) ? service(name, ...how) : idOf(name)),
    answers: async (what) => (typeof what === 'function' || isOurs(what)) && answers(what),
    sh: async (command, ...how) => !isOurs(command) || sh(command, ...how),
  });
  console.log('tests: ' + JSON.stringify(app.tests));
}

if (process.argv[2] === 'fill') process.exit(await fill(process.argv.slice(3)));
if (process.argv[2] === 'wait' || (!forTests && appOf(top))) process.exit(await wait());
sweepApps(); // what an app left behind whose session is over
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
if (forTests) {
  await onlyForTests(go);
  await new Promise(() => {}); // until its input ends
}
await go({ port, service, program, answers, sh, tests, say, docs });
for (const [name, it] of Object.entries(app.services))
  if (it.client && !it.keep && !ofTests(app, it))
    say(
      `Do now, once for this project: ${it.folder ? '' : '`--tmpfs <the folder of its data>` in the arguments and '}\`keep: true\` in the options of ${name} in the start file. Its first data is then made only once, from the next start on: do not start the app again for it`,
    );
fillAgain('first');
await makeReady();
fillAgain('rest');
app.commit = first;
console.log([`app: it runs. Seconds until each part answered: ${took.join(', ')}`, ...app.said].join('\n'));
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
