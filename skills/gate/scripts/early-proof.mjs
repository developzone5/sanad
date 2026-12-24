// early-proof.mjs — the whole proof (red-proof.mjs --breaks) never starts before the task's last re-check has started.
//
// 2026-12-22 (owner, 1.6.5 addition U): "Item C still refuses the full proof before and during the first review round. It
// allows it from the moment the last re-check starts, on the same commit." The rule is finalsMayStart in steps.mjs now (with
// nothing to fix there is no re-check: then the first review must have passed). Anything not certain is refused, with why.
//
// 2026-12-22 (owner, 1.6.5 addition): "The long proof cannot start early by hand. Today only text says so: in the trial a
// whole --breaks proof was started by hand before any review and waited on for 28 minutes. When red-proof.mjs is run with
// --breaks in a work tree that has an active Sanad task whose last review has not passed (the same facts as reviewPassed in
// steps.mjs, 'go quick' included), it runs nothing, says why in one line and prints the exact --red-check command to run
// instead."
//
// red-proof.mjs asks this file before anything else, in a process of its own: sanad.mjs reaches red-proof.mjs through its own
// imports, so an import of it from inside the running proof would wait for itself. The facts come from the reader `sanad.mjs
// next` uses (nextFacts) and the answer from the rule its steps use (finalsMayStart), so the round's own proof, which starts
// only once that rule holds, is never refused.
//
// What counts as an active task: the work tree's own task pointer (notes-dir.mjs) with its task.json.
//   - No pointer, a notes folder that is gone, or a pointer to another work tree's task: no task here, the proof runs.
//   - Sanad switched off by the owner's own typed words (sanad-off.cjs): it steps aside.
//   - A task that is over (the commit its last review read is in its base branch, by a merge or a squash): the proof runs.
//   - A record that cannot be read: not known, so the safe side, refused. The printed `start` line writes the record again
//     (a task.json that is no JSON is kept aside first, notes-dir.mjs writeTask), on the base the proof named with --base.
// The second PC gets a copy of red-proof.mjs and what it imports, never this file: the PC that asked has checked already. Only
// that copy, by its own folder there, may run without this file (red-proof.mjs earlyProofLines).
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const LIB = '../../../hooks/lib/sanad-off.cjs';
const slash = (p) => String(p).replace(/\\/g, '/');
const firstLine = (e) => String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 200);

// The proof's options the red check takes too, with a value and without one. --breaks, --changed-since, --strict-tests,
// --fresh, --show-remote, --plan and --result belong to the whole proof or to one mode of it, so they are left out.
const WITH_VALUE = ['--repo', '--base', '--old', '--files', '--round', '--cwd', '--log', '--parallel', '--timeout-min', '--test-env', '--at'];
const ALONE = ['--local'];

/**
 * The red check of a typed proof: { options, command, repo } with the options as typed and `missing` naming what the red check
 * needs and the proof did not give. `repo`: the folder the proof itself runs in.
 * 2026-12-22 (third read of 1.6.5): read as red-proof.mjs `opt` reads them: the first place of a name, and the word after it.
 * This took an option's name for the value of the one before (`--log --repo C:/work/task`), so it asked about the current
 * folder while the proof ran in the task's. A value that is itself an option is left out of the printed line.
 */
export function redCheckOf(argv) {
  const dash = argv.indexOf('--');
  const opts = dash >= 0 ? argv.slice(0, dash) : argv, command = dash >= 0 ? argv.slice(dash + 1) : [];
  const opt = (name) => { const i = opts.indexOf(name); return i >= 0 ? opts[i + 1] : undefined; };
  const options = new Map();
  for (const name of new Set(opts)) {
    if (WITH_VALUE.includes(name) && opt(name) && !opt(name).startsWith('--')) options.set(name, opt(name));
    else if (ALONE.includes(name)) options.set(name, null);
  }
  return { options, command, repo: opt('--repo'), missing: ['--old', '--files'].filter((n) => !options.has(n)) };
}

/**
 * That red check as one shell line. `quote`: steps.mjs q (Git Bash and PowerShell read it alike). In Git Bash on Windows a
 * word such as /c is rewritten to a path unless it is typed //c (red-proof.mjs says the same), so it is printed that way.
 */
export function redCheckLine({ options, command }, { script, quote, gitBash = process.platform === 'win32' && Boolean(process.env.MSYSTEM) }) {
  const words = [];
  for (const [name, value] of options) words.push(name, ...(value === null ? [] : [quote(value)]));
  const typed = (w) => quote(gitBash && /^\/[^/]+$/.test(w) ? `/${w}` : w);
  return ['node', quote(slash(script)), ...words, '--then-green', '--red-check', ...(command.length ? ['--', ...command.map(typed)] : [])].join(' ');
}

