// specs.mjs — writes the evidence specs of a task's own test commands.
//
// 2026-12-02 (owner, test 7 problem 4): the printed test run said "write that spec first", so it was never a command a
// worker could run, and the builder wrote four specs by hand. The task names its commands already (start --side,
// --suite): the tool writes the spec, for the test machine when the repository has one.
import fs from 'node:fs';
import path from 'node:path';

const slash = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const SSH = 'C:/Program Files/Git/usr/bin/ssh.exe';

// One word of the line the test machine's shell reads (cmd.exe on a Windows clone), or null when it cannot hold it safely.
function remoteWord(word, windows) {
  const w = String(word);
  if (/^[A-Za-z0-9_\/\\.:=,@+~-]+$/.test(w)) return w;
  if (windows) return /["%!\r\n]/.test(w) ? null : `"${w}"`;
  return `'${w.replace(/'/g, `'\\''`)}'`;
}

/** The spec of one command: { executable, args, cwd, outputRoot, timeoutMs }. `machine`: { host, repo } or null. */
export function specFor({ words, cwd, top, outputRoot, machine = null, node = '', base: from = '' }) {
  const [first, ...rest] = words.map(String);
  const isNode = /^node(?:\.exe)?$/i.test(first.replace(/\\/g, '/').split('/').pop());
  const base = { cwd: slash(cwd), outputRoot: slash(outputRoot), timeoutMs: 1500000, ...(from ? { base: from } : {}) };
  if (machine && machine.host && machine.repo) {
    const windows = /^[A-Za-z]:/.test(machine.repo);
    const inside = slash(path.relative(top, cwd));
    const folder = slash(machine.repo) + (inside ? '/' + inside : '');
    // evidence.mjs puts the machine's pinned Node first on its path, so `node` is enough there.
    const line = [isNode ? 'node' : first, ...rest].map((w) => remoteWord(w, windows));
    const at = remoteWord(windows ? folder.replace(/\//g, '\\') : folder, windows);
    if (!inside.startsWith('..') && at && line.every((w) => w !== null)) {
      // 2026-12-06 (owner): the same command for this PC goes with it (`here`): evidence.mjs runs it when the machine does
      // not answer before the check, and says so in one line.
      const { executable, args, cwd: hereCwd } = specFor({ words, cwd, top, outputRoot, machine: null, node, base: from });
      return { executable: fs.existsSync(SSH) ? SSH : 'ssh', args: ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', machine.host, `${windows ? 'cd /d' : 'cd'} ${at} && ${line.join(' ')}`], ...base,
        here: { executable, args, cwd: hereCwd } };
    }
  }
  // Windows starts no .cmd file without a shell: npm and npx run through their own script, with Node.
  const cli = process.platform === 'win32' && /^(npm|npx)(?:\.cmd)?$/i.exec(first);
  if (cli) {
    const script = [node && path.dirname(node), path.dirname(process.execPath)].filter(Boolean).map((d) => slash(path.join(d, 'node_modules/npm/bin', `${cli[1].toLowerCase()}-cli.js`))).find((f) => fs.existsSync(f));
    if (script) return { executable: slash(node && script.startsWith(slash(path.dirname(node))) ? node : process.execPath), args: [script, ...rest], ...base };
  }
  return { executable: isNode && node ? slash(node) : first, args: rest, ...base };
}

/** Writes <dir>/auto-<name>.json (only when its text changed) and returns its path. */
export function writeSpec(dir, name, spec) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `auto-${String(name).replace(/[^\w-]+/g, '-')}.json`);
  const text = JSON.stringify(spec, null, 1) + '\n';
  let now = '';
  try { now = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  if (now !== text) fs.writeFileSync(file, text);
  return slash(file);
}
