import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 5 — the promise breaker's report is bound): "ready counts the breaker only on an
// exact report: line 1 'PROMISES TREE: <HEAD tree> <sha256 of promises.md>', followed by PROMISE BROKEN lines or exactly
// one 'PROMISES: none broken' and nothing else of those shapes; a second tree line means unfinished. Once code exists, a
// missing, empty or unreadable promises.md holds ready."
// Items: D12 (no readable promise gave ''), D13 (a report for the tree only held a promise added later), D14 (only the
// first row was checked; "none broken" anywhere counted). Temp folders only; no session log, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readReport, breakerWhy, buildBreakerBrief } from '../scripts/promises.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-breaker-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const PROMISES = '# What this change promises\n- the order total never goes below zero | test: total.test.mjs keeps zero for a full refund\n';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const TREE = 'a'.repeat(40);

test('[family 5, D12] once code exists, a missing, empty or unreadable promises.md holds ready', () => {
  const dir = `${root}/d12`;
  fs.mkdirSync(dir, { recursive: true });
  assert.notEqual(breakerWhy(dir, TREE, { code: true }), '', 'missing promises.md, with code: held');
  write(`${dir}/promises.md`, '');
  assert.notEqual(breakerWhy(dir, TREE, { code: true }), '', 'empty promises.md, with code: held');
  write(`${dir}/promises.md`, '# What this change promises\n');
  assert.notEqual(breakerWhy(dir, TREE, { code: true }), '', 'promises.md with no promise, with code: held');
  fs.rmSync(`${dir}/promises.md`); fs.mkdirSync(`${dir}/promises.md`);
  assert.match(breakerWhy(dir, TREE, { code: true }), /promises\.md/, 'unreadable promises.md, with code: held, named');
});

test('[family 5, D13] the report counts only for the promises it was given: a promise added later is not held by it', () => {
  const dir = `${root}/d13`;
  write(`${dir}/promises.md`, PROMISES);
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${TREE} ${sha(PROMISES)}\nPROMISES: none broken\n`);
  assert.equal(readReport(dir, TREE).state, 'held', 'the exact report for this tree and these promises');
  // Round 3: "ready" counts the receipt of a run (promises.mjs run), never the report text alone.
  write(`${dir}/promise-breaker-receipt.json`, JSON.stringify({ tree: TREE, sha: sha(PROMISES), at: '2026-12-16T10:00:00.000Z', exit: 0, state: 'held', breaks: [] }));
  assert.equal(breakerWhy(dir, TREE, { code: true }), '');
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${TREE}\nPROMISES: none broken\n`);
  assert.notEqual(readReport(dir, TREE).state, 'held', 'a tree line with no promises hash is no exact report');
  write(`${dir}/promise-breaker.md`, `PROMISES TREE: ${TREE} ${sha(PROMISES)}\nPROMISES: none broken\n`);
  const more = PROMISES + '- [always] only an admin may refund an order | test: refund.test.mjs refuses a clerk refund\n';
  write(`${dir}/promises.md`, more);
  assert.notEqual(readReport(dir, TREE).state, 'held', 'a promise added after the report is not held by it');
  assert.notEqual(breakerWhy(dir, TREE, { code: true }), '');
});

test('[family 5, D14] only the exact shape counts: a second tree line, two verdicts, a break and a verdict, a stray PROMISE line', () => {
  const dir = `${root}/d14`;
  write(`${dir}/promises.md`, PROMISES);
  const head = `PROMISES TREE: ${TREE} ${sha(PROMISES)}`;
  for (const [body, why] of [
    [`${head}\nPROMISES TREE: ${'b'.repeat(40)} ${sha(PROMISES)}\nPROMISES: none broken\n`, 'a second tree line'],
    [`${head}\nPROMISES: none broken\nPROMISES: none broken\n`, 'two verdict lines'],
    [`${head}\nPROMISE BROKEN: P1 | src/a.mjs:3 | a full refund goes below zero\nPROMISES: none broken\n`, 'a break and a verdict'],
    [`${head}\nPROMISE BROKEN: somewhere\nPROMISES: none broken\n`, 'a malformed break line'],
    [`I read it.\n${head}\nPROMISES: none broken\n`, 'the tree line is not line 1'],
  ]) {
    write(`${dir}/promise-breaker.md`, body);
    assert.notEqual(readReport(dir, TREE).state, 'held', why);
    assert.notEqual(breakerWhy(dir, TREE, { code: true }), '', why);
  }
  write(`${dir}/promise-breaker.md`, `\`\`\`\n${head}\nPROMISE BROKEN: P1 | src/a.mjs:3 | a full refund goes below zero\n\`\`\`\n`);
  assert.equal(readReport(dir, TREE).state, 'broken');
});

test('[family 5] the brief asks for the tree line with the promises hash, and the written brief carries the real hash', () => {
  const brief = buildBreakerBrief({ repo: '/r', tree: TREE, sha: sha(PROMISES), range: 'a HEAD', promisesText: PROMISES, diff: '' });
  assert.ok(brief.includes(`PROMISES TREE: ${TREE} ${sha(PROMISES)}`), brief);
  assert.match(brief, /exactly one line "PROMISES: none broken"/);
  const repo = `${root}/brief-repo`, notes = `${root}/brief-notes`;
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`, SANAD_CODEX_HOME: `${root}/no-codex`, SANAD_ACCOUNT_MODELS: 'opus,sonnet' };
  write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main'); write(`${repo}/a.mjs`, 'export const a = 1;\n'); git('add', '-A'); git('commit', '-qm', 'base');
  write(`${repo}/a.mjs`, 'export const a = 2;\n'); git('add', '-A'); git('commit', '-qm', 'fix');
  write(`${notes}/promises.md`, PROMISES);
  const r = spawnSync(process.execPath, [path.join(scripts, 'promises.mjs'), 'brief', '--notes', notes, '--repo', repo, '--base', 'HEAD~1'], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const text = fs.readFileSync(`${notes}/promise-breaker-brief.md`, 'utf8');
  assert.ok(text.includes(`PROMISES TREE: ${git('rev-parse', 'HEAD^{tree}')} ${sha(PROMISES)}`), text.slice(0, 1500));
});

test('[family 5, D12] sanad.mjs ready holds the review item when the change has code and no promises.md', () => {
  const repo = `${root}/ready-repo`, notes = `${root}/ready-notes`;
  for (const d of ['home', 'state', 'tmp']) fs.mkdirSync(`${root}/ready-${d}`, { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
  Object.assign(env, { HOME: `${root}/ready-home`, USERPROFILE: `${root}/ready-home`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`, SANAD_STATE_DIR: `${root}/ready-state`, SANAD_CHECK_LOCK_DIR: `${root}/ready-state/locks`, SANAD_CODEX_HOME: `${root}/no-codex` });
  write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main'); write(`${repo}/a.mjs`, 'export const a = 1;\n'); git('add', '-A'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature/x'); write(`${repo}/a.mjs`, 'export const a = 2;\n'); git('add', '-A'); git('commit', '-qm', 'fix: a');
  write(`${notes}/task.json`, JSON.stringify({ base: 'main' }) + '\n');
  write(`${notes}/lines.md`, 'T1. The value is two.\n');
  const r = spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), 'ready', '--repo', repo, '--notes', notes], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const review = (r.stdout.split(/\r?\n/).find((l) => /^READY (?:done    |NOT DONE) — review: /.test(l)) || '');
  assert.match(review, /promises\.md/, r.stdout + r.stderr);
});
