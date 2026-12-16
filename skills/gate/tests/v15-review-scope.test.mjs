// 2026-12-15 (owner, 1.5.0 items 2, 18 and 19).
// Item 2: "The experts, the final reviewer, every reviewer and the recheck reviewer get the scope as text: the owner's own
// words for this task or this PR. An idea or finding outside it goes to the end list through the tool, as one line. It is
// never built, never fixed now, and never asked to the owner as a question."
// Item 18: "The final reviewer's reading of the code and ticket starts at the same time as the experts, so only its verdict
// waits for them."
// Item 19: "A seat that is late past a stated time is named in one line, its report is added when it comes, and the panel
// does not wait for it."
// Nothing here calls a model: briefs and plans are written and read, never run. Every repository, notes folder and state
// folder is a fresh temp folder; the real ~/.claude is never read or written.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as reviewBrief from '../scripts/review-brief.mjs';

// A namespace import, so the old review-brief.mjs (no scope) loads and each test fails on its assertion.
const need = (name) => { assert.ok(reviewBrief[name] !== undefined, `review-brief.mjs has no ${name}`); return reviewBrief[name]; };

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '..', 'scripts');
const plugin = path.resolve(here, '..', '..', '..');
const page = (rel) => fs.readFileSync(path.join(plugin, rel), 'utf8');
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';

// The exact words every brief and page carries.
const HEAD = "SCOPE (the owner's own words for this task/PR):";
const OUTSIDE = 'A finding or idea outside this scope: write one line `OUTSIDE PR: <line>` — it goes to the end list through the tool; it is not a finding to fix now and not a question to the owner.';
const SOURCE = "The scope is the owner's own words: `<notes>/scope.md` when the builder saved his words for this PR there, else the ticket text (`ticket.md`).";
const OWNER_WORDS = 'Only the export button. Do not touch the import screen.';

// A task repository off main, a notes folder outside it with every input, and a stub codex on PATH (never run).
function fixture({ scope = '' } = {}) {
  const root = temp('v15-scope-');
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes'), state = path.join(root, 'state'), bin = path.join(root, 'bin'), home = path.join(root, 'codex-home');
  for (const d of [repo, notes, state, bin, home]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_CODEX_HOME: home, [PATH_KEY]: bin + path.delimiter + (process.env[PATH_KEY] || '') };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 2;\n');
  git('add', '-A'); git('commit', '-qm', 'task');
  fs.writeFileSync(path.join(notes, 'ticket.md'), 'The value is 2.\n');
  fs.writeFileSync(path.join(notes, 'lines.md'), '- The value is 2.\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] the value is 2\n');
  fs.writeFileSync(path.join(notes, 'none.md'), '');
  if (scope) fs.writeFileSync(path.join(notes, 'scope.md'), scope);
  const places = path.join(notes, 'places.md');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'valueOfA', '--out', places], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  const run = (...extra) => spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), ...extra], { encoding: 'utf8', windowsHide: true, env });
  return { repo, notes, git, run, read: (n) => fs.readFileSync(path.join(notes, n), 'utf8') };
}

// The scope block as a brief carries it: the head line, the words, where they came from, and the outside rule.
function assertScope(text, words, from, label) {
  const at = text.indexOf(HEAD);
  assert.ok(at >= 0, `${label}: no SCOPE line\n${text.slice(0, 600)}`);
  const block = text.slice(at, at + words.length + 600);
  assert.ok(block.includes(words), `${label}: the owner's words are not in the scope block`);
  assert.ok(block.includes(from === 'scope' ? "(saved in the notes folder as scope.md: the owner's own words for this PR)" : '(the ticket text: no scope.md was saved for this PR)'), `${label}: the scope's source is not named`);
  assert.ok(block.includes(OUTSIDE), `${label}: the outside rule is missing`);
}

test('[item 2] with scope.md saved, the review brief and the fresh-eyes brief carry the owner\'s words as SCOPE and the outside rule', () => {
  const f = fixture({ scope: OWNER_WORDS + '\n' });
  const r = f.run('--pin');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assertScope(f.read('brief.md'), OWNER_WORDS, 'scope', 'brief.md');
  assertScope(f.read('brief-fresh.md'), OWNER_WORDS, 'scope', 'brief-fresh.md');
});

test('[item 2] with no scope.md, the scope is the ticket text, and the brief says so', () => {
  const f = fixture();
  const r = f.run('--pin');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assertScope(f.read('brief.md'), 'The value is 2.', 'ticket', 'brief.md');
  assertScope(f.read('brief-fresh.md'), 'The value is 2.', 'ticket', 'brief-fresh.md');
});

test('[item 2] the recheck reviewer gets the scope too, with the outside rule', () => {
  const f = fixture({ scope: OWNER_WORDS + '\n' });
  assert.equal(f.run('--pin').status, 0);
  fs.writeFileSync(path.join(f.repo, 'a.js'), 'export const valueOfA = 2; // fixed\n');
  f.git('commit', '-qam', 'fix');
  const r = f.run('--recheck');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assertScope(f.read('brief-recheck-2.md'), OWNER_WORDS, 'scope', 'brief-recheck-2.md');
});

