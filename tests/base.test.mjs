// One commit holds all files. On a base that the branch never took in it takes back the work of others: refused, and nothing honest is.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { amend, commit, id, lease, named, newRepo, oneOn, plain, point, send, sh, write } from './help.mjs';

const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `line ${n}\n`).join('');
/** Changes one line of x.js. */
const line = (dir, n, text) => commit(dir, 'x.js', fs.readFileSync(path.join(dir, 'x.js'), 'utf8').replace(new RegExp(`(?<=^(?:.*\\n){${n - 1}}).*`), text));
/** The branch fix/a with one commit. After it a colleague changed the shared branch, and this clone fetched that. */
function colleagueMerged({ shared = 'main', files = {}, mine = (d) => commit(d, 'a.js', 'two\n'), hers = (d) => { commit(d, 'c.js', 'new\n'); commit(d, 'd.js', 'more\n'); } } = {}) {
  const dir = newRepo({ files: { 'c.js': 'old\n', 'x.js': NINE, ...files }, branches: ['staging'] });
  mine(dir); const own = id(dir), held = id(dir, shared);
  sh(dir, 'switch', '-q', shared); hers(dir); send(dir, shared); sh(dir, 'switch', '-q', 'fix/a');
  return { dir, own, held, newer: id(dir, shared) };
}
const back = (dir) => /in its base: (.*)$/.exec(point(dir, 'base')?.what ?? '')?.[1] ?? '';

