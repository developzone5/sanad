import '../../skills/gate/tests/safe-env.mjs';
// 2026-12-22 (third review of 1.6.5): the log of the browser check's link held the second PC's saved address from the moment ssh
// named it until the next clean-up. No line may be written with it. `ssh` and `curl` are this test's own stand-ins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote', 'remote-web.sh');
const tools = process.platform === 'win32' ? path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'usr', 'bin') : '';
const BASH = tools ? path.join(tools, 'bash.exe') : 'bash';
const WEB = 39421, API = 39422, ADDRESS = 'second-pc-address.invalid', LONGER = 'second-pc-address.invalid.lan.invalid';

// The web server's command: it says the address, looks at the log as soon as its next line is in it, and keeps what it saw.
const SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"; log="$SANAD_STATE_DIR/remote-web-pc2.log"
case "\${@: -1}" in
  "echo ok") echo ok ;;
  "netstat -ano") cat "$d/netstat" 2>/dev/null ;;
  "taskkill /PID "*) : > "$d/netstat" ;;
  START-WEB*)
    echo "ssh: connect to host ${ADDRESS} port 22: slow" >&2
    echo "ssh: also known as ${LONGER}" >&2
    echo "VITE ready"
    [ ! -f "$d/web-fails" ] || exit 1
    until grep -q "VITE ready" "$log" 2>/dev/null; do sleep 0.2; done
    cp "$log" "$d/seen"
    echo "  TCP    127.0.0.1:${WEB}        0.0.0.0:0              LISTENING       7001" > "$d/netstat"
    [ ! -f "$d/slow-end" ] || trap 'echo "link closed"; sleep 1; exit' TERM
    touch "$d/web-up"
    while :; do sleep 1; done ;;
  *) exit 1 ;;
esac
`;
const CURL = '#!/usr/bin/env bash\n[ -f "$(dirname "$0")/web-up" ] || { printf 000; exit 7; }\nprintf 200\n';

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-web-log-')));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state');
  for (const d of [bin, repo, state]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'ssh'), SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), CURL, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sync.sh'), '#!/usr/bin/env bash\necho "SYNCED pc2:C:/r/App 1111 tree 2222"\n', { mode: 0o755 });
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  for (const [k, v] of [['remoteHost', 'pc2'], ['remoteWebUp', 'START-WEB vite'], ['remoteWebPorts', `${WEB} ${API}`], ['remoteAddress', ADDRESS]]) git('config', `sanad.${k}`, v);
  git('config', '--add', 'sanad.remoteAddress', LONGER);
  askSecondPc(repo, { state });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  Object.assign(env, { SANAD_STATE_DIR: state.replaceAll('\\', '/'), REMOTE_WEB_SYNC: path.join(bin, 'sync.sh'), PATH: [bin, tools, process.env.PATH].filter(Boolean).join(path.delimiter) });
  const run = (...args) => { const r = spawnSync(BASH, [script, ...args], { cwd: repo, encoding: 'utf8', env, windowsHide: true }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
  return { bin, state, run, done: () => { run('stop'); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } };
}
const LINES = 'ssh: connect to host pc2 port 22: slow\nssh: also known as pc2\nVITE ready\n';

test('[1.6.5 read 3] no line of the browser check\'s link is ever written with a saved address, and its log still says what happened', () => {
  const t = setup();
  try {
    const r = t.run('start');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`^READY http://localhost:${WEB} `, 'm'));
    assert.equal(fs.readFileSync(path.join(t.bin, 'seen'), 'utf8'), LINES, 'the log while the link runs');
    assert.match(t.run('status').out, /^LINK up/m, 'the link is still known as this script\'s own');
    assert.match(t.run('stop').out, /^STOPPED: the link here and the web server on pc2/m);
    assert.ok(!r.out.includes(ADDRESS), r.out);
  } finally { t.done(); }
  const down = setup();
  try {
    fs.writeFileSync(path.join(down.bin, 'web-fails'), '');
    const r = down.run('start');
    assert.equal(r.code, 10, r.out);
    assert.match(r.out, /^WEB-DOWN: .*Its last lines:\n  ssh: connect to host pc2 port 22: slow\n  ssh: also known as pc2\n  VITE ready$/m, 'its last lines are shown');
  } finally { down.done(); }
});

// 2026-12-23 (GitHub, Linux: a test deleted the state folder after its stop, and a file of the link's log appeared in it).
test('[1.6.5] a stop comes back only when the link\'s log is finished: nothing writes in the state folder after it', () => {
  const t = setup();
  try {
    fs.writeFileSync(path.join(t.bin, 'slow-end'), '');
    const r = t.run('start');
    assert.equal(r.code, 0, r.out);
    assert.match(t.run('stop').out, /^STOPPED: the link here and the web server on pc2/m);
    assert.ok(fs.existsSync(path.join(t.state, 'remote-web-pc2.log.end')), 'the log\'s writer has ended');
    assert.equal(fs.readFileSync(path.join(t.state, 'remote-web-pc2.log'), 'utf8'), LINES + 'link closed\n');
  } finally { t.done(); }
});
