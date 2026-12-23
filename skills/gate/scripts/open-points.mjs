#!/usr/bin/env node
// open-points.mjs — "ready" means ready: what still fails on the final code, in one list for the owner.
//
// 2026-12-19 (owner, 1.6.3 item 1): "Sanad says 'ready' only when every reviewer and the promise check pass on the final
// code. If any still fails, it says 'not ready', lists each open point in one line, and asks me whether to fix or accept
// each. Moving a failing point to 'known limits' needs my yes."
//   - A POINT fails on the committed code: a promise the promise check broke, or a review note that is still open.
//   - Something STILL TO RUN is no point: the last review or the promise check has not read this code yet, or work is not
//     committed. Sanad runs it; the owner is never asked to accept it.
//   `show` prints READY, or NOT READY with the list. before-now.mjs show and try-it.mjs plan run the same check and print
//   their own text only when it says READY. The answer is saved (<notes>/ready-check.json, hooks/lib/ready-check.cjs), and
//   the stop gate holds a chat text that claims ready without it (SG-READY).
//   `answer` reads the owner's reply itself (notes.mjs lastReply: his newest typed message, after the message that showed
//   this very list) and reads only plain forms: "accept 1, 3", "fix 2", "accept all", "fix the rest". Any other word: not
//   sure, nothing is saved, and he is asked again. An accepted promise break is saved as his decision (kind known-limit:
//   his words, the break's exact text and the code's tree): it clears this code only, and on a later commit it stays named
//   as a limit accepted earlier (promises.mjs carriedLimits). An accepted note is closed by the one way there was: notes.mjs
//   decide --kind note, then answer --user (the printed command).
// Which rule wins: for a failing point this one wins over "after the go nothing is asked" and "take the safe default and
// record it" (SG-ASK, decide --kind mine). A note Sanad can fix inside the ticket is still fixed without asking: the list is
// for the moment it would stop with a point open. The push and publish guards are not touched.
//
// Usage: node open-points.mjs show   --repo <repo> --notes <dir>
//        node open-points.mjs answer --repo <repo> --notes <dir>
// Exit 0: ready / the answer is saved. 1: not ready / not sure. 2: usage error.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isMain, runMain } from './is-main.mjs';
import { openBreaks, brokenRun, acceptedBreaks, carriedLimits, breakerWhy, KNOWN_LIMIT } from './promises.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `open-points.mjs — "ready" means ready: what still fails on the final code, in one list for the owner.
Usage: node open-points.mjs show   --repo <repo> --notes <dir>   the ready check of this code, or the list of open points
       node open-points.mjs answer --repo <repo> --notes <dir>   reads the owner's reply to that list ("accept 1, 3", "fix 2")
Exit 0: ready / the answer is saved. 1: not ready / not sure. 2: usage error.
Example: node {script} show --repo /work/shop --notes /work/notes/shop-142`);

const here = path.dirname(fileURLToPath(import.meta.url));
const readyCheck = createRequire(import.meta.url)(path.join(here, '..', '..', '..', 'hooks', 'lib', 'ready-check.cjs'));
const slash = (p) => String(p).replace(/\\/g, '/');
const one = (s, max = 220) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const word = (v) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(slash(v)) ? slash(v) : `'${slash(v).replace(/'/g, `'\\''`)}'`);
const command = (name, ...args) => `node ${word(path.join(here, name))} ${args.join(' ')}`;

/** A promise break in plain words: "Promise 1 is broken (file:line): how". */
export function breakLine(raw) {
  const m = /^PROMISE BROKEN: P(\d+) \| (.*?) \| (.*)$/.exec(String(raw).trim());
  if (!m) return one(String(raw).replace(/^PROMISE BROKEN:\s*/i, 'A promise is broken: '));
  // Only the explanation is cut: the place is the line's mark (ready-check.cjs showsList), so it stays whole.
  const head = `Promise ${m[1]} is broken (${m[2].trim()}): `;
  return head + one(m[3], Math.max(80, 220 - head.length));
}

/**
 * What still fails on the task's code (facts: sanad.mjs readFacts): { tree, run: [text], points: [{ type, line, ... }],
 * accepted: [text], quick }. `run`: Sanad still has to run it. After "go quick" no review ran, so none is waited for and
 * none is said to pass; a failure already known on this code (a broken promise, an open note) still is a point.
 */
