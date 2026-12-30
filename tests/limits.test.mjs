// The hard limits of Sanad. Something does not fit: make it simpler. Only the owner raises a number.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, run, sh, temp } from './help.mjs';

const read = (...file) => fs.readFileSync(path.join(root, ...file), 'utf8'), page = read('SANAD.md');
const size = (...folders) => folders.flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => read(d, f).length)).reduce((a, b) => a + b, 0);

// The owner raised the numbers last on 2026-12-30.
test('a session loads the page in parts under 10,000 characters, with the real folder and the language of the developer in it', async () => {
  // Claude Code cuts a hook's output at 10,000 characters, each one on its own: so the page comes whole.
  const parts = JSON.parse(read('hooks', 'hooks.json')).hooks.SessionStart.flatMap((s) => s.hooks).map((h) => h.args.slice(1));
  const load = () => Promise.all(parts.map(async (args) => (await run('hooks/page.mjs', args, { cwd: temp })).out));
  assert.match((await load()).join(''), /The plan page, for this developer: the language they write in\. /);
  sh(temp, 'config', '--global', 'sanad.language', 'Simple English, $& short.');
  const out = await load(), whole = out.join('');
  assert.match(whole, /The plan page, for this developer: Simple English, \$& short\. /);
  assert.ok(out.length === 3 && out.every((part) => part.length < 10_000 && part.startsWith('# Sanad')), 'each part says what it is');
  assert.ok(!/\{\w+\}/.test(whole) && whole.includes('/scripts/check.mjs'));
  for (const line of page.split(/\r?\n/).filter((l) => !l.includes('{'))) assert.ok(whole.includes(line), line);
});
test('a helper gets at most 6,300 characters', () => {
  for (const f of fs.readdirSync(path.join(root, 'agents'))) assert.ok(read('agents', f).length <= 6300, f);
});
test('no script, helper, README or SANAD.md names Codex any more, only what the README says to take out after 1.x', () => {
  const files = ['scripts', 'agents'].flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => d + '/' + f));
  for (const f of ['SANAD.md', ...files]) assert.doesNotMatch(read(f), /codex/i, f);
  assert.doesNotMatch(read('README.md').replace(/^## .* 1\.x$[^]*?(?=^## )/gm, ''), /codex/i);
});
test("no needless wait, no program of the developer's PC is touched, and a rule is tested in full once", () => {
  const runner = read('agents', 'runner.md'), after = page.slice(page.indexOf('**5. Fix once.**'), page.indexOf('**6. Hand over**'));
  assert.match(after, /reviewer who is ready first[^]*waits for the two reviewers and for a `check`[^]*in one message[^]*`check`;[^]*`prove`[^]*brief --again[^]*the runner/);
  assert.match(after, /one commit:[^]*another one covers it goes out[^]*the runner found by then[^]*the last `check` and `prove` in one message[^]*access, money or saved data[^]*the test comes back/);
  assert.match(page, /\*\*6\. Hand over\*\*, as soon as the second read is closed and the last `check` is green\. They said push already\? Then push now[^\n]*Nobody waits for the runner[^]*still fixed, with its test/);
  assert.match(page, /nobody starts, installs or closes a program/); assert.match(runner, /start, install and close no program/);
  assert.match(runner, /Three minutes on the same problem: take another way\. Six minutes: stop[^]*main example first[^]*answer at once/);
  assert.match(page, /tested in full once[^]*first refused[^]*one test: it uses the rule/); assert.match(page, /The guard refuses `git add -A`/);
  for (const f of ['reviewer-one', 'reviewer-two']) assert.match(read('agents', f + '.md'), /no page, app or known caller sends/), assert.match(read('agents', f + '.md'), /shared branch moved on[^]*newer code use that this change removes or renames/);
  for (const f of ['reviewer-one', 'reviewer-two']) assert.match(read('agents', f + '.md'), /condition under which it is false[^]*or approved in the plan is approved/);
  assert.match(read('agents', 'reviewer-one.md'), /where it is written[^]*strict in tests[^]*`Read \| <file>/);
  assert.match(read('agents', 'reviewer-two.md'), /list before you judge[^]*known standard[^]*one by one[^]*nobody wrote[^]*Who writes each value[^]*`Check \| <what is decided>/);
  assert.match(page, /where it is written[^]*who writes it, and in which case[^]*proves what its name says[^]*a claim, not an approval/);
  for (const text of [page, read('agents', 'reviewer-one.md'), read('agents', 'reviewer-two.md')]) assert.match(text, /which line of our code that exists now turns it red when it is changed\? None: [^\n]*goes out\. A test that something deleted stays deleted has none\./);
  assert.match(read('agents', 'reviewer-one.md'), /work repeated for every row/);
  assert.match(read('agents', 'reviewer-one.md'), /second and last read[^]*`Closed <number>`[^]*all tests of the branch as one set/);
});
test('reviewer two follows each value from outside to where it is used, and looks for what nobody thought of; reviewer one does not take it out again', () => {
  const two = read('agents', 'reviewer-two.md');
  assert.match(two, /value from outside end\?[^]*SQL injection[^]*XSS[^]*a command, a file path[^]*SSRF[^]*a redirect, a log[^]*mass assignment[^]*XML[^]*Nothing does: a fault/);
  assert.match(two, /did nobody think of\?[^]*a time limit, and no open transaction[^]*limit on tries[^]*CSRF[^]*CORS[^]*its reader may not know[^]*can be guessed[^]*a known hole[^]*in memory[^]*closed, after an error too[^]*blocks it[^]*success after it[^]*Redis[^]*depends on[^]*each write clears it, it expires[^]*a shared key[^]*Only data that many read at once needs one: never one user's own list/);
  assert.match(read('agents', 'reviewer-one.md'), /timeouts nobody asked about, never that of an outside call/);
});
test('a changed page follows the design of the project: read before, built with its parts, held against it, and reviewed', () => {
  const at = ['When a page changes, read its design first', 'Never guess a design', '**2. Plan', '**3. Build.**', "A page uses the project's own components", '**4. Review', 'hold it against the design', '**5. Fix once.**'].map((part) => page.indexOf(part));
  assert.ok(at.every((place, i) => place > (at[i - 1] ?? 0)), String(at));
  assert.match(read('agents', 'reviewer-one.md'), /made by hand where the project has its own/);
  assert.match(read('agents', 'runner.md'), /right to left[^]*narrow window/);
});
test("the page says how the project's own tests and quick checks are found, once", () => {
  assert.match(page, /first the CI file, then the compose file, Makefile or scripts, then the rules files[^]*`check --commands`[^]*\*\*2\. Plan/);
  assert.match(page, /\*\*What was done\*\*[^]*\*\*The code from start to end\*\*[^]*own commands that `check` used, and in one line the slow checks left to CI/);
});
test('each helper has its model and its effort, and the one that runs the app cannot edit a file', () => {
  const head = (f) => /^---\r?\n([^]*?)\r?\n---/.exec(read('agents', f + '.md'))[1];
  for (const f of ['reviewer-one', 'reviewer-two']) assert.match(head(f), /^model: opus$[^]*^effort: high$/m, f);
  assert.match(head('judge'), /^model: opus$[^]*^effort: medium$[^]*^tools: Read, Grep, Glob, Bash$/m); assert.match(head('reader'), /^model: sonnet$[^]*^effort: low$/m); assert.match(head('runner'), /^model: sonnet$[^]*^effort: medium$[^]*^disallowedTools: .*\bEdit\b/m);
});
test('the page: two sizes, the plan page with its parts in order, prove before the last check, and when the app stops', () => {
  assert.match(page, /\*\*Small\*\*[^\n]*\*\*Normal\*\*/);
  const parts = ['**2. Plan', 'run `review ticket <file>`', 'Open every picture, file and link', 'Then `review plan` without a file', '**Each line of the ticket**', '**What the ticket does not say, and we must cover**', '**The technical decision**', '`sanad:judge` holds it', '**A split**', '**3. Build.**'].map((part) => page.indexOf(part));
  assert.ok(parts.every((at, i) => at > (parts[i - 1] ?? 0)), String(parts));
  assert.match(page, /copied, never invented/); assert.match(page, /cannot be opened\? Ask the developer for it now, before the plan[^]*Two looks before a question[^]*never "a ticket of its own"[^]*who writes it, and in which case, also a job[^]*Who shows or counts it, for every role\?[^]*wait for their go, in a Small task[^\n]*No code and no test is written before it/);
  const form = read('plan.md'); assert.match(form, /Whole sentences with the name of the person[^]*What somebody sees, not `null`[^]*Never guess[^]*stands in the fourth cell/); assert.match(form, /down to the column: who writes it[^]*What the ticket says is built, and never asked/);
  assert.match(page, /what it was, where it is written and why it is there[^]*the lock comes before the door[^]*`Against`[^]*tell them at once/);
  assert.match(page, /At the start of each of the six steps[^\n]*what is left, and whether you need anything/); assert.match(page, /in two calls: `git add <file> <file>`, then `git commit`/);
  assert.match(page, /\*\*Then your turn ends\.\*\*[^]*then we walk through the code\.[^]*the walk is over: push[^]*only after their word/);
  assert.match(page, /no local address, test account or password[^]*The plan stays as it was written\. One new part goes above it/); assert.match(read('agents', 'runner.md'), /the answer as it came/);
  assert.match(page, /by itself when the commit is pushed, or two hours after the last commit or `app wait`/);
  assert.match(page, /two nearest test files are the measure/); assert.match(read('agents', 'reviewer-one.md'), /AGENTS\.md[^]*What can go:/);
  assert.ok(page.indexOf('Run `prove`') > 0 && page.indexOf('Run `prove`') < page.indexOf('**5. Fix once.**'), 'prove comes with the first check');
});
test('the runner starts with the branch, before the plan, and it and the page know the commands', () => {
  const runner = read('agents', 'runner.md'), at = page.indexOf('sanad:runner');
  assert.ok(at > 0 && at < page.indexOf('**2. Plan'));
  assert.match(page, /`remote run "<command>"`/); assert.match(page, /check --only <test file>/);
  assert.match(runner, /<remote> app wait/); assert.match(runner, /start\.mjs[^]*take nothing out[^]*<remote> app fill \[<service>\] <file>`, never by a restart/);
  assert.match(runner, /signin\.mjs[^]*see it before the plan[^]*the code is committed[^]*what a request proves with a request[^]*await open\(/);
});
test('scripts and hook together stay under 446,000 characters, as Prettier formats them at 140 columns, and the tests under 257,000', () => {
  assert.ok(size('scripts', 'hooks') <= 446_000, String(size('scripts', 'hooks')));
  assert.ok(size('tests') <= 257_000, String(size('tests')));
});
test('the page knows the parts of a big task, how a report comes in, and the push that replaces a commit', () => {
  assert.match(read('plan.md'), /\| Part 1 \|/); assert.match(page, /hands in its own report[^]*the line `Part 2 of 3`[^]*--force-with-lease=<branch>:<full id[^]*rebase --onto <new base>/);
});
test('one hook process per shell command, none per edit, none at the end', () => {
  const { hooks } = JSON.parse(read('hooks', 'hooks.json'));
  assert.deepEqual(Object.keys(hooks).sort(), ['PreToolUse', 'SessionStart']);
  assert.deepEqual(hooks.PreToolUse.map((h) => [h.matcher, h.hooks.map((one) => one.onFailure)]), [['Bash|PowerShell|Monitor', ['block']]]);
});
