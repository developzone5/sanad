// before-now-prs.mjs — the before / now summary of each PR of a split task, saved at that PR's ready step.
//
// 2026-12-15 (owner, 1.5.0 item 42): "For a split task the table is kept per PR and shown again in the handover and the
// final report." before-now.mjs show saves each PR's summary here; split.mjs (the handover) and run-steps.mjs (the final
// report) read them back.
// 2026-12-19 (1.6.3 item 1): kept apart from before-now.mjs, which now loads the ready check (open-points.mjs, which loads
// sanad.mjs and through it red-proof.mjs). split.mjs is loaded by red-proof.mjs, so it reads the tables here and never loads
// a script that loads red-proof back (red-proof-nothing.test.mjs).
import fs from 'node:fs';
import path from 'node:path';

export const PER_PR_FILE = 'before-now-prs.json';

const readPerPr = (notes) => {
  try { const got = JSON.parse(fs.readFileSync(path.join(notes, PER_PR_FILE), 'utf8')); return got && typeof got === 'object' && !Array.isArray(got) ? got : {}; } catch { return {}; }
};

/** Saves the summary for PR `pr` of a split task. */
export function savePerPr(notes, pr, prs, summary, now = new Date()) {
  const all = readPerPr(notes);
  all[String(pr)] = { prs, at: now.toISOString(), lines: summary };
  const file = path.join(notes, PER_PR_FILE), temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(all, null, 2) + '\n');
  fs.renameSync(temp, file);
}

/** Every saved PR's summary, in PR order: [{ pr, prs, lines }]. */
export function savedPrs(notes) {
  const all = readPerPr(notes);
  return Object.keys(all).filter((k) => /^\d+$/.test(k) && all[k] && Array.isArray(all[k].lines))
    .sort((a, b) => Number(a) - Number(b)).map((k) => ({ pr: Number(k), prs: all[k].prs, lines: all[k].lines.map(String) }));
}

/**
 * The lines that show every PR's table of a split task (the handover and the final report). `upTo` (a number) lists PRs
 * 1..upTo, naming each with no saved summary. [] when nothing is saved and no PR is named.
 */
export function prTableLines(notes, { upTo = 0 } = {}) {
  const saved = savedPrs(notes);
  const byPr = new Map(saved.map((s) => [s.pr, s]));
  const prs = [...new Set([...saved.map((s) => s.pr), ...Array.from({ length: upTo }, (_, i) => i + 1)])].sort((a, b) => a - b);
  const out = [];
  for (const k of prs) {
    const s = byPr.get(k);
    if (out.length) out.push('');
    out.push(`PR ${k}:`);
    if (s) out.push(...s.lines);
    else out.push(`- not written yet: before-now.mjs show saves it at this PR's ready step`);
  }
  return out;
}
