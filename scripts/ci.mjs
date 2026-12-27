// ci.mjs: which test files the CI of a project really runs for a pull request into one base. It reads the GitHub workflows that start
// for it, and the scripts behind their commands. What it cannot read for certain counts as "CI does not run it": then check runs it.
import fs from 'node:fs';
import path from 'node:path';
import { attempt, JS, READS } from './lib.mjs';
import { behind, CI_FILE, COMPOSE_NAMES } from './own.mjs';

// ---- YAML, as far as workflows and compose files use it. Every value stays a text. ----

/** The line without its comment. A quote counts only where a value can begin. */
function bare(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    if (quote) quote = line[i] === quote && line[i - 1] !== '\\' ? '' : quote;
    else if (/["']/.test(line[i]) && /^$|[\s[{,:(]/.test(line[i - 1] ?? '')) quote = line[i];
    else if (line[i] === '#' && /^$|\s/.test(line[i - 1] ?? '')) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}
const unquoted = (text) => (/^(["']).*\1$/s.test(text) ? text.slice(1, -1) : text);
/** `[a, b]` and `{ a: b }`. */
function flow(text) {
  let at = 0;
  const space = () => (at += /^\s*/.exec(text.slice(at))[0].length);
  const word = (end) => {
    const [found] = /^(?:"(?:\\.|[^"])*"|'[^']*')/.exec(text.slice(at)) ?? end.exec(text.slice(at)) ?? [''];
    at += found.length;
    return unquoted(found.trim());
  };
  const value = () => {
    space();
    const close = { '[': ']', '{': '}' }[text[at]];
    if (!close) return word(/^[^,\]}]*/);
    const out = text[at++] === '[' ? [] : {};
    for (space(); text[at] !== close; space()) {
      if (at >= text.length) throw new Error('a list has no end');
      if (Array.isArray(out)) out.push(value());
      else {
        const key = word(/^[^:,}]*/);
        space();
        out[key] = text[at] === ':' ? (at++, value()) : '';
      }
      space();
      if (text[at] === ',') at++;
    }
    at++;
    return out;
  };
  return value();
}
export function yaml(text) {
  const rows = text.split(/\r?\n/).map((raw) => ({ raw, gap: raw.search(/\S|$/), text: bare(raw).trim() })),
    KEY = /^("[^"]*"|'[^']*'|[^\s"'[{][^"']*?)\s*:(?:\s+(.*))?$/;
  const anchors = {};
  let at = 0;
  const next = () => {
    while (at < rows.length && /^(?:---.*)?$/.test(rows[at].text)) at++;
    return rows[at];
  };
  const isItem = (row) => /^-(?:\s|$)/.test(row?.text ?? '');
  /** What stands below a key or a dash that has no value beside it. */
  const below = (gap, inMap) => {
    const row = next();
    if (!row || row.gap < gap || (row.gap === gap && !(inMap && isItem(row)))) return '';
    return isItem(row) ? list(row.gap) : KEY.test(row.text) ? map(row.gap) : value(rows[at++].text, gap, inMap);
  };
  const value = (said, gap, inMap) => {
    if (!said) return below(gap, inMap);
    const [, sign, name, rest = ''] = /^([&*!])(\S+)\s*(.*)$/s.exec(said) ?? [];
    if (sign === '*' && name in anchors) return anchors[name];
    if (sign === '&') return (anchors[name] = value(rest, gap, inMap));
    if (sign) throw new Error('a tag, or a name that nothing has');
    if (/^[|>][-+\d]*$/.test(said)) {
      const own = [];
      for (; at < rows.length && (!rows[at].raw.trim() || rows[at].gap > gap); at++) own.push(rows[at]);
      const edge = Math.min(...own.filter((r) => r.raw.trim()).map((r) => r.gap));
      return own
        .map((r) => r.raw.slice(edge))
        .join(said[0] === '|' ? '\n' : ' ')
        .trimEnd();
    }
    const more = () => at < rows.length && rows[at].text && rows[at].gap > gap;
    if (/^[[{]/.test(said) && !said.startsWith('{{')) {
      const open = () => (said.match(/[[{]/g)?.length ?? 0) > (said.match(/[\]}]/g)?.length ?? 0);
      for (; open() && at < rows.length; at++) said += ' ' + rows[at].text;
      return flow(said);
    }
    while (more()) {
      if (KEY.test(rows[at].text)) throw new Error(`line ${at + 1} cannot be read`);
      said += ' ' + rows[at++].text;
    }
    return unquoted(said);
  };
  const map = (gap) => {
    const out = {};
    for (let row; (row = next()) && row.gap === gap && !isItem(row);) {
      const [, key, said = ''] = KEY.exec(row.text) ?? [];
      if (!key) throw new Error(`line ${at + 1} cannot be read`);
      at++;
      const it = value(said, gap, true);
      if (key !== '<<') out[unquoted(key)] = it;
      else for (const [name, shared] of Object.entries(Object.assign({}, ...[it].flat()))) out[name] ??= shared; // its own keys win
    }
    if (next()?.gap > gap) throw new Error(`line ${at + 1} cannot be read`);
    return out;
  };
  const list = (gap) => {
    const out = [];
    for (let row; (row = next()) && row.gap === gap && isItem(row);) {
      const said = row.text.slice(1).trimStart(),
        inner = gap + row.text.length - said.length;
      if (KEY.test(said)) {
        rows[at] = { raw: ' '.repeat(inner) + said, gap: inner, text: said }; // its first key stands beside the dash
        out.push(map(inner));
      } else {
        at++;
        out.push(value(said, gap, false));
      }
    }
    return out;
  };
  const all = below(-1, false);
  if (next()) throw new Error(`line ${at + 1} cannot be read`);
  return all;
}

// ---- What starts for this pull request ----

const listOf = (it) => (Array.isArray(it) ? it : it || it === '' ? [it] : []).map(String);
/** A pattern of GitHub: `*` stays in one folder, `**` does not, and `?` and `+` count the letter before. */
const globOf = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.()|^$\\{}]/g, '\\$&')
      .replace(/\*\*\/|\*\*|\*/g, (star) => ({ '**/': '(?:.*/)<', '**': '.<<', '*': '[^/]<<' })[star])
      .replaceAll('<<', '*')
      .replaceAll('<', '?')}$`,
  );
/** The last pattern that fits decides, and one with ! takes out. */
const chosen = (globs, name) => globs.reduce((yes, glob) => (globOf(glob.replace(/^!/, '')).test(name) ? glob[0] !== '!' : yes), false);
function starts(on, base, changed) {
  const events = Array.isArray(on) || typeof on === 'string' ? Object.fromEntries(listOf(on).map((name) => [name, ''])) : (on ?? {});
  if (!('pull_request' in events)) return false;
  const how = events.pull_request || {},
    types = how.types ? listOf(how.types) : ['opened', 'synchronize'];
  if (!types.includes('opened') || !types.includes('synchronize')) return false;
  if (how.branches && !chosen(listOf(how.branches), base)) return false;
  if (how['branches-ignore'] && chosen(listOf(how['branches-ignore']), base)) return false;
  if (how.paths && !changed.some((f) => chosen(listOf(how.paths), f))) return false;
  return !how['paths-ignore'] || changed.some((f) => !chosen(listOf(how['paths-ignore']), f));
}
/** Is this condition true for certain? Only a few forms are known. */
function holds(condition, base) {
  const text = String(condition ?? '')
    .replace(/^\s*\$\{\{|\}\}\s*$/g, '')
    .trim();
  const isTrue = (one) => {
    const [, name, not, value] = /^github\.(event_name|base_ref)\s*([!=])=\s*'([^']*)'$/.exec(one) ?? [];
    if (name) return ((name === 'base_ref' ? base : 'pull_request') === value) === (not === '=');
    return /^(?:always\(\)|success\(\)|!\s*(?:cancelled|failure)\(\)|true|!\s*github\.event\.pull_request\.draft|github\.event\.pull_request\.draft\s*(?:==\s*false|!=\s*true))$/.test(
      one,
    );
  };
  return !text || text.split('||').some((any) => any.split('&&').every((one) => isTrue(one.trim())));
}

const UNKNOWN = '\ufffd'; // stands for an expression that only GitHub can work out
/** The steps that run commands: { cmd, cwd, shell }. */
function stepsOf(job, flows, read, defaults, depth = 0) {
  const out = [],
    dirOf = (...from) => from.map((it) => it?.defaults?.run?.['working-directory']).find(Boolean) ?? '';
  // Each combination of the lists of a matrix is a job of its own.
  let ways = [{}];
  for (const [key, values] of Object.entries(job.strategy?.matrix || {}))
    if (Array.isArray(values) && !['include', 'exclude'].includes(key))
      ways = ways.flatMap((way) => values.map((value) => ({ ...way, [key]: value }))).slice(0, 60);
  for (const way of ways) {
    const fill = (text, env) =>
      String(text).replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, name) => {
        const [, from, key] = /^(matrix|env)\.([\w-]+)$/.exec(name) ?? [],
          found = from === 'env' ? env[key] : way[key];
        return typeof found === 'string' && !found.includes('${{') ? found : UNKNOWN;
      });
    for (const step of job.steps || []) {
      if (step['continue-on-error'] && step['continue-on-error'] !== 'false') continue;
      if (!holds(step.if, flows.base)) continue;
      const env = { ...defaults?.env, ...job.env, ...step.env };
      if (step.run) {
        const cwd = step['working-directory'] || dirOf(job, defaults);
        out.push({
          cmd: fill(step.run, env),
          cwd: path.posix.normalize(fill(cwd || '.', env) + '/').replace(/^\.\//, ''),
          shell: step.shell,
        });
      } else if (/^\.\//.test(step.uses ?? '') && depth < 4) {
        const at = path.posix.normalize(step.uses),
          action = yaml(read(at + '/action.yml') || read(at + '/action.yaml'));
        out.push(...stepsOf({ steps: action.runs?.steps }, flows, read, {}, depth + 1));
      }
    }
  }
  return out;
}
/** The steps of all jobs of a workflow that certainly run. */
function jobsOf(flow, flows, read, depth = 0) {
  const jobs = flow.jobs || {};
  const isOn = (name, seen = []) => {
    const job = jobs[name];
    return (
      !!job &&
      !seen.includes(name) &&
      holds(job.if, flows.base) &&
      listOf(job.needs)
        .filter(Boolean)
        .every((n) => isOn(n, [...seen, name]))
    );
  };
  return Object.entries(jobs).flatMap(([name, job]) => {
    if (!isOn(name) || (job['continue-on-error'] && job['continue-on-error'] !== 'false')) return [];
    if (/^\.\//.test(job.uses ?? '') && depth < 4) return jobsOf(yaml(read(path.posix.normalize(job.uses))), flows, read, depth + 1);
    return stepsOf(job, flows, read, flow);
  });
}

// ---- What a command runs ----

const NOWHERE = '?/'; // a folder that only the shell knows
/** The single commands of a shell text, each with its folder. Left out: what stands in a condition or a loop, and what may hide a fault. */
function commandsIn(text, cwd, shell = '') {
  const out = [],
    safePipe = shell === 'bash' || /pipefail/.test(text);
  const back = [], // the folders to go back to: after a bracket, and after popd
    pushed = [];
  let depth = 0;
  for (const line of text.replace(/[\\`]\r?\n\s*/g, ' ').split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const parts = line.match(/(?:"[^"]*"|'[^']*'|\|(?!\|)|[^;&|"']|&(?!&))+|&&|\|\||;/g) ?? [];
    for (const [i, part] of parts.entries()) {
      const one = part.trim().replace(/^[({]\s*|\s*[)}]$/g, ''),
        bare = part.replace(/"[^"]*"|'[^']*'/g, ''),
        level = bare.split('(').length - bare.split(')').length, // brackets that open here and stay open, or that close
        before = cwd;
      for (let n = 0; n < level; n++) back.push(cwd);
      const quiet = one.replace(/\s*(?:\d?>>?|&>)\s*(?:&\d|[^\s;]+)/g, '').trim(), // where the output goes changes no folder
        [, move, to = ''] = /^(cd|pushd|popd)(?:\s+(.*))?$/.exec(quiet) ?? [];
      if (move === 'pushd') pushed.push(cwd);
      if (move === 'popd') cwd = (!to && pushed.pop()) ?? NOWHERE;
      else if (move && (cwd === NOWHERE || !/^(?:"[^"$]+"|'[^']+'|[^\s"'$~-][^\s$]*)$/.test(to) || to.includes(UNKNOWN))) cwd = NOWHERE;
      else if (move) cwd = path.posix.normalize(path.posix.join(cwd || '.', unquoted(to)) + '/').replace(/^\.\//, '');
      if (/^(?:if|for|while|until|case)\b/.test(one)) depth++;
      if (/^(?:fi|done|esac)\b/.test(one)) depth--;
      const [cmd, ...piped] = one.split(/(?<!\|)\|(?!\|)/);
      const counts = !depth && !move && parts[i + 1] !== '||' && parts[i - 1] !== '||' && (!piped.length || safePipe);
      if (counts && cmd.trim()) out.push({ cmd: cmd.trim(), cwd });
      if (!level && /^\s*\(/.test(bare)) cwd = before;
      for (let n = level; n < 0; n++) cwd = back.pop() ?? cwd;
    }
  }
  return out;
}
const wordsOf = (cmd) => (cmd.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []).map((w) => w.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));

const PLACE = /^(?:--prefix|--cwd|--dir|-C)$/,
  ONE = /^(?:-w|--workspace|-F|--filter|workspace)$/,
  ALL = /^(?:-r|--recursive|-ws|--workspaces|workspaces|foreach|-A|--all|-pt|-p|-t|--parallel|--if-present)$/;
/** `npm test`, `pnpm --filter web test`, `turbo run test`: the scripts of the packages that it starts. Null: no such command. */
function scriptsOf({ cmd, cwd }, repo) {
  const words = wordsOf(cmd.replace(/^(?:npx|bunx)\s+(?:(?:-y|--yes)\s+)?(?=turbo\b)/, '')),
    tool = words.shift();
  if (!/^(?:npm|pnpm|yarn|bun|turbo)$/.test(tool)) return null;
  let homes = [cwd],
    name = '';
  const named = [], // the packages that its options name
    args = [];
  const packages = () => repo.tracked.filter((f) => /(?:^|\/)package\.json$/.test(f) && f.startsWith(cwd)).map((f) => f.slice(0, -12));
  const pkg = (home) => JSON.parse(repo.read(home + 'package.json') || '{}');
  if (tool === 'turbo') {
    // Its own options stand before or after the task, up to --.
    const end = words.indexOf('--'),
      mine = words.splice(0, end < 0 ? words.length : end),
      others = [],
      which = [];
    for (let i = 0; i < mine.length; i++) {
      const [, joined] = /^(?:--filter|-F)(?:=(.*))?$/.exec(mine[i]) ?? [''];
      if (/^(?:--filter|-F)(?:=|$)/.test(mine[i])) which.push(joined ?? mine[++i]);
      else others.push(mine[i]);
    }
    words.unshift(...others);
    homes = packages().filter(
      (home) => !which.length || which.includes(pkg(home).name) || which.some((it) => home === path.posix.normalize(it + '/')),
    );
  }
  // npm takes its options behind the script too, up to --.
  while (words.length && (!name || tool === 'npm')) {
    const raw = words.shift(),
      [word, joined] = raw.split(/=(.*)/s);
    if (name && word === '--') break;
    if (!name && /^(?:run|run-script)$/.test(word)) continue;
    if (!name && /^(?:exec|dlx|x)$/.test(word)) return [{ cmd: words.join(' '), cwd: homes[0] }];
    if (PLACE.test(word)) homes = [path.posix.join(cwd, (joined ?? words.shift()) + '/')];
    else if (ONE.test(word)) {
      const which = joined ?? words.shift();
      named.push(...packages().filter((home) => pkg(home).name === which || home === path.posix.normalize(which + '/')));
      homes = named;
    } else if (ALL.test(word)) homes = /^(?:-p|-t|-pt|--parallel|--if-present|-A)$/.test(word) ? homes : packages();
    else if (name && word[0] !== '-') args.push(raw);
    else if (word[0] !== '-') name = word;
  }
  if (name === 't') name = 'test';
  const rest = [...args, ...words.filter((w) => w !== '--')].join(' ');
  return homes.flatMap((home) => {
    const script = pkg(home).scripts?.[name];
    // A name that is no script is a program of the packages, as in `yarn vitest run`.
    if (!script)
      return /^(?:yarn|pnpm|bun)$/.test(tool) && name
        ? [{ cmd: tool === 'bun' && name === 'test' ? `bun-test ${rest}` : `${name} ${rest}`, cwd: home }]
        : [];
    return [{ cmd: `${script} ${rest}`, cwd: home }];
  });
}
/**
 * `docker compose run <service> <command>`: the command, in the folder that the service gets its code from. The workflow names only the
 * service: what it runs stands in the compose file, or in its Dockerfile. `repo.settings` collects what the service sets for its tests.
 */
function serviceOf({ cmd, cwd }, repo) {
  const [, options, act, after] = /^docker[- ]compose\s+(.*?)\b(run|exec|up)\s+(.*)$/s.exec(cmd) ?? [];
  if (!act) return null;
  const file = /(?:-f|--file)[ =](\S+)/.exec(options)?.[1],
    names = file ? [file] : COMPOSE_NAMES,
    at = names.map((name) => path.posix.normalize(path.posix.join(cwd || '.', name))).find((name) => repo.read(name));
  if (!at) return [];
  const { services = {} } = yaml(repo.read(at)),
    words = wordsOf(after),
    i = act === 'up' ? words.findIndex((w) => /^--exit-code-from/.test(w)) + 1 : words.findIndex((w) => services[w]),
    service = services[words[i]] ?? services[words[i - 1]?.split('=')[1]];
  if (!service || (act === 'up' && !i)) return [];
  const text = (it) => (Array.isArray(it) ? it.join(' ') : (it ?? '')),
    near = (name) => path.posix.normalize(path.posix.join(path.posix.dirname(at), name)),
    given = act === 'up' ? '' : words.slice(i + 1).join(' '),
    mounts = (Array.isArray(service.volumes) ? service.volumes : []).map((v) =>
      typeof v === 'string' ? (/^(\.[^:]*):([^:]+)/.exec(v)?.slice(1) ?? []) : /^\./.test(v.source ?? '') ? [v.source, v.target] : [],
    ),
    build = typeof service.build === 'string' ? { context: service.build } : (service.build ?? {}),
    [from = build.context ?? '.', to = ''] = mounts.find((one) => one.length) ?? [],
    recipe = build.context && !build.target ? repo.read(near(path.posix.join(build.context, build.dockerfile ?? 'Dockerfile'))) : '',
    /** The last such line of the Dockerfile, as one text. */
    last = (word) => {
      const said = [...recipe.replace(/\\\r?\n/g, ' ').matchAll(new RegExp(`^${word}\\s+(.*)$`, 'gm'))].at(-1)?.[1] ?? '';
      return said[0] === '[' ? text(flow(said)) : said;
    },
    begins = text(service.entrypoint) || last('ENTRYPOINT'),
    all = `${begins} ${given || text(service.command) || last('CMD')}`.trim(),
    inner = /^(?:\/bin\/)?(?:ba|a)?sh\s+-\w*c\s+(.*)$/s.exec(all)?.[1].trim() ?? all,
    inside = service.working_dir || last('WORKDIR');
  repo.settings.push(repo.read(at), ...listOf(service.env_file).map((name) => repo.read(near(typeof name === 'string' ? name : ''))));
  // The names of the container become those of the project.
  const deeper = to && inside.startsWith(to + '/') ? inside.slice(to.length + 1) : '',
    up = path.posix.relative(deeper, '') + '/' === '/' ? './' : path.posix.relative(deeper, '') + '/',
    asked = to
      ? unquoted(inner)
          .replaceAll(to + '/', up)
          .replace(new RegExp(`\\bcd ${to}(?=\\s|$)`, 'g'), 'cd ' + up)
      : unquoted(inner);
  return [{ cmd: asked, cwd: near(path.posix.join(from, deeper) + '/').replace(/^\.\//, '') }];
}

/** The test tools: the kind of file that each runs, its options that leave no test out, and those of them that take the next word. */
const TOOLS = {
    vitest: [
      JS,
      /^--(?:run|coverage(?:\.\w+)*|silent|passWithNoTests|watch|no-watch|(?:no-)?(?:colou?r|isolate|file-parallelism|threads)|fileParallelism|logHeapUsage|update|globals|clearScreen)$|^-u$/,
      /^--(?:reporter|outputFile|pool|maxWorkers|minWorkers|testTimeout|hookTimeout|retry|bail|mode|teardownTimeout)$/,
    ],
    jest: [
      JS,
      /^--(?:ci|coverage|collectCoverage|verbose|silent|runInBand|passWithNoTests|forceExit|detectOpenHandles|(?:no-)?(?:cache|colou?rs?|watchman)|watch(?:All)?|bail|logHeapUsage|useStderr|expand|updateSnapshot|errorOnDeprecated|(?:reset|clear|restore)Mocks)$|^-[ibeu]$/,
      /^(?:-w|--(?:maxWorkers|workerThreads|reporters|outputFile|testTimeout|coverage(?:Directory|Reporters|Provider|Threshold)|collectCoverageFrom|testPathPatterns?|env|openHandlesTimeout|maxConcurrency|seed|workerIdleMemoryLimit))$/,
    ],
    'node --test': [
      /\.[cm]?[jt]s$/,
      /^--(?:experimental-(?:strip-types|transform-types|test-coverage|test-module-mocks|vm-modules)|enable-source-maps|no-warnings|test-force-exit|env-file(?:-if-exists)?|max-old-space-size|test-coverage-[\w-]+)$/,
      /^(?:-r|-C|--(?:import|require|loader|conditions|test-reporter(?:-destination)?|test-concurrency|test-timeout|test-isolation))$/,
    ],
    'dotnet test': [
      /\.(?:cs|fs)$/,
      /^--?(?:no-build|no-restore|nologo|p|property|blame(?:-hang|-crash)?|interactive|force|tl)$/,
      /^(?:-[cfrvloaed]|--(?:configuration|framework|runtime|verbosity|logger|collect|results-directory|filter|output|arch|os|environment|artifacts-path|diag|blame-hang-timeout))$/,
    ],
    pytest: [
      /\.py$/,
      /^(?:-[qvsxl]+|-r\w+|--(?:exitfirst|showlocals|verbose|quiet|strict(?:-markers|-config)?|no-(?:header|summary|cov)|disable(?:-pytest)?-warnings|cov-(?:append|branch|context)|benchmark-disable|create-db|reuse-db|no-migrations))$/,
      /^(?:-[nWpm]|--(?:numprocesses|dist|maxfail|tb|cov|cov-report|cov-config|cov-fail-under|junit-?xml|timeout|timeout-method|durations|durations-min|color|reruns|reruns-delay|log-level|log-cli-level|capture|import-mode|basetemp|ds|asyncio-mode|ignore))$/,
    ],
  },
  OTHER_FREE = /^--?(?:v|verbose|race|cover|release|locked|all|workspace|recursive|colou?r|ci|quiet|q|exit)$/,
  OTHER_VALUED = /^--?(?:count|timeout|reporter|coverprofile|coverpkg|covermode)$/,
  /** Others count only when they run everything below their folder. */
  OTHERS = [
    [/^(?:mocha|ava|tap|jasmine|bun-test|deno test)$/, JS],
    [/^(?:unittest|manage\.py test)$/, /\.py$/],
    [/^go test$/, /\.go$/],
    [/^cargo (?:test|nextest)$/, /\.rs$/],
    [/^(?:mvn|mvnw|gradle|gradlew) .*$/, /\.(?:java|kt)$/],
    [/^(?:phpunit|pest)$/, /\.php$/],
    [/^(?:rspec|rails test)$/, /\.rb$/],
    [/^swift test$/, /\.swift$/],
    [/^(?:flutter|dart) test$/, /\.dart$/],
    [/^mix test$/, /\.exs?$/],
  ];
/** The test tool of a command and its other words. Null: it is none. */
function toolOf(cmd) {
  let words = wordsOf(cmd);
  // What stands before the tool: settings, and programs that only start it.
  const SKIP =
    /^(?:\w+=.*|cross-env|dotenv|--|npx|bunx|exec|uv|poetry|pipenv|hatch|run|bundle|sudo|time|env|-m|-y|--yes|--no-install|c8|nyc|coverage|xvfb-run|(?:\.\/)?vendor\/bin\/(?=.)|(?:.*\/)?python[\d.]*)$/;
  while (words.length > 1 && SKIP.test(words[0])) words.shift();
  words[0] = (words[0] ?? '').replace(/^.*\/(?=[\w.-]+$)/, '').replace(/\.(?:cmd|exe|js|mjs)$/, '');
  const [first, second = ''] = words;
  if (first === 'vitest')
    return /^(?:bench|list|init|related|typecheck)$/.test(second)
      ? null
      : { name: 'vitest', words: words.slice(second === 'run' ? 2 : 1).filter((w) => w !== '--run') };
  if (first === 'jest' || first === 'pytest' || first === 'py.test')
    return { name: first === 'jest' ? 'jest' : 'pytest', words: words.slice(1) };
  if (first === 'node')
    return words.includes('--test') ? { name: 'node --test', words: words.slice(1).filter((w) => w !== '--test') } : null;
  if (first === 'dotnet' && second === 'test') return { name: 'dotnet test', words: words.slice(2) };
  if (/^(?:mvnw?|gradlew?)$/.test(first))
    return words.some((w) => /^(?:test|verify|check|build|install|package)$/.test(w))
      ? { name: `${first} test`, words: words.filter((w) => /^-D|^-x|^--tests|^-p/.test(w)) }
      : null;
  for (const [n, name] of [
    [2, `${first} ${second}`],
    [1, first],
  ])
    if (OTHERS.some(([is]) => is.test(name)) && !/^mvn|^gradle/.test(name)) return { name, words: words.slice(n) };
  return null;
}

/** A pattern for files as test tools read it, or null when only the tool can say what it means. */
function globIn(glob) {
  const source = (text) =>
    text.replace(/\*\*\/|\*\*|\*|([?@+])\(([^()]*)\)|\{([^{}]*)\}|\[[^\]!^[]+\]|\?|[^]/g, (all, often, those, either) => {
      if (often) return `(?:${those.split('|').map(source).join('|')})${often === '@' ? '' : often}`;
      if (either !== undefined) return `(?:${either.split(',').map(source).join('|')})`;
      if (all.length > 1 && all[0] === '[') return all;
      if (/[(){}[\]!]/.test(all)) throw new Error('unknown');
      return { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' }[all] ?? all.replace(/\W/, '\\$&');
    });
  return attempt(() => new RegExp(`^${source(glob.replace(/^(?:<rootDir>|\.)?\//, ''))}$`), null);
}
/** The texts of a list in a settings file. Undefined: it names none. Null: it holds more than texts. */
function listIn(text, key) {
  const at = [...text.matchAll(new RegExp(`(?<![\\w.-])(["']?)${key}\\1\\s*:`, 'g'))],
    // configDefaults of vitest names only packages and builds.
    lists = at.map((m) =>
      /^\s*(?:\[((?:[\s,]|\.\.\.configDefaults\.\w+|'[^'\n]*'|"[^"\n]*"|\/\/[^\n]*)*)\]|('[^'\n]*'|"[^"\n]*"))/.exec(
        text.slice(m.index + m[0].length),
      ),
    );
  if (!at.length) return new RegExp(`[{,]\\s*${key}\\s*[,}]`).test(text) ? null : undefined;
  if (lists.includes(null)) return null;
  const texts = lists.flatMap((m) => [...(m[1] ?? m[2]).matchAll(/'([^']*)'|"([^"]*)"|\/\/[^\n]*/g)]);
  return texts
    .map((m) => m[1] ?? m[2])
    .filter(Boolean)
    .map((it) => it.replace(/\\(.)/g, '$1'));
}
/** The text without the blocks of these names: they have lists of their own, about other things. */
function withoutBlocks(text, names) {
  for (let m; (m = new RegExp(`\\b(?:${names})\\s*:\\s*\\{`).exec(text));) {
    let i = m.index + m[0].length;
    for (let depth = 1; depth && i < text.length; i++) depth += { '{': 1, '}': -1 }[text[i]] ?? 0;
    text = text.slice(0, m.index) + text.slice(i);
  }
  return text;
}
/** What stands in an object itself, without the objects in it. The text begins behind its bracket. Null: it has no end. */
function outerOf(text) {
  let depth = 1,
    out = '{';
  for (const [one] of text.matchAll(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[^]*?\*\/|[^]/g)) {
    if (one === '}') depth--;
    if (!depth) return out + '}';
    if (depth === 1 && !/^\/[/*]/.test(one)) out += one;
    if (one === '{') depth++;
  }
  return null;
}
/** The presets of jest that say nothing about which files are tests. */
const PRESET = /^["'](?:ts-jest|react-native)["'/]/;
const HIDDEN = 'has settings that only it can work out',
  LEFT_OUT = 'leaves it out in its settings';
/** Why the settings of vitest or jest in this folder keep it from this test file, or ''. What cannot be read for certain is a reason too. */
function settingsOf(name, cwd, file, { read, tracked }) {
  const inside = file.slice(cwd.length),
    here = (test) => tracked.filter((f) => f.startsWith(cwd) && test.test(f.slice(cwd.length))),
    // Another file of the project or a spread may bring lists that do not stand here.
    isOpen = (text) => /(?:from|require\(|import\()\s*['"]\.{1,2}\/(?!vite\.config)|\.\.\.(?!configDefaults\b)/.test(text),
    fits = (globs) => {
      const all = globs.map(globIn);
      return all.includes(null) ? null : all.some((one) => one.test(inside));
    };
  if (name === 'vitest') {
    const own = here(/^vitest\.config\.\w+$/),
      main = own.map(read).join('\n'),
      vite = !own.length || /vite\.config/.test(main) ? here(/^vite\.config\.\w+$/).map(read) : [],
      all = [main, ...vite].join('\n'),
      tests = [...all.matchAll(/(?<![\w.$-])["']?test["']?\s*:\s*(\{)?/g)], // a plugin has lists of its own: only those of `test` count
      text = tests.length ? outerOf(all.slice(tests[0].index + tests[0][0].length)) : '';
    if (
      here(/^vitest\.(?:workspace|projects)\.\w+$/).length ||
      isOpen(all) ||
      tests.length > 1 ||
      (tests.length && !tests[0][1]) ||
      text === null ||
      /\broot\s*:|\.test\s*=|[{,]\s*test\s*[,}]/.test(all.replace(/'[^'\n]*'|"[^"\n]*"/g, '""')) ||
      /\b(?:projects|workspace|dir|testNamePattern|shard|changed)\s*:/.test(text)
    )
      return HIDDEN;
    const [take, leave] = ['include', 'exclude'].map((key) => listIn(text, key));
    const taken = take === undefined ? /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(inside) : take && fits(take),
      left = leave === undefined ? false : leave && fits(leave);
    return taken === null || left === null ? HIDDEN : taken && !left ? '' : LEFT_OUT;
  }
  const inPackage = attempt(() => JSON.parse(read(cwd + 'package.json')).jest, null),
    text = withoutBlocks(
      [...here(/^jest\.config\.\w+$/).map(read), inPackage ? JSON.stringify(inPackage) : ''].join('\n'),
      'coverageThreshold|moduleNameMapper|transform|globals',
    ),
    [roots, match, regex, ignore] = ['roots', 'testMatch', 'testRegex', 'testPathIgnorePatterns'].map((key) => listIn(text, key));
  const preset = /(?<!\w)["']?preset["']?\s*:\s*(\S*)/.exec(text)?.[1] ?? '';
  if (
    isOpen(text) ||
    (preset && !PRESET.test(preset)) ||
    /(?<!\w)["']?(?:projects|rootDir|runner|filter)["']?\s*:/.test(text) ||
    [roots, match, regex, ignore].includes(null)
  )
    return HIDDEN;
  const some = (patterns) => attempt(() => patterns.some((one) => new RegExp(one.replace('<rootDir>', '^')).test('/' + inside)), null),
    checks = [
      roots
        ? roots.some((root) =>
            (inside + '/').startsWith(
              root
                .replace(/^<rootDir>\/?/, '')
                .replace(/\/?$/, '/')
                .replace(/^\/$/, ''),
            ),
          )
        : true,
      match
        ? fits(match)
        : regex
          ? some(regex)
          : /(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|[./])(?:test|spec)\.[cm]?[jt]sx?$/.test(inside),
      ignore ? { true: false, false: true, null: null }[some(ignore)] : true,
    ];
  return checks.includes(null) ? HIDDEN : checks.every(Boolean) ? '' : LEFT_OUT;
}
/** Why this command does not certainly run this test file, or ''. An option that is not known is a reason: it may leave tests out. */
function whyNot({ name, words }, cwd, file, repo) {
  const { read, exists, tracked } = repo,
    [, free, valued] = TOOLS[name] ?? [, OTHER_FREE, OTHER_VALUED],
    inside = file.slice(cwd.length),
    here = (word) => path.posix.normalize(path.posix.join(cwd || '.', word.replaceAll('\\', '/'))).replace(/\/$/, '');
  if (!file.startsWith(cwd)) return 'runs in another folder';
  const places = [],
    options = {};
  for (let i = 0; i < words.length; i++) {
    const [option, joined] = /^-|^\/p:/.test(words[i]) ? words[i].replace(/^\/p:/, '-p:').split(/[=:](.*)/s) : [];
    if (!option) places.push(words[i]);
    else if (valued.test(option)) options[option] = joined ?? words[++i] ?? '';
    else if (free.test(option)) options[option] = joined ?? '';
    else return `has the option ${option}`;
  }
  if (places.some((word) => word.includes(UNKNOWN) || /\$/.test(word))) return 'names its files in a way that only CI knows';
  const isIn = (place) => file === place || place === '.' || file.startsWith(place + '/');
  if (name === 'dotnet test') {
    const filter = options['--filter'] ?? '',
      leaves = filter.split(/[&|]/).map((one) => /^\(?(?:Test)?Category!=([\w-]+)\)?$/.exec(one.trim())?.[1]);
    if (filter && (leaves.some((one) => !one) || filter.includes('|'))) return `runs only \`${filter}\``;
    const out = filter && leaves.find((one) => new RegExp(`Category"?\\s*[,(]\\s*"${one}"`).test(read(file)));
    if (out) return `leaves out ${out}`;
    const project = tracked
        .filter((f) => /\.(?:cs|fs)proj$/.test(f) && file.startsWith(f.replace(/[^/]*$/, '')))
        .sort((a, b) => b.length - a.length)[0],
      at = here(places[0] ?? '.'),
      folder = at === '.' ? '' : at + '/',
      target =
        exists(at) && /\.\w*(?:proj|slnx?|slnf)$/.test(at)
          ? at
          : tracked.find((f) => /\.(?:slnx?|\w+proj)$/.test(f) && f.startsWith(folder) && !f.slice(folder.length).includes('/'));
    if (!project || !target) return 'names no project that can be found';
    return target === project || (/\.sln/.test(target) && read(target).replaceAll('\\', '/').includes(project.split('/').at(-1)))
      ? ''
      : 'runs another test project';
  }
  if (name === 'pytest') {
    const marks = options['-m'] ?? '',
      leaves = [...marks.matchAll(/not (\w+)/g)].map((m) => m[1]);
    if (marks && !/^not \w+(?: and not \w+)*$/.test(marks)) return `runs only the mark \`${marks}\``;
    const out = leaves.find((one) => read(file).includes('mark.' + one));
    if (out) return `leaves out ${out}`;
    const ignored = words.flatMap((w, i) => (w === '--ignore' ? [words[i + 1]] : w.startsWith('--ignore=') ? [w.slice(9)] : []));
    if (ignored.some((it) => isIn(here(it)))) return 'ignores its folder';
    const config = ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini'].map((f) => read(cwd + f)).join('\n'),
      kept = /^\s*testpaths\s*=\s*(\[[^\]]*\]|.*(?:\n[ \t]+\S.*)*)/m.exec(config)?.[1].match(/[\w./*-]+/g) ?? [];
    if (/^\s*addopts\s*=.*(?:-m\b|-k\b|--ignore|--deselect)/m.test(config)) return 'has options in its settings that leave tests out';
    const all = places.length ? places : kept;
    return !all.length || all.some((it) => isIn(here(it))) ? '' : 'names other files';
  }
  if (!TOOLS[name])
    return places.every((word) => /^(?:\.\/\.\.\.|\.)$/.test(word)) && (name !== 'go test' || places.includes('./...'))
      ? ''
      : 'names its own files';
  if (name === 'node --test') {
    if (places.length) return places.some((word) => isIn(here(word)) || globOf(here(word)).test(file)) ? '' : 'names other files';
    return /(?:^|\/)test\/|(?:^|[/.\-_])test\.[cm]?[jt]s$|(?:^|\/)test-[^/]*$/.test(inside) ? '' : 'does not find it by its name';
  }
  const asked = [...places, ...['--testPathPattern', '--testPathPatterns'].map((o) => options[o]).filter(Boolean)];
  if (asked.length && !asked.some((word) => file.includes(word.replace(/^\.\//, '')))) return 'names other files';
  return settingsOf(name, cwd, file, repo);
}

/**
 * Asks for a test file: why CI does not run it for a pull request into this base, or ''. `changed` are the files of the change, because
 * a workflow may start only for some of them.
 */
export function ciFor(top, { base, changed, tracked, read }) {
  const files = tracked.filter((f) => CI_FILE.test(f)),
    texts = files.map(read).join('\n'),
    flows = files.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)),
    repo = { tracked, read, settings: [texts], exists: (f) => f === '.' || fs.existsSync(path.join(top, f)) },
    unread = [],
    runs = [];
  /** Follows a command to the test tools behind it. */
  const follow = (it, depth = 6) => {
    if (!depth) return;
    const tool = toolOf(it.cmd);
    if (tool) {
      runs.push({ ...tool, cwd: it.cwd });
      return;
    }
    const more = scriptsOf(it, repo) ?? serviceOf(it, repo) ?? behind(path.join(top, it.cwd), it.cmd).map((cmd) => ({ cmd, cwd: it.cwd }));
    for (const next of more) for (const one of commandsIn(next.cmd, next.cwd)) follow(one, depth - 1);
  };
  let started = 0;
  for (const file of flows)
    try {
      const flow = yaml(read(file));
      if (!starts(flow.on, base, changed)) continue;
      started++;
      for (const step of jobsOf(flow, { base }, read)) for (const one of commandsIn(step.cmd, step.cwd, step.shell)) follow(one);
    } catch {
      unread.push(file);
    }
  return (file) => {
    const kind = (name) => TOOLS[name]?.[0] ?? OTHERS.find(([is]) => is.test(name))?.[1],
      mine = runs.filter((run) => kind(run.name)?.test(file)),
      whys = mine.map((run) => [run, whyNot(run, run.cwd, file, repo)]),
      into = `for a pull request into ${base}`;
    if (whys.some(([, why]) => !why)) {
      // It runs, but a test skips itself when its setting is not there.
      const gate = (read(file).match(new RegExp(READS, 'g')) ?? [])
        .map((r) => r.match(/\w+$/)[0])
        .find((name) => !/^(?:CI|NODE_ENV|HOME|PATH|TE?MP)$/.test(name) && !repo.settings.some((text) => text.includes(name)));
      return gate ? `CI does not set ${gate}` : '';
    }
    const near = whys.filter(([, why]) => !/another folder/.test(why))[0];
    if (near) return `the ${near[0].name} of CI ${near[1]}`;
    if (unread.length) return `${unread[0]} cannot be read for certain`;
    if (!files.length) return 'there is no CI file here';
    if (!flows.length) return `${files[0]} cannot be read for certain`;
    return started ? `no workflow runs this kind of test ${into}` : `no workflow starts ${into}`;
  };
}
/** The same answers for many files, each reason once: `<reason>: <files>`. */
export function reasons(why, files) {
  const groups = Map.groupBy(
    files.filter((f) => why(f)),
    why,
  );
  return [...groups].map(
    ([reason, some]) => `${reason}: ${some.slice(0, 4).join(', ')}${some.length > 4 ? ` and ${some.length - 4} more` : ''}`,
  );
}