test('[item 2] readScope: scope.md wins, an empty scope.md falls back to the ticket, nothing gives none', () => {
  const readScope = need('readScope');
  const dir = temp('v15-scope-read-');
  // 1.5.0 item 38: the scope also carries the plan's section "What this change rests on" ('' when it was never written).
  assert.deepEqual(readScope(dir, 'Ticket words.\n'), { words: 'Ticket words.', from: 'ticket', restsOn: '' });
  fs.writeFileSync(path.join(dir, 'scope.md'), '  \n');
  assert.deepEqual(readScope(dir, 'Ticket words.\n'), { words: 'Ticket words.', from: 'ticket', restsOn: '' }, 'a blank scope.md is no scope');
  fs.writeFileSync(path.join(dir, 'scope.md'), OWNER_WORDS + '\n');
  assert.deepEqual(readScope(dir, 'Ticket words.\n'), { words: OWNER_WORDS, from: 'scope', restsOn: '' });
  assert.equal(readScope(temp('v15-scope-none-'), ''), null);
  assert.equal(need('SCOPE_SOURCE'), SOURCE);
  assert.equal(need('OUTSIDE_RULE'), OUTSIDE);
});

test('[item 2] the second reviewer\'s brief carries the scope; the short check keeps its own rule and raises nothing outside', () => {
  const buildSecondBrief = need('buildSecondBrief');
  const second = buildSecondBrief({ repo: '/r', branch: 'task', ticket: 'The value is 2.', diff: { diff: 'diff --git a/a.js b/a.js\n', failed: '', untracked: [], range: 'A B' }, scope: { words: OWNER_WORDS, from: 'scope' } });
  assertScope(second, OWNER_WORDS, 'scope', 'second brief');
  const buildRecheckBrief = need('buildRecheckBrief');
  const short = buildRecheckBrief({ repo: '/r', branch: 'task', from: 'A', to: 'B', round: 3, files: [{ name: 'a.js', lines: 1 }], notes: { list: [] }, short: { afterRound: 2, testsOnly: false, tooLarge: [] }, scope: { words: OWNER_WORDS, from: 'scope' } });
  assert.ok(short.includes(HEAD) && short.includes(OWNER_WORDS), 'the short check gets the scope words');
  assert.ok(short.includes('This short check raises nothing outside this scope, not even an `OUTSIDE PR:` line: its own rule above stands.'));
  assert.ok(!short.includes(OUTSIDE), 'the short check is not told to write OUTSIDE PR lines');
});

test('[item 2] the braintrust page gives every expert and the boss the SCOPE block, its source rule and the outside rule', () => {
  const skill = page('skills/braintrust/SKILL.md');
  assert.ok(skill.includes("- the **scope** as text, in one block: `SCOPE (the owner's own words for this task/PR): <words>`. " + SOURCE + ' With it, the rule: ' + OUTSIDE), 'Step 4 gives each advisor the scope');
  assert.ok(skill.includes('Give it the original request verbatim, the same SCOPE block and outside rule the experts got (Step 4),'), 'Step 6 gives the boss the same scope');
});

test('[item 2] every reviewer and expert role says what to do with a finding outside the scope', () => {
  const RULE = /SCOPE block holds the owner's own words for this task or PR[\s\S]{0,40}A finding or idea outside (?:it|the scope) is one line `OUTSIDE PR: <line>` for the end list: never built, never fixed now and never a question to the owner\./;
  const SHORT = /(?:SCOPE block holds the owner's own words for this task or PR|the owner's scope \(its SCOPE block\))[\s\S]{0,120}`OUTSIDE PR: <line>` for the end list[,:] never built, never fixed now and never a question to the owner\./;
  for (const f of ['agents/independent-reviewer.md', 'agents/recheck-reviewer.md', 'agents/routine-reviewer.md', 'agents/second-reviewer.md', 'agents/second-reviewer-sonnet.md',
    'agents/braintrust-expert.md', 'agents/braintrust-expert-sonnet.md', 'agents/routing-boss.md',
    'codex/agents/sanad-reviewer.toml', 'codex/agents/sanad-risk-reviewer.toml', 'codex/agents/sanad-expert.toml', 'codex/agents/sanad-practical-expert.toml', 'codex/agents/sanad-boss.toml']) {
    const text = page(f);
    assert.ok(RULE.test(text) || SHORT.test(text), f);
  }
});

test('[item 18] the final reviewer starts reading code and ticket with the experts; only its verdict waits', () => {
  const skill = page('skills/braintrust/SKILL.md');
  assert.ok(skill.includes('**The final reviewer starts with the experts.** Launch the boss in the same message as the experts: it reads the code and the ticket (the evidence pack and the source it cites) at the same time as they do. Only its verdict waits for their reports; they are sent to it as they come (Step 6).'));
  assert.ok(skill.includes('it starts reading with the specialists, and only its decision waits for their reports'), 'the roster line says it too');
  assert.ok(skill.includes('It started reading the code and the ticket with the experts (Step 4); its verdict comes once their reports are in, a late seat named and not waited for.'), 'Step 6 says it too');
  for (const f of ['agents/routing-boss.md', 'codex/agents/sanad-boss.toml']) {
    assert.ok(page(f).includes('As the final reviewer you start reading the code and the ticket at the same time as the experts; only your verdict waits for their reports, and a seat late past 15 minutes is named, not waited for (Step 4).'), f);
  }
});

test('[item 19] a seat late past 15 minutes is named in one line, added when it comes, and the panel does not wait', () => {
  const skill = page('skills/braintrust/SKILL.md');
  assert.ok(skill.includes('**A late seat does not hold the panel.** A seat with no report 15 minutes after the panel started is late: name it in one line, `LATE: <seat> — no report after 15 minutes; its report is added when it comes`, and the boss decides from the reports in hand. When the late report comes, it is added to the record and the boss reviews it (one `EXPERT REVIEW:` line), changing only the decision it affects. Time aims are never enforced on the work: the late seat is not stopped, the panel only stops waiting for it.'));
  // The other agent's rule of the same step stays.
  assert.ok(skill.includes('**Start all workers of a stage at once.**'), 'Step 4 keeps the start-together rule');
});
