// second-pc-run.mjs — one evidence check of a session with no task, on the second PC; and what is certainly missing there.
//
// 2026-12-22 (owner, 1.6.5): "The owner's own session without a task also uses it for Sanad's heavy tools (evidence, ...). ... If
// the tests need a database, a service or an env file that is missing there, run that part on this PC and say in one line what is
// missing. Same code on both sides: the tree check stays, and a result from another tree never counts."
// A task's specs name the second PC themselves (specs.mjs, written by sanad.mjs next). With no task nobody wrote one, so
// evidence.mjs hands its plain spec here first (placeFirst): the same command for the task folder there (specs.mjs specFor),
// its code sent by remote-sync.sh, and this PC's command kept as `here`. The receipt stays where the spec puts it.
// Only what is certain goes: a runner Sanad knows, words the shell there reads as they are, and no file that only this PC has.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readySecondPc } from './second-pc.mjs';
import { secretIn } from './secret-words.mjs';
import { savedAddresses } from '../../skills/gate/scripts/saved-address.mjs';
import { commandFor } from '../../skills/gate/scripts/win-command.mjs';
import { specFor } from '../../skills/gate/scripts/specs.mjs';

const RUNNERS = /^(?:node|npm|npx|pnpm|yarn|dotnet)$/;
const SYNC_MS = 20 * 60 * 1000;
const flat = (p) => String(p || '').replace(/\\/g, '/');
const nameOfProgram = (p) => flat(p).split('/').pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const ignored = (cwd, file) => { try { execFileSync('git', ['check-ignore', '-q', '--', file], { cwd, windowsHide: true, stdio: 'ignore' }); return true; } catch { return false; } };

/** The spec's command as words for the second PC, or { why } when it stays here. `top`, `cwd`: this PC's folders. */
export function wordsThere(spec, top, cwd) {
  let words = [spec.executable, ...(spec.args || [])];
  // npm and npx through their own script with Node (specs.mjs writes them so on Windows) are npm and npx again.
  const cli = nameOfProgram(words[0]) === 'node' && /(?:^|\/)npm\/bin\/(npm|npx)-cli\.js$/.exec(flat(words[1]));
  if (cli) words = [cli[1], ...words.slice(2)];
  const program = nameOfProgram(words[0]);
  if (!RUNNERS.test(program)) return { why: `${program || 'the command'} is no runner Sanad sends there` };
  if (Array.isArray(spec.secrets) && spec.secrets.length) return { why: 'the check names secret values, which are never sent' };
  const secret = secretIn(words);
  if (secret) return { why: secret };
  const out = [program];
  for (const word of words.slice(1)) {
    const eq = word.startsWith('-') ? word.indexOf('=') + 1 : 0;
    const value = word.slice(eq);
    const full = path.isAbsolute(value) && (/^[A-Za-z]:[\\/]/.test(value) || fs.existsSync(value));
    const at = full ? path.resolve(value) : path.resolve(cwd, value);
    const rel = path.relative(top, at);
    const inside = rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    if (full && !inside) return { why: `${value} is only on this PC` };
    // A file the command names that git ignores is never sent (an env file, a build's output). Packages are installed there.
    if (value && inside && !/(^|\/)node_modules(\/|$)/.test(flat(rel)) && fs.existsSync(at) && ignored(top, at)) return { why: `${flat(rel)} is only on this PC (git ignores it, so it is never copied)` };
    const short = flat(path.relative(cwd, at)) || '.';
    // 2026-12-22 (review of 1.6.5): a whole path that became a bare word was read as another thing there: a file named
    // `--version` as an option, one named `test` as a command. 2026-12-22 (third review of 1.6.5): and `--require` or `--import`
    // of `setup.cjs`, without its folder, is the name of a package. Every such path keeps a folder in front.
    out.push(full ? word.slice(0, eq) + (/^\.\.?(?:\/|$)/.test(short) ? '' : './') + short : word);
  }
  return { words: out };
}

