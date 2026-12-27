// One commit in a pull request, always: what a push may replace, and what a pull request shows.
// Each case is a real repository. Mona is a colleague with a clone of her own.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { amend, commit, form, guard, hookSays, id, lease, named, newRepo, oneOn, passed, plain, point, run, said, send, sh, temp, write } from './help.mjs';
import * as lib from '../scripts/lib.mjs';

const pullRequest = (dir, base, kind, wanted) => { passed(dir); return hookSays(dir, `gh pr create --base ${base} --title "Fix late" --body "What changed"`, kind, wanted); };
/** Mona's clone of this repository, on one of its branches. */
function monaAt(dir, branch) {
  const hers = dir + '-mona';
  sh(temp, 'clone', '-q', '-b', branch, dir + '-origin.git', hers);
  sh(hers, 'config', 'user.name', 'Mona'); sh(hers, 'config', 'user.email', 'mona@example.com');
  return hers;
}
/** The branch fix/a went out as one commit. */
const out = (branches = ['staging']) => { const dir = newRepo({ commit: true, branches }); send(dir, 'fix/a'); return dir; };
/** The branch fix/b with one commit of the developer, on top of a branch of Mona that is not merged yet. */
function onMona() {
  const dir = newRepo(), hers = monaAt(dir, 'main');
  sh(hers, 'switch', '-qc', 'mona/low'); commit(hers, 'low.js', 'low\n'); send(hers, 'mona/low');
  sh(dir, 'fetch', '-q', 'origin'); sh(dir, 'switch', '-qc', 'fix/b', '--no-track', 'origin/mona/low'); commit(dir, 'b.js', 'x\n'); send(dir, 'fix/b');
  return { dir, hers };
}

