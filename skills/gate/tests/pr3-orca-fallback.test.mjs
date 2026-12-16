// PR 3 item 2 (D4): orca-launch.sh picks each remote role's model through models.mjs. A role whose family is not in the
// account starts on its fallback family, and the banner check expects that family; an unknown account keeps today's id.
// ssh and orca are fakes (as in orca-launch-effort.test.mjs): the fake orca saves its launch arguments and shows a screen
// with the brief's name and the banner of the model and effort it was asked for.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBash, bashEnv } from '../scripts/git-bash.mjs';
import { askedRepo } from './second-pc-fixture.mjs';

const launcher = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'remote', 'orca-launch.sh');

function launch(role, account) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-orca-')));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const args = path.join(root, 'args.txt').split(path.sep).join('/');
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'orca'), [
    '#!/usr/bin/env bash',
    `if [ "$1 $2" = "agent launch" ]; then printf '%s\\n' "$@" > "${args}"; echo "handle: term_fake"; exit 0; fi`,
    // The banner names the family and effort the launch asked for (Opus 5.5 with xhigh effort).
    `if [ "$1 $2" = "terminal read" ]; then m=$(grep -A1 -x -- --model "${args}" | tail -1); e=$(grep -A1 -x -- --effort "${args}" | tail -1); echo "b.md"; echo "$(printf '%s' "\${m:0:1}" | tr a-z A-Z)\${m:1} 5.5 with $e effort"; exit 0; fi`,
    'exit 0', ''].join('\n'), { mode: 0o755 });
  const env = bashEnv();
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const asked = askedRepo();
  const run = { ...env, ...asked.env, [key]: bin + path.delimiter + (env[key] || '') };
  delete run.SANAD_ACCOUNT_MODELS;
  if (account !== undefined) run.SANAD_ACCOUNT_MODELS = account;
  const r = spawnSync(gitBash().exe, [launcher, '--role', role, 'env', 'C:/w', 'C:/b.md'], { cwd: asked.repo, encoding: 'utf8', windowsHide: true, env: run });
  fs.rmSync(asked.root, { recursive: true, force: true });
  const sent = fs.existsSync(args) ? fs.readFileSync(args, 'utf8').split(/\r?\n/) : [];
  return { r, model: sent[sent.indexOf('--model') + 1] };
}

test('orca-launch.sh: the judge on an account with Opus and Sonnet only starts on Opus; an unknown account keeps Fable', () => {
  const fallback = launch('judge', 'opus,sonnet');
  assert.equal(fallback.model, 'opus', fallback.r.stdout + fallback.r.stderr);
  assert.match(fallback.r.stdout, /^LAUNCHED term_fake \(engine claude, judge: Opus 5\.5 with xhigh effort\)/m);
  const pinned = launch('judge');
  assert.equal(pinned.model, 'fable', pinned.r.stdout + pinned.r.stderr);
  assert.match(pinned.r.stdout, /^LAUNCHED term_fake \(engine claude, judge: Fable 5\.5 with xhigh effort\)/m);
  // A remote re-check (Sonnet) on an account without Sonnet starts on Opus, its next family.
  const recheck = launch('recheck', 'opus,fable');
  assert.equal(recheck.model, 'opus', recheck.r.stdout + recheck.r.stderr);
  assert.match(recheck.r.stdout, /^LAUNCHED term_fake \(engine claude, recheck: Opus 5\.5 with high effort\)/m);
});
