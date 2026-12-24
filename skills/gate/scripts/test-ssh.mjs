// test-ssh.mjs — inside a test run, no real second PC is ever reached.
//
// 2026-12-22 (owner, 1.6.5): "No test may touch the real second PC." The setup of a new clone kept to it; a test repository
// whose settings name a clone already did not: the first load check asked the real ssh. Every place that starts ssh by itself
// asks here first. In a test run (node's runner sets NODE_TEST_CONTEXT, and the processes a test starts inherit it) only a
// stand-in is started: an ssh inside a temp folder. 2026-12-22 (third review of 1.6.5): a host whose name can never exist (.invalid)
// let the real ssh through, and the next try went to a real saved address; no name is an exception now, and scp is asked for too.
// This file imports only win-command.mjs: red-proof.mjs copies its imports to the second PC (proofScripts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findWindowsCommand } from './win-command.mjs';

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const key = (p) => real(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const TEMP = () => [os.tmpdir(), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Temp'), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].filter(Boolean);
/** Whether `file` is inside one of this system's temp folders. */
export const inTemp = (file) => TEMP().some((t) => key(file).startsWith(key(t) + '/'));

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
function sshFile(ssh, env, cwd, forBash) {
  if (/[\\/]/.test(ssh)) return path.resolve(cwd, ssh);
  if (process.platform === 'win32' && !forBash) return findWindowsCommand(ssh, { env, cwd });
  const at = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const names = process.platform === 'win32' ? [ssh, `${ssh}.exe`, `${ssh}.cmd`, `${ssh}.bat`] : [ssh];
  for (const dir of String(at ? env[at] : '').split(path.delimiter).filter(Boolean)) for (const n of names) if (isFile(path.join(dir, n))) return path.join(dir, n);
  return '';
}

/**
 * True when this is a test run and the ssh (or, with `copies`, the scp) that would be started is a real one. `forBash`: a shell
 * script starts it, which on Windows also finds a file with no extension (they ask through second-pc-setup.mjs real-ssh).
 */
export function realSshInTest({ ssh = 'ssh', env = process.env, cwd = process.cwd(), forBash = false, copies = false } = {}) {
  if (!env.NODE_TEST_CONTEXT && !process.env.NODE_TEST_CONTEXT) return false;
  return [ssh, ...(copies ? ['scp'] : [])].map((program) => sshFile(program, env, cwd, forBash)).some((file) => file && !inTemp(file));
}
