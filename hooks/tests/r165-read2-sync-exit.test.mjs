import '../../skills/gate/tests/safe-env.mjs';
// 2026-12-22 (review of 1.6.5): the connection to the second PC was lost after it had printed the expected tree, and
// remote-sync.sh still said SYNCED: only the printed words were read, never the connection's own exit code. A clone whose
// state could not be read counted as clean the same way. These tests end one connection of a sync with ssh's 255 after its
// whole output, on every path: the task folder and the app's own clone, after a quick look and without one. The second PC is
// a stand-in ssh and scp in the test's own temp folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote', 'remote-sync.sh');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-sync-exit-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const tools = process.platform === 'win32' ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'usr', 'bin') : '';
const BASH = tools ? path.join(tools, 'bash.exe') : 'bash';

// `look`: the quick look answers ("other": a full sync follows). `lost`: a part of the one command that ends with 255.
const SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
lost="$(cat "$d/lost" 2>/dev/null)"
case "$cmd" in
  *"--input-type=module"*)
    [ -f "$d/look" ] || exit 1
    nonce=$(printf '%s' "\${cmd##* }" | base64 -d | sed 's/.*"nonce":"\\([^"]*\\)".*/\\1/')
    echo "LOOK $nonce other - fetched $(cat "$d/base") tools END"; exit 0 ;;
  "echo ok") echo ok ;;
  *"status --porcelain"*) : ;;
  *"cat-file -t "*) echo commit ;;
  *) case "$cmd" in *"SANAD-FETCHED"*) echo "SANAD-FETCHED" ;; esac
     case "$cmd" in *" prepare "*) echo "TREE $(cat "$d/tree")" ;; *"rev-parse HEAD"*) cat "$d/tree" ;; esac ;;
esac
if [ -n "$lost" ]; then case "$cmd" in *"$lost"*) exit 255 ;; esac; fi
exit 0
`;
let n = 0;
function setup() {
  const dir = path.join(root, `t${++n}`), bin = path.join(dir, 'bin'), repo = path.join(dir, 'repo'), state = path.join(dir, 'state');
  for (const d of [bin, repo, state]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(bin, 'ssh'), SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: path.join(state, 'check-locks'), SANAD_SYNC_RETRY_SECONDS: '0' };
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:/repos/App');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', 'a.txt'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  fs.writeFileSync(path.join(bin, 'base'), git('rev-parse', 'HEAD') + '\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n'); git('add', 'b.txt'); git('commit', '-qm', 'task');
  askSecondPc(repo, { state });
  fs.writeFileSync(path.join(bin, 'tree'), git('rev-parse', 'HEAD^{tree}') + '\n');
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = [bin, tools, process.env.PATH].filter(Boolean).join(path.delimiter);
  const set = (name, text) => (text === null ? fs.rmSync(path.join(bin, name), { force: true }) : fs.writeFileSync(path.join(bin, name), text));
  const run = (args) => new Promise((resolve) => {
    const child = spawn(BASH, [script, ...args], { cwd: repo, env, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
  return { set, run };
}

const PATHS = [
  ['the task folder', [], ' prepare ', /^FAILED: the connection to pc2 ended with 255 before its answer was complete$/m],
  ['the app\'s own clone', ['--project'], 'rev-parse HEAD', /^FAILED: (?:the connection to pc2 ended with 255 before its answer was complete|pc2 did not name the tree of C:\/repos\/App)$/m],
  ['the look at the clone\'s own changes', ['--project'], 'status --porcelain', /^FAILED: pc2 did not say whether C:\/repos\/App has uncommitted changes$/m],
];
for (const look of [true, false]) {
  test(`[review of 1.6.5] ${look ? 'after a quick look' : 'without a look'}: a connection that is lost after its whole output is never SYNCED, on every path`, async () => {
    const s = setup();
    s.set('look', look ? '' : null);
    for (const [name, args, lost, line] of PATHS) {
      s.set('lost', null);
      const good = await s.run(args);
      assert.equal(good.code, 0, `${name}: ${good.out}`);
      assert.match(good.out, /^SYNCED pc2:/m, name);
      s.set('lost', lost);
      const r = await s.run(args);
      assert.doesNotMatch(r.out, /^SYNCED/m, name);
      assert.equal(r.code, 1, `${name}: ${r.out}`);
      assert.match(r.out, line, name);
    }
  });
}
