// pr-link.test.mjs — the PR link for a machine without the GitHub CLI (2026-12-11, owner, any machine).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { githubRepo, prLink, main } from '../scripts/pr-link.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-link-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function repoWith(remote, branch) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', branch);
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  git('commit', '-q', '--allow-empty', '-m', 'fixture');
  if (remote) git('remote', 'add', 'origin', remote);
  return repo;
}
function run(argv) {
  const out = [], err = [];
  const code = main(argv, (l) => out.push(l), (l) => err.push(l));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('every GitHub remote form gives owner, repo and the web host', () => {
  const want = { host: 'github.com', owner: 'acme', repo: 'shop' };
  for (const url of ['https://github.com/acme/shop.git', 'https://github.com/acme/shop', 'https://token@github.com/acme/shop.git',
    'git@github.com:acme/shop.git', 'ssh://git@github.com/acme/shop.git', 'ssh://git@ssh.github.com:443/acme/shop.git', 'https://github.com/acme/shop/']) {
    assert.deepEqual(githubRepo(url), want, url);
  }
  assert.deepEqual(githubRepo('https://github.example.com/acme/shop.git'), { host: 'github.example.com', owner: 'acme', repo: 'shop' });
  // GitHub Enterprise Cloud (review 2026-12-11, Codex): its ssh user is the company name.
  assert.deepEqual(githubRepo('octocorp@octocorp.ghe.com:acme/shop.git'), { host: 'octocorp.ghe.com', owner: 'acme', repo: 'shop' });
  assert.deepEqual(githubRepo('https://octocorp.ghe.com/acme/shop'), { host: 'octocorp.ghe.com', owner: 'acme', repo: 'shop' });
});

test('a remote that is not GitHub gives no link', () => {
  for (const url of ['https://gitlab.com/acme/shop.git', 'git@bitbucket.org:acme/shop.git', '', 'C:/repos/shop', '/srv/git/shop.git']) {
    assert.equal(githubRepo(url), null, url);
  }
});

test('the link opens the compare page of the branch against the base, with the PR form, branch slashes kept', () => {
  assert.equal(prLink({ host: 'github.com', owner: 'acme', repo: 'shop' }, 'staging', 'fix/login #2'),
    'https://github.com/acme/shop/compare/staging...fix/login%20%232?expand=1');
});

test('from a repository: the current branch and origin give the link; a wrong call or a non-GitHub remote says why', () => {
  const repo = repoWith('git@github.com:acme/shop.git', 'feat/cart');
  const r = run(['--repo', repo, '--base', 'develop']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^PR LINK: https:\/\/github\.com\/acme\/shop\/compare\/develop\.\.\.feat\/cart\?expand=1$/m);
  assert.match(r.out, /Create draft pull request/);
  assert.equal(run(['--repo', repo, '--base', 'develop', '--branch', 'other']).out.split('\n')[0],
    'PR LINK: https://github.com/acme/shop/compare/develop...other?expand=1');
  assert.equal(run(['--repo', repo]).code, 2);
  assert.equal(run(['--repo', repo, '--base']).code, 2);
  const gitlab = run(['--repo', repoWith('https://gitlab.com/acme/shop.git', 'main'), '--base', 'develop']);
  assert.equal(gitlab.code, 1);
  assert.match(gitlab.err, /not a GitHub repository/);
  const none = run(['--repo', repoWith('', 'main'), '--base', 'develop']);
  assert.equal(none.code, 1);
});
