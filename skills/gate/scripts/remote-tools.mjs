// remote-tools.mjs — loads a tool of the second PC (scripts/remote/), and says so when it fails.
//
// 2026-12-22: every error of these tools was read as "no remote tools here". A call of a function that does not exist kept a
// proof on this PC with no word. Only a file that is not there (a copy without them, as on the test machine) is silent now;
// any other error is one line, and the work runs on this PC.
import fs from 'node:fs';

/** The module scripts/remote/<name>, or null when that file is not there. Any other error is thrown. */
export async function remoteTool(name) {
  const url = new URL(`../../../scripts/remote/${name}`, import.meta.url);
  return fs.existsSync(url) ? import(url.href) : null;
}

/** The one line for an error of these tools. A failed command's own message is left out: it can hold the machine's address. */
export function faultLine(e) {
  const kind = String((e && (e.code || e.name)) || 'error'), command = Boolean(e) && ('status' in e || 'spawnargs' in e || 'cmd' in e);
  const text = command ? '' : String((e && e.message) || '').split(/\r?\n/)[0].slice(0, 200);
  return `SECOND PC: its tools failed (${kind}${text ? `: ${text}` : ''}), so this runs on this PC`;
}
