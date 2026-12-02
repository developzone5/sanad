// test-runs.mjs — did this evidence receipt run these tests?
//
// 2026-12-02 (test 7, problem 14): "ready" and the gate took a receipt only when its words were the task's test command,
// word for word, on this computer. A run of the same command on the test machine, and a run of the folders that hold the
// new tests, both passed on the same code and were refused; the tests then ran again here. Accepted now, on the same code:
//   - the same command, here or on the test machine (the receipt says the test machine held the same tree);
//   - a wider run of the same runner in the same folder: its file list holds every named test file (the file, a folder
//     above it, or no list at all), and its output shows each of those files passed.
// Never: a run narrowed by a test name or by any option this file does not know, or a run whose output does not show the
// named files. The caller has already checked that the receipt passed and is for the tree of now.
import fs from 'node:fs';
import path from 'node:path';
import { remoteCommand, testFilters } from './evidence.mjs';
import { markWords, sameCommand, sameFolder } from './sanad.mjs';

const slash = (s) => String(s).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const program = (w) => slash(w).split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

/** The words an ssh spec or receipt runs on the other machine; [] for any other one. */
export function remoteWords(r) { return remoteCommand(r && r.executable, r && r.args)?.words || []; }
// The test machine held the receipt's own tree before and after the run.
const remoteTree = (r) => Boolean(r.remote && r.source && r.source.treeAfter) && r.remote.treeBefore === r.source.treeAfter && r.remote.treeAfter === r.source.treeAfter;

/** The receipt ran exactly `mark`, here or on the test machine. */
export function ranCommand(r, mark) {
  if (sameCommand([r.executable, ...(Array.isArray(r.args) ? r.args : [])], mark)) return true;
  const there = remoteWords(r);
  return there.length > 0 && remoteTree(r) && sameCommand(there, mark);
}

