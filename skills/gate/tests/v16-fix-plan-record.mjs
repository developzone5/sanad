// v16-fix-plan-record.mjs — the review record as review-level.mjs plan --notes opens it (2026-12-16, Codex review PR 114,
// family 46): review-plan.json with the full commit id (`at`), an empty stage record of that commit
// (review-stages.json { version, at, stages }) and an empty findings-<at>.json when that commit has none. The tests of
// pr-findings.mjs and review-reply.mjs use it so they do not hang on how the plan picks the level.
import fs from 'node:fs';
import path from 'node:path';

/**
 * One stage that ran from `from` to `to` (milliseconds), through review-reply.mjs's own functions: start, then end by the
 * id the start printed (round 3, family 46). The stage's status is `status`.
 */
export function ran(reply, notes, name, kind, from, to, status = 'done') {
  const said = reply.stageStart(notes, name, kind, from);
  const id = (/ id ([0-9a-f]+)\b/.exec(said) || [])[1];
  return reply.stageEnd(notes, id || name, status, to);
}

/** Opens the record of commit `at` in `notes`, as the plan does. Returns { at, file } (file: the findings record). */
export function openPlan(notes, at, { level = 'small', reviewers = 1, tests = 'some', plainWhy = 'a short change' } = {}) {
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, 'review-plan.json'), JSON.stringify({ version: 1, at, level, plainWhy, reviewers, tests: { mode: tests, files: [] }, lines: [] }));
  fs.writeFileSync(path.join(notes, 'review-stages.json'), JSON.stringify({ version: 1, at, stages: [] }));
  const file = path.join(notes, `findings-${at}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ findings: [], skipped: [] }));
  return { at, file };
}
