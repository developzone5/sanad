// size-recheck.mjs — the size shown in the plan, and measured again once the code is written.
//
// 2026-12-19 (owner, 1.6.3 item 3): "In the trial the task was set "big" before any code, the size was not shown in the
// plan I approved, and Sanad's own size check rated the finished change "medium" (11 files, 339 lines), yet it kept "big"
// and ran the heavier reviews. New rule: the size and its one-line reason appear in the plan. After the code is written,
// the size check runs again; if it comes out lower, the lighter review path for that size is used and Sanad says so in one
// line. It never goes lower than what the change's risk files require."
//
// Which rule wins: this one over "the size never goes down" (loop.md Size, boss-routing.md, review-brief.mjs chooseSize),
// and only here: once, before the first review of the PR is pinned, on a clean commit, from the size check's own answer on
// the finished change. That answer is the floor: every risk the finished change holds (a migration, access rules, file or
// URL handling, concurrency, a dependency, money, many callers) raises it there, so a risky change never goes lower. A size
// somebody set by hand stays: the owner's own words (--down), and a fact the size check cannot see (--up --fact). After the
// first review nothing lowers the size; a change that grows is sized up as before (SIZE GREW, trustedFacts).
import fs from 'node:fs';
import path from 'node:path';
import { SIGNALS, SIZES } from './size-check.mjs';

const rank = (s) => SIZES.indexOf(s);
const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Why the size check gave `size`: the plain names of the signals that ask for that size (all of them when none does). */
export function signalReason(size, signals) {
  const keys = Object.keys(signals && typeof signals === 'object' ? signals : {}).filter((k) => SIGNALS[k] && k !== 'split');
  const top = keys.filter((k) => SIGNALS[k].size === size);
  if (size === 'tiny') return 'docs, tests, texts or styles only';
  return (top.length ? top : []).map((k) => SIGNALS[k].label).join('; ') || 'behavior code with no risk signal';
}

/** The one-line reason of a saved size record, in plain words. */
export function sizeReason(rec) {
  if (rec && rec.down) return `you chose it: "${one(rec.down.words).slice(0, 80)}"`;
  if (rec && rec.up) return one(rec.up.fact);
  // A record saved before 1.6.3 has no `why`: its risk signals say it.
  const risk = (Array.isArray(rec && rec.risk) ? rec.risk : []).filter((k) => SIGNALS[k]).map((k) => SIGNALS[k].label).join('; ');
  return one(rec && rec.why) || risk || 'the size check gave no reason';
}

/** The plan's size line, from the saved record (size.json, or the split PR's own record): '' when no size is saved. */
export function planSizeLine(rec) {
  return rec && SIZES.includes(rec.saved) ? `▸ size: ${rec.saved === 'tiny' ? 'text only' : rec.saved} — ${sizeReason(rec)}` : '';
}

/**
 * The size record after the finished change was measured: { rec, changed, line }. `rec` the saved record; `typed` the
 * size in size.txt ('' on a split task, which keeps none); `live` the size check's answer on the finished change;
 * `commit` the commit measured. `changed` says whether the record must be written; `line` is the one line when it went down.
 * Nothing changes without a certain answer: no record, no live size, or a size set by hand keeps the record as it is.
 */
export function measuredAgain({ rec, typed = '', live, commit }) {
  const same = { rec, changed: false, line: '' };
  if (!rec || typeof rec !== 'object' || rec.up || rec.down || !commit) return same;
  if (!SIZES.includes(rec.saved) || (typed && typed !== rec.saved)) return same;
  if (!live || !SIZES.includes(live.size)) return same;
  // Small is the lowest: a text or tests-only change has the same two reviews, and its lane is judged apart (readFacts).
  const to = rank(live.size) < rank('small') ? 'small' : live.size;
  if (rank(to) >= rank(rec.saved)) return { rec: { ...rec, recheck: { ...(rec.recheck || {}), commit, size: live.size } }, changed: true, line: '' };
  const why = signalReason(to, live.signals);
  const counted = Number.isFinite(live.codeFiles) && Number.isFinite(live.lines) ? `${live.codeFiles} code file(s), ${live.lines} line(s); ` : '';
  const line = `SIZE DOWN: ${rec.saved} → ${to} — the finished change measures ${to} (${counted}${why}), so it takes the lighter reviews of that size`;
  const risk = Object.keys(live.signals || {}).filter((k) => k !== 'bothSides' && SIGNALS[k] && rank(SIGNALS[k].size) > rank('small'));
  const next = { ...rec, saved: to, why, recheck: { commit, size: live.size, from: rec.saved, line } };
  if (risk.length) next.risk = risk; else delete next.risk;
  return { rec: next, changed: true, line };
}

/** Whether the record still has to be measured on this commit: a size above Small, not set by hand, not measured there yet. */
export const dueAgain = (rec, commit) => Boolean(rec && typeof rec === 'object' && commit && !rec.up && !rec.down
  && rank(rec.saved) > rank('small') && !(rec.recheck && rec.recheck.commit === commit));

/**
 * Measures once per commit and saves the answer: the record to use now. `file` the record's name (size.json, or the split
 * PR's own), `live()` gives the size check's answer on the finished change. Called only while no review of the PR is
 * pinned and the commit is clean (sanad.mjs readFacts, review-brief.mjs --pin). A record that cannot be written is left as
 * it was: the larger size stays.
 */
export function recheckSize({ notesDir, file, rec, typed = '', commit, live, split = false }) {
  if (!notesDir || !dueAgain(rec, commit) || (typed && typed !== rec.saved)) return { rec, line: '' };
  const got = measuredAgain({ rec, typed, live: live(), commit });
  if (!got.changed) return { rec, line: '' };
  try {
    fs.writeFileSync(path.join(notesDir, file), JSON.stringify(got.rec, null, 2) + '\n');
    if (!split) fs.writeFileSync(path.join(notesDir, 'size.txt'), got.rec.saved + '\n');
  } catch { return { rec, line: '' }; }
  return { rec: got.rec, line: got.line };
}
