#!/usr/bin/env node
// guard.mjs: the one hook. It reads every shell command before it runs and answers: nothing (go on), ask, or deny.
// Only the plain push, the one with a lease and the plain pull request pass, with a question each time. What it cannot read for certain is refused.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const input = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '') || '{}');
const raw = String(input.tool_input?.command ?? '').trim();
const here = input.cwd || process.cwd();
const until = Date.now() + 40_000; // the host waits 60 s for a hook; an unfinished check must refuse
const left = () => ({ timeout: Math.max(1, until - Date.now()) });

const leaseForm = (branch, commit) => `git push --force-with-lease=${branch}:${commit} origin ${branch}`;
const PUSH_FORM = `Write it alone: git push -u origin <the current branch>. To replace commits on origin: ${leaseForm('<the current branch>', '<full id of the commit that origin has now>')}`;
const PR_FORM = 'Write it alone: gh pr create --base <branch> --title "<title>" --body-file <file>';
const OWNER = 'Only the developer does this, by hand.';

const deny = (text) => {
  throw { refused: text };
};
const asks = new Set();

// Words that send something, in text the guard cannot follow:

const SENDS = [
  /\bgit(?:\.exe)?\b[^\n;|&]{0,200}?[\s,](?:push|send-pack|http-push|dcommit)\b(?![-./\w])/i,
  /\bgh(?:\.exe)?\b[^\n;|&]{0,120}?\s(?:merge|release\s+(?:create|delete|edit|upload)|pr\s+(?:create|new|ready|update-branch)|alias|gist\s+(?:create|edit)|(?:pr|issue)\s+(?:close|reopen)|repo\s+(?:create|delete|archive|rename|edit|sync)|workflow\s+run)\b(?![-./\w])/i,
  /\b[gG][hH](?:\.exe)?\b[^\n;|&]{0,120}?\spr\s+review\b[^\n;|&]{0,300}?\s-(?:-approve|-request-changes|c*[ar])/, // -R is the repository
  /\bgh(?:\.exe)?\s+api\b[^\n;|&]{0,300}?(?:\s-X|\s--method|\s-[fF]\b|\s--(?:raw-)?field|\s--input|graphql)/i,
  /\b(?:npm|pnpm|yarn|bun|uv|poetry|flit|hatch|changeset|lerna|vsce|ovsx|gradlew?)\b[^\n;|&]{0,80}?\s(?:(?:un)?publish|deprecate)\b(?![-/\w:])/i,
  /(?:^|[\n;|&]|\b(?:npx|bunx|dlx|exec|run)\b(?:\s+-\S+)*)\s*(?:semantic-release|release-it|gh-pages)\b(?!\s*:)|\bmkdocs\s+gh-deploy\b|\bmvnw?\b[^\n;|&]{0,80}?\sdeploy\b|\b(?:npm|pnpm|yarn)\s+version\s+(?:-|pre|patch|minor|major|from-git|v?\d)/i,
  /\b(?:nuget|docker|podman|gem|helm)\b[^\n;|&]{0,120}?\s(?:push|--push)\b(?![-/\w])|\btwine\s+upload\b|\bcargo\s+publish\b/i,
];
const GITHUB = /\b(?:api|uploads)\.github\.com\b|\bgh\s+auth\s+token\b|\bG(?:H|ITHUB)_TOKEN\b/i;
const WRITES = [
  /\bcurl\b[^\n]*\s(?:-[a-zA-Z]*(?:X\s*(?!GET\b)\w|[dFT])|--(?:request[\s=]+(?!GET\b)|data|form|json|upload|url-query))/,
  /\bwget\b[^\n]*\s--(?:post|method|body)/,
  /\b(?:irm|iwr|invoke-(?:restmethod|webrequest))\b[^\n]*\s-(?:m\w*[\s:]+(?!get\b)|b|inf)/i,
  /\.(?:post|put|patch|delete)\b|\bmethod\s*[:=]\s*(?!get\b)\w/i,
];
/** The text without quotes, brackets, commas and the line breaks of one call: run('git', ['push']) reads as git push. */
const flat = (text) =>
  String(text)
    .replace(/[\\`]\r?\n|(?<=[,([])\s*\n/g, ' ')
    .replace(/["'`^\\]/g, '')
    .replace(/[[\](){},]/g, ' ')
    .replace(/\bstash\s+push\b/gi, 'stash');
const sends = (text) =>
  [text, String(text).replace(/\\(?=\w)/g, '/')].map(flat).some((t) => {
    // a \ hides a letter, or it is a Windows path
    const some = (list) => list.some((re) => re.test(t));
    return some(SENDS) || (GITHUB.test(t) && some(WRITES));
  });
const refuseHidden = (what) =>
  deny(
    `${what} names a push, a merge, a release, a publish or a write to GitHub, and it cannot be read for certain. ${PUSH_FORM}. A text that only speaks about it goes into a file, with the Write tool.`,
  );

// What destroys work or data asks first. Plain patterns only:

/** These throw away uncommitted changes, which can be copied first. */
const DISCARDS =
  /\bgit (?:reset\b.* --hard|clean\b.* (?:-\w*f|--force)|(?:checkout|switch)\b.* (?:--|\.|-f|--force|--discard-changes)(?: |$)|restore\b(?!.* (?:--staged|-S)\b)|restore\b.* (?:--worktree|-\w*W))/;
