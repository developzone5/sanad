// skipped-files.mjs — a reporter for `node --test`: the test file of each test that was skipped, as the runner knows it.
//
// 2026-12-04 (review of the suites on the other PC): a suite that ran before the install's write, on a copy, may skip a
// test there (a tool is missing on that PC). That test's file runs again on this PC after the write. The file was found
// by searching the test files for the skipped title; a title built from two strings was then found in another file, and
// the real test never ran. The runner knows the file of every test, so it says it:
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//        --test-reporter=<this file, as a path from the tests folder> --test-reporter-destination=<a file>
// One line for each skipped test: `S<TAB><its file, as a path from the tests folder, with />`, then `END<TAB><their number>`
// when the run is over. A run that was cut short has no END line, and nothing is read from it.
import path from 'node:path';

export default async function* skippedFiles(source) {
  let count = 0;
  for await (const event of source) {
    const data = event.data || {};
    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
    if (data.skip === undefined || data.skip === false) continue;
    count++;
    yield `S\t${data.file ? path.relative(process.cwd(), data.file).split(path.sep).join('/') : ''}\n`;
  }
  yield `END\t${count}\n`;
}
