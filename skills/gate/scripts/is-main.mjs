// is-main.mjs — true when this module is the script Node was asked to run.
//
// 2026-11-14: every gate script checked `path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)`.
// Node gives an ES module the REAL path of its file (links and short names resolved), but process.argv[1]
// keeps the path as typed. Run through a junction, a symbolic link or a Windows short name (CI's temp folder
// is C:\Users\RUNNER~1\...), the two never matched: the script ran nothing and exited 0, with no output.
// Both sides are compared by their real path; Windows compares them without case.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function real(p) {
  const abs = path.resolve(p);
  try { return fs.realpathSync.native(abs); } catch { return abs; }
}

export function isMain(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const a = real(argv1), b = real(fileURLToPath(metaUrl));
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Starts a tool's async main; its number is the exit code. `failed(error)` answers an error; with none, Node reports it (exit 1).
 */
// 2026-12-22 (1.6.5): a tool never waits for its own main with a top-level `await`. before-now.mjs did, its main loads
// open-points.mjs, which loads sanad.mjs, which now loads before-now.mjs: each waited for the other, and "ready for your
// try" ended with exit 13 and no line. A main that never ends is still no pass: exit 13, as Node gives a top-level await.
// 2026-12-22 (third read of 1.6.5): with `--unhandled-rejections=warn` Node only prints an error thrown again here, and the
// tool ended with exit 0. The failing code is set first; a tool's own `failed` may set another one.
export function runMain(main, failed) {
  let ended = false;
  process.once('beforeExit', () => { if (!ended) { process.stderr.write('The tool stopped before it finished: nothing it printed counts.\n'); process.exitCode = 13; } });
  main().then((code) => { ended = true; if (typeof code === 'number') process.exitCode = code; },
    (error) => { ended = true; process.exitCode = 1; if (!failed) throw error; failed(error); });
}