export function openPoints(f) {
  const tree = f.git.headTree || '';
  const accepted = [...acceptedBreaks(f.notesDir, tree).map((d) => breakLine(d.point.text)),
    ...carriedLimits(f.notesDir, tree).map((d) => `${breakLine(d.point.text)} (accepted on an earlier commit; the later promise check was told of it)`)];
  const run = [];
  if (!f.git.clean) run.push('some work is not committed: commit it, so the reviews read the final code');
  const breaks = openBreaks(f.notesDir, tree);
  const points = [
    ...breaks.map((text) => ({ type: 'promise', text, line: breakLine(text) })),
    ...(f.notes.open || []).map((n) => ({ type: 'note', n: n.n, text: String(n.text || ''), line: one(`Review note ${n.n} (${n.kind || 'note'}): ${n.text || ''}`) })),
  ];
  // The promise check does not hold, and not by breaks he can judge: no run, a run on other code, or one with no report.
  const promise = f.promiseWhy && !breaks.length ? [`the promise check has no result on the final code: ${one(f.promiseWhy, 400)}`] : [];
  // A failing report that is there is known, whether its review was waited for or not.
  const unread = (f.unread || []).map((said) => `the report ${said}`);
  if (f.quick) return { tree, run: [...run, ...unread, ...promise], points, accepted, quick: true };
  if (!f.lastPin) run.push('no review has read this change yet');
  else if (!f.pinAtHead) run.push('the last review read an earlier commit, not the final code: run the re-check');
  else if (!f.reviewReported) run.push(`the last review has not finished${f.reviewSeats ? ` (${f.reviewSeats.have} of ${f.reviewSeats.need} reviewers reported)` : ''}`);
  if (f.otherRead === false) run.push("the other engine's read of the large fix has no finished report yet");
  if (f.lastPin && !f.notes.known) run.push('the list of review notes could not be read');
  return { tree, run: [...run, ...unread, ...promise], points, accepted };
}

/** The list's id: the same code with the same points has the same one. */
export const listId = (state) => crypto.createHash('sha1').update(JSON.stringify([state.tree, state.points.map((x) => [x.type, x.n ?? 0, x.text])])).digest('hex').slice(0, 8);

/** Saves the check for the stop gate and for `answer`. Returns the record. */
export function saveCheck(notesDir, state, now = new Date()) {
  const ok = !state.run.length && !state.points.length;
  const record = { version: readyCheck.VERSION, tree: state.tree, ok, id: listId(state), points: state.points, run: state.run, accepted: state.accepted, ...(state.quick ? { quick: true } : {}), at: now.toISOString() };
  const file = path.join(notesDir, readyCheck.READY_FILE), temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record, null, 2) + '\n');
  fs.renameSync(temp, file);
  return record;
}

/** The printed lines of a saved check. */
export function checkText(record, { repo, notes }) {
  const at = ['--repo', word(repo), '--notes', word(notes)];
  const limits = (record.accepted || []).map((l) => `KNOWN LIMIT, accepted by the owner: ${l}`);
  if (record.ok) return [record.quick ? 'READY, NOT REVIEWED: you chose "go quick", so no review read this change' : 'READY: every review and the promise check pass on the final code', ...limits];
  if (record.run.length) {
    return ['NOT READY: something still has to run on the final code; do it now, the owner is not asked',
      ...record.run.map((l) => `  to run: ${l}`),
      ...(record.points.length ? [`  open on this code already: ${record.points.length} point(s); fix what the ticket covers first`] : [])];
  }
  const n = record.points.length;
  return [`NOT READY: ${n} point${n === 1 ? '' : 's'} still fail${n === 1 ? 's' : ''} on the final code`,
    'Fix each one the ticket covers now, with a test, without asking. Only when you would stop with one open: show the lines between the marks, in the owner\'s language: every line keeps its number, its file and line or its note number, and the list id; nothing says ready',
    '----- not ready: show from here -----',
    `Not ready: ${n} open point${n === 1 ? '' : 's'} (list ${record.id})`,
    ...record.points.map((x, i) => `${i + 1}. ${x.line}`),
    'For each point: do I fix it, or do you accept it as a known limit? For example: "fix 1" or "accept 1".',
    '----- not ready: to here -----',
    `After the reply: ${command('open-points.mjs', 'answer', ...at)}`, ...limits];
}

/** Reads the task, checks it, saves the answer. null when the folder is no Sanad task (no task.json). */
export async function readyState({ repo, notes }) {
  const dir = path.resolve(notes);
  if (!fs.existsSync(path.join(dir, 'task.json'))) return null;
  const { readFacts, loadNotesTools } = await import('./sanad.mjs');
  await loadNotesTools();
  return saveCheck(dir, openNow(readFacts({ repo, notes: dir, deep: true })));
}
/**
 * openPoints with the promise check asked now: readFacts reads it only once a review pins HEAD. After "go quick" no run is
 * asked for, but one that ended broken on this very code counts (sanad.mjs readyItems reads this too).
 */
