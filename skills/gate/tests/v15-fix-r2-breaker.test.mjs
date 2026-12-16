import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 5, round 2 — the rule made simpler): "the breaker's report is written by a
// reviewer, not by Sanad: anything but the exact, whole, known shape counts as broken. Held only for: line 1 'PROMISES
// TREE: <tree> <sha256 of promises.md>', line 2 'PROMISES: none broken', nothing else (code fence lines aside). A line
// that holds 'PROMISE BROKEN' anywhere is a break, whatever is around it; a report with a break and 'none broken' is
// broken. The brief reads HEAD once as a commit id, makes the diff of that id, and refuses when HEAD's tree after the
// diff is not the tree it read before."
// Items: promises.mjs:239 (a bulleted break beside a clean verdict was held), promises.mjs:222 (HEAD moved between the
// tree read and the diff). Temp folders only; no session log, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readReport, breakerWhy, writeBreakerBrief, runBreaker, RECEIPT_FILE } from '../scripts/promises.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-breaker-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const PROMISES = '# What this change promises\n- the order total never goes below zero | test: total.test.mjs keeps zero for a full refund\n';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const TREE = 'a'.repeat(40);
const HEAD = `PROMISES TREE: ${TREE} ${sha(PROMISES)}`;

test('[family 5, promises.mjs:239] a line holding PROMISE BROKEN anywhere is a break; break plus "none broken" is broken', () => {
  const dir = `${root}/bullet`;
  write(`${dir}/promises.md`, PROMISES);
  for (const [body, why] of [
    [`${HEAD}\n- PROMISE BROKEN: P1 | app.js:4 | leaks data\nPROMISES: none broken\n`, 'a bulleted break beside a clean verdict'],
    [`${HEAD}\n**PROMISE BROKEN: P1 | app.js:4 | leaks data**\nPROMISES: none broken\n`, 'a bold break beside a clean verdict'],
    [`${HEAD}\nPROMISES: none broken\nnote: one PROMISE BROKEN on retry\n`, 'a break inside prose after the verdict'],
    [`${HEAD}\nPROMISE BROKEN: P1 | app.js:4 | leaks data\nPROMISES: none broken\n`, 'a plain break and the verdict'],
  ]) {
    write(`${dir}/promise-breaker.md`, body);
    assert.equal(readReport(dir, TREE).state, 'broken', why);
    assert.notEqual(breakerWhy(dir, TREE, { code: true }), '', why);
  }
});

test('[family 5] anything but the exact whole shape counts as broken; only the exact shape is held', () => {
  const dir = `${root}/shape`;
  write(`${dir}/promises.md`, PROMISES);
  for (const [body, why] of [
    [`${HEAD}\nI read every path.\nPROMISES: none broken\n`, 'a prose line beside the verdict'],
    [`${HEAD}\n- PROMISES: none broken\n`, 'a bulleted verdict'],
    [`${HEAD}\n`, 'no verdict'],
    ['I looked at the code.\n', 'no tree line'],
    ['', 'an empty report'],
    [`${HEAD}\nPROMISES: none broken\nPROMISES: none broken\n`, 'two verdicts'],
  ]) {
    write(`${dir}/promise-breaker.md`, body);
    assert.equal(readReport(dir, TREE).state, 'broken', why);
    assert.notEqual(breakerWhy(dir, TREE, { code: true }), '', why);
  }
  write(`${dir}/promise-breaker.md`, `${HEAD}\nPROMISES: none broken\n`);
  assert.equal(readReport(dir, TREE).state, 'held');
  // Round 3 (promises.mjs:255): the exact report text alone, with no receipt of a run, never counts.
  assert.match(breakerWhy(dir, TREE, { code: true }), /has not reported \(no receipt of its run\)/);
  write(`${dir}/promise-breaker.md`, `\`\`\`\n${HEAD}\nPROMISES: none broken\n\`\`\`\n`);
  assert.equal(readReport(dir, TREE).state, 'held', 'the exact shape inside a code fence');
});

