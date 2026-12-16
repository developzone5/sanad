// pre-review.mjs copied without the tools beside it. Until 2026-12-06 this file tested otherTaskOnRemote (another task's
// check lock stopped this task's sync to the one shared clone). Each task now has its own folder on the test machine
// (scripts/remote/task-folder.mjs), so that check is gone. What stays: a copy of pre-review.mjs without the remote tools
// (an install that missed scripts/remote) still loads, and has no test machine: every check runs here, never a crash.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'pre-review.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-copy-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// 2026-12-11 (owner, PR 1 item 3): the test machine counts only when the owner asked for it in the task; that ask is
// recorded under this test's own state folder.
process.env.SANAD_STATE_DIR = path.join(root, 'state');

// Every gate script a script loads: its './x.mjs' imports, and theirs, the way proofScripts (red-proof.mjs) follows
// them (`import … from`, `export … from` and `import('./x.mjs')`). 2026-11-19: this test copied a fixed list of six
// names, so each new import of pre-review.mjs, or of a script it imports, broke it with "Cannot find module".
function gateImports(dir, first) {
  const list = [first];
  for (let i = 0; i < list.length; i++) {
    const text = fs.readFileSync(path.join(dir, list[i]), 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+['"]\.\/([\w.-]+\.mjs)['"]|\bimport\s*\(\s*['"]\.\/([\w.-]+\.mjs)['"]\s*\)/gm)) {
      const name = m[1] || m[2];
      if (!list.includes(name)) list.push(name);
    }
  }
  return list;
}

test('a copy without the remote tools beside it loads, and names no test machine even when one is set: every check runs here', async () => {
  const copy = path.join(root, 'copy', 'skills', 'gate', 'scripts', 'pre-review.mjs');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const scripts = gateImports(path.dirname(script), 'pre-review.mjs');
  for (const f of scripts) fs.copyFileSync(path.join(path.dirname(script), f), path.join(path.dirname(copy), f));
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['config', 'sanad.remoteHost', 'pc2'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['config', 'sanad.remoteRepo', 'C:/r/App'], { cwd: repo, windowsHide: true });
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  const copied = await import(pathToFileURL(copy).href);
  assert.equal(copied.remoteOf(repo), null, 'no task folder tool: no test machine');
  const real = await import(pathToFileURL(script).href);
  assert.match(real.remoteOf(repo).repo, /^C:\/r\/App-sanad-/, 'the installed layout has the tool');
  const names = new Set(fs.readdirSync(path.dirname(copy)));
  for (const f of scripts) for (const needed of gateImports(path.dirname(script), f)) assert.ok(names.has(needed), `${f} needs ${needed}`);
  assert.equal(fs.existsSync(path.join(root, 'copy', 'scripts')), false);
});

test('the import follower reads static, re-export and dynamic imports, each once', () => {
  const dir = fs.mkdtempSync(path.join(root, 'imports-'));
  fs.writeFileSync(path.join(dir, 'a.mjs'), "import fs from 'node:fs';\nimport { b } from './b.mjs';\nexport { c } from './c.mjs';\nconst d = await import('./d.mjs');\n// import { no } from './comment-only.mjs' is not at a line start\n");
  fs.writeFileSync(path.join(dir, 'b.mjs'), "import {\n  c,\n} from './c.mjs';\nimport { a } from './a.mjs';\nexport const b = 1;\n");
  fs.writeFileSync(path.join(dir, 'c.mjs'), 'export const c = 1;\n');
  fs.writeFileSync(path.join(dir, 'd.mjs'), "import { e } from '../outside/e.mjs';\nexport const d = 1;\n");
  assert.deepEqual(gateImports(dir, 'a.mjs'), ['a.mjs', 'b.mjs', 'c.mjs', 'd.mjs']);
});