const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { return ''; } };

// A proof of breaks alone names no --old and no --files; the red check needs both: the task's base, then the fix files of the
// side whose test command this is (else of every side), else the product files the change touched.
async function fillIn(red, { top, f }) {
  if (!red.missing.length) return;
  const { defaultBase } = await import('./proof-record.mjs');
  const { isTestCode } = await import('./red-proof.mjs');
  if (!red.options.has('--old')) red.options.set('--old', (f && (f.printBase || f.base)) || red.options.get('--base') || defaultBase(top));
  if (red.options.has('--files')) return;
  const sides = (f && f.task && Array.isArray(f.task.sides) ? f.task.sides : []).filter((s) => s && Array.isArray(s.fixFiles) && s.fixFiles.length);
  const same = sides.filter((s) => JSON.stringify(s.testCommand) === JSON.stringify(red.command));
  const from = git(top, ['merge-base', red.options.get('--old'), 'HEAD']).trim() || red.options.get('--old');
  const named = (same.length ? same : sides).flatMap((s) => s.fixFiles);
  const files = named.length ? named : git(top, ['diff', '--name-only', '-z', from, '--']).split('\0').filter((x) => x && !isTestCode(x));
  if (files.length) red.options.set('--files', [...new Set(files)].join(','));
}

/**
 * Why this whole proof may not start, as the lines red-proof.mjs says; [] when it may. `argv`: red-proof.mjs's own arguments.
 * The words of a passed run never stand in these lines, and red-proof.mjs ends them with its own "nothing ran" line, exit 2.
 */
export async function earlyProof(argv, { env = process.env } = {}) {
  const red = redCheckOf(argv);
  const repo = path.resolve(red.repo || '.');
  const { taskDirOf, readTask } = await import('./notes-dir.mjs');
  let notes = '', unread = '', f = null;
  try { notes = taskDirOf(repo); if (notes && !readTask(notes)) notes = ''; }
  catch (e) { if (e && e.code === 'other-task') return []; unread = firstLine(e); }
  if (!notes && !unread) return [];
  // The owner's own typed "do not use Sanad" (this session or this project): the hook of his message wrote it.
  try { if (createRequire(import.meta.url)(LIB).isOff({ session_id: env.CLAUDE_CODE_SESSION_ID, cwd: repo, env }).off === true) return []; } catch { /* not known: on */ }
  const { finalsMayStart, reviewWait, GATE_DIR, q } = await import('./steps.mjs');
  if (!unread) {
    try {
      const { nextFacts } = await import('./sanad.mjs');
      // 2026-12-22 (third read of 1.6.5): only read: this question lowered the saved review size of the task it refused.
      f = await nextFacts({ repo, notes, save: false });
      if (finalsMayStart(f)) return [];
      const { mergedInto } = await import('./worktree-clean.mjs');
      if (f.lastPin && f.lastPin.commit && mergedInto(f.top, f.lastPin.commit, f.base)) return [];
    } catch (e) { unread = firstLine(e); f = null; }
  }
  await fillIn(red, { top: f ? f.top : repo, f });
  const sanad = `node ${q(`${GATE_DIR}/sanad.mjs`)}`, at = q(slash(f ? f.top : repo));
  const folder = notes ? q(slash(notes)) : '<the task\'s notes folder>';
  const why = unread ? `the record of this work tree's Sanad task cannot be read (${unread}), so it is not known that its last review started` : reviewWait(f);
  return [
    `RED-PROOF: NOT STARTED — the whole proof (--breaks) waits for the last review of the task here: ${why}. It runs once, on the final commit, from the moment its last re-check starts (with nothing to fix: once the first review has passed). Run the red check now:`,
    `  ${redCheckLine(red, { script: path.join(GATE_DIR, 'red-proof.mjs'), quote: q })}`,
    ...(red.options.has('--files') ? [] : ['RED-PROOF: no product file has changed yet, so that command still needs --files <the files of the fix, a,b>.']),
    unread
      ? `RED-PROOF: to go on, write the task's record again: ${sanad} start --repo ${at} --notes ${folder}${red.options.has('--base') ? ` --base ${q(red.options.get('--base'))}` : ''} — or, when that task is over, the owner types "do not use Sanad in this project".`
      : `RED-PROOF: what is due now: ${sanad} next --repo ${at}. The task's notes: ${folder}; a task whose reviewed commit is merged holds nothing, and for one that is over without a merge the owner types "do not use Sanad in this project".`,
  ];
}
