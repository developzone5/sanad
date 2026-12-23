// saved-address.mjs — the second PC's saved addresses (git config --get-all sanad.remoteAddress), read only for an ssh that starts.
//
// 2026-12-22 (owner, 1.6.5): "Write the machine's address nowhere." It stood in the sync's VIA line, in proof lines and in
// saved records. Every shown or saved text names the machine only; an address is read here again when a run needs it.
import { spawnSync } from 'node:child_process';

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9.:_-]*$/;
// 2026-12-22 (third review of 1.6.5): a test run could go to a real saved address. In one, only an address that no machine can
// have counts: a name under .invalid, or a number kept for examples (RFC 5737).
const MADE_UP = /(?:^|\.)invalid$|^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/i;
const usable = (a) => PLAIN.test(a) && (!process.env.NODE_TEST_CONTEXT || MADE_UP.test(a));
const saved = (cwd) => String(spawnSync('git', ['config', '--get-all', 'sanad.remoteAddress'], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).stdout || '');
/**
 * The addresses saved for a second PC whose name does not resolve, as the copy (remote-sync.sh) tries them. 2026-12-20 (Codex
 * review of PR 118): the load was asked by the name alone, so a second PC that answers by its saved address was taken as down,
 * and the run moved to this PC before the copy could try it.
 */
export const savedAddresses = (cwd) => saved(cwd).split(/\r?\n/).map((a) => a.trim()).filter(usable);

/**
 * The saved address remote-sync.sh reached the second PC by, or '' (its name answered). Its line "VIA saved-address-2" holds
 * the place in the list as the shell reads it: cut at white space.
 */
export function syncedVia(out, cwd) {
  const m = /^VIA saved-address-(\d+)\b/m.exec(String(out || ''));
  const address = m ? saved(cwd).split(/\s+/).filter(Boolean)[Number(m[1]) - 1] || '' : '';
  return usable(address) ? address : '';
}

/**
 * 2026-12-22 (third review of 1.6.5): the spec of a run again was written to its file with the address in ssh's words and in the
 * list of words to mask. `spec` as a file may hold it: without `-o HostName=<a saved address>`, and without the saved addresses in
 * its `secrets`. evidence.mjs finds them in the settings again when it runs the file.
 */
export function specForFile(spec) {
  const addresses = savedAddresses(spec.cwd), { secrets, ...rest } = spec, out = { ...rest };
  if (Array.isArray(spec.args)) {
    out.args = spec.args.filter((a, i, all) => !addresses.some((x) => a === `HostName=${x}` || a === `-oHostName=${x}` || (a === '-o' && all[i + 1] === `HostName=${x}`)));
  }
  const kept = Array.isArray(secrets) ? secrets.filter((s) => !addresses.includes(s)) : secrets;
  if (Array.isArray(kept) ? kept.length : kept !== undefined) out.secrets = kept;
  return out;
}

/** `text` with every saved address of the second PC replaced by its name: ssh's own messages hold one. */
export function withoutAddress(text, host, addresses) {
  return [...addresses].sort((a, b) => b.length - a.length).reduce((t, a) => (a === host ? t : t.split(a).join(host)), String(text));
}
