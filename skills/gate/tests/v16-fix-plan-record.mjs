// v16-fix-plan-record.mjs — the review record as review-level.mjs plan --notes opens it (2026-12-16, Codex review PR 114,
// family 46): review-plan.json with the full commit id (`at`), an empty stage record of that commit
// (review-stages.json { version, at, stages }) and an empty findings-<at>.json when that commit has none. The tests of
// pr-findings.mjs and review-reply.mjs use it so they do not hang on how the plan picks the level.
import fs from 'node:fs';
import path from 'node:path';

/** Opens the record of commit `at` in `notes`, as the plan does. Returns { at, file } (file: the findings record). */
export function openPlan(notes, at, { level = 'small', reviewers = 1, tests = 'some', plainWhy = 'a short change' } = {}) {
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, 'review-plan.json'), JSON.stringify({ version: 1, at, level, plainWhy, reviewers, tests: { mode: tests, files: [] }, lines: [] }));
  fs.writeFileSync(path.join(notes, 'review-stages.json'), JSON.stringify({ version: 1, at, stages: [] }));
  const file = path.join(notes, `findings-${at}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ findings: [], skipped: [] }));
  return { at, file };
}
