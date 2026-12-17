// 2026-12-12 (owner, PR 3 item 6, D8): `browser-check.mjs run` installs its own tool when it is missing (the same
// install as `setup`), so a PC without it goes on to the next stop instead of "not installed". SANAD_NPM names a stand-in
// npm run with Node: nothing is downloaded and no browser starts.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'browser-check.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-browser-install-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;

// A plan, a site file and an empty tool folder; `npm` is a stand-in that records its arguments and, when it works,
// writes a playwright-core whose browser never starts.
function fixture(npmWorks) {
  const dir = path.join(root, 'case-' + (++n));
  const notes = path.join(dir, 'notes'), tool = path.join(dir, 'tool');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, 'browser-plan.json'), JSON.stringify({ pages: ['/x'], roles: ['Teacher'] }));
  const site = path.join(dir, 'site.json');
  fs.writeFileSync(site, JSON.stringify({ url: 'http://localhost:1', accounts: { Teacher: { user: 't@x.test', password: 'Install-Secret-55' } } }));
  const npm = path.join(dir, 'npm.mjs');
  fs.writeFileSync(npm, [
    "import fs from 'node:fs';",
    "fs.writeFileSync(process.env.PR3_NPM_ARGS, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));",
    npmWorks
      ? "fs.mkdirSync('node_modules/playwright-core', { recursive: true }); fs.writeFileSync('node_modules/playwright-core/index.js', 'exports.chromium = { launch: async () => { throw new Error(\"no browser here\"); } };\\n');"
      : "console.error('npm ERR! code ENOTFOUND'); console.error('npm ERR! network request failed'); process.exit(1);",
  ].join('\n') + '\n');
  const args = path.join(dir, 'npm-args.json');
  const r = spawnSync(process.execPath, [script, 'run', '--notes', notes, '--site', site, '--repo', dir], { encoding: 'utf8', windowsHide: true,
    env: { ...process.env, SANAD_BROWSER_TOOL_DIR: tool, SANAD_NPM: npm, PR3_NPM_ARGS: args, SANAD_STATE_DIR: path.join(dir, 'state') } });
  return { r, tool, notes, npmRan: () => (fs.existsSync(args) ? JSON.parse(fs.readFileSync(args, 'utf8')) : null) };
}

test('an empty tool folder: the run installs the tool, then stops at the next stop, "no Edge or Chrome", not "not installed"', () => {
  const { r, tool, notes, npmRan } = fixture(true);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const ran = npmRan();
  assert.ok(ran, 'the install ran');
  assert.equal(fs.realpathSync.native(ran.cwd), fs.realpathSync.native(tool), 'in Sanad\'s own tool folder');
  assert.deepEqual(ran.args, ['install', '--no-fund', '--ignore-scripts', '--save-exact', 'playwright-core@1.65.0']);
  assert.ok(fs.existsSync(path.join(tool, 'package.json')));
  const lines = r.stdout.trim().split('\n');
  assert.match(lines[0], /^BROWSER TOOL: installed playwright-core 1\.65\.0 in .*tool \(drives the installed Edge or Chrome; no browser downloaded\)$/);
  assert.match(lines[lines.length - 1], /^browser check: not done — no Edge or Chrome could start on this PC/);
  assert.doesNotMatch(r.stdout, /no browser tool in Sanad's folder/);
  assert.match(fs.readFileSync(path.join(notes, 'browser.md'), 'utf8'), /^browser check: not done — no Edge or Chrome could start/);
  assert.doesNotMatch(r.stdout + r.stderr, /Install-Secret-55/);
});

test('an install that fails: one not-done line with npm\'s reason and the setup command, exit 3', () => {
  const { r, npmRan } = fixture(false);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.ok(npmRan(), 'the install was tried');
  assert.equal(r.stdout.trim().split('\n').length, 1);
  assert.match(r.stdout, /^browser check: not done — no browser tool in Sanad's folder .*tool: its install failed \(npm ERR! network request failed\) — run: node .*browser-check\.mjs setup$/m);
});