describe('the push that replaces a commit', { concurrency: 6 }, () => {
test('however many branches origin has, the same number of git processes: on the lower branch, on the upper one, and at the push', async () => {
  const counts = async (branches) => {
    const dir = out(), trace = path.join(temp, `trace-${path.basename(dir)}`), first = id(dir);
    sh(dir, 'switch', '-qc', 'fix/up'); commit(dir, 'up.js', 'x\n'); send(dir, 'fix/up'); const up = id(dir);
    // A third of them stands somewhere else, a third on the lower commit, a third on the upper one.
    const lines = Array.from({ length: branches }, (_, i) => `create refs/heads/team/${i} ${[id(dir, 'main'), first, up][i % 3]}\n`).join('');
    lib.git(dir + '-origin.git', ['update-ref', '--stdin'], { input: lines }); sh(dir, 'fetch', '-q', 'origin'); amend(dir); passed(dir);
    const count = async (work) => { fs.rmSync(trace, { force: true }); await work({ GIT_TRACE: trace }); return fs.readFileSync(trace, 'utf8').match(/ built-in: /g).length; },
      shows = (env) => run('scripts/review.mjs', ['show'], { cwd: dir, env }),
      input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: form(dir) }, cwd: dir }),
      asks = async (env) => assert.match((await run('hooks/guard.mjs', [], { cwd: dir, env, input })).out, /"ask"[^]*Still built on the old version: team\/\d+ \(Dev\)/);
    const got = [await count(shows), await count(asks)];
    sh(dir, 'switch', '-q', 'fix/a'); return [...got, await count(shows)];
  };
  const [few, many] = await Promise.all([counts(9), counts(400)]);
  assert.deepEqual(many, few);
});
test('it asks, and names what it replaces and which files differ', async () => {
  const dir = out(); amend(dir);
  await lease(dir, 'ask', /1 commit\(s\): better\. It replaces \w+ fix: two \(Dev\) on GitHub\. Files that differ between the old and the new version: none\. The check passed/);
  await plain(dir, 'deny', new RegExp('replaces commits\\. Do: ' + form(dir))); // git would reject it, so nobody is asked
  write(dir, 'a.js', 'three\n'); amend(dir);
  await lease(dir, 'ask', /Files that differ between the old and the new version: a\.js\./);
});
test('every other form that replaces or deletes is refused', async () => {
  const dir = out(); amend(dir); passed(dir);
  const good = form(dir), old = id(dir, 'origin/fix/a'), to = (target) => good.replace('origin fix/a', target);
  await Promise.all([
    good.replace(old, old.slice(0, 12)), good.replace(old, 'origin/fix/a'), good.replace(/=\S+/, ''), good.replace('=fix/a', '=main'), good.replace('push', 'push --force'), good.replace('git', 'git -C .'),
    to('origin'), to('origin +fix/a'), to('origin :fix/a'), to('origin main'), to('origin fix/a main'), good + ' && echo done', `bash -c "${good}"`,
  ].map((command) => hookSays(dir, command, 'deny', /./)));
});
test('only the current branch goes out, and no shared one', async () => {
  const dir = out(), old = id(dir, 'origin/fix/a');
  sh(dir, 'switch', '-qc', 'fix/b'); await lease(dir, 'deny', /Only the current branch \(fix\/b\)/, old, 'fix/a');
  sh(dir, 'switch', '-q', 'staging'); await lease(dir, 'deny', /staging is a shared branch/);
});
test('it needs everything that the plain push needs', async () => {
  const dir = out(); amend(dir);
  await hookSays(dir, form(dir), 'deny', /no check of exactly this code/);
  commit(dir, 'b.js', 'x\n'); await lease(dir, 'deny', /2 commits instead of one/);
  sh(dir, 'reset', '-q', '--hard', 'HEAD~1'); write(dir, 'a.js', 'AKIA' + 'ABCDEFGHIJKLMNOP'); amend(dir); await lease(dir, 'deny', /take it out of that commit/);
});
test('a commit on origin that this clone did not see come is never replaced', async () => {
  const dir = out(), hers = monaAt(dir, 'fix/a'); commit(hers, 'm.js', 'x\n'); send(hers, 'fix/a', 'fix/a:mona/own');
  await lease(dir, 'deny', /origin has \w{40} on fix\/a now\. Do: git fetch origin/);
  // Her own branch brings the same commit here. That she put it on fix/a too is still not known.
  sh(dir, 'fetch', '-q', 'origin', '+refs/heads/mona/own:refs/remotes/origin/mona/own');
  const wanted = /this clone did not see it come\. Do: git fetch origin "\+refs\/heads\/fix\/a:refs\/remotes\/origin\/fix\/a"/;
  await lease(dir, 'deny', wanted, id(hers)); sh(dir, 'merge', '-q', id(hers)); await plain(dir, 'deny', wanted);
  await hookSays(dir, 'git fetch origin "+refs/heads/fix/a:refs/remotes/origin/fix/a"', 'none', /^$/);
});
test('what a colleague put on this branch is never rewritten, wherever else it is too: the change goes on top as one commit', async () => {
  for (const [name, make] of Object.entries({
    'her own commit': (hers) => commit(hers, 'm.js', 'x\n'),
    'the commit of the developer, changed by her': (hers) => sh(hers, 'commit', '-q', '--amend', '-m', 'hers'),
  })) {
    const dir = out(), mine = id(dir), hers = monaAt(dir, 'fix/a'), wanted = /somebody else has a commit on fix\/a, so it is never rewritten[^]*on top of origin\/fix\/a as one commit/;
    make(hers); send(hers, '+fix/a', 'fix/a:mona/own'); sh(dir, 'fetch', '-q', 'origin');
    amend(dir, 'without hers'); await lease(dir, 'deny', wanted); await plain(dir, 'deny', wanted);
    sh(dir, 'reset', '-q', '--hard', 'origin/fix/a'); commit(dir, 'b.js', 'x\n'); await plain(dir, 'ask', /1 commit\(s\): fix: b\.js/);
    commit(dir, 'b.js', 'y\n'); await plain(dir, 'deny', new RegExp(`2 commits instead of one\\. Do: git reset --soft ${id(hers)}, then one git commit`));
    // A clone without the log cannot know how it came, so it stays.
    fs.rmSync(path.join(dir, '.git', 'logs', 'refs', 'remotes'), { recursive: true }); sh(dir, 'reset', '-q', '--hard', mine); amend(dir, 'without hers');
    assert.equal(lib.onOrigin(dir).theirs.length, 1, name);
  }
});
test('a commit of a colleague that came there by the own push may be replaced', async () => {
  const { dir, hers } = onMona(), old = id(hers).slice(0, 7);
  sh(hers, 'commit', '-q', '--amend', '-m', 'low, again'); send(hers, '+mona/low'); sh(dir, 'fetch', '-q', 'origin');
  const { how } = point(dir, 'one'); assert.match(how, /the lower branch mona\/low was rewritten or merged/);
  sh(dir, ...named(how, 'rebase'));
  await lease(dir, 'ask', new RegExp(`1 commit\\(s\\): fix: b\\.js\\. It replaces \\w+ fix: b\\.js \\(Dev\\); ${old}\\w* fix: low\\.js \\(Mona\\) on GitHub`));
});
test('it names each branch of origin that still stands on the old commit, with its last author', async () => {
  const dir = out(), hers = monaAt(dir, 'fix/a');
  send(dir, 'fix/a:refs/heads/fix/same'); sh(hers, 'switch', '-qc', 'mona/up'); commit(hers, 'm.js', 'x\n'); send(hers, 'mona/up'); sh(dir, 'fetch', '-q', 'origin'); amend(dir);
  await lease(dir, 'ask', /It replaces \w+ fix: two \(Dev\) on GitHub\. Still built on the old version: fix\/same \(Dev\), mona\/up \(Mona\)\./);
  const more = [1, 2, 3, 4, 5].map((n) => 'fix/same' + n); send(dir, ...more.map((name) => 'origin/fix/a:refs/heads/' + name));
  commit(hers, 'm.js', 'y\n'); send(hers, 'mona/up');
  await lease(dir, 'ask', /old version: fix\/same \(Dev\), (?:fix\/same\d \(Dev\)(?:, )?){5}\. Not looked at[^:]*: mona\/up\./);
});
});