export function openNow(f) {
  const promiseWhy = f.quick && !brokenRun(f.notesDir, f.git.headTree) ? '' : breakerWhy(f.notesDir, f.git.headTree, { repo: f.top, base: f.base, code: true });
  return openPoints({ ...f, promiseWhy });
}

/** For a tool that says "ready" in its own words: [] when it may, else the lines to print instead. */
export async function notReadyLines({ repo, notes }) {
  const record = await readyState({ repo, notes });
  return !record || record.ok ? { lines: [], limits: record ? record.accepted : [] } : { lines: checkText(record, { repo, notes }), limits: [] };
}

// ---- The owner's answer ----------------------------------------------------------------------------------------

const ACCEPT = new Set(['accept', 'accepted', 'اقبل', 'أقبل', 'قبول', 'مقبول', 'مقبولة']);
const FIX = new Set(['fix', 'repair', 'أصلح', 'اصلح', 'أصلحه', 'أصلحها', 'إصلاح', 'اصلاح', 'صلح', 'صلّح']);
const ALL = new Set(['all', 'everything', 'الكل', 'الجميع', 'كلها', 'جميعها']);
const REST = new Set(['rest', 'others', 'الباقي', 'البقية']);
const FILLER = new Set(['and', 'the', 'point', 'points', 'number', 'numbers', 'please', 'و', 'النقطة', 'النقاط', 'نقطة', 'رقم', 'من', 'فضلك']);
/**
 * The owner's reply, read in its plain forms only: { ok: true, choices: ['accept' | 'fix' | '', …] } with one entry per
 * point ('' = not named), or { ok: false, why }. Any word outside the fixed lists is "not sure".
 */
export function readAnswer(text, count) {
  const no = (why) => ({ ok: false, why });
  // "as a known limit", the words of the list's own question, says nothing more than "accept".
  const t = readyCheck.digits(text).toLowerCase().replace(/\u0640/g, '').replace(/(\d)\s*[-–]\s*(\d)/g, '$1-$2').replace(/\bas (?:a )?known limits?\b|كحد معروف/g, ' ');
  if (/\d[.٫]\d/.test(t)) return no('a point between two numbers ("1.2") can be one number or two');
  const words = t.split(/[\s,،;؛.!:&+]+/u).filter(Boolean).flatMap((w) => (/^و\d/.test(w) ? ['و', w.slice(1)] : /^و(?:اقبل|أقبل|أصلح|اصلح|الباقي)$/.test(w) ? [w.slice(1)] : [w]));
  const choices = Array(count).fill('');
  let verb = '', named = false, rest = '';
  for (const w of words) {
    if (ACCEPT.has(w) || FIX.has(w)) {
      if (verb && !named) return no(`"${verb}" names no point`);
      verb = ACCEPT.has(w) ? 'accept' : 'fix'; named = false; continue;
    }
    if (FILLER.has(w)) continue;
    if (!verb) return no(`"${w}" comes before "accept" or "fix"`);
    if (REST.has(w)) { if (rest) return no('"the rest" is named twice'); rest = verb; named = true; continue; }
    // "both" is certain only for a list of two.
    if (w === 'both' && count !== 2) return no('"both" is plain only for a list of two points');
    const m = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(w);
    const list = ALL.has(w) || w === 'both' ? choices.map((_, i) => i + 1) : m ? Array.from({ length: Math.max(0, Number(m[2] || m[1]) - Number(m[1]) + 1) }, (_, i) => Number(m[1]) + i) : null;
    if (!list) return no(`"${w}" is not a word I can read for certain`);
    if (!list.length || list.some((k) => k < 1 || k > count)) return no(`"${w}" names no point of this list (1 to ${count})`);
    for (const k of list) { if (choices[k - 1] && choices[k - 1] !== verb) return no(`point ${k} is both accepted and to be fixed`); choices[k - 1] = verb; }
    named = true;
  }
  if (!verb) return no('it has no "accept" and no "fix"');
  // A bare "accept" or "fix" is certain only when the list has one point.
  if (!named) { if (count !== 1 || choices[0]) return no(`"${verb}" names no point`); choices[0] = verb; }
  if (rest) choices.forEach((c, i) => { if (!c) choices[i] = rest; });
  return { ok: true, choices };
}