// The folder and the words of the run. On the test machine the folder is read from the line's own `cd <folder> &&`, and
// is told by its place in the repository there.
function runOf(r, top) {
  const there = remoteCommand(r.executable, r.args);
  if (!there) return { words: [r.executable, ...(Array.isArray(r.args) ? r.args : [])].map(String), inFolder: (dir) => sameFolder(r.cwd, dir) };
  if (!remoteTree(r)) return null;
  const cd = /^\s*cd\s+(?:\/d\s+)?("[^"]+"|\S+)\s*&&\s*$/i.exec(there.before);
  if (!cd) return null;
  const at = slash(cd[1].replace(/"/g, '')).toLowerCase(), root = slash(r.remote.repo || '').toLowerCase();
  return { words: there.words, inFolder: (dir) => Boolean(root) && at === slash(path.posix.join(root, slash(path.relative(top, dir)).toLowerCase())) };
}

// The runner and the words before its options, so `npx vitest`, `vitest` and `node …/vitest.mjs` are one. '' = not known here.
function runnerOf(words) {
  const name = program(words[0]), second = slash(words[1] || '');
  if (name === 'node' && /(?:^|\/)node_modules\/vitest\/vitest\.mjs$/i.test(second)) return 'vitest';
  if (name === 'node' && /(?:^|\/)node_modules\/(?:jest|jest-cli)\/bin\/jest(?:\.js)?$/i.test(second)) return 'jest';
  if (name === 'node' && second === '--test') return 'node';
  if (name === 'npx') return /^(?:vitest|jest)$/.test(second) ? second : '';
  if (name === 'vitest' || name === 'jest') return name;
  return name === 'dotnet' && second === 'test' ? 'dotnet' : '';
}
// Options that change what is printed or how fast it runs, never which tests run.
const HARMLESS = /^--(?:reporter=(?:default|verbose)|silent|no-color|color|ci|runInBand|verbose|no-coverage|(?:maxWorkers|minWorkers|pool|testTimeout|hookTimeout)=\S+)$/;
const VITEST_VERBS = /^(?:run|watch|dev)$/;

// { filters, options } of a Vitest, Jest or node --test command: the options with their values, as written.
function parts(words, runner) {
  if (runner === 'node') return { filters: words.slice(2).filter((w) => !w.startsWith('-')), options: words.slice(2).filter((w) => w.startsWith('-')) };
  const at = new Set(testFilters(words, runner));
  const from = program(words[0]) === 'node' || program(words[0]) === 'npx' ? 2 : 1;
  const options = words.slice(from).filter((w, i) => !at.has(i + from) && !(i === 0 && runner === 'vitest' && VITEST_VERBS.test(w)));
  return { filters: [...at].map((i) => words[i]), options };
}
const sameOptions = (a, b) => { const k = (l) => JSON.stringify(l.filter((w) => !HARMLESS.test(w))); return k(a) === k(b); };

// `dotnet test`: the same words but for --filter. The run's filter is none, or every `A|B` part of the named one is in it.
function dotnetCovers(want, got) {
  const read = (words) => {
    const rest = [], filters = [];
    for (let i = 1; i < words.length; i++) {
      const m = /^--filter(?:=(.*))?$/.exec(words[i]);
      if (m) { filters.push(m[1] !== undefined ? m[1] : words[++i] || ''); continue; }
      // Options that pick no test: where the output goes, how it is built or shown.
      if (/^(?:--artifacts-path|--configuration|-c|--verbosity|-v|--logger|-l|--results-directory|--output|-o)$/.test(words[i])) { i++; continue; }
      if (/^(?:--(?:no-build|no-restore|nologo|artifacts-path=.*|configuration=.*|verbosity=.*|logger=.*))$/.test(words[i])) continue;
      rest.push(slash(words[i]));
    }
    return { rest: JSON.stringify(rest), filter: filters.length ? filters.join('&') : '' };
  };
  const w = read(want), g = read(got);
  if (w.rest !== g.rest) return false;
  if (!g.filter || g.filter === w.filter) return true;
  if (!w.filter || /[&()!]/.test(w.filter + g.filter)) return false;
  const clause = (s) => (/[~=]/.test(s) ? s.trim() : `FullyQualifiedName~${s.trim()}`);
  const have = g.filter.split('|').map(clause);
  return w.filter.split('|').map(clause).every((c) => have.includes(c));
}

// The output names the test file on a line that passed (Vitest `✓ src/a.test.ts (3 tests)`, Jest `PASS src/a.test.ts`).
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
// The whole name: a space, `|`, `/` or the start before it; a space, `|` or the end after it. A name may hold spaces and brackets.
function named(line, want) {
  for (let i = line.indexOf(want); i >= 0; i = line.indexOf(want, i + 1)) {
    if ((i === 0 || /[\s|/]/.test(line[i - 1])) && (i + want.length === line.length || /[\s|]/.test(line[i + want.length]))) return true;
  }
  return false;
}
function showsPassed(log, file) {
  const want = slash(file);
  return log.replace(ANSI, '').split(/\r?\n/).some((l) => /^\s*(?:✓|√|PASS\b)/.test(l) && named(slash(l), want) && !/\b0 tests?\b/.test(l));
}

// `node …/npm/bin/npx-cli.js vitest run` is `npx vitest run`: specs.mjs writes it so on Windows.
const plainWords = (words) => {
  const m = program(words[0] || '') === 'node' && /(?:^|\/)npm\/bin\/(npm|npx)-cli\.js$/i.exec(slash(words[1] || ''));
  return m ? [m[1].toLowerCase(), ...words.slice(2)] : words;
};

/** The receipt ran the tests of `side` ({ test: the test command, cwd: its folder }): the same command or a wider one. */
export function ranTests(r, side, top) {
  const exact = [r.executable, ...(Array.isArray(r.args) ? r.args : [])];
  if (sameCommand(exact, side.test) && sameFolder(r.cwd, side.cwd)) return true;
  const run = runOf(r, top), want = plainWords(markWords(side.test));
  if (!run || !want.length || !run.inFolder(path.resolve(top, String(side.cwd || '.')))) return false;
  if (sameCommand(run.words, side.test)) return true;
  run.words = plainWords(run.words);
  // `npm test` holds `npm test -- a.test.ts`: the same script, and the output shows each named file passed.
  const script = (w) => { const m = /^(npm|pnpm|yarn)$/.test(program(w[0])) ? w.indexOf('--') : -2; return m === -2 ? null : { head: (m < 0 ? w : w.slice(0, m)).slice(1).join(' '), tail: m < 0 ? [] : w.slice(m + 1) }; };
  const ws = script(want), gs = script(run.words);
  if (ws && gs && ws.head === gs.head && !gs.tail.length && ws.tail.length && ws.tail.every((x) => !x.startsWith('-'))) {
    const said = readText(r.stdout || '') + '\n' + readText(r.stderr || '');
    return ws.tail.every((x) => showsPassed(said, x));
  }
  const runner = runnerOf(want);
  if (!runner || runnerOf(run.words) !== runner) return false;
  const log = readText(r.stdout || '') + '\n' + readText(r.stderr || '');
  if (runner === 'dotnet') return dotnetCovers(want, run.words) && /\bPassed:\s*[1-9]/.test(log);
  const w = parts(want, runner), g = parts(run.words, runner);
  if (!sameOptions(w.options, g.options)) return false;
  if (!w.filters.length) return !g.filters.length;
  // node --test runs exactly the files it names and fails on one that is missing.
  if (runner === 'node') return w.filters.every((f) => g.filters.some((x) => slash(x) === slash(f)));
  const holds = (f, x) => slash(f) === slash(x) || slash(f).startsWith(slash(x) + '/');
  return w.filters.every((f) => (!g.filters.length || g.filters.some((x) => holds(f, x))) && showsPassed(log, f));
}