const DESTROYS = [
  DISCARDS,
  /\bgit (?:stash (?:drop|clear)|worktree remove\b.* (?:-f|--force)|branch\b.* (?:-\w*[dD]|--delete))/,
  /\b(?:docker|podman)\b.*(?:\bcompose\b.* down\b.* (?:-v|--volumes)| volume (?:rm|remove|prune)| system prune)|\bdropdb\b|\bef database drop\b|\bfind\b.* -delete\b/i,
  /\b(?:taskkill\b.* \/+im|pkill|killall|(?:stop-process|spps|kill)\b.* -n(?:ame)?)\b/i,
];
const SQL =
  /\bDROP\s+(?:TABLE|DATABASE|SCHEMA|COLUMN|VIEW|INDEX|TYPE|ROLE|USER)\b|\bTRUNCATE\s+["[\w]|\b(?:DELETE\s+FROM\s+\S+|UPDATE\s+\S+(?:\s+(?:AS\s+)?\w+)?\s+SET\b)(?![^;]*\bWHERE\b)/i;
const REBUILT = /(?:^|[\\/])(?:node_modules|bin|obj|dist|build|coverage|\.next)[\\/]?\*?$/;
const inTemp = (p) =>
  !p.includes('..') &&
  (/^(?:\/tmp|\$\{?TE?MP(?:DIR)?\}?|\$env:TE?MP)[\\/]\w/i.test(p) ||
    path
      .normalize(native(p))
      .toLowerCase()
      .startsWith(os.tmpdir().toLowerCase() + path.sep));

function askBefore(text) {
  let bad = DESTROYS.some((re) => re.test(text));
  if (!/^(?:git|gh) /.test(text)) {
    bad ||= SQL.test(/\b(?:psql|sqlcmd|mysql|mariadb|sqlite3)\b/i.test(text) ? raw : text);
    for (const [, all] of text.matchAll(/(?:^|[\s/])(?:rm|remove-item|ri|rmdir|rd|del|erase)((?:\s+[^\s;|&]+)+)/gi)) {
      const plain = all.replace(/-(?:ErrorAction|ea)[\s:]+\w+/gi, '').trim(),
        words = plain.split(/[\s,]+/),
        targets = words.filter((w) => !/^(?:-|\/+\w$)/.test(w));
      bad ||=
        words.some((w) => /^(?:-[a-z]*r\w*|-R\w*|--recursive|\/+[sS])$/.test(w)) &&
        (!targets.length || targets.some((w) => !REBUILT.test(w) && !inTemp(w)));
    }
  }
  if (bad) askLost(text);
}
const askLost = (text) =>
  asks.add('This destroys work or data, or stops every program of one name, and nobody gets it back: ' + text.slice(0, 200));

const discards = new Map(); // the folder a command throws changes away in, and the command

/** Copies every uncommitted file of a repository into Sanad's state folder. Gives the place, or '' when there is none. */
function copyAside(cwd) {
  const top = lib.topOf(cwd),
    all = lib.git(top, ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames'], left()).split('\0').filter(Boolean);
  if (!all.length) return '';
  const files = all.map((l) => l.slice(3)).filter((f) => fs.existsSync(path.join(top, f))),
    sizes = files.map((f) => fs.statSync(path.join(top, f))),
    home = path.join(lib.stateDir(top), 'thrown-away');
  const twice = all.some((l) => /^[MARCT][MTD]/.test(l)); // changed again after `git add`: the staged text is in no file
  if (twice || sizes.some((s) => !s.isFile()) || sizes.reduce((n, s) => n + s.size, 0) > 50 * 1024 * 1024) throw new Error('not copied');
  fs.mkdirSync(home, { recursive: true });
  for (const old of fs.readdirSync(home).map((d) => path.join(home, d)))
    if (Date.now() - fs.statSync(old).mtimeMs > 7 * 86_400_000) fs.rmSync(old, { recursive: true, force: true });
  const place = fs.mkdtempSync(path.join(home, new Date().toISOString().slice(0, 19).replaceAll(':', '-') + '-'));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(place, f)), { recursive: true });
    fs.copyFileSync(path.join(top, f), path.join(place, f));
  }
  return place;
}

// The judge of each single command:

/** Programs whose words are only text or file names. */
const TEXT_ONLY = new RegExp(
  '^(?:echo|printf|cat|bat|less|more|head|tail|[ef]?grep|rg|sed|cut|tr|sort|uniq|wc|jq|yq|diff|tee|ls|dir|pwd|touch|mkdir|cp|mv|chmod|type|which' +
    '|test|\\[\\[?|true|false|:|export|set|read|for|case|esac|done|fi|break|continue|return|exit' +
    '|gc|sls|gci|new-item|(?:write|out|select|where|set|add|get|test|copy|move|measure|convertfrom|convertto)-\\w+)$',
);
/** Programs that run a text, or the command behind them. */
const SHELLS =
  /^(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd|wsl|ssh|eval|source|\.|iex|invoke-expression|invoke-command|icm|start-process|saps|start)$/;
