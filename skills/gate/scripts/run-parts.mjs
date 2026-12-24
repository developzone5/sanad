#!/usr/bin/env node
// run-parts.mjs — which parts of a split task start now and which wait, from the files each part touches.
//
// 2026-12-17 (owner, item C after 1.6.0, a general rule of Sanad): "at the plan step, Sanad itself splits the work into
// parts by the files each part touches, starts every part that shares no file with a running part at once in its own work
// tree, and holds only the parts that overlap until the part they wait for has its commit. It tells the owner in one line
// what runs now and what waits, and asks nothing. No new setting."
//
//   node run-parts.mjs --parts "1=src/a.js,src/b.js;2=src/c.js;3=src/b.js" [--done "1,2"]
//     --parts  each part's id and the files it touches (the plan's places list for that part), in the plan's order.
//     --done   the parts that have their commit already, in the order of their commits (the newest last).
//   Prints one line: `▸ parts: running now 1, 2 · waiting 3 (for 1)`, then one line per part that starts now, with the
//   git command that gives it its own work tree. A part waits for the first part before it (in the plan's order) that
//   touches one of its files and has no commit yet; every other part not done starts now. Run it again after each
//   part's commit: a part whose wait is over then starts.
// Exit 0: printed. 2: usage error (nothing printed but the reason).
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `run-parts.mjs — which parts of a split task start now and which wait, from the files each part touches.
Usage: node run-parts.mjs --parts "1=src/a.js,src/b.js;2=src/c.js;3=src/b.js" [--done "1,2"]
  --parts  each part's id and the files it touches, in the plan's order. --done  the parts with a commit, the newest last.
Exit 0: printed. 2: usage error (nothing printed but the reason).
Example: node {script} --parts "1=src/cart.mjs;2=src/order.mjs,src/cart.mjs" --done "1"`);

const usage = (message) => Object.assign(new Error(message), { usage: true });
// Codex review round 1 of PR 2 (note 16): one file named two ways (`src/./a.js`, `src/x/../a.js`) is one file.
const fileKey = (f) => path.posix.normalize(String(f).trim().replace(/\\/g, '/')).replace(/^\.\//, '').toLowerCase();

/** "1=a,b;2=c" → [{ id: '1', files: ['a', 'b'] }, …]; throws on an empty, doubled or file-less part. */
export function parseParts(text) {
  const parts = [];
  for (const chunk of String(text || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const at = chunk.indexOf('=');
    const id = at > 0 ? chunk.slice(0, at).trim() : '';
    const files = at > 0 ? chunk.slice(at + 1).split(',').map((f) => f.trim()).filter(Boolean) : [];
    if (!/^[A-Za-z0-9._-]+$/.test(id) || !files.length) throw usage(`--parts takes <id>=<file>,<file>;… with at least one file per part, not "${chunk}"`);
    if (parts.some((p) => p.id === id)) throw usage(`--parts names the part ${id} twice`);
    parts.push({ id, files });
  }
  if (!parts.length) throw usage('--parts names no part');
  return parts;
}

/**
 * The schedule: { running: [ids], waiting: [{ id, for }], done: [ids] }. `done`: the ids with a commit. A part not done
 * waits for the first part before it, not done, that shares a file with it; else it runs now.
 */
export function schedule(parts, done = []) {
  const finished = new Set(done.map(String));
  const keys = new Map(parts.map((p) => [p.id, new Set(p.files.map(fileKey))]));
  const running = [], waiting = [];
  parts.forEach((p, i) => {
    if (finished.has(p.id)) return;
    const mine = keys.get(p.id);
    const before = parts.slice(0, i).find((q) => !finished.has(q.id) && [...keys.get(q.id)].some((f) => mine.has(f)));
    if (before) waiting.push({ id: p.id, for: before.id });
    else running.push(p.id);
  });
  return { running, waiting, done: parts.filter((p) => finished.has(p.id)).map((p) => p.id) };
}

/** The one line the owner reads. */
export function partsLine({ running, waiting }) {
  return `▸ parts: running now ${running.join(', ') || 'none'} · waiting ${waiting.map((w) => `${w.id} (for ${w.for})`).join(', ') || 'none'}`;
}

export function main(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!['--parts', '--done'].includes(k) || v === undefined) throw usage('Usage: run-parts.mjs --parts "1=a.js,b.js;2=c.js" [--done "1"]');
    if (Object.hasOwn(o, k)) throw usage(`${k} is given twice`);
    o[k] = v;
  }
  const parts = parseParts(o['--parts']);
  const done = String(o['--done'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = done.find((d) => !parts.some((p) => p.id === d));
  if (unknown) throw usage(`--done names ${unknown}, no part of --parts`);
  const s = schedule(parts, done);
  // Codex review round 1 of PR 2 (note 17): a part that ran before the newest commit (the last id of --done) was started
  // then; only the parts that commit set free start now.
  const before = done.length ? new Set(schedule(parts, done.slice(0, -1)).running) : new Set();
  return [partsLine(s), ...s.running.filter((id) => !before.has(id)).map((id) => `START PART ${id}: in its own work tree now: git worktree add -b <branch of part ${id}> <folder of part ${id}> <base>`)].join('\n');
}

if (isMain(import.meta.url)) {
  try { process.stdout.write(main(process.argv.slice(2)) + '\n'); } catch (e) { process.stderr.write(String(e.message) + '\n'); process.exitCode = 2; }
}
