// own.mjs: the project's own way to test and check one of its parts, kept in commands.json. The part "" is the whole project.
// Commands with `docker compose run` get containers of their own here: no published port, data in memory, nothing shared.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { alive, dirty, git, parse, q, readJson, runToLog, stateDir, textOf, tryGit } from './lib.mjs';

/** The one next step when check cannot do a part by itself. */
export const nextStep = (folder, why) =>
  `${why}. Look how this project tests it: first the CI file, then the compose file, Makefile or scripts, then the rules files. Then give the commands once: check --commands ${folder || '.'} --tests "<cmd> {files}". Ask the developer only when nothing works`;
export const keptFile = (cwd) => path.join(stateDir(cwd), 'commands.json');
/** The parts whose commands were tried and kept. */
export const partsOf = (cwd) => Object.fromEntries(Object.entries(readJson(keptFile(cwd)) ?? {}).filter(([, part]) => !part.trying));
/** The part that a file belongs to: the deepest one. */
export const partOf = (parts, file) =>
  Object.keys(parts)
    .filter((folder) => file.startsWith(folder))
    .sort((a, b) => b.length - a.length)[0];
const commandsOf = ({ before = [], tests, quick = [] }) => [...before, tests, ...quick].filter(Boolean);
export const namesOf = (part) => commandsOf(part).join(' ; ');
/** The word that starts Docker in a command, not a name like docker-compose.yml. */
const DOCKER_WORD = /(?:^|[\s;&|("'`])docker(?:-compose)?(?:\.exe)?(?=\s|$)/m;
export const usesDocker = (part) => commandsOf(part).some((cmd) => DOCKER_WORD.test(cmd));
/** Such a part needs nothing but Docker on a PC. */
export const onlyDocker = (part) => !!part?.tests && commandsOf(part).every((cmd) => DOCKER_WORD.test(cmd));

export const CI_FILE = /^\.github\/workflows\/|(?:pipelines[^/]*|gitlab-ci)\.ya?ml$|Jenkinsfile$/;
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);
/** What CI says about a part: the files that name it, else all. */
export function ciOf(top, folder) {
  const files = git(top, ['ls-files'])
      .split('\n')
      .filter((f) => CI_FILE.test(f)),
    texts = files.map((f) => [
      f,
      textOf(path.join(top, f))
        .replace(/^.*\buses:.*$/gm, '')
        .replace(/\r/g, ''),
    ]),
    about = texts.filter(([, text]) => text.includes(folder.slice(0, -1) || '\n'));
  return Object.fromEntries((about.length ? about : texts).map(([f, text]) => [f, hash(text)]));
}
/** The CI files that are not as they were when the commands were kept. */
export function ciChanged(top, folder, { ci = {} }) {
  const now = ciOf(top, folder);
  return [...new Set([...Object.keys(ci), ...Object.keys(now)])].filter((f) => ci[f] !== now[f]);
}

const GONE =
  /^.*(?:is not recognized as an internal|command not found|: not found$|No module named|Error: Cannot find (?:module|package) '(?![./]|@\/|\w:)|executable file not found|spawnSync docker ENOENT|No \.NET SDKs|no such service|no configuration file provided|env file .* not found|(?:error during connect|(?:failed|unable|cannot) to connect to the docker)).*$/im;
/** Why a command could not even begin here, or ''. */
export function cannotStart({ code, ran, text = '', cwd }) {
  const line = code && !ran ? GONE.exec(text)?.[0].trim().slice(0, 200) : '';
  const [, module] = /No module named '?([\w-]+)/.exec(line) ?? [];
  const mine = module && [module, module + '.py', 'src/' + module].some((name) => fs.existsSync(path.join(cwd, name)));
  return mine ? '' : line || '';
}

/** What a command runs behind its name: a script of package.json, a target of the Makefile, or a shell script. */
export function behind(cwd, cmd) {
  const read = (name) => textOf(path.join(cwd, name)),
    [, script] = /\b(?:npm|pnpm|yarn|bun)(?: run)? ([\w:.-]+)/.exec(cmd) ?? [],
    [, target] = /\bmake\s+(?:-\S+\s+)*([\w.-]+)/.exec(cmd) ?? [];
  const texts = (cmd.match(/[\w./-]+\.(?:sh|bash|ps1|cmd|bat)\b/g) ?? []).map(read);
  if (script) texts.push(parse(read('package.json'))?.scripts?.[script] ?? '');
  if (target) {
    const makefile = read('Makefile') || read('makefile'),
      value = (name) => new RegExp(`^${name}\\s*[:?]?=(.*)`, 'm').exec(makefile)?.[1] ?? '',
      [, needs = '', recipe = ''] = new RegExp(`^${target.replace(/\W/g, '\\$&')}\\s*:([^=\\n]*)((?:\\n\\t.*)*)`, 'm').exec(makefile) ?? [];
    texts.push(recipe.replace(/^\t[@-]*/gm, '').replace(/\$[({](\w+)[)}]/g, (_, name) => value(name)));
    texts.push(...(needs.match(/[\w.-]+/g) ?? []).map((name) => 'make ' + name));
  }
  return texts;
}
const hidesDocker = (cwd, cmd, depth = 4) =>
  behind(cwd, cmd).some((text) => DOCKER_WORD.test(text) || (depth > 0 && hidesDocker(cwd, text, depth - 1)));

/** Why these commands cannot be kept, or ''. Only `docker compose run` can be kept apart from the developer's containers. */
export function refusal(top, folder, part) {
  for (const cmd of commandsOf(part)) {
    if (hidesDocker(path.join(top, folder), cmd))
      return `\`${cmd}\` starts Docker inside. Give the \`docker compose run\` command that it holds, so that it gets containers of its own`;
    if (DOCKER_WORD.test(cmd.replace(RUN, ' ')))
      return `\`${cmd}\` could touch the developer's containers or images. Give it as \`docker compose run\`. A project without a compose file gets one with --compose`;
  }
  return '';
}

// ---- Containers ----

/** `docker compose run`, with whatever options stand before the word run. */
const RUN = /\bdocker[- ]compose(?:\s+-[\w-]+(?:(?:\s+|=)[^\s-]\S*)?)*\s+run\b/g;
/** What `run` could publish or name for the whole PC. It counts only before the name of the service. */
const PUBLIC =
  /(docker compose\b.*?\brun(?:\s+-\S+(?:\s+[^-\s]\S*)?)*?)\s+(?:--service-ports|-P|(?:-p|--publish|--name)(?:\s+|=)\S+)(?=\s)/;

/** `docker compose` with the options that name its files and its project. We set those. */
const COMPOSE = /\bdocker[- ]compose((?:\s+(?:-f|--file|-p|--project-name)(?:\s+|=)\S+)*)/g;
const DOCKER = JSON.parse(process.env.SANAD_DOCKER ?? '["docker"]'); // the tests put a stand-in here
export const docker = (args, opts) =>
  spawnSync(DOCKER[0], [...DOCKER.slice(1), ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 1e8, ...opts });
const linesOf = (args) => docker(args).stdout?.match(/\S+/g) ?? [];
export const dockerRuns = () => docker(['info'], { stdio: 'ignore' }).status === 0;
export const DOCKER_OFF =
  'Docker is off on this PC. Only the developer starts it: go on with all that works without it, and ask them in one line';
/** Do the project's own tests start containers? */
export const testcontainers = (top) => !!tryGit(top, ['grep', '-il', 'testcontainers', '--', '*proj', '*.json', '*.toml']);
const OURS = 'com.docker.compose.project',
  CODE = 'sanad-code';
const READY = [
  [/postg/, 'pg_isready -h 127.0.0.1'],
  [/mysql|mariadb/, 'mysqladmin ping -h 127.0.0.1 || mariadb-admin ping -h 127.0.0.1'],
  [/redis|valkey/, 'redis-cli ping'],
];
const PACKAGES =
  /(?:^|\/)(?:requirements[^/]*\.(?:txt|in)|pyproject\.toml|setup\.(?:py|cfg)|Pipfile|package\.json|[^/]*[.-]lock[^/]*|go\.(?:mod|sum)|Cargo\.toml|Gemfile|composer\.json|pom\.xml|[^/]*\.gradle(?:\.kts)?|[^/]*\.\w+proj)$/;

/** Removes what one run started, found by its own project name. */
function takeDown(project) {
  const label = ['--filter', `label=${OURS}=${project}`];
  const removes = { 'ps -aq': 'rm -f -v', 'volume ls -q': 'volume rm -f', 'network ls -q': 'network rm' }; // in this order
  for (const [list, remove] of Object.entries(removes)) {
    const ids = linesOf([...list.split(' '), ...label]);
    if (ids.length) docker([...remove.split(' '), ...ids]);
  }
}
/** What a stopped run left behind: its name ends with the process that is gone. */
export function sweep(state) {
  const gone = (name) => /^sanad2-\w+-\d+$/.test(name) && !alive(Number(name.split('-')[2])),
    label = ['--filter', 'label=' + OURS, '--format', `{{.Label "${OURS}"}}`];
  for (const name of new Set([...linesOf(['ps', '-a', ...label]), ...linesOf(['network', 'ls', ...label])])) if (gone(name)) takeDown(name);
  for (const file of fs.readdirSync(state)) if (gone(file.replace(/(?:-own)?\.(?:yml|index)$/, ''))) fs.rmSync(path.join(state, file));
}

/** The label on each container of an app: the process that ends it, and its PC. */
export const APP = 'sanad.app';
/** This PC in such a label. Windows and the Linux in it have one name. */
export const HERE = `${os.hostname()}/${process.platform}`;
/** Takes down the containers of an app whose process on this PC is gone. All others stay. */
export function sweepApps() {
  const all = linesOf(['ps', '-a', '--filter', 'label=' + APP, '--format', `{{.ID}}|{{.Names}}|{{.Image}}|{{.Label "${APP}"}}`]),
    left = all
      .map((line) => line.split('|'))
      .filter(([, , , mark = '']) => {
        const [pid, host] = mark.split('@');
        return host === HERE && /^\d+$/.test(pid) && !alive(Number(pid));
      }),
    images = left.filter(([, name, image]) => image === name.toLowerCase()).map(([, , image]) => image); // built for this app
  if (left.length) docker(['rm', '-f', '-v', ...left.map(([id]) => id)]);
  if (images.length) docker(['image', 'rm', ...images]);
}

/** The files that `docker compose` finds by itself, in its order. */
export const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
/** The compose files of the command, else those that `docker compose` finds by itself. */
function composeFiles(top, cwd, options) {
  const named = [...options.matchAll(/(?:-f|--file)(?:\s+|=)(\S+)/g)].map((m) => path.resolve(cwd, m[1]));
  if (named.length) return named;
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const base = COMPOSE_NAMES.find((f) => fs.existsSync(path.join(dir, f)));
    if (base) {
      const more = path.join(dir, base.replace(/(\.ya?ml)$/, '.override$1')),
        tracked = git(top, ['ls-files', '--', more]).trim();
      return [path.join(dir, base), ...(tracked ? [more] : [])];
    }
    if (path.resolve(dir) === path.resolve(top)) return [];
  }
}

/** Where a mount lies in the project, '' for all of it. Null: outside, or no mount of files. */
function inProject(top, { type, source = '' }) {
  const inside = type === 'bind' ? path.relative(top, source).replace(/\\/g, '/') : '..';
  return inside.startsWith('..') || path.isAbsolute(inside) ? null : inside;
}
/**
 * Puts the code that the services mount into a volume of ours, as git knows it, new files too. So no container writes into the project,
 * and no .env file goes in. Gives the reason when it cannot.
 * Called again with the same `code` it sends only what changed since.
 */
function sendCode(top, code) {
  const { project, volume, image, index, sources, tree: last } = code,
    label = ['--label', `${OURS}=${project}`],
    fill = project + '-fill',
    env = { GIT_INDEX_FILE: index };
  if (!last) fs.copyFileSync(path.resolve(top, git(top, ['rev-parse', '--git-path', 'index']).trim()), index); // the project's own index stays as it is
  if (last || dirty(top).length) git(top, ['add', '-A'], { env });
  git(top, ['rm', '-q', '--cached', '--ignore-unmatch', '--', ':(glob)**/.gitattributes'], { env }); // they may leave the tests out of an archive
  const tree = (code.tree = git(top, ['write-tree'], { env }).trim()),
    changed = last && git(top, ['diff', '--name-only', '--diff-filter=d', '-z', last, tree]).split('\0').filter(Boolean);
  if (changed?.length === 0) return '';
  const names = changed || (sources.includes('') ? [] : sources),
    archive = ['-c', 'core.autocrlf=false', '-c', 'tar.umask=0000', 'archive', tree, '--', ...names],
    packed = spawnSync('git', archive, { cwd: top, maxBuffer: 2e9, windowsHide: true });
  if (packed.status !== 0) return 'the code cannot be packed: ' + packed.stderr;
  const place = [[['volume', 'create', ...label, volume]], [['create', '--name', fill, ...label, '-v', volume + ':/code', image, 'true']]];
  for (const step of [...(last ? [] : place), [['cp', '-', fill + ':/code'], { input: packed.stdout }]]) {
    const r = docker(...step);
    if (r.status !== 0) return String(r.stderr || r.error).trim();
  }
  return '';
}

/** The second compose file: what must differ from the project's own. */
function differences(top, project, config, needed) {
  const { services } = config,
    users = (source) => needed.filter((name) => services[name].volumes?.some((v) => v.type === 'volume' && v.source === source)).length,
    tracked = (inside) => !!git(top, ['ls-files', '--cached', '--others', '--exclude-standard', '--', inside || '.']);
  const memory = ({ target }) => ({ type: 'tmpfs', target });
  const out = ['services:'],
    half = process.env.SANAD_LESS && Number(linesOf(['info', '--format', '{{.NCPU}}'])[0]) / 2;
  for (const name of needed) {
    const { build, image = '', volumes = [], depends_on: after = {}, healthcheck, deploy } = services[name];
    const mounts = volumes.map((v) => {
      const inside = inProject(top, v);
      if (v.type === 'volume') return !build && users(v.source) < 2 ? memory(v) : v; // one built here may need what its image holds there
      if (inside === null) return v;
      if (!tracked(inside)) return memory(v); // git does not know it: data of the developer
      return {
        type: 'volume',
        source: CODE,
        target: v.target,
        read_only: v.read_only,
        volume: { nocopy: true, subpath: inside || undefined },
      };
    });
    const own = build ? {} : (parse(docker(['image', 'inspect', '--format', '{{json .Config.Volumes}}', image]).stdout ?? '') ?? {});
    for (const target of Object.keys(own)) if (!mounts.some((m) => m.target === target)) mounts.push({ type: 'tmpfs', target });
    const probe = (of) => !services[of].healthcheck && !services[of].build && READY.find(([kind]) => kind.test(services[of].image))?.[1];
    const waits = Object.keys(after).filter((of) => probe(of));
    out.push(
      `  ${JSON.stringify(name)}:`,
      '    ports: !reset []',
      '    container_name: !reset null',
      '    restart: "no"',
      '    pull_policy: never',
    );
    out.push(`    volumes: !override ${JSON.stringify(mounts)}`);
    if (half && !deploy) out.push(`    cpus: ${half}`);
    if (build) out.push(`    image: ${imageOf(top, name, services[name]).tag}`);
    if (!healthcheck && probe(name))
      out.push(`    healthcheck: ${JSON.stringify({ test: ['CMD-SHELL', probe(name)], interval: '1s', timeout: '5s', retries: 90 })}`);
    if (waits.length)
      out.push(`    depends_on: ${JSON.stringify(Object.fromEntries(waits.map((of) => [of, { condition: 'service_healthy' }])))}`);
  }
  for (const kind of ['networks', 'volumes']) {
    const shared = Object.entries(config[kind] ?? {}).filter(([, it]) => it?.external || !it?.name?.startsWith(project + '_')); // the developer's too
    if (shared.length || kind === 'volumes')
      out.push(kind + ':', ...shared.map(([key]) => `  ${JSON.stringify(key)}: !override { name: ${project}_${key} }`));
  }
  out.push(`  ${CODE}: { name: ${project}_${CODE}, external: true }`); // we made it already
  return out.join('\n') + '\n';
}

/** The image of a service that is built here. The code comes in by its mount: new only for packages or a Dockerfile. */
function imageOf(top, name, { build, volumes = [] }) {
  const dockerfile = path.resolve(build.context, build.dockerfile ?? 'Dockerfile'),
    text = textOf(dockerfile) || build.dockerfile_inline || '',
    copied = [...text.matchAll(/^\s*(?:COPY|ADD)\s+(?:--\S+\s+)*(.+)$/gim)].flatMap((m) => m[1].split(/\s+/).slice(0, -1)),
    named = new Set(copied.map((f) => f.replace(/^\.?\//, '')));
  const files = tryGit(build.context, ['ls-files'])
      .split('\n')
      .filter((f) => named.has(f) || PACKAGES.test(f)),
    recipe = [text, JSON.stringify([build.target, build.args]), ...files.map((f) => f + textOf(path.join(build.context, f)))].join('\0'),
    mounted = volumes.some((v) => v.type === 'bind' && !path.relative(v.source, build.context).startsWith('..')),
    repo = `sanad2/${path.basename(stateDir(top))}-${name}`.toLowerCase().replace(/[^\w./-]/g, '');
  return { repo, tag: `${repo}:${mounted ? hash(recipe.replace(/\r/g, '')) : 'latest'}`, mounted };
}

/** Makes the containers of one part ready. Gives the environment of its commands and how to end it, or `failed`. */
async function containers({ top, cwd, part, env, log }) {
  const project = `sanad2-${hash(cwd)}-${process.pid}`,
    options =
      commandsOf(part)
        .map((cmd) => [...cmd.matchAll(COMPOSE)].map((m) => m[1]).join(' '))
        .find((o) => /-f|--file/.test(o)) ?? '',
    files = composeFiles(top, cwd, options),
    ours = path.join(stateDir(top), project);
  const made = [];
  const add = (kind, text) => {
    made.push(`${ours}${kind}.yml`);
    fs.writeFileSync(made.at(-1), text);
    files.push(made.at(-1));
  };
  const done = () => {
    takeDown(project);
    for (const file of made) fs.rmSync(file, { force: true });
  };
  sweep(stateDir(top));
  if (part.compose) add('', part.compose.replaceAll('{folder}', cwd.replace(/\\/g, '/').replace(/\/$/, '')));
  const set = () => ({
    ...env,
    COMPOSE_FILE: files.join(path.delimiter),
    COMPOSE_PATH_SEPARATOR: path.delimiter,
    COMPOSE_PROJECT_NAME: project,
    COMPOSE_PROGRESS: 'plain',
  });
  const compose = (args) => runToLog('docker compose ' + args, { cwd, env: set(), log });
  const failed = (text) => ({ done, failed: text });
  if (!files.length) return failed('no configuration file provided: this part has no compose file');

  // It may hold values of the developer's .env file: it is read here and goes into no file and no output.
  const read = docker(['compose', '--profile', '*', 'config', '--format', 'json'], { cwd, env: set() }),
    config = parse(read.stdout ?? '');
  if (read.status !== 0 || !config) return failed(String(read.stderr || read.error || 'docker compose config says nothing').trim());
  const { services = {} } = config,
    words = commandsOf(part).flatMap((cmd) =>
      cmd
        .split(/\brun\b/)
        .slice(1)
        .map((after) => after.split(/\s+/).find((w) => services[w])),
    ),
    main = [...new Set(words.filter(Boolean))],
    needed = new Set(main);
  if (!main.length) return failed('no such service: none of the commands names a service of the compose file');
  for (const name of needed) for (const more of Object.keys(services[name].depends_on ?? {})) if (services[more]) needed.add(more);
  const names = [...needed],
    built = names.filter((name) => services[name].build),
    ready = names.filter((name) => !services[name].build);
  // Only what is not there at all: a pull would give the name of the developer's image to a newer one.
  const absent = ready.filter((name) => docker(['image', 'inspect', services[name].image], { stdio: 'ignore' }).status !== 0);
  if (absent.length) {
    const pulled = await compose('pull -q ' + absent.join(' '));
    if (pulled.code) return failed(pulled.text);
  }
  add('-own', differences(top, project, config, names));
  for (const name of built) {
    const { repo, tag, mounted } = imageOf(top, name, services[name]);
    const idOf = () => linesOf(['image', 'inspect', '--format', '{{.Id}}', tag])[0],
      last = idOf();
    if (mounted && last) continue;
    const make = await compose('build ' + name);
    if (make.code) return failed(make.text);
    if (last && last !== idOf()) docker(['image', 'rm', last]);
    const old = docker(['image', 'ls', repo, '--format', '{{.Repository}}:{{.Tag}}\t{{.CreatedAt}}']).stdout.match(/.+/g) ?? [];
    for (const [image, at] of old.map((l) => l.split('\t')))
      if (image !== tag && Date.now() - Date.parse(at.slice(0, 19)) > 7 * 86_400_000) docker(['image', 'rm', image]);
  }
  const sources = names.flatMap((name) => (services[name].volumes ?? []).map((v) => inProject(top, v))).filter((s) => s !== null),
    first = services[main[0]],
    image = first.build ? imageOf(top, main[0], first).tag : first.image;
  const code = { project, volume: `${project}_${CODE}`, image, index: ours + '.index', sources };
  if (sources.length) {
    made.push(code.index);
    const why = sendCode(top, code);
    if (why) return failed(why);
  }
  const beside = names.filter((name) => !main.includes(name)),
    up = await compose(beside.length ? 'up -d ' + beside.join(' ') : 'create ' + main.join(' '));
  if (up.code) return failed(up.text);
  // Other code reaches them only through the volume: no image that holds the code, and no server that runs already.
  const mounts = (name) => (services[name].volumes ?? []).some((v) => inProject(top, v) !== null),
    lasting = sources.length && built.every(mounts) && !beside.some(mounts);
  return { env: set(), done, again: lasting && (() => sendCode(top, code)) };
}

let held = null; // by the folder of a part: its containers, while `prove` keeps them for its next run
export const hold = () => (held = new Map());
export function release() {
  for (const set of held?.values() ?? []) set.done();
  held = null;
}
/** The containers of a part: those that are held, with the code as it is now, or new ones. */
async function serve(how) {
  const old = held?.get(how.cwd),
    set = old ?? (await containers(how));
  if (!old && !(held && set.again)) return set;
  held.set(how.cwd, set);
  return { env: set.env, failed: old && set.again(), done() {} };
}

/** The jobs of one part for `runPlan`: its tests, one group of files after the other, and beside them its quick checks. */
export function jobsOf(top, folder, part, groups) {
  const cwd = path.resolve(top, folder),
    tests = groups.flat(),
    rel = (files) => files.map((f) => q(path.posix.relative(folder || '.', f))).join(' ');
  const own = (cmd) => {
    let mine = cmd.replace(COMPOSE, 'docker compose');
    while (PUBLIC.test(mine)) mine = mine.replace(PUBLIC, '$1');
    return mine;
  };
  let begun;
  /** Once for all jobs of this part: its containers, then what must run before. */
  const ready = (env, reports) =>
    (begun ??= (async () => {
      const log = path.join(reports, `before_${folder.replace(/\W/g, '_')}.log`),
        set = usesDocker(part) ? await serve({ top, cwd, part, env, log }) : { env, done() {} };
      for (const cmd of set.failed ? [] : (part.before ?? [])) {
        const r = await runToLog(own(cmd), { cwd, env: set.env, log });
        if (r.code) return { ...set, failed: `${cmd}\n${r.text}` };
      }
      return set;
    })());
  const job = (kind, cmd, i = 0, files = []) => {
    const filled = cmd.replaceAll('{files}', rel(files));
    return { kind, name: `${kind} ${folder || '.'}${i ? ' ' + (i + 1) : ''}`, cmd: filled, run: own(filled), cwd, folder, ready, files };
  };
  const lanes = (part.quick ?? []).map((cmd, i) => [job('quick', cmd, i)]);
  if (part.tests && !part.tests.includes('{files}')) lanes.unshift([job('test', part.tests, 0, tests)]);
  else if (part.tests && tests.length)
    lanes.unshift(groups.filter((files) => files.length).map((files, i) => job('test', part.tests, i, files)));
  return lanes;
}

// ---- The start file ----

export const startFile = (cwd) => path.join(stateDir(cwd), 'start.mjs');
/** A free port for each name in it. Two apps at once do not meet. */
export function portsOf(start) {
  let port = 20_000 + Math.floor(Math.random() * 20_000);
  return (/^\/\/ ports: (.*)/m.exec(start)?.[1].match(/\w+/g) ?? []).map((name) => [name, port++]);
}
/**
 * Starts the services that the tests need for this run alone, such as their database. So no run waits for the app, and none loses its
 * database when the app stops. Gives their settings, later, and how to end them.
 */
export function servicesOfTests(top) {
  const app = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app.mjs'),
    ports = portsOf(textOf(startFile(top))).map((p) => p.join('=')),
    child = spawn(process.execPath, [app, 'tests', ...ports], { cwd: top, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }),
    closed = new Promise((done) => child.on('close', done));
  let said = '',
    ending = false;
  child.stdin.on('error', () => {});
  const settings = new Promise((done) => {
    const hear = (text) => {
      const [, own] = /^tests: (.*)\n/m.exec((said += text)) ?? [];
      if (own) done(JSON.parse(own));
    };
    child.stdout.setEncoding('utf8').on('data', hear);
    child.stderr.setEncoding('utf8').on('data', hear);
    closed.then(() => {
      if (!ending) console.log('The services of the tests ended: ' + said.trim().split('\n').slice(-3).join(' '));
      done();
    });
  });
  return { settings, end: () => ((ending = true), child.stdin.end(), closed) };
}
