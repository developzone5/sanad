#!/usr/bin/env node
// chores.mjs — the brief of the fast worker that runs the task's routine commands.
//
// 2026-11-30 (owner, part D task 1; test 6: of 64.8 minutes of the main session, 38.8 were spent waiting on its own runs
// of the proof, the checks and the tests, and about 23 of its 25.8 model minutes on routine work; code and tests took
// about 2): the strong model keeps the plan, the design, the fix and the judgement of notes. A fast worker runs the
// checks, the proof, the suite and the bookkeeping, in the background, while the main session goes on.
//
// It reads the steps that are due now (the same table `sanad.mjs next` prints) and writes <notes>/chores.md: the
// commands a worker may run, word for word, and the rules of the run. It decides nothing; the guards still read only
// real runs of the tools (the scanner credits a helper's own evidence run, by the session's rules).
//
// Usage: node chores.mjs --repo <repo> --notes <notes>
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { due, workerLine } from './steps.mjs';

/** The due command lines a worker may run: { step, text }. */
export function choreLines(f, c) {
  const out = [];
  for (const s of due(f)) {
    let lines = [];
    try { lines = s.lines(c, f); } catch { continue; }
    for (const l of lines) if (!l.plain && workerLine(l.text)) out.push({ step: s.id, text: l.text });
  }
  return out;
}

export const RULES = [
  'You run commands and keep the records. You never edit product code or tests, never write a NOTE, REVIEW, GATE or CHECK RETIRED line, never launch a reviewer, never commit, never push.',
  'Run each command below exactly as printed, one per shell call, in the foreground, with nothing piped and nothing sent to a file: the guards count only a plain run with its own output.',
  'Run them in the order given. Wait for each to end before the next. You are the only worker running: the main session launches the next brief only after you give this one back.',
  'A command that fails: stop there and give it back. Do not fix the code or change the command.',
];

export function choresText(f, c, lines) {
  const tree = f.git && f.git.tree ? f.git.tree.slice(0, 10) : 'uncommitted work';
  return [
    `# Chores for the worker — tree ${tree}`,
    '',
    ...RULES.map((r) => `- ${r}`),
    '',
    '## Commands',
    '',
    ...(lines.length ? lines.map((l, i) => `${i + 1}. (${l.step}) \`${l.text}\``) : ['None is due now: give back "nothing to run".']),
    '',
    '## Give back',
    '',
    'One line per command: `<n>. exit <code> — <its last result line>`. Then, for a command that failed, its failing lines in full.',
    '',
  ].join('\n');
}

export async function main(argv, print = (l) => process.stdout.write(l + '\n')) {
  const o = { repo: '.', notes: '' };
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--repo', '--notes'].includes(argv[i]) || argv[i + 1] === undefined) { process.stderr.write('Usage: chores.mjs --repo <repo> --notes <notes>\n'); return 2; }
    o[argv[i].slice(2)] = argv[i + 1];
  }
  if (!o.notes) { process.stderr.write('Usage: chores.mjs --repo <repo> --notes <notes>\n'); return 2; }
  const { readFacts, context, loadNotesTools } = await import('./sanad.mjs');
  const ask = { repo: path.resolve(o.repo), notes: path.resolve(o.notes) };
  let f = readFacts(ask);
  // As `sanad.mjs next` does (review, 2026-11-30): after the first review the notes decide the step, so they are read.
  if (f.pins && f.pins.length) { await loadNotesTools(); f = readFacts(ask); }
  if (!f.notesDir) { print('CHORES: no task for this work tree — run sanad.mjs start first'); return 3; }
  const c = context(f);
  const lines = choreLines(f, c);
  const file = path.join(f.notesDir, 'chores.md');
  fs.writeFileSync(file, choresText(f, c, lines));
  print(`CHORES: ${lines.length} command(s) for the worker in ${file.replace(/\\/g, '/')}`);
  print(`LAUNCH in the background: a ${c.engine === 'codex' ? 'sanad-worker' : 'sonnet-worker'} with the prompt "Read ${file.replace(/\\/g, '/')} and do what it says."; go on with the design, the fix or the notes meanwhile`);
  return 0;
}

if (isMain(import.meta.url)) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