/** Reads the owner's reply to the saved list and saves what he accepted. { code, lines }. */
export async function answer({ repo, notes }) {
  const dir = path.resolve(notes);
  const not = (why) => ({ code: 1, lines: [`NOT SURE: ${why}; nothing is accepted. Ask once more with the list, and one example of an answer`] });
  // As the gate and "ready" refuse it (notes.mjs gateRecords): his words come only from the session log the tool finds itself.
  for (const name of ['SANAD_PROJECTS_DIR', 'SANAD_CODEX_DIR']) if (process.env[name]) return not(`${name} is set, so the session log is one the caller chose: run this without it`);
  const record = readyCheck.readCheck(dir);
  if (!record || record.ok || record.run.length || !record.points.length) return { code: 1, lines: ['NOT ASKED: there is no open list to answer; run open-points.mjs show first'] };
  // The list is still the one of this code: the check runs again, and a fix or a new run gives another id.
  const now = await readyState({ repo, notes });
  if (!now || now.id !== record.id || now.ok || now.run.length) return { code: 1, lines: ['NOT SAVED: the code or the checks changed since this list was shown', ...(now ? checkText(now, { repo, notes }) : [])] };
  // From here only `now` is read, never the saved file: its text is what he accepts.
  const { lastReply, dq, MIN_WORDS } = await import('./notes.mjs');
  let reply = null;
  try { reply = (lastReply({ repo: path.resolve(repo) }) || {}).newest; } catch { reply = null; }
  if (!reply) return not('no message the owner typed could be read in the session log');
  if (reply.cut || reply.unreadable || reply.dialogLater) return not('the owner\'s newest message cannot be read for certain');
  if (!readyCheck.showsList(reply.asked, now)) return not(`the message before the owner's reply did not show this list (its id "list ${now.id}" and a numbered line for each point, with its file and line or its note number)`);
  const read = readAnswer(reply.text, now.points.length);
  if (!read.ok) return not(`the owner's reply is not plain: ${read.why}`);
  const lines = [];
  const { addDecision } = await import('./notes-dir.mjs');
  const said = one(reply.text, 400);
  const notesAccepted = [], tooShort = [];
  read.choices.forEach((choice, i) => {
    const x = now.points[i], name = `point ${i + 1}: ${x.line}`;
    if (choice !== 'accept') { lines.push(`${choice === 'fix' ? 'FIX' : 'STILL OPEN, not named in the reply'}: ${name}`); return; }
    if (x.type === 'note') {
      // notes.mjs and the push guard read a note's user line only with MIN_WORDS characters of his words.
      if (said.length < MIN_WORDS) { tooShort.push(i + 1); lines.push(`STILL OPEN, his reply is too short to close a review note: ${name}`); return; }
      notesAccepted.push(x.n); lines.push(`ACCEPTED, close it with the command below: ${name}`); return;
    }
    const d = addDecision(dir, { kind: KNOWN_LIMIT, question: x.line, words: said, source: 'session', point: { type: 'promise', tree: now.tree, text: x.text } });
    lines.push(`KNOWN LIMIT ${d.id}: ${name}`);
  });
  if (tooShort.length) lines.push(`NEXT: ask him once more with the list, and this example of an answer: "accept ${tooShort.join(', ')} as a known limit"`);
  if (notesAccepted.length) lines.push(`NEXT: ${command('notes.mjs', 'decide', '--kind', 'note', '--for', notesAccepted.map((k) => `N${k}`).join(','), '--words', dq(said), '--repo', word(repo), '--notes', word(notes))}`);
  if (read.choices.includes('fix')) lines.push('NEXT: fix each point marked FIX, with a test, commit, and run the re-check and the promise check on the new commit');
  if (read.choices.includes('')) lines.push('NEXT: ask again only for the points still open');
  await readyState({ repo, notes });
  return { code: tooShort.length && tooShort.length === read.choices.filter((c) => c === 'accept').length && !read.choices.includes('fix') ? 1 : 0, lines };
}

const USAGE = 'usage: node open-points.mjs show|answer --repo <repo> --notes <dir>\n';
async function main(argv) {
  const [cmd, ...rest] = argv;
  const val = (k) => { const i = rest.indexOf(k); return i >= 0 && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[i + 1] : ''; };
  const repo = val('--repo'), notes = val('--notes');
  if (!['show', 'answer'].includes(cmd) || !repo || !notes) { process.stderr.write(USAGE); return 2; }
  if (cmd === 'answer') { const r = await answer({ repo, notes }); process.stdout.write(r.lines.join('\n') + '\n'); return r.code; }
  const record = await readyState({ repo, notes });
  if (!record) { process.stderr.write(`OPEN POINTS: ${slash(path.resolve(notes))} holds no Sanad task (no task.json)\n`); return 2; }
  process.stdout.write(checkText(record, { repo, notes }).join('\n') + '\n');
  return record.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)),
    (error) => { process.stderr.write(`OPEN POINTS: could not run (${one(error && error.message || error)})\n`); process.exitCode = 2; });
}
