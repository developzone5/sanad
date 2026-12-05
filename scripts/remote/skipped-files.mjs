// skipped-files.mjs — a reporter for `node --test`: the test file of each test that was skipped, as the runner knows it.
//
// 2026-12-04 (review of the suites on the other PC): a suite that ran before the install's write, on a copy, may skip a
// test there (a tool is missing on that PC). That test's file runs again on this PC after the write. The file was found
// by searching the test files for the skipped title; a title built from two strings was then found in another file, and
// the real test never ran. The runner knows the file of every test, so it says it:
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//        --test-reporter=<this file, as a path from the tests folder> --test-reporter-destination=<a file>
// One line for each skipped test or group, and for each file that reported no test (below): `S<TAB><its file, as a path
// from the tests folder, with />`, then `END<TAB><the number of those lines>` when the run is over. A run that was cut
// short has no END line, and nothing is read from it.
//
// The file is the one the runner STARTED, not the one that holds the call of test() (re-check, 2026-12-04: a test made by
// a helper in shared.test.mjs was reported for that file, and feature.test.mjs, which calls the helper, never ran again).
// The runner reports the tests of one started file together and ends them with that file's own summary, which names the
// file and counts its skipped tests. So each skip waits for the summary that follows it.
// That holds only when every started file sends its summary (second re-check: a file that ends before its summary left
// its skip to the summary of the next file). So the started files are counted too. When one of them has neither a
// summary nor the pass below, when the runner names no started file, or when a skip has no summary after it, one line
// with no file name is written: the list is then not whole, and the reader runs the whole suite.
// 2026-12-05, real trial: hooks/tests/none-notes.test.mjs holds only comments, so the list was never whole, and every
// install ran the whole hook suite a second time (7 minutes). A started file that reports no test (it holds only
// comments, or it ends before its tests run) sends no summary; the runner reports the file itself as passed. That pass
// answers the file, and the file gets one line, so it runs again on this PC after the write. It is named, not left out:
// a file that ends before its tests run may hide a test it never reported (a skipped one too), and a named file runs
// whole, so naming a file never loses a test. A file whose own report is failed or skipped answers nothing; a file that
// sent its summary is answered by it and gets no second line.
// A file is known by its path exactly as the runner spells it, case kept (short check, 2026-12-05: lower-cased, the
// Feature.test.mjs and feature.test.mjs of a disk that tells them apart were one file, and the summary of one closed the
// skip of the other). Two spellings are two started files, so a file with no summary leaves the list not whole.
import path from 'node:path';

export default async function* skippedFiles(source) {
  let lines = 0;   // the S lines written so far
  let open = 0;    // skipped tests and groups seen since the last file's summary
  const started = new Set(), summed = new Set();
  const passed = new Map();   // the files the runner reported themselves as passed: key -> path from the tests folder
  const key = (file) => path.resolve(String(file));
  const isFile = (data) => data.nesting === 0 && data.file && data.name && key(data.name) === key(data.file);
  const rel = (file) => path.relative(process.cwd(), file).split(path.sep).join('/');
  for await (const event of source) {
    const data = event.data || {};
    if (event.type === 'test:enqueue') {
      // A started file is a test of its own at the top: its name is its path from the tests folder.
      if (isFile(data)) started.add(key(data.file));
      continue;
    }
    if (event.type === 'test:pass' || event.type === 'test:fail') {
      if (data.skip !== undefined && data.skip !== false) open++;
      // The file itself passed: it reported no test, and it sends no summary.
      else if (event.type === 'test:pass' && isFile(data)) passed.set(key(data.file), rel(data.file));
      continue;
    }
    if (event.type !== 'test:summary') continue;
    if (data.file) {
      // A skipped group is one more than the file's count of skipped tests; the count is the least there can be.
      const n = Math.max(open, Number(data.counts && data.counts.skipped) || 0);
      const file = rel(data.file);
      for (let i = 0; i < n; i++) yield `S\t${file}\n`;
      lines += n; open = 0;
      summed.add(key(data.file));
      continue;
    }
    // The summary of the whole run. A file that passed itself is named once, unless its own summary answered it.
    for (const [k, file] of passed) if (!summed.has(k)) { yield `S\t${file}\n`; lines++; }
    const whole = open === 0 && started.size > 0 && [...started].every((file) => summed.has(file) || passed.has(file));
    if (!whole) { yield 'S\t\n'; lines++; }
    open = 0;
    yield `END\t${lines}\n`;
  }
}