test('[family 5, promises.mjs:222] HEAD that moves while the brief is made: the brief is refused, never bound to another diff', () => {
  const repo = `${root}/repo`, notes = `${root}/notes`;
  fs.mkdirSync(repo, { recursive: true });
  write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig` };
  const g = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main'); write(`${repo}/a.mjs`, 'export const a = 1;\n'); g('add', '-A'); g('commit', '-qm', 'base');
  write(`${repo}/a.mjs`, 'export const a = 2;\n'); g('add', '-A'); g('commit', '-qm', 'fix');
  const fixed = g('rev-parse', 'HEAD');
  g('checkout', '-qb', 'other', 'HEAD~1'); write(`${repo}/b.mjs`, 'export const b = 9;\n'); g('add', '-A'); g('commit', '-qm', 'other');
  g('checkout', '-q', 'main');
  write(`${notes}/promises.md`, PROMISES);
  // The stand-in git: on the diff call, HEAD moves to another branch first (a checkout by another process).
  const run = (cwd, args) => {
    if (args[0] === 'diff') execFileSync('git', ['checkout', '-q', 'other'], { cwd, env, windowsHide: true, stdio: 'ignore' });
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  };
  assert.throws(() => writeBreakerBrief({ notes, repo, base: 'main~1', run }), /HEAD moved|HEAD changed/);
  assert.equal(fs.existsSync(`${notes}/promise-breaker-brief.md`), false, 'no brief is written');
  g('checkout', '-q', 'main');
  assert.equal(g('rev-parse', 'HEAD'), fixed);
  // Without a move, the brief names the tree of the commit it made the diff of.
  const r = writeBreakerBrief({ notes, repo, base: 'main~1' });
  assert.equal(r.tree, g('rev-parse', 'HEAD^{tree}'));
  assert.match(fs.readFileSync(r.file, 'utf8'), /export const a = 2/);
});

// Round 3 (promises.mjs:255): a held result counts only from the receipt `brief` writes when it runs the breaker itself.
// The stand-in shell plays the breaker: it writes the report the brief asks for; no model runs.
test('[family 5, round 3, promises.mjs:255] only the receipt of a run counts; the report text alone never does', () => {
  const repo = `${root}/run-repo`, notes = `${root}/run-notes`;
  fs.mkdirSync(repo, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig` };
  write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
  const g = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main'); write(`${repo}/a.mjs`, 'export const a = 1;\n'); g('add', '-A'); g('commit', '-qm', 'base');
  write(`${repo}/a.mjs`, 'export const a = 2;\n'); g('add', '-A'); g('commit', '-qm', 'fix');
  write(`${notes}/promises.md`, PROMISES);
  const tree = g('rev-parse', 'HEAD^{tree}');
  const run = (cwd, args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const codex = { ...process.env, SANAD_CODEX_HOME: `${root}/codex`, PATH: process.env.PATH };
  // The exact clean report, written by hand with the right tree and hash: no receipt, so it holds "ready".
  write(`${notes}/promise-breaker.md`, `PROMISES TREE: ${tree} ${sha(PROMISES)}\nPROMISES: none broken\n`);
  assert.match(breakerWhy(notes, tree, { code: true }), /no receipt of its run/);
  const breaker = (body, exit = 0) => () => { write(`${notes}/promise-breaker.md`, body); return exit; };
  let r = runBreaker({ notes, repo, base: 'main~1', engine: 'codex', env: codex, run, shell: breaker(`PROMISES TREE: ${tree} ${sha(PROMISES)}\nPROMISES: none broken\n`) });
  assert.deepEqual([r.tree, r.state, r.exit], [tree, 'held', 0]);
  assert.equal(JSON.parse(fs.readFileSync(`${notes}/${RECEIPT_FILE}`, 'utf8')).sha, sha(PROMISES));
  assert.equal(breakerWhy(notes, tree, { code: true }), '', 'the receipt of a clean run on this tree counts');
  assert.match(breakerWhy(notes, 'b'.repeat(40), { code: true }), /another tree/);
  r = runBreaker({ notes, repo, base: 'main~1', engine: 'codex', env: codex, run, shell: breaker(`PROMISES TREE: ${tree} ${sha(PROMISES)}\nPROMISES: none broken\n`, 1) });
  assert.equal(r.state, 'broken', 'a run that failed is broken, whatever the report says');
  r = runBreaker({ notes, repo, base: 'main~1', engine: 'codex', env: codex, run, shell: breaker(`PROMISES TREE: ${tree} ${sha(PROMISES)}\nPROMISE BROKEN: P1 | a.mjs:1 | goes below zero\n`) });
  assert.equal(r.state, 'broken');
  assert.match(breakerWhy(notes, tree, { code: true }), /counts as broken \(PROMISE BROKEN: P1/);
});