/**
 * 2026-12-22 (review of 1.6.5): whether the command a spec keeps for this PC (`here`) is the one its line runs there. The line is
 * made again from `here` as specs.mjs makes it, and must be the same text (quotes round a plain word, and the slashes of its
 * folder, are the same text); any other spelling is not certain. A spec with another command under `here` passed on this PC in
 * place of the check that failed there. 2026-12-22 (third review of 1.6.5): the repository was read from `here` alone, so the
 * same command of another repository was "the same": both must stand in one work folder.
 */
export function sameCheck(spec, remote) {
  const plainLine = (line) => String(line).replace(/(^|\s)(["'])([A-Za-z0-9_/\\.:=,@+~-]+)\2(?=\s|$)/g, '$1$3').replace(/^cd \/d ("[^"]*"|\S+)/, (cd) => 'cd /d' + cd.slice(5).replace(/\//g, '\\'));
  try {
    const topOf = (dir) => fs.realpathSync.native(git(dir, ['rev-parse', '--show-toplevel']));
    const here = spec.here, cwd = fs.realpathSync.native(here.cwd || spec.cwd), top = topOf(cwd);
    if (topOf(spec.cwd) !== top) return false;
    const plain = [here.executable, ...here.args], known = wordsThere({ executable: here.executable, args: here.args }, top, cwd).words;
    const line = plainLine(spec.args.at(-1));
    return [plain, known].some((words) => {
      const there = words && specFor({ words, cwd, top, outputRoot: '', machine: { host: remote.host, repo: remote.repo } });
      return Boolean(there && there.here) && plainLine(there.args.at(-1)) === line;
    });
  } catch { return false; }
}

function sync(top) {
  return new Promise((resolve) => {
    void (async () => {
      const { gitBash, bashEnv } = await import('../../skills/gate/scripts/git-bash.mjs');
      const script = path.join(process.env.SANAD_REMOTE_DIR || path.dirname(fileURLToPath(import.meta.url)), 'remote-sync.sh');
      let out = '';
      const child = spawn(gitBash().exe, [script], { cwd: top, env: bashEnv(), windowsHide: true, timeout: SYNC_MS, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
      child.on('error', (e) => resolve({ code: 1, out: out || String(e.code) }));
      child.on('close', (code) => resolve({ code, out }));
    })().catch((e) => resolve({ code: 1, out: String(e.message) }));
  });
}

// 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): a run that goes by a saved address holds it in its ssh
// words, and ssh prints it. The evidence helper masks what `secrets` names, in its record, its notes and its logs.
function noAddress(chosen) {
  const spec = chosen && chosen.spec;
  if (!spec || nameOfProgram(spec.executable) !== 'ssh' || !Array.isArray(spec.args) || !spec.cwd) return chosen;
  const addresses = savedAddresses(spec.cwd).filter((a) => !spec.args.includes(a));   // one that is the host's own name stays
  return addresses.length ? { ...chosen, spec: { ...spec, secrets: [...(Array.isArray(spec.secrets) ? spec.secrets : []), ...addresses] } } : chosen;
}

/**
 * Where a check goes (evidence.mjs placeSpec's answer). `place`: placeSpec itself. Any spec but a plain one of the owner's own
 * session with no task goes straight to it. `ready` and `send` are the tests' stand-ins.
 */
export async function placeFirst(input, { say, place, ready = readySecondPc, send = sync }) {
  const asBefore = async () => noAddress(await place(input, { say }));
  let top = '', cwd = '', pc = null;
  try {
    if (!input || typeof input.executable !== 'string' || nameOfProgram(input.executable) === 'ssh' || (input.args || []).some((a) => typeof a !== 'string')) return asBefore();
    top = fs.realpathSync.native(git(input.cwd, ['rev-parse', '--show-toplevel'])); cwd = fs.realpathSync.native(input.cwd);
    const { taskDirOf } = await import('../../skills/gate/scripts/notes-dir.mjs');
    // A task's plain spec stays here, as before: its own steps send what goes there.
    if (taskDirOf(top)) return asBefore();
    pc = await ready(top, { say });
  } catch { return asBefore(); }
  if (!pc.on || pc.by !== 'default' || !pc.folder) return asBefore();
  const stay = (why) => { say(`SECOND PC: this check runs on this PC — ${why}`); return { spec: input, placed: `this PC — ${why}`, fellBack: true }; };
  const w = wordsThere(input, top, cwd);
  if (w.why) return stay(w.why);
  const sent = specFor({ words: w.words, cwd, top, outputRoot: input.outputRoot, machine: { host: pc.host, repo: pc.folder } });
  if (nameOfProgram(sent.executable) !== 'ssh') return stay('a word of the command would change in the shell there');
  const spec = { ...input, executable: sent.executable, args: sent.args, here: { executable: input.executable, args: input.args || [], cwd: input.cwd } };
  const chosen = noAddress(await place(spec, { say }));
  say(`PLACED: ${chosen.placed || 'here'}`);
  if (chosen.stop || nameOfProgram(chosen.spec.executable) !== 'ssh') return chosen;
  const r = await send(top);
  if (/^SYNCED /m.test(r.out) && r.code === 0) return chosen;
  const line = (r.out.split(/\r?\n/).find((l) => /^(?:REMOTE|NO-REMOTE|FAILED)/.test(l)) || 'the copy gave no answer').trim();
  // Off, not there, or its folder in use by another check: nothing was sent, and this PC runs it.
  if (/^(?:REMOTE-DOWN|NO-REMOTE|REMOTE-BUSY)\b/.test(line)) return stay(line);
  // 1.6.4 item 2: a copy that failed stops the run, here and there.
  say(`STOPPED: the copy to ${pc.host} failed, so this check did not start there or here (${line})`);
  return { spec: input, placed: `nowhere — ${line}`, fellBack: false, stop: line };
}

// ---- a run that failed there ----

const ssh = (spec, line) => {
  const how = commandFor([spec.executable, ...spec.args.slice(0, -1), line]);
  const r = spawnSync(how.file, how.args, { encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'], ...(how.verbatim ? { windowsVerbatimArguments: true } : {}) });
  return { code: r.error ? null : r.status, out: String(r.stdout || '') };
};
const listensHere = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  const end = (yes) => { s.destroy(); resolve(yes); };
  s.setTimeout(2000, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false));
});
// Whether a file is there: true, false, or null when the machine did not say it plainly.
function fileThere(spec, remote, file, asks) {
  const at = `${flat(remote.repo).replace(/\/+$/, '')}/${file}`, windows = /^[A-Za-z]:\//.test(at);
  if (!/^(?:[A-Za-z]:)?\//.test(at) || /["'%&|<>^`$\r\n]/.test(at)) return null;
  const said = asks(spec, windows ? `if exist "${at.replace(/\//g, '\\')}" (echo THERE) else (echo NOT-THERE)` : `if [ -e '${at}' ]; then echo THERE; else echo NOT-THERE; fi`);
  const word = said.code === 0 ? String(said.out).trim() : '';
  return word === 'THERE' ? true : word === 'NOT-THERE' ? false : null;
}
// A line that says something is not there, and one that says a connection got no answer.
const NOT_GIVEN = /\b(?:not (?:set|defined|found|given|provided|configured)|must be set|missing|required|undefined|ENOENT|no such file|cannot find|could not find|does not exist)\b/i;
const NO_SERVICE = /ECONNREFUSED|\brefused\b|\b(?:unable|failed) to connect\b|\b(?:can't|cannot|could not) connect\b|network-related/i;
// A line that names the thing and is no failure: a warning about something the run can do without.
const NO_MATTER = /\b(?:warn(?:ing)?|optional|deprecated|skip(?:ped|ping)?|default(?:s|ing)?|fall(?:s|ing)? ?back|ignor(?:ed|ing))\b/i;
// What a line that speaks of a failure holds.
const SIGN = /\berrors?\b|\w(?:Error|Exception)\b|\bfail|\bfatal\b|\bpanic|\btraceback\b|\bunhandled\b|\buncaught\b|\btimed? ?out\b|\brefused\b|\bdenied\b|\bkilled\b|\bcannot\b|\bunable\b|is not recognized|\[FAIL\]|\bnot ok\b|[✖✗✘✕×●]/i;
// Lines that speak of a failure and name none: a test that passed, a count, a heading, a runner's word that its command failed, a
// place in the code, a field of an error already named.
const SAYS_NOTHING = [/^\s*(?:[✔✓√○↓﹣]|ok \d|▶|Passed\b|# Subtest)/, /^\s*(?:ℹ|#)\s*(?:fail|errors?)\s+\d+$/i, /^\s*✖ failing tests:$/,
  /^\s*(?:Tests?|Test Suites|Test Files|Snapshots):?\s.*\d+ (?:failed|passed|total)/, /^[\s⎯]*(?:Failed (?:Tests|Suites) \d+|FAIL\s+\S+(?:\s+(?:\([\d.]+ m?s\)|\[ \S+ \]))?)[\s⎯]*$/, /^\s*\d+ (?:failing|failed)$/, /^\s*❯ .*\d+ failed/,
  /^\s*Failed!\s+-\s+Failed:/, /^\s*Failed:\s+\d+$/, /^\s*Test Run Failed\.$/, /^\s*Error Message:$/,
  /^npm (?:error|ERR!)\s*(?:$|code (?:\d+|ELIFECYCLE)$|errno \d+$|path\b|workspace\b|location\b|command\b|Lifecycle script\b|Exit status \d+$|Test failed\b|A complete log\b|[A-Za-z]:\\)/, /^\s*ELIFECYCLE\b.*Command failed/, /^error Command failed with exit code \d+\.$/,
  /^\s+at\s/, /^test at /, /^\s*\S+:\d+$/, /^\s*(?:failureType|code|errno|syscall|address|port|location|stack|exitCode|signal):/, /^\s*\[errors\]: \[$/, /^\s*(?:\[cause\]: )?(?:Aggregate)?Error \[ECONNREFUSED\]:?\s*\{?$/, /^\s*TypeError: fetch failed$/,/^Emitted 'error' event/];
// The name of a test that failed, as the runners print it. One test is printed more than once.
const FAILED_TEST = /^\s*(?:[✖✗✘✕×●]\s+|not ok \d+(?: -)?\s+|FAIL\s+(?=.* > )|Failed\s+(?=\S.*\[[^\]]*m?s\]$)|\[xUnit\.net [\d:.]+\]\s+(?=.*\[FAIL\]$)|(?=\d+\)\s))(.+)$/;
// The whole name, part by part (file, groups, title), or the number a runner gives it.
const testName = (text) => (/^\d+\)/.exec(text)?.slice(0, 1) || text.replace(/\s*(?:\(\d[^()]*m?s\)|\d+ ?m?s|\[[^\]]*m?s\]|\[FAIL\]|\{)\s*$/, '').split(/ [>›] /).map((s) => s.trim()));
const endsIn = (whole, part) => part.length <= whole.length && part.every((s, k) => s === whole[whole.length - part.length + k]);
// A line that names a failed test and has the reason of that very test under it; the other ones may only list it.
const WITH_REASON = /^\s*(?:not ok\b|●|FAIL\s|Failed\s)/, SAME_REASON = /^\s*FAIL\s/;
// How many tests failed, in the words of each runner.
const HOW_MANY = /^\s*(?:(?:ℹ|#)\s*fail\s+(\d+)$|Tests:?\s+(\d+) failed\b|Failed!\s+-\s+Failed:\s+(\d+)|Failed:\s+(\d+)$|(\d+) (?:failing|failed)$)/;
// Stands between the two outputs of a run: what the second one says is not the reason of the last test of the first.
const OTHER_STREAM = '\0';
/**
 * 2026-12-22 (third review of 1.6.5): a warning that an optional setting is missing stood beside another error, and the run here
 * replaced that failure. True only when the missing thing explains the whole failure: each line that speaks of a failure names
 * it, and each test that failed has such a line of its own. Everything else is not certain, and the failure stays.
 * 2026-12-23 (last read of 1.6.5): two tests of one title in different groups counted as one, and the reason of the first hid the
 * failure of the second. Each place where a runner says why a test failed answers for itself now; a line that only lists a test
 * is answered by those with its whole name; and there are never fewer tests than the runner counted.
 */
export function explainsAll(lines, names) {
  const told = [], listed = [];   // the tests with their own reason under them, and the ones a line only lists
  let now = null, shared = false, hits = 0, sinceTest = 0, crashes = 0, failed = 0;
  // Node's runner says why a test failed under its heading only: a line after the test's short line belongs to no test.
  const headings = lines.flatMap((l, i) => (/^\s*✖ failing tests:$/.test(l) ? [i] : [])), reasons = headings.length ? headings[0] : -1;
  if (headings.length > 1) return false;   // two runs in one output: the short lines of one are not told from the other's
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l === OTHER_STREAM) { now = null; shared = false; sinceTest = 0; continue; }
    // A line of the source and the mark under it: the text of the code, not what happened.
    if (/^\s*[\^~]+\s*$/.test(lines[i + 1] || '')) continue;
    if (i === reasons) { now = null; continue; }
    const count = HOW_MANY.exec(l);
    if (count) failed += Number(count.slice(1).find(Boolean));
    // A program that ended on its error, before the runner names the file it was.
    if (/^Node\.js v\d/.test(l)) { if (sinceTest) crashes++; sinceTest = 0; now = null; continue; }
    if (now && /^\s*(?:error: )?'\d+ subtests? failed'/.test(l)) { now.named = true; continue; }   // its tests answer for it
    if (now && /^\s*(?:error: )?'test failed'/.test(l)) { now.file = true; continue; }
    const test = SAYS_NOTHING[0].test(l) ? null : FAILED_TEST.exec(l);
    // Vitest puts the names of tests that failed on one same error right under each other, and the error under the last one.
    const above = shared ? now : null;
    if (l.trim()) shared = Boolean(test) && SAME_REASON.test(l);
    if (test) {
      const name = testName(test[1]), own = WITH_REASON.test(l) || (reasons >= 0 && i > reasons);
      let t = !own && /^\d+\)$/.test(name[0]) ? listed.find((x) => x.name[0] === name[0]) : null;   // a number is printed twice
      if (!t) { t = { name, named: false, file: false, above: false }; (own ? told : listed).push(t); }
      if (own && above && SAME_REASON.test(l)) above.above = true;
      now = i > reasons ? t : null; sinceTest = 0;
      continue;
    }
    if (names(l) && !SAYS_NOTHING[0].test(l)) { hits++; sinceTest++; if (now) now.named = true; continue; }
    if (SIGN.test(l) && !SAYS_NOTHING.some((re) => re.test(l))) return false;
  }
  // One with another name right under it has its reason beside its own listing.
  for (const t of told.filter((x) => x.above && !x.named)) { const at = listed.filter((x) => endsIn(t.name, x.name)); t.named = at.length > 0 && at.every((x) => x.named); }
  const alone = listed.filter((x) => !told.some((t) => endsIn(t.name, x.name)));
  const rest = [...told, ...alone].filter((t) => !t.named);
  return hits > 0 && failed <= (told.length + alone.length || 1) && rest.length <= crashes && rest.every((t) => t.file);
}
/**
 * What this check needs, has here and certainly lacks there, or ''. The run's output only points at a thing; a look at both PCs
 * decides, and "not certain" leaves the failure as it is. The caller then runs the check here on the same code, so a test
 * that really fails still fails. `asks` and `listens` are the tests' stand-ins.
 * 2026-12-22 (review of 1.6.5): the word `process.env` in a failed assertion was read as the file `.env`, nobody looked
 * whether the file is there, and the run here replaced the failure. Only the plain case counts now: a line that says the thing
 * itself is not given or does not answer, no failed assertion anywhere in the output, a look there that says so, a `here`
 * that is the same check, and no other failure beside it (explainsAll). Otherwise the failure stays, and `say` gets one line when
 * the output points at such a thing.
 */
export async function missingThere(spec, result, { asks = ssh, listens = listensHere, say = () => {} } = {}) {
  try {
    if (!spec.here || !result.remote || !Number.isInteger(result.nativeExitCode) || result.nativeExitCode === 0 || result.nativeExitCode === 255) return '';
    // A run whose code was not the code here (or changed there) says nothing about a missing thing.
    if (result.reason) return '';
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
    // The lines a runner quotes from the source ("> 12 | …") are the test's text, not what happened.
    const lines = [read(result.stdout), OTHER_STREAM, read(result.stderr)].join('\n').split(/\r?\n/).map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')).filter((l) => !/^\s*>?\s*\d+\s*\|/.test(l));
    const host = result.remote.host, cwd = spec.here.cwd || spec.cwd, top = git(cwd, ['rev-parse', '--show-toplevel']);
    const asserted = lines.some((l) => /assert|\bexpected\b|\bexpect\(/i.test(l));
    const stays = (what, why) => { say(`SECOND PC: the failure on ${host} stays the result. Its output names ${what}, but ${why}. If the check needs it, make it available on ${host}, or say "not on ${host}", and run the check again`); return ''; };
    // Each thing that is certainly missing there: { what, text, names(line) }. All of them together must explain the failure.
    const missing = [];
    // An env file that git ignores is here and never there; it counts when a line says that it, or one of its variables, is not given.
    let unsure = '';
    for (const dir of [...new Set([path.resolve(cwd), path.resolve(top)])]) {
      for (const f of fs.readdirSync(dir).filter((n) => /^\.env(?:\.|$)/.test(n) && !/\.(?:example|template|sample)$/.test(n))) {
        if (!ignored(top, path.join(dir, f))) continue;
        const names = [...read(path.join(dir, f)).matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w{2,})\s*=/gm)].map((m) => m[1]);
        const named = [new RegExp(`(?<![\\w.$)\\]}])${f.replace(/[^\w]/g, '\\$&')}(?![\\w-]|\\.\\w)`), ...names.map((n) => new RegExp(`(?<!\\w)${n}(?!\\w)`))];
        const hits = lines.filter((l) => named.some((re) => re.test(l))), says = (l) => named.some((re) => re.test(l)) && NOT_GIVEN.test(l) && !NO_MATTER.test(l);
        if (!hits.length) continue;
        if (!hits.some(says)) { unsure ||= f; continue; }
        const there = asserted ? null : fileThere(spec, result.remote, flat(path.relative(path.resolve(top), path.join(dir, f))), asks);
        if (there === true) continue;
        if (there === null && !asserted) return stays(f, `${host} did not say whether the file is there`);
        missing.push({ what: f, text: `${f} is not on ${host} (an env file is never copied)`, names: says });
      }
    }
    const program = nameOfProgram(spec.here.executable);
    const word = /'([\w.-]+)' is not recognized as an internal or external command/.exec(lines.join('\n'));
    if (word && asks(spec, `where ${word[1]}`).code === 1) missing.push({ what: word[1], text: `${word[1]} is not installed on ${host}${word[1] === program ? '' : ', and the check starts it'}`, names: (l) => l.includes(word[0]) });
    const ports = [...new Set([...lines.filter((l) => NO_SERVICE.test(l)).join('\n').matchAll(/(?:localhost|127\.0\.0\.1|::1\]?)[:,]\s?(\d{2,5})\b/g)].map((m) => Number(m[1])))].filter((p) => p > 0 && p < 65536).slice(0, 5);
    if (ports.length) {
      const table = asks(spec, 'netstat -an');
      if (table.code === 0 && /LISTENING/.test(table.out)) {
        for (const p of ports) {
          if (new RegExp(`:${p}\\s+\\S+\\s+LISTENING`).test(table.out) || !await listens(p)) continue;
          // The driver's inner error says "actively refused" and no port; it stands under the line that names the port.
          const at = new RegExp(`(?:localhost|127\\.0\\.0\\.1|::1\\]?)[:,]\\s?${p}\\b`);
          missing.push({ what: `port ${p}`, text: `the service on port ${p} answers on this PC and is not running on ${host}`, names: (l) => NO_SERVICE.test(l) && at.test(l), beside: /actively refused|connection refused/i });
        }
      }
    }
    if (missing.length) {
      const what = missing.map((m) => m.what).join(' and ');
      if (asserted) return stays(what, 'a test there also failed an assertion');
      if (!sameCheck(spec, result.remote)) return stays(what, 'the command this check keeps for this PC is not the same one');
      const names = (l) => missing.some((m) => m.names(l));
      if (!explainsAll(lines.filter((l) => names(l) || !missing.some((m) => m.beside?.test(l) && !/:\d{2,5}\b/.test(l))), names)) return stays(what, 'that does not explain every failure in it');
      return missing.map((m) => m.text).join('; ');
    }
    return unsure ? stays(unsure, 'no line says that it is missing') : '';
  } catch { return ''; }
}
