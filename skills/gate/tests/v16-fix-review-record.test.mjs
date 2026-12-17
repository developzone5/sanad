import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 46, review-level.mjs part: Q23, Q25, R22, R23). The plan opens a fresh record
// for its exact commit: review-plan.json and review-stages.json carry the commit's full id, the stages of an earlier
// review are moved aside (kept, never counted), and an empty findings-<commit>.json is made when that commit has none,
// so a clean review can finish. A findings file of the same commit is kept: findings are never dropped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, codeText, cleanRoots, gitEnv, tempRoot } from './v16-fixture.mjs';
import { planReview } from '../scripts/review-level.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { ran, passedRun } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const plan = (r, at, notes) => planReview({ repo: r.repo, from: r.first, at, env: gitEnv(), probe: () => { throw new Error('never probed'); }, notes });
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
/** The id `stage start` printed: only `stage end` with it ends that stage. */
const idOf = (line) => /id ([0-9a-f]{12});/.exec(line)[1];

test('family 46 (Q23, R23): a new plan in the same notes folder does not count the reviewers of the earlier commit', async () => {
  const r = makeRepo('f46-reuse', { 'src/a.js': codeText(3) });
  const one = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-notes'), 'notes');
  await plan(r, one, notes);
  ran(reply, notes, 'reviewer', 'reviewer', 0, 60000);
  const two = r.write({ 'src/a.js': codeText(5) });
  await plan(r, 'HEAD', notes);
  assert.equal(json(path.join(notes, 'review-plan.json')).at, two, 'the plan names the full commit id, not the name it was given');
  const stages = json(path.join(notes, reply.STAGES_FILE));
  assert.deepEqual([stages.at, stages.stages], [two, []]);
  const aside = fs.readdirSync(notes).filter((f) => /^review-stages\..+\.json$/.test(f));
  assert.equal(aside.length, 1, 'the earlier stages are kept aside');
  assert.equal(json(path.join(notes, aside[0])).stages.length, 1);
  const out = reply.main(['reply', '--notes', notes, '--findings', path.join(notes, `findings-${two}.json`)]);
  assert.equal(out.code, 1, out.out);
  assert.match(out.out, /^Review not finished: the reviewer stage did not finish \(0 of 1 reviewers\)/);
});

test('family 46 (Q25, R22): a clean review with no finding and no skipped step finishes with a verdict', async () => {
  const r = makeRepo('f46-clean', { 'src/a.js': codeText(3) });
  const at = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-clean-notes'), 'notes');
  await plan(r, at, notes);
  const file = path.join(notes, `findings-${at}.json`);
  assert.deepEqual(json(file), { findings: [], skipped: [] });
  for (const [name, kind] of [['reviewer', 'reviewer'], ['tests', 'tests']]) ran(reply, notes, name, kind, 0, 60000);
  passedRun(notes, r.repo, at);
  const out = reply.main(['reply', '--notes', notes, '--findings', file]);
  assert.equal(out.code, 0, out.out);
  assert.match(out.out, /^Verdict: MERGE \(small review: /);
});

test('family 46: a name that is no commit opens no record, and the earlier stages still do not count', async () => {
  const r = makeRepo('f46-noname', { 'src/a.js': codeText(3) });
  const at = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-noname-notes'), 'notes');
  await plan(r, at, notes);
  await plan(r, 'no/such-branch', notes);
  assert.equal(fs.existsSync(path.join(notes, reply.STAGES_FILE)), false);
  assert.deepEqual(fs.readdirSync(notes).filter((f) => f.startsWith('findings-')), [`findings-${at}.json`]);
});

// 2026-12-16 (Codex check f114level, family 46, review-level.mjs part).
test('family 46 (f114level): forty hex digits git cannot resolve to a commit open no record', async () => {
  const r = makeRepo('f46-zeros', { 'src/a.js': codeText(3) });
  r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-zeros-notes'), 'notes');
  const zeros = '0'.repeat(40);
  const p = await plan(r, zeros, notes);
  assert.equal(fs.existsSync(path.join(notes, reply.STAGES_FILE)), false, 'no stage record');
  assert.equal(fs.existsSync(path.join(notes, `findings-${zeros}.json`)), false, 'no findings record');
  assert.match(p.lines.join('\n'), /^RECORD: not opened — /m);
});

test('family 46 (f114level): the plan waits for a stage writer\'s lock, so the writer\'s pending save never brings old completions back', async () => {
  const r = makeRepo('f46-lock', { 'src/a.js': codeText(3) });
  const at = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-lock-notes'), 'notes');
  await plan(r, at, notes);
  reply.stageEnd(notes, idOf(reply.stageStart(notes, 'reviewer', 'reviewer', 0)), 'done', 60000);
  const stages = path.join(notes, reply.STAGES_FILE);
  const pending = fs.readFileSync(stages, 'utf8');
  // A stage writer holds the lock: it has read the record and will save it with its own update.
  const lock = `${stages}.lock`;
  fs.writeFileSync(lock, '');
  const replan = plan(r, at, notes);
  // Long enough for a plan that does not wait for the lock to save; a plan that waits cannot finish while the lock stays.
  await new Promise((done) => setTimeout(done, 1000));
  fs.writeFileSync(stages, pending);
  fs.rmSync(lock);
  await replan;
  assert.deepEqual(json(stages), { version: 1, at, stages: [] }, 'the new plan starts after the writer\'s save, with no stage');
  const out = reply.main(['reply', '--notes', notes, '--findings', path.join(notes, `findings-${at}.json`)]);
  assert.equal(out.code, 1, out.out);
});

test('family 46 (f114level): a malformed findings record of the commit is kept, and no record opens: no verdict', async () => {
  const r = makeRepo('f46-bad', { 'src/a.js': codeText(3) });
  const at = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-bad-notes'), 'notes');
  await plan(r, at, notes);
  const file = path.join(notes, `findings-${at}.json`);
  const bad = JSON.stringify({ findings: { F1: { severity: 'P1', where: 'src/a.js:1', text: 'a bug', verified: 'session', session: 's1' } }, skipped: [] });
  fs.writeFileSync(file, bad);
  const p = await plan(r, at, notes);
  for (const [name, kind] of [['reviewer', 'reviewer'], ['tests', 'tests']]) {
    try { reply.stageEnd(notes, idOf(reply.stageStart(notes, name, kind, 0)), 'done', 60000); } catch { /* no record is open */ }
  }
  const out = reply.main(['reply', '--notes', notes, '--findings', file]);
  assert.doesNotMatch(out.out, /^Verdict: MERGE/, out.out);
  assert.notEqual(out.code, 0, out.out);
  assert.equal(fs.readFileSync(file, 'utf8'), bad, 'the record is kept as it was');
  assert.match(p.lines.join('\n'), new RegExp(`^RECORD: not opened — findings-${at}\\.json`, 'm'));
});

test('family 46: planning the same commit again keeps its findings', async () => {
  const r = makeRepo('f46-keep', { 'src/a.js': codeText(3) });
  const at = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('f46-keep-notes'), 'notes');
  await plan(r, at, notes);
  const file = path.join(notes, `findings-${at}.json`);
  const kept = { findings: [{ id: 'F1', severity: 'P1', where: 'src/a.js:1', text: 'a bug', verified: 'code-only' }], skipped: [] };
  fs.writeFileSync(file, JSON.stringify(kept));
  await plan(r, at, notes);
  assert.deepEqual(json(file), kept);
});