const WRAPPERS = /^(?:timeout|time|env|cross-env|dotenv|sudo|nohup|nice|winpty|command|builtin|exec|xargs|parallel|npx|bunx|uvx?|poetry)$/;
const RUNNERS = /^(?:node|deno|bun|tsx|ts-node|python[\d.]*|py|ruby|perl)$/;
const isScript = (word) => /[\\/]\w/.test(word) || /\.(?:sh|ps1|cmd|bat|py|[cm]?[jt]s)$/i.test(word);
const LEADS = /^(?:if|then|elif|else|do|while|until|!|\{|function)$/;
const nameOf = (word) =>
  word
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat)$/, '');
const native = (p) =>
  (process.platform === 'win32' ? p.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:/') : p).replace(/^~(?=[/\\]|$)/, os.homedir());

let lib,
  time,
  secrets,
  shell,
  dir = here; // dir: the folder the command stands in; '' when nobody knows
const staged = []; // the files that `git add` names earlier in the same command
let stagedUnread = false, // it named them in a way that cannot be read here
  written = '', // the words of earlier programs in the same command: they may write a file that the commit takes
  brought = false; // the command itself brings older work into the folder first, so it is not there to copy yet

// Builds, tests and type checks. With a second PC they run there, never on the developer's own PC:

const HELP = /^(?:--?help|-h|--version)$/,
  VERSION = /^(?:tsc|vue-tsc|vitest|jest|mvnw?|gradlew?)$/, // to the others -v says how much they print
  /** The programs that only do this, and those that do it with one of these words first. */
  HEAVY =
    /^(?:vitest|jest|mocha|ava|karma|cypress|tsc|vue-tsc|webpack|pytest|py\.test|mypy|pyright|tox|nox|rspec|phpunit|pest|ctest|msbuild|xcodebuild)$/,
  HEAVY_WITH = {
    dotnet: /^(?:build|test|publish|pack|msbuild|vstest)$/,
    playwright: /^test$/,
    next: /^build$/,
    vite: /^build$/,
    ng: /^(?:build|test)$/,
    nuxt: /^(?:build|typecheck|generate)$/,
    astro: /^(?:build|check)$/,
    deno: /^(?:test|check|compile)$/,
    bun: /^(?:test|build)$/,
    go: /^(?:build|test)$/,
    cargo: /^(?:build|b|test|t|check|c|nextest)$/,
    swift: /^(?:build|test)$/,
    flutter: /^(?:build|test)$/,
    dart: /^(?:test|compile)$/,
    mix: /^(?:test|compile)$/,
    rails: /^test$/,
    artisan: /^test$/,
    'manage.py': /^test$/,
  },
  TASK = /^(?:test|t|build|e2e|typecheck|type-check|types|check-types)(?::.*)?$/; // the name of a script or a task
let isLight = false; // what is read now runs on the second PC, or only starts the app or an install

/** Does this command build, test or check types itself? What stands behind a script is read later, command by command. */
function isHeavy(program, args) {
  const words = args.filter((a) => !a.startsWith('-')),
    [first = ''] = words;
  if (
    args.some((a) => HELP.test(a)) ||
    (args.length === 1 && (/^(?:version|help)$/.test(first) || (/^-v$/i.test(args[0]) && VERSION.test(program))))
  )
    return false;
  if (HEAVY.test(program) || HEAVY_WITH[program]?.test(first)) return true;
  if (program === 'node') return args.includes('--test');
  if (/^(?:python[\d.]*|py|php|bundle|pipenv|hatch)$/.test(program)) {
    const at = args.findIndex((a) => !/^(?:-m|exec|run)$/.test(a));
    return /^(?:-m|exec|run)$/.test(args[0]) || /^(?:manage\.py|artisan)$/.test(nameOf(first))
      ? args[at] === 'unittest' || (at >= 0 && isHeavy(nameOf(args[at]), args.slice(at + 1)))
      : false;
  }
  if (/^(?:mvnw?|gradlew?)$/.test(program))
    return words.some((w) => /(?:^|:)(?:test|verify|build|package|install|check|compile\w*|assemble\w*)$/.test(w));
  if (/^(?:turbo|nx|lerna)$/.test(program)) return words.some((w) => TASK.test(w.split(':').at(-1)) || TASK.test(w));
  if (/^(?:npm|pnpm|yarn|bun)$/.test(program)) {
    const at = args.findIndex(
      (a, i) =>
        !a.startsWith('-') &&
        !/^(?:run|run-script|exec|dlx|x)$/.test(a) &&
        !/^(?:--prefix|--dir|--cwd|-C|-w|--workspace|-F|--filter)$/.test(args[i - 1]),
    );
    return at >= 0 && (TASK.test(args[at]) || isHeavy(nameOf(args[at]), args.slice(at + 1)));
  }
  if (program === 'cmake') return args.includes('--build');
  if (/^(?:docker|podman|docker-compose)$/.test(program)) {
    if (first === 'build' || (first === 'buildx' && words[1] === 'build')) return true;
    if (first !== 'compose' && program !== 'docker-compose') return false;
    const at = args.findIndex((a) => /^(?:build|run|exec|up)$/.test(a)),
      rest = args.slice(at + 1);
    if (at < 0 || args[at] === 'build' || (args[at] === 'up' && rest.includes('--build'))) return at >= 0;
    // The command after the service. Which word is the service, nobody needs to know.
    return args[at] !== 'up' && rest.some((a, i) => isHeavy(nameOf(a), rest.slice(i + 1)) || (/\s/.test(a) && isHeavyText(a)));
  }
  return false;
}
const isHeavyText = (text) => {
  const { parts } = shell.readCommand(text, false);
  return parts.some(({ words }) => words.length && isHeavy(nameOf(words[0]), words.slice(1)));
};
function refuseHeavy(program, args) {
  if (isLight || !isHeavy(program, args)) return;
  const at = dir || here;
  if (!lib.tryGit(at, ['rev-parse', '--show-toplevel']) || !lib.hasSecondPc(at)) return;
  const tool = (name) => `node "${lib.ROOT}/scripts/${name}.mjs"`,
    text = [program, ...args].join(' ');
  deny(
    `\`${text.slice(0, 120)}\` builds, tests or checks types on the developer's own PC, and the second PC is there for it. Commit, then run the tests with ${tool('check')} --only <test file>, or any command with ${tool('remote')} run "<command>". Formatters and linters stay allowed here.`,
  );
}

/** A long wait in front stops all other work. What runs in the background says by itself when it ends. */
function refuseWait(args) {
  const [, count, unit] = /(?:^|\s)(\d+(?:\.\d+)?)([smh]?)(?:\s|$)/.exec(args.join(' ')) ?? [],
    seconds = count * ({ m: 60, h: 3600 }[unit] ?? (args.some((a) => /^-m/i.test(a)) ? 0.001 : 1));
  if (seconds >= 30 && !input.tool_input?.run_in_background && input.tool_name !== 'Monitor')
    deny(
      'Nobody works while this waits. Do the next open thing now: a command in the background says by itself when it ends. Nothing is open? End your turn.',
    );
}

/** Judges every single command of a text. In a script only what it starts is followed; its own words were searched before. */
function judgeAll(text, powershell, inScript = false, from = dir) {
  const { parts, ok } = shell.readCommand(text, powershell),
    back = dir; // a text inside a command has a shell of its own, so its `cd` ends with it
  dir = from;
  if (!ok && !inScript && (sends(text) || /\bgit\b[^\n]*\bcommit\b/.test(flat(text)))) refuseHidden('This command');
  for (const part of shell.resolveWords(parts, powershell)) judge(part, inScript);
  dir = back;
}

/** `timeout 60 git commit`, `bash -c "npm run x"`: judges the command inside as itself. False: there is none. */
function judgeInside(program, words, odd, part, inScript) {
  const isShell = SHELLS.test(program);
  if (program === 'ssh') return true; // another machine: its words were searched
  if (/^(?:start-process|saps|start)$/.test(program)) {
    const all = words
      .slice(1)
      .filter((w) => !w.startsWith('-'))
      .flatMap((w) => (nameOf(w) === 'git' || nameOf(w) === 'gh' ? [w] : w.split(/[\s,]+/)));
    judge({ ...part, words: all, odd: all.map(() => false) }, inScript);
    return true;
  }
  for (let k = 1; k < words.length; k++) {
    const w = words[k];
    if (/^(?:-[suUgnkIPL]|--(?:signal|user|group|adjustment|unset|kill-after))$/.test(w) && !isShell) {
      k++;
      continue;
    }
    if (/^-|^\/{1,2}\w$|^[\w-]+=|^\d+[smhd]?$|^(?:run|exec)$/.test(w)) continue;
    if (/\s/.test(w) && !isScript(w.split(/\s/).pop())) {
      judgeAll(w, /^(?:pwsh|powershell|iex|invoke-)/.test(program), inScript);
      return true;
    }
    if (!isShell || isScript(w) || /^(?:git|gh|npm|pnpm|yarn|bun|g?make|just|node|python[\d.]*|py)$/.test(nameOf(w))) {
      judge({ ...part, words: words.slice(k), odd: odd.slice(k) }, inScript);
      return true;
    }
  }
  return false;
}

function judge(part, inScript = false) {
  const words = [...part.words],
    odd = [...part.odd];
  let settings = false;
  while (words.length && (LEADS.test(words[0]) || /^\w+=/.test(words[0]))) {
    settings ||= /^GIT_/i.test(words[0]);
    words.shift();
    odd.shift();
  }
  if (!words.length) return;
  const program = nameOf(words[0]),
    args = words.slice(1);

  if (odd[0] && /[$`]/.test(program || '$')) {
    if (!inScript && (sends(raw) || args.some((a) => /^(?:push|merge|tag|commit|release|publish|pr)$/.test(a))))
      refuseHidden('A program held in a variable');
    return;
  }
  if (/^(?:git|gh)$/.test(program) && inScript) return;
  if (/^(?:sleep|start-sleep)$/.test(program) && !inScript) refuseWait(args);
  if (program === 'git') return judgeGit(args, odd.slice(1), settings);
  if (program === 'gh') return judgeGh(args, odd.slice(1));
  if (/^(?:cd|pushd|popd|set-location|sl)$/.test(program)) {
    const to = args.filter((a) => !a.startsWith('-')).pop();
    dir = to === undefined || part.inner || odd.slice(1).some(Boolean) || !dir ? '' : path.resolve(dir, native(to));
    return;
  }
  if (/^(?:alias|doskey|[sn]al|(?:set|new)-alias)$/.test(program) && /\b(?:git|gh)\b/.test(flat(args.join(' '))))
    deny('A second name for git or gh hides what it does. Write git or gh itself.');
  written += [' ', ...args, part.body].join(' ');
  brought ||= /^(?:mv|mi|move|move-item)$/.test(program);
  if (TEXT_ONLY.test(program)) return;
  refuseHeavy(program, args);
  const tool = program === 'node' ? native(args[0] ?? '').replace(/\\/g, '/') : '';
  if (tool === lib.ROOT + '/scripts/review.mjs') return; // it only keeps texts
  if (tool === lib.ROOT + '/scripts/remote.mjs') {
    if (args[1] === 'app') judgeScripts('node', ['node', lib.stateDir(dir || here) + '/start.mjs']);
    const before = isLight;
    isLight = true;
    judgeAll(args.at(-1), false, inScript); // a command of its own, for the second PC or for this one
    isLight = before;
  }
  const text = [program, ...args, part.body].join(' '),
    runs = SHELLS.test(program) || WRAPPERS.test(program);
  if (sends(text) || (!inScript && (odd.some(Boolean) || runs) && sends(raw))) refuseHidden(`\`${program}\``);
  if (runs && judgeInside(program, words, odd, part, inScript)) return;
  if (!inScript) askBefore(text);
  judgeScripts(program, words);
}

const seen = new Set(); // a script is followed once

/** What a script file, an npm script or a make target would run, and what those start in turn. */
function judgeScripts(program, words) {
  const base = dir || here,
    args = words.slice(1);
  const read = (file) => {
    try {
      const s = fs.statSync(file);
      return s.isFile() && s.size < 4e6 ? fs.readFileSync(file, 'utf8') : '';
    } catch {
      return '';
    }
  };
  const look = (text, name, from = base, commands = true) => {
    if (!text || seen.has(from + '\n' + name)) return;
    seen.add(from + '\n' + name);
    if (sends(text.replace(/^[ \t]*(?:#|\/\/|\*|rem\b|::).*$/gim, ''))) {
      if (/\.(?:jsonl?|log|txt|md)$/i.test(name))
        deny(
          `${name} names a push, so no program gets it. Never parse the log of a session: use the downloaded file itself, or the Read tool.`,
        );
      refuseHidden(`The script ${name}`);
    }
    if (commands) judgeAll(text, /\.ps1$/i.test(name), true, from);
  };
  const lookFile = (w) => {
    const at = (word) => read(path.resolve(base, native(word))),
      text = /\.(?:exe|dll|com)$/i.test(w) ? '' : at(w) || at(w.replaceAll('\\', '/')); // PowerShell takes `\` on every system
    // A text that a program such as python works on builds nothing, whatever command it names. All else in it is still judged.
    const before = isLight;
    isLight ||= !SHELLS.test(program) && /\.(?:md|txt|json|ya?ml|html?|css|csv|log|patch|diff)$/i.test(w);
    look(text, w, base, !/\.(?:py|rb|pl|[cm]?[jt]s)$/i.test(w));
    isLight = before;
    return text;
  };

  if (isScript(words[0])) lookFile(words[0]);
  else if (RUNNERS.test(program) && !args.includes('--test')) {
    const module = args.indexOf('-m');
    if (module >= 0) lookFile((args[module + 1] ?? '').replaceAll('.', '/') + '.py');
    else args.some((w, i) => lookFile(w) && !/^(?:-r|--require|--import|--loader|--env-file)$/.test(args[i - 1])); // the first file is the script
  }
  if (/^(?:npm|pnpm|yarn|bun)$/.test(program)) {
    const other = args.findIndex((a) => /^(?:--prefix|--dir|--cwd|-C)$/.test(a)),
      folders = [base];
    if (other >= 0) folders.push(path.resolve(base, native(args[other + 1] ?? '')));
    if (args.some((a) => /^(?:-w|--workspaces?|workspaces?|-F|--filter|-r|--recursive)(?:=|$)/.test(a)))
      for (const f of lib.tryGit(base, ['ls-files', '--', '*package.json']).split('\n')) folders.push(path.resolve(base, path.dirname(f)));
    for (const folder of folders) {
      const scripts = lib.readJson(path.join(folder, 'package.json'))?.scripts ?? {};
      for (const w of args)
        for (const name of ['pre' + w, w, 'post' + w])
          if (Object.hasOwn(scripts, name)) {
            const before = isLight;
            isLight ||= /^(?:start|dev|serve|preview|(?:pre|post)?(?:install|ci|add|prepare))(?::.*)?$/.test(name);
            look(String(scripts[name]), 'npm run ' + name, folder);
            isLight = before;
          }
    }
  }
  if (/^(?:g?make|just)$/.test(program)) {
    const at = args.indexOf('-C'),
      folder = at < 0 ? base : path.resolve(base, native(args[at + 1] ?? ''));
    const rules = (read(path.join(folder, 'Makefile')) || read(path.join(folder, 'justfile')))
      .split(/\n(?=\S)/)
      .map((r) => [r, /^@?([\w./ -]+?)\s*:(?!=)([^\n#]*)/.exec(r)])
      .filter(([, m]) => m && !m[1].startsWith('.'));
    const targets = args.filter((a) => rules.some(([, m]) => m[1].split(' ').includes(a)));
    if (!targets.length && rules.length) targets.push(rules[0][1][1].split(' ')[0]);
    for (const target of targets)
      for (const [rule, m] of rules)
        if (m[1].split(' ').includes(target)) {
          // the list grows by what each target needs
          look(rule.replace(/^[^\n]*/, '').replace(/^\s+[@-]*/gm, ''), 'make ' + target, folder);
          targets.push(...m[2].split(/\s+/).filter((d) => d && !targets.includes(d)));
        }
  }
}

// git:

const RISKY_KEY =
  /^(?:alias|push|url|user|author|committer|credential)\.|^remote\..*\.(?:push|mirror|pushurl)$|^core\.(?:hookspath|sshcommand)$/i;

function judgeGit(args, odd, settings) {
  let at = dir,
    i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    if (args[i] === '-C') {
      i++;
      at = at && !odd[i] ? path.resolve(at, native(args[i] ?? '')) : '';
    } else if (args[i].startsWith('--config-env') || (args[i] === '-c' && (odd[++i] || RISKY_KEY.test(args[i] ?? ''))))
      deny('This setting changes who commits or where a push goes, or cannot be read. Leave it out.');
    else if (/^--(?:git-dir|work-tree|namespace|exec-path)/.test(args[i])) {
      if (!args[i].includes('=')) i++;
      at = '';
    }
  }
  const sub = args[i],
    rest = args.slice(i + 1),
    has = (re) => rest.some((a) => re.test(a)),
    names = rest.filter((a) => !a.startsWith('-'));
  if (sub === undefined) return;
  if (odd[i] || sub.startsWith('@')) deny('This git command is held in a variable, so it may be a push. Write it in plain words.');

  if (/^(?:push|send-pack|http-push)$/.test(sub) || (/^(?:subtree|lfs|svn)$/.test(sub) && /^(?:push|dcommit)$/.test(names[0])))
    deny(`This push is not alone or not plain. ${PUSH_FORM}`); // the plain form was answered before
  if (sub === 'commit') return judgeCommit(rest, odd.slice(i + 1), at, settings);
  if (sub === 'add' || sub === 'stage') {
    if (has(/^(?:-A|--all|--no-ignore-removal|-u|--update|\.|\.[\\/]|\*|:\/?|:\(top\).*)$/))
      deny('This stages everything, also a file nobody looked at. Name the files: git add <file> <file>');
    stagedUnread ||= !names.length || odd.slice(i + 1).some(Boolean) || has(/^(?:-\w*f|--force|--pathspec)/);
    staged.push(...names);
    return;
  }
  if (
    sub === 'tag' &&
    !has(/^(?:-l|--list|--contains|--no-contains|--points-at|--merged|--no-merged|-n\d*|-v|--verify)$/) &&
    rest.some((a) => !/^--(?:sort|format|column)/.test(a))
  )
    deny(`A tag makes a release. ${OWNER}`);
  if (/^(?:merge|rebase)$/.test(sub) && lib.SHARED.test(lib.branchOf(at || here)))
    deny(`\`git ${sub}\` on a shared branch. ${OWNER} Switch to your own branch first.`);
  if (sub === 'config') {
    const reads = has(/^(?:--get.*|--list|-l|get|list)$/) || (names.length < 2 && !has(/^--(?:unset|rename|remove)/));
    if (has(/^(?:-e|--edit|edit)$/) || (!reads && has(RISKY_KEY)))
      deny(`This git setting changes who commits or where a push goes. ${OWNER}`);
  }
  if (/^(?:submodule|bisect|rebase|filter-branch)$/.test(sub) && sends(rest.join(' '))) refuseHidden('`git ' + sub + '`');
  const text = ['git', sub, ...rest].join(' '),
    ignored = sub === 'clean' && has(/^-\w*x/i); // it deletes what git ignores, and nothing lists that
  if (/^(?:reset|clean|checkout|switch|restore)$/.test(sub) && DISCARDS.test(text) && at && !settings && !brought && !ignored)
    discards.set(at, text);
  else if (!/^(?:log|show|grep)$/.test(sub)) askBefore(text);
  brought ||= /^(?:stash|apply)$/.test(sub);
  if (
    !/^(?:add|branch|checkout|config|diff|fetch|log|merge|pull|rebase|reset|restore|rev-parse|show|stash|status|switch|worktree)$/.test(sub)
  ) {
    const alias = lib.tryGit(at || here, ['config', '--get', 'alias.' + sub]);
    if (sends('git ' + alias) || /^(?:commit|tag|merge|!)/.test(alias))
      deny(`\`git ${sub}\` is an alias of \`${alias.slice(0, 80)}\`. Write that command itself.`);
  }
}

const DIFF = ['--text', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', '-p', '--raw', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

function judgeCommit(rest, odd, at, settings) {
  const form = 'Run it from the project folder: git add <files>, then git commit -m "<message>"';
  if (!at || settings) deny(`Nobody can say which repository this commit goes to, so it cannot be searched for secrets. ${form}`);
  const has = (re) => rest.some((a) => re.test(a)),
    TAKES = /^(?:-[a-zA-Z]*[mCctF]|--(?:message|author|date|fixup|squash|trailer|template|cleanup|reuse-message|reedit-message|file))$/;
  if (has(/^(?:--no-veri|-[^-mFCct]*n)/)) deny('`--no-verify` skips the checks of the project. Fix what they report.');
  if (stagedUnread) deny('The files added in this same command cannot be read here. Run git add alone, then git commit alone.');
  if (has(/^--pathspec-from-file/)) deny(`This commit takes its files from a list. ${form}`);
  const files = [...rest.filter((a, i) => a && !a.startsWith('-') && !TAKES.test(rest[i - 1] ?? '')), ...staged];
  // The words of this commit. The whole command only when the message, or a file, comes from another part of it.
  let message = rest.map((a) => a.replace(/^(?:-[a-zA-Z]*m|--(?:message|trailer)=)/, '')).join('\n'),
    whole = odd.some(Boolean) || /^-\w*m$/.test(rest.at(-1)) || files.some((f) => written.includes(path.basename(f)));
  rest.forEach((a, i) => {
    const file = /^(?:--file=|-F)(.+)/.exec(a)?.[1] ?? (/^(?:-[^-mCct]*F|--file)$/.test(a) ? rest[i + 1] : '');
    whole ||= file === '-' || (file && written.includes(file));
    if (file && file !== '-')
      try {
        message += '\n' + fs.readFileSync(path.resolve(at, native(file)), 'utf8');
      } catch {
        deny(`The message file ${file} cannot be read. ${form}`);
      }
  });
  const git = (...a) => lib.git(at, a, left()),
    cut = (text) => text.split('\0').filter(Boolean);
  /** What the commit adds, seen from HEAD, or in a merge from the other branch. */
  const addedTo = (...base) => {
    let patch = git('diff', '--cached', ...DIFF, ...base);
    if (has(/^(?:--all|-[^-mFCct]*a)/)) patch += '\n' + git('diff', ...DIFF, ...base);
    if (files.length) patch += '\n' + git('diff', ...DIFF, ...base, '--', ...files.map(native));
    const read = secrets.readPatch(patch);
    for (const f of files.length ? cut(git('ls-files', '-o', '--exclude-standard', '-z', '--', ...files.map(native))) : []) {
      read.names.push(f);
      read.added.set(f, fs.readFileSync(path.resolve(at, f), 'utf8').replaceAll('\0', ''));
    }
    return read;
  };
  let views;
  try {
    // In a merge only what neither side has is the work of this commit. The push searches all the rest.
    const merging = lib.tryGit(at, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    views = merging ? [addedTo('HEAD'), addedTo('MERGE_HEAD')] : [addedTo()];
  } catch (e) {
    if (/not a git repository/i.test(e.message)) return;
    deny(`The files of this commit cannot be searched for secrets (${e.message}). ${form}`);
  }
  const inAll = (find) => views.map(find).reduce((a, b) => a.filter((x) => b.includes(x)));
  const faults = [
    ...secrets.faultsOfText(whole ? raw + '\n' + message : message, whole ? 'the commit message or command' : 'the commit message'),
    ...inAll((read) => secrets.faultsOfPatch(read, 'this commit')),
  ];
  const author = rest.filter((a, i) => a.startsWith('--author=') || rest[i - 1] === '--author');
  if (author.some(secrets.isAiName)) faults.push('an AI is named as author');
  if (['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].some((v) => secrets.isAiName(lib.tryGit(at, ['var', v]))))
    faults.push('git would commit under the name of an AI');
  if (faults.length) deny('This commit is refused: ' + faults.join('; ') + '. Take it out, then commit again.');
  const { planned, done } = lib.readJson(lib.gateFile(at)) ?? {};
  if (planned && !done && !hasAnswered(planned) && !hasPastedYes(planned))
    deny(
      'The developer has not answered the plan yet. Do: end your turn with the link of its page and your questions, and wait for their word.',
    );
  const config = inAll(secrets.configSecrets);
  if (config.length)
    asks.add('This commit gives a password or key a real value: ' + config.slice(0, 5).join('; ') + '. Say no if it is a real secret.');
}

// gh: what only reads passes:

function judgeGh(args, odd) {
  const [group = '', act = ''] = args.filter((a, i) => !a.startsWith('-') && !/^(?:-R|--repo)$/.test(args[i - 1]));
  if (odd[args.indexOf(group)] || group.startsWith('@') || (group !== 'api' && odd[args.indexOf(act)]))
    deny('This gh command is held in a variable. Write it in plain words.');
  if (group === 'api') return judgeApi(args, odd);
  if (
    /^(?:view|(?:\w+-)?list|ls|status|diff|checks?|download|watch|checkout|clone|verify|verify-asset|set-default)$/.test(act) ||
    /^(?:|auth|search|browse|status|version|help|completion|config)$/.test(group)
  )
    return;
  if ((/^(?:pr|issue)$/.test(group) && /^(?:comment|review|edit|close|reopen)$/.test(act)) || (group === 'issue' && act === 'create')) {
    if (args.some((f) => /^(?:-B|--base)/.test(f))) deny(`A pull request is moved to another branch only by the developer. ${OWNER}`);
    if (act === 'close' && args.some((f) => /^(?:-d|--delete-branch)/.test(f))) deny(`This deletes the branch on GitHub. ${OWNER}`);
    const verdict = act === 'review' && args.some((f) => /^(?:--approve|--request-changes)(?:=|$)|^-c*[ar]/.test(f));
    if (verdict || /^(?:close|reopen)$/.test(act)) asks.add(`\`gh ${group} ${act}\` decides about work on GitHub, in your name.`);
    const files = judgeText(args, odd, 'this comment or text'),
      hasBody = args.some((f) => /^(?:-[bF]|--body(?:-file)?(?:=|$))/.test(f));
    if (group === 'pr' && act === 'edit' && hasBody) {
      const lack = lib.attempt(() => lacksPart(files), '');
      if (lack) deny(lack + '. It is another pull request? Then the developer changes its text');
    }
    return;
  }
  if (/^(?:workflow run|run (?:rerun|cancel)|(?:project|label|cache) .*)$/.test(group + ' ' + act)) {
    asks.add(`\`gh ${group} ${act}\` changes something on GitHub; a workflow can publish.`);
    return;
  }
  if (group === 'pr' && /^(?:create|new)$/.test(act)) deny(`This pull request is not alone or not plain. ${PR_FORM}`);
  deny(`\`gh ${group} ${act}\` changes something on GitHub, or sends something there. ${OWNER}`);
}

function judgeApi(args, odd) {
  const all = args.join(' '),
    method = [...all.matchAll(/ (?:-\w*X[ =]?|--method[ =])(\S+)/g)].map((m) => m[1]).find((m) => !/^get$/i.test(m)),
    data = args.some((a) => /^(?:-\w*[fF]|--(?:raw-)?field|--input)/.test(a));
  const at = args.findIndex((a, i) => i && !a.startsWith('-') && /^(?:graphql$|[^=\s]*\/)/.test(a)),
    target = args[at] ?? '';
  if (args.some((a) => /graphql/i.test(a))) {
    if ((odd.some(Boolean) && !/query\s*[({]/.test(raw)) || /\bmutation\b|=@|--input/i.test(raw))
      deny(`A GraphQL call that writes, or that cannot be read, can merge or release. ${OWNER}`);
    return;
  }
  if (!method && (!data || / (?:-\w*X[ =]?|--method[ =])get\b/i.test(all))) return;
  if (/^post$/i.test(method ?? 'post') && !odd[at] && /\/(?:issues|pulls)\/(?:\d+\/)?comments(?:\/\d+\/replies)?$/.test(target)) {
    judgeText(args, odd, 'this comment');
    asks.add('This writes a comment on GitHub through `gh api`.');
    return;
  }
  deny(
    `\`gh api\` writes to GitHub here: it can merge, release or move a branch. ${OWNER} A comment: gh pr comment <number> --body-file <file>`,
  );
}

/** Reads the text that goes to GitHub: the command itself and the files it names. Gives the text of the files. */
function judgeText(args, odd, where) {
  let files = '';
  const form = `The text of ${where} cannot be read. Write it to a file: --body-file <file>`;
  args.forEach((a, i) => {
    // A short flag may stand behind others, and its value may be joined to it: -Fbad.md, -wFbad.md, -F=bad.md
    const [short, joined] = /^-[acdefrw]*F=?([^]*)$/.exec(a) ?? [],
      next = short ? !joined : /^(?:--body-file|--input)$/.test(a),
      file = next ? args[i + 1] : (joined?.replace(/^body=@/, '') ?? /^(?:--(?:body-file|input)=|body=@)(.+)/.exec(a)?.[1]);
    if (!file) return;
    if (file === '-' || odd[next ? i + 1 : i]) deny(form);
    try {
      files += fs.readFileSync(path.resolve(dir || here, native(file)), 'utf8') + '\n';
    } catch {
      deny(form);
    }
  });
  const text = raw + '\n' + files;
  if (args.some((a, i) => odd[i] && /\$\(|`|\$\w/.test(a)) || /--body(?:=|\s+)"?\$|<<\s*\w/.test(raw)) deny(form);
  if (/@(?:dependabot|renovate|mergify|bors|kodiak)\w*\b[^\n]*\b(?:merge|queue|r\+)/i.test(text))
    deny(`This text tells a bot to merge. ${OWNER}`);
  const faults = secrets.faultsOfText(text, where);
  if (faults.length) deny('Refused: ' + faults.join('; ') + '. Take it out.');
  return files;
}

// The plain push and the plain pull request:

const run = (...args) => lib.git(here, args, left());

/** The developer's own typed messages after a time, without what they pasted. */
const typedAfter = (since) =>
  time
    .typedIn(input.transcript_path)
    .filter(({ at }) => at >= since)
    .map(({ text }) => text);
/** Did the developer write anything after this time? A command of Claude Code and a stop are no answer. */
const hasAnswered = (since) =>
  typedAfter(since).some((text) =>
    /[\p{L}\p{N}\p{Emoji}]/u.test(
      text.replace(/<((?:local-)?command-[\w-]+|bash-[\w-]+)>[^]*?(?:<\/\1>|$)|\[Request interrupted[^\]]*\]/g, ''),
    ),
  );

/** The plan page writes the answer to it, so a paste counts there too when it begins with a yes. It never counts for a push. */
const hasPastedYes = (since) => time.typedIn(input.transcript_path).some(({ at, pasted }) => at >= since && YES.test(pasted));
const YES = /^(?:go|yes|ok|okay|approved?|نعم|[اإ]يه?|تمام|موافق|[اأ]وكي?|[اأ]بد[اأ]|[اأ]عتمد)(?![\p{L}\p{N}])|^Q\d+\s*[:.]/iu;

/** Did the developer say push, in whatever language, after this time? Their last word about it counts, and a question is none. */
const saidPush = (since) =>
  typedAfter(since)
    .filter((text) => PUSH_WORD.test(text) && !/[?؟]\s*$/.test(text))
    .slice(-1)
    .some((text) => !NO_PUSH.test(text));
const PUSH_WORD = /(?<!\p{L})(?:push|pushed|بوش|ارفع(?:ها|ه|وا)?|ادفع(?:ها|ه)?)(?!\p{L})/iu,
  NO_PUSH = /\b(?:not|no|never|don'?t|without|before|until|wait)\b|(?<!\p{L})(?:لا|ما|مو|لين|قبل|بدون|انتظر)(?!\p{L})/iu;

/** Refuses while HEAD needs something. Else it gives the last line of the question. */
function evidence(missing, refs) {
  const accepted = lib.readJson(lib.acceptFile(here, lib.treeOf(here))) ?? {},
    open = [],
    plain = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim(),
    { at: handedOver, planned } = lib.readJson(lib.gateFile(here)) ?? {},
    hasWord = planned > 0 && saidPush(planned); // said once is enough, also before the hand-over
  for (const p of lib.openPoints(here, refs)) {
    if (p.id === 'done' && hasWord) continue;
    const a = accepted[p.id] ?? p,
      words = plain(a?.words ?? ''),
      typed = (text) => plain(text) === words || (words.length >= 10 && plain(text).includes(words));
    if (a?.what === p.what && typedAfter(p.since).some(typed)) open.push(`${p.what} (you wrote: "${a.words}")`);
    else missing.push(`${p.what}. Do: ${p.how}`);
  }
  // At the end of a turn the developer sees the whole hand-over, before a question only its first line.
  if (handedOver && !hasWord && !hasAnswered(handedOver))
    missing.push(
      'the developer has written nothing since the hand-over. Do: end your turn with the last message that `review done` printed, and wait for their word',
    );
  if (missing.length) deny('Not yet:\n' + missing.map((m, i) => `${i + 1}. ${m}`).join('\n'));
  return `${open.length ? 'Still open: ' + open.join('; ') + '.' : 'The check passed and no Blocker or Bug is open.'} ${lib.unreadChange(here)}`;
}

/** Every commit that origin does not have yet. Origin itself is asked, never this clone. */
function outgoing(missing) {
  const urls = run('remote', 'get-url', '--push', '--all', 'origin').trim().split('\n');
  if (urls.length !== 1 || run('ls-remote', '--get-url', urls[0]).trim() !== urls[0])
    deny('origin has more than one push address, or it is rewritten. ' + OWNER);
  const refs = new Map([...run('ls-remote', '--heads', '--tags', urls[0]).matchAll(/^(\S+)\t(.+)$/gm)].map(([, sha, ref]) => [ref, sha]));
  const cut = crypto.randomUUID(), // no file can hold it, so no file can look like the start of a commit
    format = `--format=${cut}1%an <%ae>%n%cn <%ce>${cut}2%B${cut}2`,
    input = lib.onlyIn(here, ['HEAD'], [...refs.values()]);
  const log = lib.git(here, ['log', '--stdin', '--cc', ...DIFF, format], { input, ...left() }),
    [, ...commits] = log.split(cut + '1').map((c) => c.split(cut + '2'));
  for (const [who, message, patch = ''] of commits) {
    if (secrets.isAiName(who)) missing.push("an AI is author or committer of a commit. Do: commit under the developer's own name");
    const faults = secrets.faultsOfText(message, 'a commit message');
    faults.push(...secrets.faultsOfPatch(secrets.readPatch(patch), 'the commits'));
    for (const f of faults) missing.push(f + '. Do: take it out of that commit, not in a later one; change a real secret');
  }
  return { url: urls[0].replace(/\/\/[^/@]*@/, '//'), refs, commits };
}

/** What this push replaces on origin, for the question, and which branches still stand on it. Refuses for a commit of somebody else. */
function replacedBy(branch, there, refs) {
  const { theirs } = lib.onOrigin(here, refs);
  if (theirs.length)
    deny(
      `somebody else has a commit on ${branch}, so it is never rewritten: ${theirs[0].title}. Put the change on top of origin/${branch} as one commit, with the plain push`,
    );
  const others = [...refs]
      .filter(([ref]) => ref.startsWith('refs/heads/') && ref !== 'refs/heads/' + branch)
      .map(([ref, commit]) => ({ name: ref.slice('refs/heads/'.length), commit })),
    tips = others.map((o) => o.commit),
    known = new Set(tips.length ? lib.inClone(here, tips) : []),
    isShared = lib.sharedIn(here),
    shared = others.filter((o) => isShared(o.name)).map((o) => o.commit),
    gone = lib.commitsOnlyIn(here, [there], ['HEAD', ...shared]);
  const old = gone.map((c) => c.id),
    standing = new Set(old.length && known.size ? lib.holding(here, [...known], old) : []),
    // One git for all of them, however many branches stand there.
    names = { input: [...standing].join('\n') + '\n', ...left() },
    who = standing.size ? lib.linesOf(here, ['log', '--no-walk=unsorted', '--format=%H %an', '--stdin'], names) : [],
    author = new Map(who.map((line) => [line.split(' ')[0], line.slice(line.indexOf(' ') + 1)])),
    above = others.filter((o) => standing.has(o.commit)).map((o) => `${o.name} (${author.get(o.commit)})`),
    unseen = others.filter((o) => !known.has(o.commit)).map((o) => o.name);
  return [
    `It replaces ${gone.map((c) => c.title).join('; ') || 'nothing'} on GitHub.`,
    above.length ? `Still built on the old version: ${above.join(', ')}.` : '',
    old.length && unseen.length ? `Not looked at, because this clone does not have them yet (git fetch origin): ${unseen.join(', ')}.` : '',
    `Files that differ between the old and the new version: ${lib.differing(here, there, 'HEAD').join(', ') || 'none'}.`,
  ]
    .filter(Boolean)
    .join(' ');
}

/** `lease`: the commit that the push says it replaces, or nothing for the plain push. */
function judgePush(branch, lease) {
  const current = lib.branchOf(here),
    missing = [];
  if (!current || branch !== current)
    deny(`Only the current branch (${current || 'none is checked out'}) goes out, to its own name. ${PUSH_FORM}`);
  if (lib.sharedIn(here)(branch))
    deny(`${branch} is a shared branch: work goes there through a pull request. Give it its own branch: git switch -c <name>`);
  const asked = '^(push\\.(default|followtags|recursesubmodules)|remote\\.origin\\.(push|mirror))$',
    harmless =
      /^push\.default (?:simple|current|nothing)$|^push\.followtags false$|^push\.recursesubmodules (?:no|check)$|^remote\.origin\.mirror false$/i,
    set = lib.tryGit(here, ['config', '--get-regexp', asked]).split('\n'),
    bad = set.find((l) => l && !harmless.test(l));
  if (bad) deny(`The git setting \`${bad}\` sends this push somewhere else, or sends more than this branch. ${OWNER}`);
  const { url, refs, commits } = outgoing(missing),
    there = refs.get('refs/heads/' + branch);
  if (lease && lease !== there) deny(`origin has ${there ?? 'no commit'} on ${branch} now. Do: git fetch origin, then look what came`);
  // Who put a commit there is known only when this clone saw it come.
  if (there && there !== lib.tryGit(here, ['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + branch]))
    deny(
      `origin has ${there} on ${branch}, and this clone did not see it come. Do: git fetch origin "+refs/heads/${branch}:refs/remotes/origin/${branch}", then look who made it`,
    );
  const onTop = !there || lib.attempt(() => run('merge-base', '--is-ancestor', there, 'HEAD') === '', false),
    replaced = lease || !onTop ? replacedBy(branch, there, refs) : '';
  if (!onTop && !lease) missing.push('this push replaces commits. Do: ' + leaseForm(branch, there));
  const standing = evidence(missing, refs),
    titles = commits.slice(0, 5).map((c) => c[1].trim().split('\n')[0]);
  asks.add(`Push ${branch} to ${url}? ${commits.length} commit(s): ${titles.join('; ')}. ${replaced} ${standing}`);
}

/** The plan has parts, and the text of a pull request does not say first which one it is: what is wrong, or ''. */
function lacksPart(text) {
  const parts = lib.readJson(lib.gateFile(here))?.parts ?? 0,
    part = new RegExp(`^\uFEFF?Part (\\d+) of ${parts}[ \\t]*(?:\\r?\\n|$)`).exec(text)?.[1];
  if (!parts || (part >= 1 && part <= parts)) return '';
  return `the plan has ${parts} parts, so the text file begins with the line \`Part <n> of ${parts}\`. No split? Take the table of the parts out of the plan and keep it again`;
}

/** The commits that this pull request would show, for the question. More than that of this branch and of colleagues is missing. */
function showing(branch, base, refs, missing, isRelease) {
  const commit = refs.get('refs/heads/' + base),
    titles = (commits) => commits.map((c) => c.title).join('; ');
  if (!lib.inClone(here, [commit]).length) {
    missing.push(`this clone does not have the commit that ${base} is on now. Do: git fetch origin`);
    return '';
  }
  const { shown, extra, lower, canMove } = lib.shownIn(here, base, commit, refs);
  if (extra.length) {
    const ways = [
      !isRelease(lower) && `take that branch as the base: gh pr create --base ${lower}`,
      canMove && `move only your own commit: git rebase --onto origin/${base} ${extra[0].id}, then the check and the push`,
    ];
    missing.push(
      `this pull request would also show ${extra.length} commit(s) of ${lower} that ${base} does not have: ${titles(extra)}. Do: ${ways.filter(Boolean).join('. Or ')}`,
    );
  }
  return `It shows ${shown.length} commit(s): ${titles(shown.slice(0, 5))}.`;
}

function judgePr(args) {
  const branch = lib.branchOf(here),
    missing = [];
  let base;
  for (let i = 0; i < args.length; i++) {
    const [, name, value] = /^(--[\w-]+)=([^]*)$/.exec(args[i]) ?? [, args[i]];
    if (/^(?:-B|--base)$/.test(name)) base = value ?? args[++i];
    else if (/^(?:-[tbFlarmp]|--(?:title|body|body-file|label|assignee|reviewer|milestone|project))$/.test(name)) value ?? i++;
    else if (!/^(?:-d|--draft)$/.test(args[i])) deny(`\`${args[i]}\` is not part of a plain pull request. ${PR_FORM}`);
  }
  if (!base || !branch) deny(`The pull request does not say where it goes, or no branch is checked out. ${PR_FORM}`);
  const text = judgeText(args, [], 'the pull request');
  const { url, refs } = outgoing(missing),
    team = ['staging', 'develop', 'dev'].filter((b) => refs.has('refs/heads/' + b)),
    isRelease = (name) => /^(?:prod|production|release(?:[/_-].*)?)$/i.test(name) || (/^(?:main|master)$/i.test(name) && team.length > 0);
  if (!refs.has('refs/heads/' + base)) deny(`There is no branch ${base} on origin. ${PR_FORM}`);
  if (isRelease(base)) deny(`${base} is a release branch. Work goes to the branch of the team: --base ${team[0] ?? '<branch>'}`);
  if (refs.get('refs/heads/' + branch) !== run('rev-parse', 'HEAD').trim())
    missing.push(`origin does not have the last commit of ${branch}. Do: git push -u origin ${branch}`);
  const shows = showing(branch, base, refs, missing, isRelease);
  const lack = lacksPart(text);
  if (lack) missing.push(lack);
  asks.add(`Open a pull request on ${url}: ${branch} into ${base}? ${shows} ${evidence(missing, refs)}`);
}

// One answer:

const say = (output, more) =>
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...output }, ...more }));
const answer = (kind, text) => say({ permissionDecision: kind, permissionDecisionReason: 'Sanad: ' + text });

try {
  if (raw) {
    lib = await import('../scripts/lib.mjs');
    secrets = await import('./secrets.mjs');
    shell = await import('./shell.mjs');
    time = await import('../scripts/time.mjs');
    const powershell = input.tool_name === 'PowerShell',
      { parts, ok } = shell.readCommand(raw, powershell),
      first = parts[0];
    const push = /^git push(?: -u| --set-upstream)? origin (?:HEAD:refs\/heads\/)?([\w./-]+)$/.exec(raw);
    const lease = /^git push --force-with-lease=([\w./-]+):([0-9a-f]{40}|[0-9a-f]{64}) origin \1$/.exec(raw);
    const alone = ok && parts.length === 1 && !first.body && !first.odd.some(Boolean) && !/[&|;]$/.test(raw);
    if (push) judgePush(push[1]);
    else if (lease) judgePush(lease[1], lease[2]);
    else if (alone && first.words.slice(0, 3).join(' ') === 'gh pr create') judgePr(first.words.slice(3));
    else judgeAll(raw, powershell);
  }
  const copies = [];
  for (const [folder, text] of discards)
    try {
      const place = copyAside(folder);
      if (place) copies.push('Sanad: the uncommitted files were copied first: ' + place);
    } catch {
      askLost(text); // no repository, a file that cannot be copied, or too much
    }
  if (asks.size) answer('ask', [...asks, ...copies].join('\n'));
  else if (copies.length) {
    const text = copies.join('\n');
    say({ additionalContext: text }, { systemMessage: text });
  }
} catch (e) {
  if (e.refused) answer('deny', e.refused);
  else if (sends(raw) || /\b(?:git|gh)\b/.test(flat(raw)))
    answer(
      'deny',
      `the guard could not finish (${String(e.message).slice(0, 200)}), so nothing goes out. Try again, then ask the developer.`,
    );
}