describe('work that a commit takes back', { concurrency: 6 }, () => {
test('one commit on a base that the branch never took in is refused, before and after the first push, and both ways out are free', async () => {
  for (const [shared, asked] of [['main', plain], ['staging', lease]]) {
    const { dir, held, newer } = colleagueMerged({ shared }); if (asked === lease) send(dir, 'fix/a');
    oneOn(dir, 'origin/' + shared);
    await asked(dir, 'deny', new RegExp(`takes back what others changed in its base: c\\.js, d\\.js\\. Do: [^]*git reset --soft ${held}, then one git commit\\. That is enough\\. To stand on the newer base, then run git merge ${newer} and the check`));
    oneOn(dir, held); await asked(dir, 'ask', /1 commit\(s\): all in one/);
    sh(dir, 'merge', '-q', newer, '-m', 'newer'); oneOn(dir, newer); await asked(dir, 'ask', /1 commit\(s\): all in one/);
    assert.equal(sh(dir, 'diff', '--name-only', newer, 'HEAD'), 'a.js');
  }
});
test('no later step hides it', () => {
  const { dir } = colleagueMerged(); oneOn(dir, 'main'); amend(dir, 'again'); commit(dir, 'e.js', 'x\n'); assert.equal(back(dir), 'c.js, d.js', 'a small edit after the reset');
  sh(dir, 'switch', '-q', 'main'); commit(dir, 'f.js', 'x\n'); send(dir, 'main'); sh(dir, 'switch', '-q', 'fix/a');
  sh(dir, 'merge', '-q', 'main', '-m', 'newer'); assert.equal(back(dir), 'c.js, d.js', 'a merge after the wrong step');
  // A clone without a log of the branch: what went out shows it.
  const cloned = colleagueMerged(); send(cloned.dir, 'fix/a'); oneOn(cloned.dir, 'main'); fs.rmSync(path.join(cloned.dir, '.git', 'logs'), { recursive: true }); assert.equal(back(cloned.dir), 'c.js, d.js');
});
test('no merge that kept the own files hides it', () => {
  for (const command of [['merge', '-q', '-s', 'ours', 'main', '-m', 'newer'], ['pull', '-q', '--no-rebase', '-s', 'ours', 'origin', 'main']]) {
    const { dir } = colleagueMerged(); sh(dir, ...command); oneOn(dir, 'main'); assert.equal(back(dir), 'c.js, d.js', command.join(' '));
  }
  // A conflict in line 1, solved with the whole own file: her line 9 had no conflict, and is lost. Without it the own line was simply chosen.
  for (const [also, wanted] of [[true, 'x.js'], [false, '']]) {
    const { dir, held } = colleagueMerged({ mine: (d) => line(d, 1, 'mine'), hers: (d) => { line(d, 1, 'hers'); if (also) line(d, 9, 'hers'); } });
    assert.throws(() => sh(dir, 'merge', 'main')); sh(dir, 'checkout', '--ours', 'x.js'); sh(dir, 'commit', '-qam', 'solved');
    sh(dir, 'switch', '-qc', 'other', held); commit(dir, 'e.js', 'x\n'); sh(dir, 'switch', '-q', 'fix/a'); sh(dir, 'cherry-pick', 'other'); // on a merge it shows nothing
    oneOn(dir, 'main'); assert.equal(back(dir), wanted);
  }
});
test('a file that has another name here, and a new file in a folder that has another name here', () => {
  const moves = (from, to) => (d) => { fs.renameSync(path.join(d, from), path.join(d, to)); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', 'moved'); };
  const file = colleagueMerged({ mine: moves('x.js', 'y.js'), hers: (d) => line(d, 1, 'hers') });
  oneOn(file.dir, 'main'); assert.equal(back(file.dir), 'x.js');
  oneOn(file.dir, file.held); sh(file.dir, 'merge', '-q', 'main', '-m', 'newer'); oneOn(file.dir, 'main'); assert.equal(back(file.dir), '');
  const folder = colleagueMerged({ files: { 'lib/one.js': NINE, 'lib/two.js': NINE + NINE }, mine: moves('lib', 'src'), hers: (d) => commit(d, 'lib/new.js', 'new\n') });
  oneOn(folder.dir, 'main'); assert.equal(back(folder.dir), 'src/new.js');
});
test('signed commits, for a developer who has git show each signature', () => {
  const { dir } = colleagueMerged({ hers: (d) => {
    commit(d, 'c.js', 'new\n'); const gpg = path.join(d, '.git', 'gpg.sh'); // stands in for gpg: it signs all, and finds all good
    fs.writeFileSync(gpg, '#!/bin/sh\ncat > /dev/null\necho "gpg: Signature made" >&2\ncase "$*" in\n*--verify*) echo "[GNUPG:] GOODSIG 1 Mona" ;;\n*) echo "[GNUPG:] SIG_CREATED " >&2; printf -- "-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n" ;;\nesac\n', { mode: 0o755 });
    sh(d, 'config', 'gpg.program', gpg.replaceAll('\\', '/')); sh(d, 'commit', '-q', '--amend', '--no-edit', '-S'); sh(d, 'config', 'log.showSignature', 'true');
  } });
  oneOn(dir, 'main'); assert.match(sh(dir, 'log', 'main', '-1'), /gpg: Signature made/); assert.equal(back(dir), 'c.js');
});
test('the same file changed by both, in other lines, in the next line and in the same one, also with an edit after the reset', () => {
  for (const mine of [9, 2, 1]) {
    const { dir } = colleagueMerged({ mine: (d) => line(d, mine, 'mine'), hers: (d) => line(d, 1, 'hers') });
    oneOn(dir, 'main'); assert.equal(back(dir), 'x.js', `line ${mine}`);
    if (mine > 1) { line(dir, 5, 'a small edit'); assert.equal(back(dir), 'x.js', `line ${mine}, and an edit`); }
  }
  // Her change brings no new line: she moved one, or took out one of two equal ones.
  for (const [before, hers] of [[NINE, NINE.replace('line 1\nline 2\n', 'line 2\nline 1\n')], ['go();\nsave();\nsave();\n' + NINE, 'go();\nsave();\n' + NINE]]) {
    const { dir } = colleagueMerged({ files: { 'x.js': before }, mine: (d) => { line(d, 1, 'mine'); line(d, 2, 'mine too'); }, hers: (d) => commit(d, 'x.js', hers) });
    oneOn(dir, 'main'); assert.equal(back(dir), 'x.js');
  }
  // Both added a function at the end. One equal line does not mean that hers came in.
  const add = (name) => (d) => commit(d, 'x.js', NINE + `${name}() {\n  return true;\n}\n`), { dir } = colleagueMerged({ mine: add('mine'), hers: add('hers') });
  oneOn(dir, 'main'); line(dir, 5, 'a small edit'); assert.equal(back(dir), 'x.js');
});
test('no honest way onto a newer base is held', () => {
  for (const [name, way] of Object.entries({
    rebase: ({ dir }) => sh(dir, 'rebase', '-q', 'main'),
    'the changes made again on the newer base': ({ dir }) => { sh(dir, 'reset', '-q', '--hard', 'main'); commit(dir, 'c.js', 'new and mine\n'); },
    'the branch put on the newer base': ({ dir }) => { sh(dir, 'switch', '-qC', 'fix/a', 'main'); commit(dir, 'c.js', 'mine\n'); },
    'cherry-pick with a conflict': ({ dir, held }) => {
      sh(dir, 'reset', '-q', '--hard', held); commit(dir, 'c.js', 'mine\n'); const own = id(dir);
      sh(dir, 'reset', '-q', '--hard', 'main'); assert.throws(() => sh(dir, 'cherry-pick', own)); write(dir, 'c.js', 'both\n'); sh(dir, 'commit', '-qam', 'solved'); oneOn(dir, 'main');
    },
    'merge with a conflict': ({ dir, held }) => {
      sh(dir, 'reset', '-q', '--hard', held); commit(dir, 'c.js', 'mine\n'); assert.throws(() => sh(dir, 'merge', 'main'));
      write(dir, 'c.js', 'both\n'); sh(dir, 'commit', '-qam', 'solved'); oneOn(dir, 'main');
    },
    'taken back on purpose, after the merge': ({ dir }) => { sh(dir, 'merge', '-q', 'main', '-m', 'newer'); sh(dir, 'rm', '-q', 'd.js'); sh(dir, 'commit', '-qm', 'out'); oneOn(dir, 'main'); },
  })) { const made = colleagueMerged(); way(made); assert.equal(back(made.dir), '', name); }
});
/** The branch fix/a changes line 1 in three commits. The branch fix/b stands on it and changes another line. */
function twoBranches(mine) {
  const dir = newRepo({ files: { 'x.js': NINE, 'y.js': 'old\n' } });
  line(dir, 1, 'a'); line(dir, 1, 'b'); line(dir, 1, 'c'); send(dir, 'fix/a');
  sh(dir, 'switch', '-qc', 'fix/b'); line(dir, mine, 'mine');
  return dir;
}
test('a lower branch that became one commit with the same files: both ways to follow it are free', async () => {
  for (const mine of [9, 2])
    for (const follow of [
      (dir) => oneOn(dir, 'origin/fix/a'),
      (dir, own) => { sh(dir, 'reset', '-q', '--hard', 'origin/fix/a'); sh(dir, 'cherry-pick', own); oneOn(dir, 'origin/fix/a'); },
    ]) {
      const dir = twoBranches(mine), own = id(dir);
      sh(dir, 'switch', '-q', 'fix/a'); oneOn(dir, 'main'); send(dir, '+fix/a'); sh(dir, 'switch', '-q', 'fix/b');
      follow(dir, own); await plain(dir, 'ask', /1 commit\(s\): all in one/);
    }
});
test('a lower branch merged by squash: only the work of the colleague counts as taken back, and the way out keeps the lower work out', () => {
  for (const mine of [9, 2]) {
    const dir = twoBranches(mine);
    sh(dir, 'switch', '-q', 'main'); line(dir, 1, 'c'); commit(dir, 'y.js', 'new\n'); send(dir, 'main', ':fix/a'); sh(dir, 'switch', '-q', 'fix/b');
    oneOn(dir, 'origin/main'); assert.equal(back(dir), 'y.js');
    const { how } = point(dir, 'base'); assert.doesNotMatch(how, /That is enough/); // the older base alone would put the work of fix/a into this commit
    if (mine === 2) continue; // the same way, with a conflict to solve by hand
    oneOn(dir, named(how, 'reset')[2]); sh(dir, 'merge', '-q', 'main', '-m', 'newer'); oneOn(dir, 'main'); assert.equal(back(dir), '');
    assert.equal(sh(dir, 'diff', '--name-only', 'main', 'HEAD'), 'x.js'); assert.match(sh(dir, 'show', 'HEAD:x.js'), /^c\n[^]*mine$/);
  }
});
});
