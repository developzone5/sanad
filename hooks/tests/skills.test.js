'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// Every file is the plugin's own, found from this test's place: the plugin root is two folders up.
// 2026-12-10 (plugin PR): the Codex entry points are the plugin's codex/skills (the setup step places them in
// ~/.agents/skills with the plugin root written in); the canonical skills, agents and pages are the plugin's own.
// 2026-12-10 (plugin PR, Part 4): pages are checked for what a tool or hook reads (front matter, machine tokens, links,
// the step headings); their prose sentences are no longer compared word for word.
const root = path.resolve(__dirname, '..', '..');
const canonicalRoot = path.join(root, 'skills');
const entryRoot = path.join(root, 'codex', 'skills');
const agentRoot = path.join(root, 'agents');
// Every `${CLAUDE_PLUGIN_ROOT}/...` path a page names, and whether it is a file of this plugin.
const pluginPaths = (text) => [...text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s)`'"]+)/g)].map((m) => m[1].replace(/[.,;:]+$/, ''));
const missingPluginPaths = (text) => pluginPaths(text).filter((p) => !fs.existsSync(path.join(root, p)));

test('Codex workflow entrypoints resolve to one current canonical procedure', () => {
  for (const name of ['sanad', 'braintrust', 'gate', 'ship', 'spec']) {
    const canonical = fs.readFileSync(path.join(canonicalRoot, name, 'SKILL.md'), 'utf8');
    const entry = fs.readFileSync(path.join(entryRoot, name, 'SKILL.md'), 'utf8');
    assert.ok(pluginPaths(entry).includes('skills/' + name + '/SKILL.md'), name + ' points at its canonical page');
    assert.deepEqual(missingPluginPaths(entry), [], name + ': every plugin path it names exists');
    const canonicalFront = /^---\r?\n[\s\S]*?\r?\n---/.exec(canonical)[0];
    const expectedFront = name === 'sanad' ? canonicalFront.replace('effort: medium', 'effort: xhigh') : canonicalFront;
    assert.equal(/^---\r?\n[\s\S]*?\r?\n---/.exec(entry)[0], expectedFront);
    assert.doesNotMatch(entry, /## Step |## Flow|## Template|built-in \*\*`\/verify`/);
  }
});
test('the security checklist entrypoint resolves to the canonical checklist', () => {
  const entry = fs.readFileSync(path.join(entryRoot, 'gate/security-checklist.md'), 'utf8');
  assert.ok(pluginPaths(entry).includes('skills/gate/security-checklist.md'));
  assert.deepEqual(missingPluginPaths(entry), []);
});
// 2026-11-25 (owner): effort by role. The second look, the note check, the re-check after a fix and the practical
// experts run at high; the fresh eyes and risk reviewer, the whole diff of a Big task, the deep expert seats and the
// boss stay xhigh. Each role that moved shares no agent file with a role that stays.
test('pinned agent types exist with their model, their role effort and no write tools', () => {
  for (const [name, model, effort] of [['independent-reviewer', 'opus', 'xhigh'], ['braintrust-expert', 'opus', 'xhigh'], ['routing-boss', 'fable', 'xhigh'], ['routine-reviewer', 'sonnet', 'xhigh'],
    ['braintrust-expert-sonnet', 'sonnet', 'high'], ['recheck-reviewer', 'sonnet', 'high'], ['second-look', 'opus', 'high'], ['note-checker', 'opus', 'high']]) {
    const text = fs.readFileSync(path.join(agentRoot, name + '.md'), 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)[1];
    assert.match(front, new RegExp('^name: ' + name + '$', 'm'), name);
    assert.match(front, /^description: \S/m, name);
    assert.match(front, new RegExp('^model: ' + model + '$', 'm'), name);
    assert.match(front, new RegExp('^effort: ' + effort + '$', 'm'), name);
    // The description names the same effort as the setting, so the agent list does not say the old one.
    assert.doesNotMatch(front.match(/^description: .*$/m)[0], new RegExp('\\bat (?!' + effort + '\\b)\\w+ effort\\b'), name);
    assert.match(front, /^disallowedTools: .*\bWrite\b.*\bEdit\b/m, name);
  }
});

// The tools that print a launch line name the agent file of their role, so the role runs at its own effort. A plugin
// agent is launched by its plugin name, sanad:<agent> (2026-12-10, plugin PR).
test('the second look, the note check and the re-check launch their own agent files', async () => {
  const scripts = path.join(canonicalRoot, 'gate/scripts');
  const url = (f) => require('node:url').pathToFileURL(path.join(scripts, f)).href;
  const siblings = await import(url('siblings.mjs'));
  const noteCheck = await import(url('note-check.mjs'));
  const brief = await import(url('review-brief.mjs'));
  assert.match(siblings.launchLine('C:/n/siblings-brief.md'), /^LAUNCH: Agent sanad:second-look · prompt: Seat: Sibling check/);
  assert.match(noteCheck.launchLine('C:/n/note-check-brief.md'), /^LAUNCH: Agent sanad:note-checker · prompt: Seat: Note check/);
  assert.match(noteCheck.launchLine('C:/n/note-check-brief.md', false), /^LAUNCH: Agent sanad:note-checker · /);
  assert.match(brief.buildRecheckLaunch({ brief: 'C:/n/b.md', repo: 'C:/r', round: 2, risk: {} }), /Agent sanad:recheck-reviewer/);
  // 2026-11-28 (owner, batch c task 2): a Claude task's Big round has no routine-reviewer seat; a Codex task keeps its
  // own whole diff, and the reviewer test keeps the routine-reviewer prompt.
  const bigClaude = brief.buildLaunch({ brief: 'C:/n/b.md', fresh: 'C:/n/f.md', repo: 'C:/r', branch: 'x', size: 'big' });
  assert.doesNotMatch(bigClaude, /routine-reviewer|^## Whole diff/m);
  assert.match(brief.buildLaunch({ brief: 'C:/n/b.md', fresh: 'C:/n/f.md', repo: 'C:/r', branch: 'x', size: 'big', engine: 'codex' }), /^## Whole diff \(Codex\)/m);
  // The hooks know a reviewer run by its first words; the prompt names the brief it reads.
  assert.match(brief.wholeDiffPrompt('C:/n/b.md'), /^You are the independent reviewer\b[^\n]*C:\/n\/b\.md/);
});
// 2026-11-12: the loop is one short page. It had grown to 63 KB in 18 dated layers with rules that
// contradicted each other, and rules written there were skipped. These lines keep it one page: every step, the
// note answer forms the hooks read, no history and no list of old bugs.
test('the loop is one short page: every step, the note answer forms, no bug list', () => {
  const dir = path.join(canonicalRoot, 'sanad/reference');
  const loop = fs.readFileSync(path.join(dir, 'loop.md'), 'utf8');
  // Measured without line-ending bytes (2026-11-16: release 7 passed here with LF and failed on CI and the test
  // machine, whose checkouts use CRLF: the same page, 102 bytes apart).
  const size = Buffer.byteLength(loop.replace(/\r\n/g, '\n'));
  assert.ok(size < 14000, 'loop.md is ' + size + ' bytes: keep it one page; detail belongs in loop-rare-cases.md');
  // The step headings are the steps of the printed steps table (one-home.test.mjs compares them with steps.mjs).
  for (const step of ['## Step 1 —', '## Step 1.5 —', '## Step 2 —', '## Step 3 —', '## Step 3.5 —', '## Step 4 —', '## Step 5 —']) assert.ok(loop.includes(step), step);
  // The answer lines the stop gate and the push guard read.
  assert.match(loop, /NOTE <n>: fixed — /);
  assert.match(loop, /NOTE <n>: user — "/);
  assert.match(loop, /NOTE <n>: refuted — /);
  assert.ok(loop.includes('`REVIEW: PASS|FAIL'), 'the verdict line');
  assert.doesNotMatch(loop, /missed-bug|20\d\d-\d\d-\d\d/i, 'no bug list and no dated history in the loop');
  for (const file of ['review-checklist.md', 'loop-rare-cases.md']) {
    assert.ok(loop.includes('(' + file + ')'), file + ' is linked from the loop');
    assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /missed-bug/i, file);
  }
  // Every local link in the three files points at a file that exists.
  for (const file of ['loop.md', 'review-checklist.md', 'loop-rare-cases.md']) {
    for (const [, target] of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/\]\(([^)#]+\.md)\)/g)) assert.ok(fs.existsSync(path.join(dir, target)), file + ' → ' + target);
  }
});
test('sonnet-worker is pinned to Sonnet, cannot spawn agents, and answers STOP when the work is not mechanical', () => {
  const text = fs.readFileSync(path.join(agentRoot, 'sonnet-worker.md'), 'utf8');
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)[1];
  assert.match(front, /^name: sonnet-worker$/m);
  assert.match(front, /^model: sonnet$/m);
  assert.match(front, /^disallowedTools: .*\bAgent\b/m);
  assert.match(text, /STOP: not mechanical/);
});
test('the review checklist holds the item lines and the report shape; the reviewer agent files point to it', () => {
  // 2026-11-12: the reviewers' checklist moved out of the loop into its own file.
  const checklist = fs.readFileSync(path.join(canonicalRoot, 'sanad/reference/review-checklist.md'), 'utf8');
  for (const line of ['ENTRY POINTS:', 'MEANING:', 'HYGIENE:', 'CI-SKIPPED:', 'USERS FOUND BY SEARCH:', 'BEST DESIGN:', 'OLD CODE TOO:']) assert.ok(checklist.includes('- `' + line + '`'), line);
  // 2026-11-30 (light path B task 1): an extra test is a line of the NOTES block.
  assert.match(checklist, /`EXTRA TEST \| <file:line> \| /);
  assert.ok(checklist.includes('`RECOMMEND: PASS|FAIL`'), 'the report shape is in the checklist');
  for (const name of ['independent-reviewer', 'routine-reviewer']) {
    const text = fs.readFileSync(path.join(agentRoot, name + '.md'), 'utf8');
    // The agent files keep the role and the limits. The checklist is the one item list and the one report
    // shape: three copies of the list had 27, 24 and 20 items.
    assert.match(text, /sanad\/reference\/review-checklist\.md/, name);
    assert.doesNotMatch(text, /CALLERS, ENTRY POINTS|COVERAGE, MISSED/, name + ' holds no checklist item list');
    // The workflow no longer reads a list of old bugs (user 2026-11-12).
    assert.doesNotMatch(text, /missed-bug/i, name);
  }
});