describe('one commit in a pull request', { concurrency: 6 }, () => {
test('also after the first push and without a plan, on the newest base that the branch holds', () => {
  const dir = out(); assert.equal(point(dir, 'one'), undefined);
  commit(dir, 'b.js', 'x\n'); assert.equal(point(dir, 'one').what, '2 commits instead of one'); sh(dir, 'reset', '-q', '--hard', 'HEAD~1');
  sh(dir, 'switch', '-q', 'main'); commit(dir, 'c.js', 'new\n'); send(dir, 'main'); sh(dir, 'switch', '-q', 'fix/a'); sh(dir, 'merge', '-q', 'main', '-m', 'newer');
  assert.ok(point(dir, 'one').how.startsWith(`git reset --soft ${id(dir, 'main')}, then one git commit`), point(dir, 'one').how); // on its first base the commit would hold the work of others
  oneOn(dir, 'main'); assert.equal(point(dir, 'one'), undefined);
});
test('when the lower branch was rewritten or merged, the exact command moves only the own commit', async () => {
  for (const [onto, change] of [
    ['fix/a', (d) => { sh(d, 'switch', '-q', 'fix/a'); amend(d); send(d, '+fix/a'); }],
    ['main', (d) => { sh(d, 'switch', '-q', 'main'); commit(d, 'a.js', 'two\n'); send(d, 'main'); sh(d + '-origin.git', 'branch', '-D', 'fix/a'); }], // merged as a new commit, and deleted there
  ]) {
    const dir = out([]), move = ['rebase', '--onto', 'origin/' + onto, id(dir)];
    sh(dir, 'switch', '-qc', 'fix/b'); commit(dir, 'b.js', 'x\n'); await plain(dir, 'ask', /1 commit/);
    change(dir); sh(dir, 'switch', '-q', 'fix/b'); await plain(dir, 'deny', new RegExp(`lower branch fix/a was rewritten or merged, so only your own commit moves: git ${move.join(' ')}\\.`));
    sh(dir, ...move); await plain(dir, 'ask', /1 commit\(s\): fix: b\.js/);
  }
});
test('a branch that stands on this one is no base for it', () => {
  const dir = out(), two = () => point(dir, 'one')?.what === '2 commits instead of one', first = id(dir);
  sh(dir, 'switch', '-qc', 'fix/p2'); commit(dir, 'b.js', 'x\n'); send(dir, 'fix/p2'); sh(dir, 'switch', '-qc', 'fix/p3'); commit(dir, 'c.js', 'x\n'); send(dir, 'fix/p3');
  sh(dir, 'switch', '-q', 'fix/a'); commit(dir, 'a.js', 'three\n'); assert.ok(two()); assert.ok(point(dir, 'one').how.startsWith(`git reset --soft ${id(dir, 'main')},`), point(dir, 'one').how);
  oneOn(dir, 'main'); assert.ok(!two()); send(dir, '+fix/a');
  // Now fix/p2 holds the old commit, and fix/p3 on origin does too.
  sh(dir, 'switch', '-q', 'fix/p2'); assert.ok(two()); assert.deepEqual(named(point(dir, 'one').how, 'rebase'), ['rebase', '--onto', 'origin/fix/a', first]);
  // The same when the commit was made before the branch got its name.
  const later = newRepo({ commit: true }); sh(later, 'switch', '-qc', 'fix/p1'); send(later, 'fix/p1');
  sh(later, 'switch', '-qc', 'fix/p2'); commit(later, 'b.js', 'x\n'); send(later, 'fix/p2'); sh(later, 'switch', '-q', 'fix/p1'); commit(later, 'c.js', 'x\n');
  assert.equal(point(later, 'one').what, '2 commits instead of one');
  // One branch was split into two: the lower part is the base of the upper one, also when the lower one moves on.
  const split = newRepo({ commit: true }); sh(split, 'branch', 'fix/p1'); commit(split, 'b.js', 'x\n'); send(split, 'fix/p1'); assert.equal(point(split, 'one'), undefined);
  send(split, 'fix/a'); sh(split, 'switch', '-q', 'fix/p1'); commit(split, 'c.js', 'x\n'); send(split, 'fix/p1'); sh(split, 'switch', '-q', 'fix/a'); assert.equal(point(split, 'one'), undefined);
  // A branch that merged this one does not stand on it.
  const merged = out(); sh(merged, 'switch', '-qc', 'epic', 'main'); sh(merged, 'merge', '-q', '--no-ff', 'fix/a', '-m', 'into'); send(merged, 'epic');
  sh(merged, 'switch', '-q', 'fix/a'); commit(merged, 'b.js', 'x\n'); assert.equal(point(merged, 'one'), undefined);
});
test('a lower branch that was merged by squash: still on origin, or gone here too after a fetch that prunes', () => {
  for (const gone of [false, true]) {
    const dir = out([]), old = id(dir); sh(dir, 'switch', '-qc', 'fix/b'); commit(dir, 'b.js', 'x\n');
    sh(dir, 'switch', '-q', 'main'); commit(dir, 'a.js', 'two\n'); commit(dir, 'c.js', 'x\n'); send(dir, 'main'); sh(dir, 'switch', '-q', 'fix/b');
    if (gone) { sh(dir + '-origin.git', 'branch', '-D', 'fix/a'); sh(dir, 'fetch', '-q', '--prune', 'origin'); }
    const { how } = point(dir, 'one'); assert.match(how, gone ? new RegExp(`^this branch was put on ${old}`) : /^the lower branch fix\/a was rewritten or merged/);
    const move = named(how, 'rebase'); assert.deepEqual(move, ['rebase', '--onto', 'origin/main', old]);
    sh(dir, ...move); assert.equal(point(dir, 'one'), undefined); assert.equal(sh(dir, 'diff', '--name-only', 'main', 'HEAD'), 'b.js');
  }
});
test('merged by squash into the branch of the team and released since: it moves onto the branch of the team', () => {
  const dir = out(), old = id(dir); sh(dir, 'switch', '-qc', 'fix/b'); commit(dir, 'b.js', 'x\n');
  sh(dir, 'switch', '-q', 'staging'); commit(dir, 'a.js', 'two\n'); sh(dir, 'switch', '-q', 'main'); sh(dir, 'merge', '-q', '--no-ff', 'staging', '-m', 'release'); send(dir, 'staging', 'main');
  sh(dir, 'switch', '-q', 'fix/b'); assert.deepEqual(named(point(dir, 'one').how, 'rebase'), ['rebase', '--onto', 'origin/staging', old]);
});
test('the words of the developer leave two commits as they are, when they came after the second one', async () => {
  const dir = out(); commit(dir, 'b.js', 'x\n'); passed(dir); send(dir, 'fix/a');
  const words = 'leave it as two commits', at = Number(sh(dir, 'log', '-1', '--format=%ct')) * 1000, pr = 'gh pr create --base staging --title x --body y';
  const asked = async (time) => guard(pr, { cwd: dir, transcript: said(dir, [{ type: 'user', timestamp: new Date(time).toISOString(), message: { content: words } }]) });
  const before = await asked(at + 1000); assert.equal(before.kind, 'deny'); assert.doesNotMatch(before.text, /rebase --onto origin/); // both are the developer's own: nothing moves
  lib.writeJson(lib.acceptFile(dir, lib.treeOf(dir)), { one: { what: point(dir, 'one').what, words } });
  assert.equal((await asked(at - 60_000)).kind, 'deny'); const after = await asked(at + 1000); assert.equal(after.kind, 'ask', after.text); assert.match(after.text, /It shows 2 commit/);
});
test('it shows only the commit of this branch: a lower branch is its base, or the own commit moves', async () => {
  const { dir } = onMona(), lower = id(dir, 'origin/mona/low');
  await pullRequest(dir, 'main', 'deny', new RegExp(`also show 1 commit\\(s\\) of mona/low that main does not have: \\w+ fix: low\\.js \\(Mona\\)\\. Do: [^]*gh pr create --base mona/low\\. Or [^]*git rebase --onto origin/main ${lower}`));
  await pullRequest(dir, 'mona/low', 'ask', /It shows 1 commit\(s\): \w+ fix: b\.js \(Dev\)\./);
  sh(dir, 'rebase', '-q', '--onto', 'origin/main', lower); await lease(dir, 'ask', /1 commit\(s\): fix: b\.js/); send(dir, '+fix/b');
  await pullRequest(dir, 'main', 'ask', /It shows 1 commit/);
  // A lower branch of the developer counts the same.
  const own = out(); sh(own, 'switch', '-qc', 'fix/b'); commit(own, 'b.js', 'x\n'); send(own, 'fix/b');
  await pullRequest(own, 'staging', 'deny', /also show 1 commit\(s\) of fix\/a that staging does not have/); await pullRequest(own, 'fix/a', 'ask', /It shows 1 commit/);
});
test('a release branch is never named as the base', async () => {
  const dir = newRepo({ branches: ['staging'] }); sh(dir, 'switch', '-q', 'main'); commit(dir, 'hot.js', 'x\n'); send(dir, 'main');
  sh(dir, 'switch', '-qC', 'fix/a'); commit(dir, 'a.js', 'two\n'); send(dir, 'fix/a');
  await pullRequest(dir, 'staging', 'deny', /also show 1 commit\(s\) of main that staging does not have: \w+ fix: hot\.js \(Dev\)\. Do: move only your own commit: git rebase --onto origin\/staging/);
});
test('what colleagues put on this branch belongs to it, with one commit on top', async () => {
  const on = (dir, branch) => { const hers = monaAt(dir, branch); commit(hers, 'm.js', 'x\n'); send(hers, branch, branch + ':mona/own'); sh(dir, 'pull', '-q', 'origin', branch); commit(dir, 'c.js', 'x\n'); send(dir, branch); };
  const dir = out(); on(dir, 'fix/a'); await pullRequest(dir, 'staging', 'ask', /It shows 3 commit\(s\)/);
  // The branch below is still not of this one. Nothing can move under her commit, so only the other base is left.
  const above = out(); sh(above, 'switch', '-qc', 'fix/b'); commit(above, 'b.js', 'x\n'); send(above, 'fix/b'); on(above, 'fix/b');
  await pullRequest(above, 'staging', 'deny', /1 commit\(s\) of fix\/a that staging does not have: \w+ fix: two \(Dev\)\. Do: take that branch as the base: gh pr create --base fix\/a$/);
  await pullRequest(above, 'fix/a', 'ask', /It shows 3 commit/);
});
});
