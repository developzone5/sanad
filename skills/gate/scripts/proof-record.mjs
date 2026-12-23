// proof-record.mjs — what red-proof.mjs proved, kept so pre-review can tell whether the current
// tests were ever seen failing under a break of the rule they test (2026-11-07: three rounds in a
// row, a "nothing happens" check passed review that no run had ever seen fail).
//
// One record file per repository, one entry per proof (2026-11-12): an entry is keyed by the proof's
// test command and folder, and a new proof adds or replaces only its own entry. Before, one record
// held every changed test file of both stacks and each proof overwrote it: a frontend break proof
// marked every backend "nothing happens" check proven (and the reverse), a single --break did the
// same, and a later --old-only run (no break) erased a proved record. Now an entry names only the
// test files that hold a test a caught break named (with their hashes), and the hashes of the files
// its breaks changed: when one of those changed since, the entry no longer counts.
//
// 2026-11-17 (audit: "one caught test certifies another rule's vacuous negative check" and "stale mutation
// proof survives dependency edits and even a failed re-proof"): an entry also names the TESTS its breaks made
// fail (`caught`: per test file, each test's line and title, and the full name the runner printed), and one id
// of the code under test (`code`: the working tree as git sees it, prose left out). A "nothing happens" check
// counts only when the test that holds its line is one of those tests, and only while today's code id is the
// entry's. A proof that starts and does not end PROVED leaves its entry as { ok: false, reason }, so an older
// success never outlives a newer failure. An entry in the format before (no `caught`, no `code`) proves nothing.
//
// 2026-11-19 (one result per break): an entry is all or nothing, so one break that timed out, or a stop before the
// end, lost the result of every break that had ended. The record now also holds one result per break (`perBreak`)
// and the facts of each run (`runs`), beside `entries` and never inside an entry: writing an entry does not touch
// them. A break's result counts only on the exact code tree its run was on (codeFingerprint), and only when the
// passing run passed on that same tree. Saving, losing or taking back one break's result never changes another's.
// There is no softer reader: after any code or test edit every result stops counting, as for an entry.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { partsName } from './test-names.mjs';

export function proofDir() { return process.env.SANAD_STATE_DIR ? path.join(process.env.SANAD_STATE_DIR, 'proof') : path.join(os.homedir(), '.claude', 'state', 'proof'); }

function git(cwd, args) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

export function toplevelOf(dir) { return git(dir, ['rev-parse', '--show-toplevel']); }
export function defaultBase(top) { return 'origin/' + (git(top, ['config', '--get', 'sanad.integration']) || 'staging'); }

// Changed and new test files since the merge base with <base>, or null when there is none.
export function changedTestFiles(top, base) {
  const from = git(top, ['merge-base', base, 'HEAD']);
  if (!from) return null;
  const tracked = git(top, ['diff', '--name-only', '--diff-filter=d', from]).split(/\r?\n/);
  const untracked = git(top, ['ls-files', '--others', '--exclude-standard']).split(/\r?\n/);
  return [...new Set([...tracked, ...untracked].filter(f => f && TEST_FILE.test(f) && fs.existsSync(path.join(top, f))))].sort();
}

// Hashed with line endings made the same, so a rebase or checkout that rewrites LF as CRLF does not
// make a proven test look new (2026-11-08: after a rebase, pre-review called proven checks unproven).
// Product files (a break's target) are hashed the same way.
export function testFileHashes(top, files) {
  return Object.fromEntries(files.map(f => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(top, f), 'utf8').replace(/\r\n/g, '\n')).digest('hex')]));
}
function hashOrNull(top, file) {
  try { return testFileHashes(top, [file])[file]; } catch { return null; }
}

// Documentation Markdown (2026-11-18): a .md file under a folder named docs, doc, specs, memory, .claude, .github or .gitlab
// (any depth, any case), or named README, CHANGELOG, CHANGES, LICENSE, NOTICE, AUTHORS, NOTES, TODO, CLAUDE, AGENTS, SKILL or PLAN
// (the name before its first dot, any case). Any other .md may be a page text the product reads, so it counts.
// Repair (2026-11-18, round g): a .md below a source folder (src, app, content, pages, public, wwwroot, resources) is a page the
// product may read, whatever its name or a docs/memory folder below it. SKILL, CLAUDE, AGENTS and .claude/.github/.gitlab are
// no longer documentation here: the push guard treats them as code that needs proof, so a stale proof must not survive them.
const DOC_DIRS = new Set(['docs', 'doc', 'specs', 'memory']);
const DOC_NAMES = new Set(['readme', 'changelog', 'changes', 'license', 'notice', 'authors', 'notes', 'todo', 'plan']);
const SOURCE_DIRS = new Set(['src', 'app', 'content', 'pages', 'public', 'wwwroot', 'resources']);
export function isDocMarkdown(file) {
  const parts = String(file).replace(/\\/g, '/').split('/').filter(Boolean);
  const base = parts.pop() || '';
  if (!/\.md$/i.test(base)) return false;
  if (parts.some(d => SOURCE_DIRS.has(d.toLowerCase()))) return false;
  return parts.some(d => DOC_DIRS.has(d.toLowerCase())) || DOC_NAMES.has(base.split('.')[0].toLowerCase());
}

// The code under test as one id (2026-11-17, audit "stale mutation proof survives dependency edits"): an entry
// was accepted while its break targets and its test files were unchanged, so an edit to any other code a test
// depends on left the old proof valid. The id is the tree of the working folder as git sees it: HEAD's files plus
// every uncommitted and untracked (not ignored) change, with documentation Markdown (isDocMarkdown) left out; a .txt may be data the product reads, so it counts. So a
// commit of the same files, a reworded commit and a prose edit keep it; any other edit changes it. Built through
// a copy of the index, the way pre-review-cache.mjs builds its tree, so the real index is never touched.
// '' when git cannot say (no repository, a failed add or write-tree): nothing is recorded or proven then.
export function codeFingerprint(top) {
  let dir = '';
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-proof-index-'));
    const index = path.join(dir, 'index');
    const run = (args) => execFileSync('git', args, { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_INDEX_FILE: index } }).trim();
    const real = git(top, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    // 2026-12-11: the copy keeps the index's own time. Git re-reads a file changed in the same second as the index was
    // written only when the index file shows that time; Linux gives a copy a new time, so a same-size edit went unseen.
    if (real && fs.existsSync(real)) { fs.copyFileSync(real, index); const t = fs.statSync(real); fs.utimesSync(index, t.atime, t.mtime); } else run(['read-tree', 'HEAD']);
    run(['add', '--all']);
    // Markdown counts unless it is documentation by its place or name (2026-11-18, audit finding 3).
    const docs = run(['ls-files', '-z']).split('\0').filter(isDocMarkdown);
    if (docs.length) execFileSync('git', ['update-index', '--force-remove', '-z', '--stdin'], { cwd: top, input: docs.join('\0') + '\0', windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, GIT_INDEX_FILE: index } });
    const tree = run(['write-tree']);
    return /^[0-9a-f]{40,64}$/.test(tree) ? tree : '';
  } catch { return ''; }
  finally { try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
}

// The id of the tree a proof runs on: the working tree as git would commit it (the same temporary-index
// way remote-sync.sh builds the tree it sends), or a commit's tree. When that fails: HEAD's tree, marked
// "dirty" when the folder has changes. 2026-12-23: here and no more in red-proof.mjs, which loads note-check.mjs: that tool needs
// this id too, and two tools that load each other can end in a wait nobody ends.
export function treeId(repo, commit = '') {
  const g = (args, env = {}) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } }).trim();
  if (commit) { try { return g(['rev-parse', commit + '^{tree}']); } catch { return 'unknown'; } }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-index-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    g(['read-tree', 'HEAD'], env);
    g(['add', '-A'], env);
    return g(['write-tree'], env);
  } catch {
    try { return g(['rev-parse', 'HEAD^{tree}']) + (g(['status', '--porcelain']) ? ' dirty' : ''); } catch { return 'unknown'; }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// One folder can have several spellings (a short 8.3 name such as RUNNER~1 on a CI machine, a link,
// another case): the writer and the reader must name it the same, so both ask git for the top level
// and the system for the real path (2026-11-07: CI saved a record under one name and read another).
export function canonicalTop(top) { return realTop(top).toLowerCase(); }
/** The same folder with its letter case kept (notes-dir.mjs: two folders that differ only in case are two trees). */
export function realTop(top) {
  let p = git(top, ['rev-parse', '--show-toplevel']) || path.resolve(top);
  try { p = fs.realpathSync.native(p); } catch { /* keep the git answer */ }
  return path.resolve(p).replace(/\\/g, '/');
}
/** The text a tree's own file is named from: folded on Windows; elsewhere its case is kept, and the '/' after it keeps it apart from every older, folded name. */
export const treeKey = (real) => (process.platform === 'win32' ? real.toLowerCase() : real + '/');
// 2026-12-22 (review of 1.6.5: two folders that differ only in letter case shared one record, so a proof in one took the
// other's away): off Windows each tree has its own file. A record of an older version, under the folded name, goes on only
// for the tree its `top` names.
function recordPath(top) {
  const named = (text) => path.join(proofDir(), crypto.createHash('sha1').update(text).digest('hex').slice(0, 16) + '.json');
  const real = realTop(top), file = named(treeKey(real)), older = named(real.toLowerCase());
  if (file === older || fs.existsSync(file)) return file;
  const was = readRecordFile(older);
  return was && typeof was.top === 'string' && was.top && realTop(was.top) === real ? older : file;
}

// The key of a proof's entry: its test command and the folder it ran in (relative to the repository).
export function recordKey(command, cwd = '') {
  return crypto.createHash('sha1').update(JSON.stringify([String(cwd).replace(/\\/g, '/'), ...command.map(String)])).digest('hex').slice(0, 16);
}
// 2026-11-28 (owner, batch b task 1 item 5): two proofs with one test command overwrote each other's entry, so a failed
// proof of one break was cleared by another break's pass. The entry key now holds the spots its breaks change too (each
// break's file, find and put; a break's name and mustFail are left out, so fixing only a break's test name keeps its
// spot). The break results and run facts stay under recordKey, so a saved break result is still reused.
export function siteId(brk) {
  const b = brk && typeof brk === 'object' ? brk : {};
  return crypto.createHash('sha1').update(JSON.stringify([String(b.file ?? '').replace(/\\/g, '/'), lf(b.find), lf(b.put)])).digest('hex').slice(0, 16);
}
export function siteIds(breaks) { return [...new Set((Array.isArray(breaks) ? breaks : []).filter((b) => b && !b.single).map(siteId))].sort(); }
export function entryKey(command, cwd = '', breaks = []) {
  const sites = siteIds(breaks);
  return sites.length ? recordKey(command, cwd) + '.' + crypto.createHash('sha1').update(sites.join(',')).digest('hex').slice(0, 12) : recordKey(command, cwd);
}

// The record: { top, entries: { <key>: { ok, breaks, files, targets, caught, code, ... } } }, or for a proof
// that did not end PROVED { ok: false, reason, ... } (2026-11-17). A file in the format
// before 2026-11-12 (one proof, no entries) reads as no entry: it may credit the other stack's tests.
// 2026-11-19: beside `entries` the record may hold
//   perBreak: { <key>: { <break id>: { id, name, file, state, tree, caught, files, ms, at, run } } }
//   runs:     { <key>: { <tree>: { tree, run, green, redOld, files, at } } }
// (2026-12-12, R4: no `sum` is written any more; one in an older record is ignored.)
// (see writeBreakResult and writeRunFacts). A reader of the format before ignores both, and a writer of the format
// before keeps them as they are, so a rollback loses nothing.
function readRecordFile(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  return raw && typeof raw.entries === 'object' && raw.entries ? raw : { top: raw?.top, entries: {} };
}
export function readRecord(top) { return readRecordFile(recordPath(top)); }

// One read-change-write under one short lock, for every writer of the record (2026-11-19). Before, a writer that
// could not take the lock in 200 tries wrote anyway, with no lock, and could lose the result another writer was
// saving. Now: no lock, no write. The caller gets the named error 'record busy' and the record stays as it was.
// `change(record)` edits the record in place; when it returns false nothing is written.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Whether the writer that made a lock is gone: the lock holds its process id. Unknown (no id yet) reads as alive.
function lockOwnerGone(lock) {
  let pid;
  try { pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8')); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}
function changeRecordFile(file, change) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + '.lock';
  let locked = false, last = '';
  for (let i = 0; i < 200 && !locked; i++) {
    try { fs.mkdirSync(lock); locked = true; }
    catch (e) {
      // EPERM: on Windows, a lock folder that another writer is removing right now. It is free in a moment.
      if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
      last = e.code;
      // A lock left by a stopped writer is taken over: its process is gone, or it is older than 30 s.
      try { if (lockOwnerGone(lock) || Date.now() - fs.statSync(lock).mtimeMs > 30000) { fs.rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      pause(25);
    }
  }
  if (!locked) {
    const busy = new Error(`record busy: another writer holds the lock of the proof record (${path.basename(lock)}, ${last}); nothing was written. Run the command again.`);
    busy.name = 'RecordBusy';
    busy.code = 'RECORD_BUSY';
    throw busy;
  }
  try {
    try { fs.writeFileSync(path.join(lock, 'pid'), String(process.pid)); } catch { /* the 30 s rule still frees it */ }
    const record = readRecordFile(file) || { entries: {} };
    if (change(record) === false) return false;
    const text = JSON.stringify(record, null, 2);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text);
    // The rename swaps the whole file at once, so a writer killed here leaves the record as it was. On Windows a
    // reader that has the file open makes the rename fail for a moment: try again before the plain write.
    let moved = false;
    for (let i = 0; i < 40 && !moved; i++) {
      try { fs.renameSync(temp, file); moved = true; } catch { pause(15); }
    }
    if (!moved) { fs.writeFileSync(file, text); fs.rmSync(temp, { force: true }); }
    return true;
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

// Adds or replaces one proof's entry; every other entry stays. Two proofs that end at once (the
// server's and the page's) each read, merge and write under a short lock, so neither loses the other.
export function writeEntry(top, key, entry) {
  changeRecordFile(recordPath(top), (record) => {
    record.top = path.resolve(top);
    record.entries[key] = { ...entry, at: new Date().toISOString() };
  });
}

// Puts one proof's entry back as it was (2026-11-30, light path A task 2): `before` undefined removes the entry, an
// object is written back as it was, its own time kept. Used when a run stopped in setup before any test ran.
export function restoreEntry(top, key, before) {
  changeRecordFile(recordPath(top), (record) => {
    if (before === undefined) delete record.entries[key];
    else record.entries[key] = before;
  });
}

// ---- One result per break (2026-11-19) ----

// The states a break's run can end in. Only 'caught' can ever count as proof.
export const BREAK_STATES = ['caught', 'not-caught', 'invalid', 'timeout', 'machine'];

const objOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const lf = (s) => String(s ?? '').replace(/\r\n/g, '\n');

// The id of one break: its name, file, find, put and mustFail, so two breaks with one name and another find text
// are two breaks, and a break whose text changed is a new break that must run. Line endings are made the same
// first, so a break list saved with CRLF names the same breaks.
export function breakId(brk) {
  const b = objOf(brk);
  const parts = [lf(b.name), String(b.file ?? '').replace(/\\/g, '/'), lf(b.find), lf(b.put), (Array.isArray(b.mustFail) ? b.mustFail : []).map(lf)];
  return crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

// Tests as the record keeps them: { <test file>: [{ line, title, ran? }] }, files in order. Takes a list of
// { file, line, title, ran } (what red-proof's caughtTests gives) or the kept shape itself. A test with no file,
// line or title is left out: it could not be matched to a test later.
function testsByFile(tests) {
  const list = Array.isArray(tests) ? tests
    : Object.entries(objOf(tests)).flatMap(([file, items]) => (Array.isArray(items) ? items : []).map(t => ({ ...objOf(t), file })));
  const by = {};
  for (const t of list) {
    if (!t || typeof t.file !== 'string' || !t.file || !Number.isInteger(t.line) || typeof t.title !== 'string') continue;
    (by[t.file.replace(/\\/g, '/')] ||= []).push({ line: t.line, title: t.title, ...(t.ran === undefined || t.ran === null ? {} : { ran: String(t.ran) }) });
  }
  return Object.fromEntries(Object.keys(by).sort().map(f => [f, by[f]]));
}
// The hash of each named file as it is now; a file that cannot be read has none, so its tests never count.
function hashesNow(top, files) {
  const out = {};
  for (const f of files) { const h = hashOrNull(top, f); if (h) out[f] = h; }
  return out;
}

// A result or a run's facts counts when its shape is right: the break's own id, a known state, and the tree it names.
// 2026-12-12 (owner, PR 3 item 7, R4): the check sum over these fields is gone. It stopped only a hand edit of one
// field of a plain file the author can write, never a whole forged result, and no push or commit guard module reads
// proof records (they read only the run records under proof/runs). A sum left in an older record is ignored. What
// stays is correctness: a result counts only for its own break id and only on the exact tree its run was on.
// 2026-12-12 (Codex review PR 111 F22): with no sum, the record's own fields are its only evidence, so a record that lacks
// them proves nothing: a result names the run that made it, and a caught one names at least one test it made fail with
// the hash of that test's file as the run saw it (the writers always save both); a run's facts name their run and say
// green with true or false. A result of only { id, tree, state } or facts of only { tree, green } are incomplete.
// 2026-12-12 (Codex re-check, PR 111 F22): an empty run id, an empty test title or a line below 1 is no evidence either
// (the re-check reproduced `counts: true` with run '', title '' and line 0). A run id is a non-empty string, and a test
// names a real line (1 or more) and a title with words; the readers of an entry's tests use the same rule.
const runOk = (run) => typeof run === 'string' && run.trim() !== '';
const testOk = (t) => Boolean(t) && Number.isInteger(t.line) && t.line >= 1 && typeof t.title === 'string' && t.title.trim() !== '';
const testsOk = (byFile) => Object.values(objOf(byFile)).some((list) => Array.isArray(list) && list.some(testOk));
const caughtOk = (r) => r.state !== 'caught' || (testsOk(r.caught) && Object.keys(objOf(r.caught)).every((f) => typeof objOf(r.files)[f] === 'string' && objOf(r.files)[f] !== ''));
const soundBreak = (key, id, r) => Boolean(r) && typeof r === 'object' && r.id === id && BREAK_STATES.includes(r.state) && typeof r.tree === 'string'
  && runOk(r.run) && caughtOk(r);
const soundFacts = (key, tree, f) => Boolean(f) && typeof f === 'object' && f.tree === tree && runOk(f.run) && typeof f.green === 'boolean';

// Saves the result of one break's run; every other break's result stays as it is. `key` is the proof's recordKey.
// result: { state (one of BREAK_STATES), tree (the codeFingerprint the run was on), run (the run's id), caught (the
// tests the break made fail: a list of { file, line, title, ran }), ms, files (optional: the hash of each test
// file in `caught` as the run saw it; taken now when not given), loads (optional, 2026-12-20: the repository files the
// catching tests' processes loaded in this very run, rerun-scope.mjs loadsOf) }. Returns the break's id.
// A result with an empty tree (git could not say) is kept so its state can be shown, and never counts.
export function writeBreakResult(top, key, brk, result) {
  const res = objOf(result);
  if (!BREAK_STATES.includes(res.state)) throw new TypeError(`writeBreakResult: unknown state ${JSON.stringify(res.state)} (one of ${BREAK_STATES.join(', ')})`);
  const id = breakId(brk);
  const caught = res.state === 'caught' ? testsByFile(res.caught) : {};
  const given = objOf(res.files);
  const files = Object.keys(given).length ? Object.fromEntries(Object.keys(caught).filter(f => given[f]).map(f => [f, String(given[f])])) : hashesNow(top, Object.keys(caught));
  const kept = { id, name: String(objOf(brk).name ?? ''), file: String(objOf(brk).file ?? '').replace(/\\/g, '/'), state: res.state, tree: String(res.tree || ''),
    caught, files, ms: Number.isFinite(res.ms) ? res.ms : null, run: String(res.run ?? ''),
    ...(res.state === 'caught' && Array.isArray(res.loads) && res.loads.length ? { loads: res.loads.map(String) } : {}) };
  changeRecordFile(recordPath(top), (record) => {
    record.top = path.resolve(top);
    const all = record.perBreak = objOf(record.perBreak);
    (all[key] = objOf(all[key]))[id] = { ...kept, at: new Date().toISOString() };
  });
  return id;
}

// Saves what one run found out about one code tree: whether the passing run passed on it (`green`), and the tests
// seen red on the old code (`redOld`: a list of { file, line, title }). facts: { tree, run, green?, redOld?, files? }.
// A second call of the same run for the same tree adds to the first (the passing run ends before the old-code run);
// a call of another run starts that tree's facts again, so facts never mix two runs. The red-on-old tests are the
// exception (2026-11-20): when the tree and the old commit (`old`) are the same, a new old-code run ADDS its red tests to
// the saved ones, and never drops an earlier one. Returns false, and writes
// nothing, when the tree id is empty: there is nothing to tie the facts to.
export function writeRunFacts(top, key, facts) {
  const f = objOf(facts), tree = String(f.tree || ''), run = String(f.run ?? '');
  if (!tree) return false;
  changeRecordFile(recordPath(top), (record) => {
    record.top = path.resolve(top);
    const all = record.runs = objOf(record.runs);
    const mine = all[key] = objOf(all[key]);
    const sound = soundFacts(key, tree, mine[tree]) ? mine[tree] : null;
    const had = sound && sound.run === run ? sound : {};
    const newOld = typeof f.old === 'string' ? f.old : '';
    const oldClash = Boolean(sound && sound.old && newOld && sound.old !== newOld);
    // The earlier red tests stay when this is the same run, or another run on the same old commit, unless the old commits differ.
    const priorRed = sound && !oldClash && (sound.run === run || (sound.old && sound.old === newOld)) ? sound : {};
    let redOld = objOf(had.redOld), files = objOf(had.files);
    // 2026-11-20: a run that gives no old-code tests (the passing run) keeps the red-on-old tests an earlier run of
    // this tree saved: they are facts about the old code. The reader still checks each test file's saved hash.
    if (f.redOld === undefined && sound && sound.run !== run && !oldClash && Object.keys(objOf(sound.redOld)).length) { redOld = objOf(sound.redOld); files = objOf(sound.files); }
    if (f.redOld !== undefined) {
      const prior = Object.entries(objOf(priorRed.redOld)).flatMap(([file, items]) => (Array.isArray(items) ? items : []).map(t => ({ ...objOf(t), file })));
      const fresh = testsByFile(f.redOld);
      const list = [...prior, ...Object.entries(fresh).flatMap(([file, items]) => items.map(t => ({ ...t, file })))];
      const seen = new Set();
      redOld = testsByFile(list.filter(t => { const k = JSON.stringify([t.file, t.line, t.title]); if (seen.has(k)) return false; seen.add(k); return true; }));
      const given = objOf(f.files), now = hashesNow(top, Object.keys(redOld));
      files = Object.fromEntries(Object.keys(redOld).map(n => [n, given[n] ? String(given[n]) : now[n]]).filter(([, h]) => h));
    }
    // Round 3 (Codex fred red-proof:3572): `notGreen` ({ file, line } each), the new tests this run's green did not pass,
    // lose their red here, also one an earlier run saved: red on the old code counts only beside a green that ran it.
    // Round 4: kept on the facts and applied on every later write of the same run (an old-code run with no green reuses
    // the green run's id: its red re-added a test the green did not pass).
    const notGreen = new Map([...(Array.isArray(had.notGreen) ? had.notGreen : []), ...(Array.isArray(f.notGreen) ? f.notGreen : [])]
      .map((t) => [`${objOf(t).file}:${objOf(t).line}`, { file: String(objOf(t).file), line: objOf(t).line }]));
    const off = new Set(notGreen.keys());
    if (off.size) {
      redOld = Object.fromEntries(Object.entries(redOld).map(([file, items]) => [file, (Array.isArray(items) ? items : []).filter((t) => !off.has(`${file}:${objOf(t).line}`))]).filter(([, items]) => items.length));
      files = Object.fromEntries(Object.entries(files).filter(([file]) => file in redOld));
    }
    const kept = { tree, run, green: f.green === undefined ? had.green === true : f.green === true, redOld, files };
    if (notGreen.size) kept.notGreen = [...notGreen.values()];
    const carried = f.redOld === undefined && sound && sound.run !== run && sound.old && Object.keys(redOld).length ? String(sound.old) : '';
    const oldKept = newOld || (priorRed.old ? String(priorRed.old) : '') || (had.old ? String(had.old) : '') || carried;
    if (oldKept) kept.old = oldKept;
    // 2026-12-19 (owner, 1.6.3 item 2): `redCheck`, the new tests' red check passed on this tree (red-proof.mjs --red-check);
    // `full`, the whole tree's id with its documents, the id a load record is kept under (rerun-scope.mjs loadsAt).
    if (f.redCheck === true || had.redCheck === true) kept.redCheck = true;
    if (f.full || had.full) kept.full = String(f.full || had.full);
    mine[tree] = { ...kept, at: new Date().toISOString() };
  });
  return true;
}

// Withdraws the saved "green on this tree" fact of one key at the start of a new run for that tree. The fact is
// written again only when the new passing run succeeds, so a later failed run leaves no earlier pass standing.
// The tests seen red on the old code are facts about the old code and the test files, so they stay (with their
// file hashes and old commit) while the pass is set to false; an entry with no such test is removed whole.
// Returns true when a fact was removed or changed.
export function withdrawRunFacts(top, key, tree) {
  const t = String(tree || '');
  if (!t) return false;
  let removed = false;
  changeRecordFile(recordPath(top), (record) => {
    const trees = objOf(objOf(record.runs)[key]);
    const entry = trees[t];
    if (!entry) return false;
    const keepRed = soundFacts(key, t, entry) && Object.keys(objOf(entry.redOld)).length > 0;
    if (!keepRed) { delete trees[t]; removed = true; return true; }
    if (entry.green !== true) return false;
    const kept = { tree: t, run: entry.run, green: false, redOld: entry.redOld, files: entry.files };
    if (typeof entry.old === 'string' && entry.old) kept.old = entry.old;
    if (Array.isArray(entry.notGreen)) kept.notGreen = entry.notGreen;
    trees[t] = { ...kept, at: new Date().toISOString() };
    removed = true;
    return true;
  });
  return removed;
}

// Takes back what one run saved: its breaks' results and its run facts, and nothing of any other run. For a run
// that ended on a machine or database failure, whose results say nothing about the code. takeBackRun(top, runId),
// or takeBackRun(runId) alone: then every record of the proof folder is looked at. Returns how many were removed.
export function takeBackRun(top, runId) {
  const id = String((runId === undefined ? top : runId) ?? '');
  if (!id) return 0;
  let files = [];
  if (runId === undefined) { try { files = fs.readdirSync(proofDir()).filter(n => /^[0-9a-f]{16}\.json$/.test(n)).map(n => path.join(proofDir(), n)); } catch { files = []; } }
  else files = [recordPath(top)];
  let removed = 0;
  for (const file of files) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (!text.includes(JSON.stringify(id))) continue;
    changeRecordFile(file, (record) => {
      let n = 0;
      for (const results of Object.values(objOf(record.perBreak))) {
        for (const [bid, r] of Object.entries(objOf(results))) if (r && String(r.run) === id) { delete results[bid]; n++; }
      }
      for (const trees of Object.values(objOf(record.runs))) {
        for (const [tree, facts] of Object.entries(objOf(trees))) if (facts && String(facts.run) === id) { delete trees[tree]; n++; }
      }
      removed += n;
      return n > 0;
    });
  }
  return removed;
}

// Whether the passing run of this proof passed on this exact tree.
const passedOn = (record, key, tree) => { const f = objOf(objOf(record?.runs)[key])[tree]; return Boolean(tree) && soundFacts(key, tree, f) && f.green === true; };
// Whether each kept test file is still the one the run saw.
const filesSame = (top, files) => Object.entries(objOf(files)).every(([f, h]) => hashOrNull(top, f) === h);

// For each break of a list, in the list's order: { id, name, state, saved, counts }. state is 'proved' when the
// break holds a caught result on this exact tree (the runner need not run it again), else 'run'. saved is the
// state kept for this tree ('timeout', 'not-caught', ...) or null. counts says whether the result also counts as
// proof today: the passing run passed on this tree too (provenTests reads the same rule).
export function breakStates(top, key, breaks, tree = codeFingerprint(top), record = readRecord(top)) {
  const saved = objOf(objOf(record?.perBreak)[key]);
  const passed = passedOn(record, key, tree);
  return (Array.isArray(breaks) ? breaks : []).map(b => {
    const id = breakId(b), r = saved[id];
    const here = Boolean(tree) && soundBreak(key, id, r) && r.tree === tree;
    const proved = here && r.state === 'caught' && filesSame(top, r.files);
    return { id, name: String(objOf(b).name ?? ''), state: proved ? 'proved' : 'run', saved: here ? r.state : null, counts: proved && passed };
  });
}

// 2026-12-19 (owner, 1.6.3 item 2: "If a fix comes after that, only the affected parts rerun"): for each break of a list,
// its caught result on an EARLIER tree of this proof, or null: { result, tree, full }. Only a sound result whose passing run
// passed on that same tree and whose test files are still the ones it saw. Whether the change since that tree can affect it
// is the caller's question (red-proof.mjs); the result never counts as today's by itself (breakStates is unchanged).
export function earlierCaught(top, key, breaks, tree = codeFingerprint(top), record = readRecord(top)) {
  const saved = objOf(objOf(record?.perBreak)[key]);
  return (Array.isArray(breaks) ? breaks : []).map((b) => {
    const id = breakId(b), r = saved[id];
    if (!tree || !soundBreak(key, id, r) || r.state !== 'caught' || r.tree === tree || !passedOn(record, key, r.tree) || !filesSame(top, r.files)) return null;
    return { id, result: r, tree: r.tree, full: String(record.runs[key][r.tree].full || '') };
  });
}

/** Whether the red check of this command passed on `tree` (red-proof.mjs --red-check). */
export function redChecked(record, command, cwd, tree) {
  const key = recordKey(command, cwd);
  return passedOn(record, key, tree) && record.runs[key][tree].redCheck === true;
}

// The tests a current entry proved, by test file: Map { <test file> → [{ line, title, ... }] }. An entry counts
// when it caught at least one break and each file its breaks changed is as it was then; a test file counts when
// its hash is still the one proved. 2026-11-17 (audit): the entry must also name the tests its breaks made fail
// (a whole file is no longer proven by one caught test in it), and today's code id must be the one it holds (an
// edit to code outside the break targets left the proof valid). The id is asked of git once, and only when an
// entry gets that far.
// 2026-11-19: a break's own result counts too, by the same strict rule: it is 'caught', its tree is today's tree,
// the passing run of its proof passed on that same tree, and the test file is the one the run saw. A result on any
// other tree, with an empty tree, or with no passing run for its tree never counts. Each such test names its break
// in `by`. An entry is read exactly as before.
export function provenTests(top, record = readRecord(top)) {
  return provenOn(top, record, treeOnce(top));
}
// Today's tree id, asked of git at most once and only when a reader needs it.
const treeOnce = (top) => { let tree; return () => (tree === undefined ? (tree = codeFingerprint(top)) : tree); };
function provenOn(top, record, treeOf) {
  const proven = new Map();
  for (const entry of Object.values(record?.entries || {})) {
    // Review of light path A (2026-12-01, task 2 hole 3): a one-run proof entry (no breaks: every new test failed on the old
    // code and passes on the new) proves the tests it names, as a caught break proves the tests its mustFail names.
    const oneRun = Boolean(entry && entry.ok && entry.oneRun === true && entry.old === true);
    if (!entry || !entry.ok || (!(entry.breaks >= 1) && !oneRun) || !entry.files || !entry.targets || (!Object.keys(entry.targets).length && !oneRun)) continue;
    if (!entry.code || !entry.caught || typeof entry.caught !== 'object') continue;
    if (!Object.entries(entry.targets).every(([f, h]) => hashOrNull(top, f) === h)) continue;
    const today = treeOf();
    if (!today || entry.code !== today) continue;
    for (const [f, h] of Object.entries(entry.files)) {
      if (hashOrNull(top, f) !== h) continue;
      const tests = (Array.isArray(entry.caught[f]) ? entry.caught[f] : []).filter(testOk);
      if (tests.length) proven.set(f, [...(proven.get(f) || []), ...tests]);
    }
  }
  for (const [key, results] of Object.entries(objOf(record?.perBreak))) {
    for (const [id, r] of Object.entries(objOf(results))) {
      if (!soundBreak(key, id, r) || r.state !== 'caught' || !r.tree) continue;
      const today = treeOf();
      if (!today || r.tree !== today || !passedOn(record, key, today)) continue;
      for (const [f, list] of Object.entries(objOf(r.caught))) {
        const h = objOf(r.files)[f];
        if (!h || hashOrNull(top, f) !== h) continue;
        const tests = (Array.isArray(list) ? list : []).filter(testOk).map(t => ({ ...t, by: r.name }));
        if (tests.length) proven.set(f, [...(proven.get(f) || []), ...tests]);
      }
    }
  }
  return proven;
}
// The test files that hold a test a current entry proved.
export function provenTestFiles(top, record = readRecord(top)) {
  return new Set(provenTests(top, record).keys());
}
// Whether the tests proved for a file (a provenTests value) hold this test (a testSpans item): the same line and
// title. The file's hash is the one proved, so its lines are where they were.
export function provenHas(tests, own) {
  return Boolean(own) && (tests || []).some(t => t.line === own.line && own.titles.includes(t.title));
}

// Why "nothing happens" checks read unproven although a proof ran (2026-11-17): one line per reason, for the
// test check's summary. An entry whose code id is not today's: the code changed after the proof. An entry that
// is not ok: the last run of that proof did not end PROVED.
export function recordNotes(top, record = readRecord(top)) {
  const entries = Object.values(record?.entries || {}).filter(Boolean);
  const notes = [];
  const failed = entries.filter(e => e.ok === false);
  for (const e of failed.slice(0, 3)) notes.push(`the last run of the proof \`${(e.command || []).join(' ').slice(0, 80)}\` did not end PROVED (${String(e.reason || 'no reason kept').slice(0, 160)})`);
  const kept = entries.filter(e => e.ok && e.code);
  const treeOf = treeOnce(top);
  if (kept.length) {
    const today = treeOf();
    if (kept.some(e => e.code !== today)) notes.push('the code changed after a proof ran (any edit but *.md voids it): run that proof again');
  }
  if (entries.some(e => e.ok && !e.code)) notes.push('a proof record written before 2026-11-17 names no test: run that proof again');
  // 2026-11-19: how many breaks hold a result on today's code, and how many still must run. The breaks that must
  // run are those of the proof's newest tree with no caught result on today's code; a result of an older tree is
  // an older wording of a break or an older plan, and is not counted.
  let held = 0, mustRun = 0, any = false, noPassingRun = false;
  for (const [key, results] of Object.entries(objOf(record?.perBreak))) {
    const list = Object.entries(objOf(results)).filter(([, r]) => r && typeof r === 'object');
    if (!list.length) continue;
    any = true;
    const today = treeOf();
    const mine = list.filter(([id, r]) => Boolean(today) && soundBreak(key, id, r) && r.tree === today && r.state === 'caught');
    const newest = list.reduce((a, b) => (String(b[1].at) > String(a[1].at) ? b : a))[1].tree;
    held += mine.length;
    mustRun += list.filter(e => e[1].tree === newest && !mine.includes(e)).length;
    if (mine.length && !passedOn(record, key, today)) noPassingRun = true;
  }
  if (any) notes.push(`${held} break(s) hold a caught result on today's code, ${mustRun} still must run`);
  if (noPassingRun) notes.push("the passing run did not pass on today's code, so the caught breaks do not count yet: run the proof again");
  return notes;
}

// What proves each new test today (2026-11-19): 'old code' (the test was seen red on the old code), 'break <name>'
// (a break made it fail), or 'none'. One item per test this change added: { file, line, title, titles, evidence,
// breaks }. Both kinds follow the strict rule of provenTests: the fact was saved on today's exact tree and the
// passing run passed on that tree. So after any code or test edit, a rename of the test file or a move of the test
// to another file, the answer is 'none' until the proof runs again. null when there is no merge base with <base>:
// the new tests are not known then, and that is not "nothing to prove".
// options: { base (default: the integration branch), record, tests (the tests to ask about, as { file, line,
// titles }, in place of the new tests found here) }.
export function evidenceOf(top, options = {}) {
  const tests = options.tests || newTests(top, options.base || defaultBase(top));
  if (!tests) return null;
  if (!tests.length) return [];
  const record = options.record === undefined ? readRecord(top) : options.record;
  const today = codeFingerprint(top);
  const proven = provenOn(top, record, () => today);
  const red = new Map();
  for (const [key, trees] of Object.entries(objOf(record?.runs))) {
    const facts = objOf(trees)[today];
    if (!today || !passedOn(record, key, today)) continue;
    for (const [f, list] of Object.entries(objOf(facts.redOld))) {
      const h = objOf(facts.files)[f];
      if (!h || hashOrNull(top, f) !== h) continue;
      red.set(f, [...(red.get(f) || []), ...(Array.isArray(list) ? list : [])]);
    }
  }
  return tests.map(d => {
    const titles = Array.isArray(d.titles) ? d.titles : [];
    const hits = (list) => (list || []).filter(t => t && t.line === d.line && titles.includes(t.title));
    const breaks = [...new Set(hits(proven.get(d.file)).map(t => String(t.by || 'with no name')))];
    const evidence = hits(red.get(d.file)).length ? 'old code' : breaks.length ? `break ${breaks[0]}` : 'none';
    return { file: d.file, line: d.line, title: titles[titles.length - 1] ?? '', titles, evidence, breaks };
  });
}

// The tests this change added, in the changed test files: { file, line, titles }. Counted as red-proof's
// markNewTests counts them: a test is older when the file at the merge base declared one with the same titles,
// once per time it did. A test file the base did not have (a new or a renamed file) holds only new tests.
function newTests(top, base) {
  const from = git(top, ['merge-base', base, 'HEAD']);
  const files = from ? changedTestFiles(top, base) : null;
  if (!files) return null;
  const found = [];
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(path.join(top, f), 'utf8'); } catch { continue; }
    let baseText = null;
    try { baseText = execFileSync('git', ['show', `${from}:${f}`], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); }
    catch { baseText = null; }
    // 2026-12-16 (owner, 1.5.0 item 21, round 3): a Python file not sure at the base or now is read wide at the base
    // (pythonBaseTests): only a name the base lacked is new.
    const before = new Map();
    for (const d of baseText === null ? [] : isPy(f) ? pythonBaseTests(text, baseText, f) : declaredTests(baseText, f)) {
      const k = JSON.stringify(d.titles);
      before.set(k, (before.get(k) || 0) + 1);
    }
    for (const d of declaredTests(text, f)) {
      const k = JSON.stringify(d.titles), n = before.get(k) || 0;
      if (n) before.set(k, n - 1); else found.push({ file: f, line: d.line, titles: d.titles });
    }
  }
  return found;
}

// ---- Test titles and skipped tests (shared by red-proof.mjs and check-test-asserts.mjs) ----

// The index of the bracket that closes the one at text[open] ('(', '{' or '['), past strings and
// comments; -1 when there is none. A rough reader: enough for test files, not a parser.
function regexAllowedAt(text, i) {
  let k = i - 1;
  while (k >= 0 && (text[k] === ' ' || text[k] === '\t')) k--;
  // A regex also follows a keyword that ends an expression slot (2026-11-18, audit: `return /`/.test(c)` was read as
  // a division, and its backtick opened a template that swallowed the rest of the file).
  if (k >= 0 && /\w/.test(text[k]) && /(?<![\w$.])(?:return|typeof|case|throw|yield|await|void|in|of|do|else)$/.test(text.slice(Math.max(0, k - 8), k + 1))) return true;
  // 2026-11-18 (audit): `if (true) /name(rows)/.test(x)`: a `/` after the `)` that closes an if, while, for or with head
  // starts a regex, not a division, so its text is no code.
  if (k >= 0 && text[k] === ')') {
    // The scan runs on the text with its quoted strings blanked, so a `)` inside a string does not end the head.
    const base = Math.max(0, k - 700), seg = text.slice(base, k + 1).replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`[^`]*`/g, s => s[0] + ' '.repeat(s.length - 2) + s[s.length - 1]);
    let depth = 0, o = seg.length - 1;
    for (; o >= 0 && seg.length - 1 - o < 600; o--) { if (seg[o] === ')') depth++; else if (seg[o] === '(' && --depth === 0) break; }
    if (o >= 0 && depth === 0 && /(?<![\w$.])(?:if|while|for|with)\s*$/.test(seg.slice(Math.max(0, o - 12), o))) return true;
  }
  // 2026-11-18 (audit): a regex also follows an operator (`'a' + /x/.source`, `1 < /x/.lastIndex`) and a `}` (`if (a) {} /x/.test(y)`).
  return k < 0 || text[k] === '\n' || '(,=:!&|?{;[+-*%<>^~}'.includes(text[k]) || (text[k] === '>' && text[k - 1] === '=');
}
export function closeOf(text, open) {
  const want = { '(': ')', '{': '}', '[': ']' };
  const stack = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (c === '/' && n === '/') { const e = text.indexOf('\n', i); if (e < 0) return -1; i = e; continue; }
    if (c === '/' && n === '*') { const e = text.indexOf('*/', i + 2); if (e < 0) return -1; i = e + 1; continue; }
    // A regex literal (a `/` right after `(`, `,`, `=`, `:`, `!`, `&`, `|`, `?`, `{`, `;`, `[` or a line start, closed on
    // the same line): its quotes and brackets are not the file's (2026-11-17, audit: a CSS-rule regex lost its test).
    if (c === '/' && regexAllowedAt(text, i)) {
      let j = i + 1, cls = false, closed = false;
      for (; j < text.length && text[j] !== '\n'; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '[') cls = true;
        else if (text[j] === ']') cls = false;
        else if (text[j] === '/' && !cls) { closed = true; break; }
      }
      if (closed) { i = j; continue; }
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) { if (text[j] === '\\') j++; else if (c !== '`' && text[j] === '\n') break; j++; }
      i = j; continue;
    }
    if (want[c]) stack.push(want[c]);
    else if (c === ')' || c === '}' || c === ']') { if (stack.pop() !== c) return -1; if (!stack.length) return i; }
  }
  return -1;
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const isCs = (file) => /\.cs$/i.test(file);

// 2026-12-15 (owner, 1.5.0 item 36: "With item 21 done, the proof record is made for pytest like for the other runners").
// A Python test file's tests, read as red-proof's pythonTests reads them (item 21), so the record's readers (evidenceOf,
// the test check's spans) find the same tests, by the same line (the `def` line) and title, as the facts the proof saved:
//   - a `def test…(` (or `async def test…(`) at the start of a line: { titles: [name], suites: [] };
//   - a `def test…(` at the body's own indent inside a class at the start of a line whose name starts with Test or whose
//     bases name TestCase: { titles: [name], suites: [class] }.
// A test (or its class) with a plain skip decorator right above it is skipped: in testSpans only, marked, as a skipped
// JavaScript test is. A test ends at its last line before the next line of code at its own indent or less (a closing
// bracket alone on its line does not end it). Anything else (a nested function, a test made at run time, a class inside
// a function) is not read: no test, as before.
const isPy = (file) => /\.py$/i.test(file);
// 2026-12-16 (Codex review PR 113, family 6: D24, DS1, F7; round 2): one reader for red-proof.mjs (pythonTests) and this
// file, made simpler: it no longer tries to read Python strings. A file is "sure" (pythonSure) only when it holds no triple
// quote, no f-string, no line that ends in a backslash, no '…' or "…" string left open on its line and no decorator line
// with a # on it. Only a sure file reads a skip mark, and only a line that is exactly `@pytest.mark.skip` or
// `@unittest.skip("…")`. A file that is not sure is read with nothing skipped: every `def test…` line at any indent counts
// as a running test, and a not-sure file, at the base or now, takes no test off the new ones (newTests; red-proof's
// markNewTests needs the same, pythonSure). skipif, skipIf, skipUnless, xfail and expectedFailure may run the test, so it
// counts as running. Names are Unicode letters, marks, digits and _ (Python 3 allows them; \w dropped `def test_é`).
const PY_SKIP = /^@(?:pytest\.mark\.skip|unittest\.skip\("[^"\\]*"\))$/;
// 2026-12-16 (round 3, Codex fred proof-record.mjs:653): and connectors (\p{Pc}: _ and ‿); a name is kept as Python names
// it, NFKC (`def test_é` written with a combining accent is pytest's test_é).
const PY_NAME = '[\\p{L}\\p{M}\\p{N}\\p{Pc}]';
const PY_DEF = new RegExp(`^(?:async\\s+)?def\\s+(test${PY_NAME}*)\\s*\\(`, 'u');
const PY_CLASS = new RegExp(`^class\\s+(${PY_NAME}+)\\s*(?:\\(([^)]*)\\))?\\s*:`, 'u');
/** True when a Python file can be read for certain (see above); false sends it to the safe side. */
export function pythonSure(text) {
  const s = String(text ?? '');
  if (s.includes('"""') || s.includes("'''")) return false;
  for (const line of s.split(/\r?\n/)) {
    if (/\\\s*$/.test(line) || /^\s*@.*#/.test(line)) return false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '#') break;
      if (c !== '"' && c !== "'") continue;
      // An f-string (any letters right before the quote that hold an f): its expressions can hold anything.
      if (/[fF]/.test((/[A-Za-z]*$/.exec(line.slice(0, i)) || [''])[0])) return false;
      let j = i + 1;
      for (; j < line.length && line[j] !== c; j++) if (line[j] === '\\') j++;
      if (j >= line.length) return false;
      i = j;
    }
  }
  return true;
}
export function pythonSpans(text, file = '') {
  return pythonRead(text, file, pythonSure(text));
}
/** 2026-12-16 (owner, 1.5.0 item 21: "read base and head with the same wide reader; only names missing from base are new").
 *  The base tests a Python file's tests are counted against: when the file is sure at the base and now, its tests as
 *  declared there; else the base read wide (the not-sure reader), so a name the base had is not new. Read wide, a base
 *  test under any mark that holds "skip" (its class's too) is taken off only when the test of that name now has no such
 *  mark: a skip taken away asks for a proof, an unchanged skipped test is not new (round 4: it blocked strict proofs).
 *  The mark lines must be the same: a changed condition (skipif(True) to skipif(False)) asks for a proof too. */
export function pythonBaseTests(text, baseText, file = '') {
  if (pythonSure(text) && pythonSure(baseText)) return pythonRead(baseText, file, true).filter((s) => !s.skipped);
  const key = (s) => JSON.stringify([...s.suites, ...s.titles, s.mark]);
  const stillMarked = new Set(pythonRead(text, file, false, true).filter((s) => s.skipped).map(key));
  return pythonRead(baseText, file, false, true).filter((s) => !s.skipped || stillMarked.has(key(s)));
}
// `sure`: skip marks are read, and a test is only a top-level def test or one at a Test class's body indent. Not sure:
// nothing is skipped, and a `def test…` at any indent is a test (in the last class written at the line's start, if any);
// `marks` (pythonBaseTests only): a not-sure read marks a test under any mark that holds "skip" (its class's too).
function pythonRead(text, file, sure, marks = false) {
  const lines = String(text).split(/\r?\n/);
  const spans = [];
  let klass = null;   // { name, skipped, body } of the class being read, body = its body's indent (-1: not yet)
  let anyClass = '';  // not sure: the last class written at the start of a line
  let pending = [];   // the decorator lines above the next def or class: { indent, skip }
  let open = [];      // the tests whose end is not known yet: { span, indent }
  let last = 0;       // the newest line (1-based) of code or of a string's text
  const closeAt = (indent) => { open = open.filter((o) => { if (o.indent < indent) return true; o.span.end = Math.max(o.span.line, last); return false; }); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '');
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    const code = line.trimStart().normalize('NFKC');
    if (!/^[)\]}]/.test(code)) closeAt(indent);
    if (indent === 0 && !code.startsWith('@')) klass = null;
    if (klass && klass.body < 0 && indent > 0) klass.body = indent;
    if (code.startsWith('@')) {
      pending.push({ indent, code, skip: sure ? PY_SKIP.test(code) : marks && /^@[\p{L}\p{N}_.]*skip/iu.test(code) });
    } else {
      const def = PY_DEF.exec(code);
      const cls = indent === 0 ? PY_CLASS.exec(code) : null;
      const mark = pending.filter((p) => p.indent === indent && p.skip).map((p) => p.code).join('\n');
      const skipped = Boolean(mark);
      let span = null;
      if (cls) {
        klass = /^Test/.test(cls[1]) || /\bTestCase\b/.test(cls[2] || '') ? { name: cls[1], skipped, mark, body: -1 } : { name: '', skipped: true, mark, body: -1 };
        anyClass = cls[1];
      } else if (!sure && /^(?:async\s+)?def\b/.test(code) && indent === 0) anyClass = '';
      const inSkipped = indent > 0 && !!klass?.name && klass.skipped;
      // `mark` (marks only): the skip mark lines as written, the class's too, so a changed mark is another test (round 4).
      if (!sure) { if (def) span = { file, line: i + 1, end: i + 1, titles: [def[1]], suites: indent > 0 && anyClass ? [anyClass] : [], skipped: marks && (skipped || inSkipped), ...(marks ? { mark: [mark, inSkipped ? klass.mark : ''].join('\n') } : {}) }; }
      else if (def && indent === 0) span = { file, line: i + 1, end: i + 1, titles: [def[1]], suites: [], skipped };
      else if (def && klass && klass.name && indent === klass.body) span = { file, line: i + 1, end: i + 1, titles: [def[1]], suites: [klass.name], skipped: skipped || klass.skipped };
      if (span) { spans.push(span); open.push({ span, indent }); }
      if (cls || def || (!/^[)\]}]/.test(code) && pending.some((p) => p.indent >= indent))) pending = pending.filter((p) => p.indent < indent);
    }
    last = i + 1;
  }
  closeAt(-1);
  return spans;
}

// The text with comments and the text of string, template and regex literals replaced by spaces (2026-11-18, audit
// finding 4: a helper call written in a comment or a string counted as a call, so a helper check that no test ran
// read as proven). Same length and same line breaks, so every index and line still fits the original. Code inside a
// `${}` hole of a JS template or a `{}` hole of a C# interpolated string stays: it runs. JavaScript/TypeScript and C#
// (// and /* */ comments; ' " ` strings, regex literals; C# @"verbatim", $"interpolated", """raw""" and 'c' chars).
export function executableText(text, file = '') {
  const src = String(text), cs = isCs(file), out = src.split('');
  const blank = (a, b) => { for (let k = a; k < b && k < out.length; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '; };
  const holes = [];
  let depth = 0;
  // Scan string content from j; returns the index just past the closing quote, or { hole } at an interpolation hole.
  const scan = (j, s) => {
    const from = j;
    for (; j < src.length; j++) {
      const c = src[j];
      if (s.raw) { if (src.startsWith(s.q.repeat(s.raw), j)) { blank(from, j); return { end: j + s.raw }; } continue; }
      if (c === '\n' && !s.multi) { blank(from, j); return { end: j }; }
      if (c === '\\' && !s.verbatim) { j++; continue; }
      if (s.q === '`' && c === '$' && src[j + 1] === '{') { blank(from, j); return { hole: j + 2 }; }
      if (s.interp && c === '{') { if (src[j + 1] === '{') { j++; continue; } blank(from, j); return { hole: j + 1 }; }
      if (c === s.q) { if (s.verbatim && src[j + 1] === s.q) { j++; continue; } blank(from, j); return { end: j + 1 }; }
    }
    blank(from, src.length);
    return { end: src.length, eof: true };
  };
  let i = 0;
  // `start` is where the literal opened. A literal that has no end before the end of the file means the scan lost its
  // way (2026-11-18, audit: a misread quote blanked every later test): the text from there on is kept as written, so
  // tests cannot vanish silently.
  let lostAt = -1;
  const lose = (start) => { if (lostAt < 0 || start < lostAt) lostAt = start; };
  const resume = (j, s, start) => {
    const r = scan(j, s);
    if (r.hole !== undefined) { holes.push({ s, depth, start }); depth++; return r.hole; }
    if (r.eof && (s.multi || s.raw)) lose(start);
    return r.end;
  };
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); const to = e < 0 ? src.length : e; blank(i, to); i = to; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); const to = e < 0 ? src.length : e + 2; blank(i, to); i = to; continue; }
    if (!cs && c === '/' && regexAllowedAt(src, i)) {
      let j = i + 1, cls = false, closed = false;
      for (; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') cls = true;
        else if (src[j] === ']') cls = false;
        else if (src[j] === '/' && !cls) { closed = true; break; }
      }
      if (closed) { blank(i + 1, j); i = j + 1; continue; }
    }
    if (c === '"' || c === "'" || c === '`') {
      if (cs && c === '"') {
        // The prefix: $, @ or both, right before the quote. With an @ the string is verbatim whatever follows: `@"""x"" y"`
        // is one verbatim string that starts with a doubled quote, not a raw string (2026-11-18, audit).
        let k = i - 1, interp = false, verbatim = false;
        while (k >= 0 && (src[k] === '$' || src[k] === '@')) { if (src[k] === '$') interp = true; else verbatim = true; k--; }
        let q = 1;
        while (src[i + q] === '"') q++;
        if (q >= 3 && !verbatim) { i = resume(i + q, { q: '"', raw: q }, i); continue; }
        i = resume(i + 1, { q: '"', interp, verbatim, multi: verbatim }, i);
        continue;
      }
      i = resume(i + 1, { q: c, multi: c === '`' }, i);
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      const top = holes[holes.length - 1];
      if (top && depth === top.depth) { holes.pop(); i = resume(i + 1, top.s, top.start); continue; }
    }
    i++;
  }
  if (holes.length) lose(holes[0].start);
  if (lostAt >= 0) for (let k = lostAt; k < src.length; k++) out[k] = src[k];
  // C# `#if false` ... `#else`/`#elif`/`#endif`: code that never compiles is no code, like a comment (2026-11-18, audit
  // finding 7). Any other `#if` condition is not decided here (see the limit at helperCallers).
  if (cs) {
    const rows = out.join('').split('\n');
    let dead = 0, nest = 0;
    for (let r = 0; r < rows.length; r++) {
      const t = rows[r].trim();
      if (dead) {
        if (/^#\s*if\b/.test(t)) nest++;
        else if (/^#\s*endif\b/.test(t)) { if (nest) nest--; else dead = 0; }
        else if (!nest && /^#\s*(?:else|elif)\b/.test(t)) dead = 0;
        else rows[r] = rows[r].replace(/[^\r]/g, ' ');
      } else if (/^#\s*if\s+\(?\s*false\s*\)?\s*$/.test(t)) { dead = 1; nest = 0; }
    }
    return rows.join('\n');
  }
  return out.join('');
}

// A declaration match is live when it sits in executable code, not in a comment or a string (2026-11-18).
// Only the first two characters are compared: a title string inside the match is blank in `exec`.
const liveAt = (exec, m) => exec.slice(m.index, m.index + 2) === m[0].slice(0, 2);

// The class whose braces hold the character at `index` (2026-11-18, audit finding 5: the last `class X` written above a
// test named a closed nested class). `exec` is executableText, so a brace or the word class in a comment or a string
// is not counted. The innermost class, record or struct wins; undefined when the index is in none.
function csClasses(exec) {
  const found = [];
  for (const m of exec.matchAll(/\b(?:class|record|struct|interface)\s+(\w+)/g)) {
    if (m[1] === 'where') continue;
    // `where T : class Foo`-style constraints and `: class` are not declarations.
    if (/[:,]\s*$/.test(exec.slice(Math.max(0, m.index - 4), m.index))) continue;
    const from = m.index + m[0].length;
    const b = exec.slice(from).search(/[{;]/);
    if (b < 0 || exec[from + b] === ';') continue;
    const open = from + b;
    let d = 0, close = -1;
    for (let k = open; k < exec.length; k++) {
      if (exec[k] === '{') d++;
      else if (exec[k] === '}' && --d === 0) { close = k; break; }
    }
    if (close < 0) close = exec.length;
    // The base list (`class X<T>(int a) : Base<T>, IFoo where T : class`) and the `abstract` modifier (2026-11-18, audit:
    // the runner prints an inherited test with the derived class).
    // 2026-11-18 (audit): brackets inside the base call (`: BaseTests(db, new Options())`) are stripped from the inside out.
    let head = exec.slice(from, open).replace(/\bwhere\b[\s\S]*$/, '');
    for (let prev = ''; prev !== head;) { prev = head; head = head.replace(/\([^()]*\)/g, ''); }
    const colon = head.indexOf(':');
    const bases = colon < 0 ? [] : head.slice(colon + 1).replace(/<[^<>]*>/g, '').replace(/<[^<>]*>/g, '').split(',').map(s => s.trim().split('.').pop()).filter(Boolean);
    const abstract = /\babstract\b/.test(exec.slice(exec.lastIndexOf('\n', m.index) + 1, m.index));
    found.push({ name: m[1], open, close, bases, abstract });
  }
  return found;
}
const csClassAt = (classes, index) => classes.filter(c => c.open < index && index < c.close).sort((a, b) => b.open - a.open)[0];
// The class of a C# test, for a test item: `klass`, and `inherited` when the runner may print another class for it:
// the class is abstract, or another class in the file names it as a base (a base declared in another file and not
// abstract cannot be seen from here).
const csIdentity = (classes, index) => {
  const c = csClassAt(classes, index);
  if (!c) return {};
  const inherited = c.abstract || classes.some(o => o !== c && o.bases.includes(c.name));
  return { klass: c.name, ...(inherited ? { inherited: true } : {}) };
};
// The classes of a C# file with their base lists, for the cross-file base map of red-proof (2026-11-18, audit: an
// inherited test was credited by any class's failure; only a class known to derive from the declaring class may
// credit it, and that needs the classes of every test file the run reads, not of one file).
export function csClassList(text, file = 'A.cs') {
  return csClasses(executableText(String(text), file)).map(c => ({ name: c.name, bases: c.bases }));
}
// The file's classes ride on a test item without showing in its fields (a deep compare of items is unchanged).
const withClasses = (item, classes) => Object.defineProperty(item, 'classes', { value: classes.map(c => ({ name: c.name, bases: c.bases })), enumerable: false });
// 2026-12-22 (third read of 1.6.5: a plain test and a table on one line with one title were read as one test, so the table's
// failing row proved the passing plain test): where a test's declaration starts in its file rides along the same way. Both
// readers below start at the same character, so one position is one test.
const placed = (item, at) => Object.defineProperty(item, 'at', { value: at, enumerable: false });
const CS_METHOD = /\b(?:void|Task|ValueTask)(?:<[^>]*>)?\s+(\w+)\s*\(/g;
// A test attribute: [Fact] and [Theory], and any attribute named ...Fact or ...Theory ([SkippableFact], [MySqlFact(...)],
// [Xunit.Fact]); 2026-11-18, audit: a test under a custom fact attribute was no test.
const CS_TEST_ATTR = /\[\s*[\w.]*(?:Fact|Theory)\b/g;

// The lines (1-based) that belong to a skipped test (2026-11-12: a [Cn] tag or a ticket quote on
// it.skip, it.todo, describe.skip, xit or [Fact(Skip = ...)] counted as a tested check line, though the
// test never runs): the skipped call or method, and the comment lines right above it.
export function skippedLines(text, file = '') {
  // 2026-12-15 (owner, 1.5.0 item 36): a Python test file's skipped tests, each from its line to its end (pythonSpans).
  if (isPy(file)) { const out = new Set(); for (const s of pythonSpans(text, file)) if (s.skipped) for (let l = s.line; l <= s.end; l++) out.add(l); return out; }
  const src = String(text);
  const lines = src.split('\n');
  const skipped = new Set();
  const mark = (from, to) => {
    for (let l = from; l <= to; l++) skipped.add(l);
    // The comment (and, in C#, attribute) lines right above, where a test's tag often sits.
    for (let l = from - 1; l >= 1; l--) {
      const t = lines[l - 1].trim();
      if (/^(?:\/\/|\/\*|\*)/.test(t) || (isCs(file) && /^\[/.test(t))) skipped.add(l); else break;
    }
  };
  const exec = executableText(src, file);
  if (isCs(file)) {
    for (const m of src.matchAll(CS_TEST_ATTR)) {
      if (!liveAt(exec, m)) continue;
      const end = closeOf(src, m.index);
      if (end < 0 || !/\bSkip\s*=/.test(src.slice(m.index, end))) continue;
      CS_METHOD.lastIndex = end;
      const method = CS_METHOD.exec(exec);
      let last = end;
      if (method) {
        const params = closeOf(src, method.index + method[0].length - 1);
        const body = params < 0 ? -1 : src.slice(params).search(/[{;]|=>/);
        if (body >= 0) {
          const at = params + body;
          last = src[at] === '{' ? closeOf(src, at) : src.indexOf(';', at);
          if (last < 0) last = method.index;
        }
      }
      mark(lineAt(src, m.index), lineAt(src, last));
    }
    return skipped;
  }
  for (const m of src.matchAll(/(?<![\w$.])(?:(?:describe|it|test|suite)\.(?:skip|todo)\b|x(?:describe|it|test)\b)/g)) {
    if (!liveAt(exec, m)) continue;
    const open = src.indexOf('(', m.index + m[0].length);
    if (open < 0 || src.slice(m.index + m[0].length, open).trim()) continue;
    const end = closeOf(src, open);
    mark(lineAt(src, m.index), lineAt(src, end < 0 ? open : end));
  }
  return skipped;
}

// The tests a test file declares, each with its own titles: a vitest/jest it() or test() title, or a C#
// [Fact]/[Theory] method name and its DisplayName. Skipped tests are left out (they never fail), and so
// are .each tables (their titles are filled in at run time).
export function declaredTests(text, file = '') {
  // 2026-12-15 (owner, 1.5.0 item 36): a Python test file's tests (pythonSpans), skipped ones left out as here.
  if (isPy(file)) return pythonSpans(text, file).filter((s) => !s.skipped).map(({ file: f, line, titles, suites }) => ({ file: f, line, titles, suites }));
  const src = String(text);
  const skip = skippedLines(src, file);
  const tests = [];
  const exec = executableText(src, file);
  if (isCs(file)) {
    const classes = csClasses(exec);
    for (const m of src.matchAll(CS_TEST_ATTR)) {
      if (!liveAt(exec, m)) continue;
      const end = closeOf(src, m.index);
      if (end < 0) continue;
      const attr = src.slice(m.index, end + 1);
      if (/\bSkip\s*=/.test(attr) || skip.has(lineAt(src, m.index))) continue;
      CS_METHOD.lastIndex = end;
      const method = CS_METHOD.exec(exec);
      if (!method) continue;
      const display = /DisplayName\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(attr);
      // file and class (2026-11-18): the shown result (survivors) takes the same identity as the saved record (caughtTests).
      tests.push(placed(withClasses({ file, line: lineAt(src, m.index), titles: [method[1], ...(display ? [display[1].replace(/\\(.)/g, '$1')] : [])], ...csIdentity(classes, m.index) }, classes), m.index));
    }
    return tests;
  }
  for (const m of src.matchAll(/(?<![\w$.])(x?)(?:it|test)((?:\.(?:only|concurrent|sequential|fails|skip|todo))*)\s*\(\s*(['"`])((?:\\.|(?!\3)[^\\])*)\3/g)) {
    if (!liveAt(exec, m)) continue;
    const line = lineAt(src, m.index);
    if (m[1] || /skip|todo/.test(m[2]) || skip.has(line)) continue;
    tests.push(placed({ file, line, titles: [m[4].replace(/\\(.)/g, '$1')] }, m.index));
  }
  return tests;
}

// ---- The test that holds a line (2026-11-17, audit "one caught test certifies another rule's vacuous negative
// check") ----

// Every test a test file declares, with the lines it spans: { file, line, end, titles, skipped }. `line` and
// `titles` are as declaredTests gives them (a C# test starts at its [Fact]/[Theory] attribute; its titles are
// the method and its DisplayName). Unlike declaredTests, a .each/.for table test is here too (its title keeps its
// placeholders, which a row's printed name fills in), and so is a skipped test, marked: a check line needs its
// test even when no break can make that test fail. A test with no title written as text has no titles.
export function testSpans(text, file = '') {
  // 2026-12-15 (owner, 1.5.0 item 36): a Python test file's tests with their lines, skipped ones marked (pythonSpans).
  if (isPy(file)) return pythonSpans(text, file);
  const src = String(text);
  const skip = skippedLines(src, file);
  const spans = [];
  const exec = executableText(src, file);
  if (isCs(file)) {
    const classes = csClasses(exec);
    for (const m of src.matchAll(CS_TEST_ATTR)) {
      if (!liveAt(exec, m)) continue;
      const end = closeOf(src, m.index);
      if (end < 0) continue;
      const attr = src.slice(m.index, end + 1);
      CS_METHOD.lastIndex = end;
      const method = CS_METHOD.exec(exec);
      if (!method) continue;
      // The method's body: its block, or an expression body up to its `;` (as skippedLines reads it).
      const params = closeOf(src, method.index + method[0].length - 1);
      const body = params < 0 ? -1 : src.slice(params).search(/[{;]|=>/);
      if (body < 0) continue;
      const at = params + body;
      const last = src[at] === '{' ? closeOf(src, at) : src.indexOf(';', at);
      if (last < 0) continue;
      const display = /DisplayName\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(attr);
      const line = lineAt(src, m.index);
      // The class whose braces hold the method (2026-11-18, audit: the last `class X` written above it named a closed
      // nested class); caughtTests and survivors match a printed class to it.
      spans.push(placed(withClasses({ file, line, end: lineAt(src, last), titles: [method[1], ...(display ? [display[1].replace(/\\(.)/g, '$1')] : [])],
        skipped: /\bSkip\s*=/.test(attr) || skip.has(line), ...csIdentity(classes, m.index) }, classes), m.index));
    }
    return spans;
  }
  for (const m of src.matchAll(/(?<![\w$.])(x?)(?:it|test)((?:\.(?:only|concurrent|sequential|fails|skip|todo|each|for|skipIf|runIf))*)\s*(?=[(`])/g)) {
    if (!liveAt(exec, m)) continue;
    let at = m.index + m[0].length;
    // it.each(table)(title, fn), it.each`table`(title, fn), it.skipIf(when)(title, fn): the first bracket is not the test's.
    if (/\.(?:each|for|skipIf|runIf)$/.test(m[2])) {
      const close = src[at] === '`' ? src.indexOf('`', at + 1) : closeOf(src, at);
      if (close < 0) continue;
      at = close + 1;
      while (/\s/.test(src[at] || '')) at++;
    }
    if (src[at] !== '(') continue;
    let close = closeOf(src, at);
    // The reader lost the call's end (a quote or a bracket it misread): the test ends where the next one starts, or
    // at the end of the file, so its lines still have a test (2026-11-17, audit: such a test was dropped and every
    // check in it refused).
    if (close < 0) {
      const next = /(?<![\w$.])x?(?:it|test)(?:\.\w+)*\s*[(`]/g;
      next.lastIndex = at + 1;
      const n = next.exec(exec);
      close = n ? n.index - 1 : src.length - 1;
    }
    const title = /^\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(src.slice(at + 1, close));
    const line = lineAt(src, m.index);
    spans.push(placed({ file, line, end: Math.max(line, lineAt(src, close)), titles: title ? [title[2].replace(/\\(.)/g, '$1')] : [],
      skipped: Boolean(m[1]) || /\.(?:skip|todo)(?![A-Za-z])/.test(m[2]) || skip.has(line) }, m.index));
  }
  return spans;
}

// The suites around a line of a JavaScript test file, outermost first: the titles of the describe() or suite() calls
// whose body holds it (light path A review, 2026-12-01: a runner names a test by its suites too, so a new test's suites
// tell it from an older test of another suite with the same title). C# and a suite with no plain title: none.
// `at`, when known, is the test's own position (placed above): two suites written on one line are then told apart.
export function suitesOf(text, file, line, at) {
  if (isCs(file)) return [];
  const src = String(text);
  return suitesAround(src, executableText(src, file), line, at).map((x) => x.title);
}
function suitesAround(src, exec, line, at) {
  const out = [];
  for (const m of exec.matchAll(/(?<![\w$.])(?:describe|suite)(?:\.(?:only|concurrent|sequential))?\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closeOf(src, open);
    if (close < 0 || (at === undefined ? lineAt(src, m.index) > line || lineAt(src, close) < line : m.index > at || close < at)) continue;
    const title = /^\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/.exec(src.slice(open + 1, close));
    if (title) out.push({ at: m.index, open, title: title[2].replace(/\\(.)/g, '$1') });
  }
  return out.sort((a, b) => a.at - b.at);
}
// 2026-12-22 (third read of 1.6.5): the whole suite path of the test at position `at`, outermost first, or null when it is
// not known for certain. It is known only when the brackets still open there are each read suite's own `(` and the `{` of its
// body, and nothing else: a describe.each, a suite whose title is no written text, a loop or a helper around the test all
// leave another bracket open. (A title filled in at run time is the caller's to refuse.)
export function suitePathOf(text, file, at) {
  if (isCs(file) || at === undefined) return null;
  const src = String(text), exec = executableText(src, file), open = [];
  const pair = { ')': '(', '}': '{', ']': '[' };
  for (let i = 0; i < at; i++) {
    const c = exec[i];
    if (c === '(' || c === '{' || c === '[') open.push(i);
    else if (pair[c] && exec[open.pop()] !== pair[c]) return null;
  }
  const suites = suitesAround(src, exec, 0, at);
  if (open.length !== 2 * suites.length || !suites.every((s, k) => open[2 * k] === s.open && exec[open[2 * k + 1]] === '{')) return null;
  return suites.map((s) => s.title);
}

// The test that holds a line (1-based): the innermost span around it, or null when the line is in no test (a
// helper, a hook, the top of the file).
export function enclosingTest(spans, line) {
  let own = null;
  for (const s of spans) if (s.line <= line && line <= s.end && (!own || s.line >= own.line)) own = s;
  return own;
}

// The tests that call the helper a line is in (2026-11-17, audit: a check in an arrange/assert helper sat in no
// test and could never be proven). The helper is the nearest function declaration that encloses the line (a hook,
// a describe or a test on the way up means no helper); a test calls it when its name appears in the test's lines
// as a call. Skipped tests are left out. [] when the line is in no helper or no test calls it.
// 2026-11-18 (audit finding 4): a call counts only in executable code (executableText): the text of a comment, a
// string, a template or a regex is not a call, and a declaration `function name(` is not one either. THE LIMIT that
// stays: a static check cannot prove that a conditional assertion ran; a call behind `if (false)`, in a branch that
// never runs, or after an early return still counts here, and only a break that makes the test fail proves it. C#
// `#if false` blocks are left out like comments; a call under any other `#if` condition (DEBUG, a symbol) counts, as
// the compiler's symbols are not known here.
const NOT_A_METHOD = /^(?:if|for|foreach|while|switch|using|lock|catch|return|new|await|else|do|throw|var)$/;
export function helperCallers(text, spans, line) {
  const rows = executableText(String(text), spans[0]?.file || '').split('\n');
  const indent = (s) => /^\s*/.exec(s)[0].replace(/\t/g, '    ').length;
  let cur = indent(rows[line - 1] || '');
  let name = null, declRow = -1;
  for (let i = line - 2; i >= 0 && !name; i--) {
    const r = rows[i];
    // A lone `{` (Allman style) sits at the signature's indent: it must not hide the signature above it (2026-11-18).
    if (!r.trim() || r.trim() === '{' || indent(r) >= cur) continue;
    if (/^\s*(?:beforeEach|afterEach|beforeAll|afterAll|describe|it|test|suite)\b/.test(r)) return [];
    const js = /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/.exec(r)
      || /^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>)/.exec(r);
    // Only a declaration names the helper (2026-11-18, audit: `await waitFor(() => {` or `await WithDbAsync(async db =>`
    // was taken for one, so any test that called the wrapper certified the check inside it). The C# shape is for .cs
    // files only, and the word before the name must be a type, not a statement keyword.
    const cs = isCs(spans[0]?.file || '') && /^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|sealed)\s+)*([\w<>\[\],.?]+(?:<[^>]*>)?)\s+(\w+)\s*\(/.exec(r);
    const csName = cs && !/^(?:await|return|new|throw|yield|else|case|using|lock|goto)$/.test(cs[1]) ? cs[2] : undefined;
    const found = js ? js[1] : csName;
    if (found && !NOT_A_METHOD.test(found)) { name = found; declRow = i; } else cur = indent(r);
  }
  if (!name) return [];
  // 2026-11-18 (audit): the function that holds a nested helper (a factory such as `function setup() { const name = ...;
  // return { name }; }`). A test that calls that function reaches the helper through its result, so a member call or a
  // same-name local in that test is the helper itself. JavaScript only; a helper at file or describe level has none.
  let factory = '';
  if (!isCs(spans[0]?.file || '')) {
    let c2 = indent(rows[declRow]);
    for (let i = declRow - 1; i >= 0; i--) {
      const r = rows[i];
      if (!r.trim() || r.trim() === '{' || indent(r) >= c2) continue;
      if (/^\s*(?:beforeEach|afterEach|beforeAll|afterAll|describe|it|test|suite)\b/.test(r)) break;
      const f = /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/.exec(r)
        || /^\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>)/.exec(r);
      if (f && !NOT_A_METHOD.test(f[1])) { factory = f[1]; break; }
      c2 = indent(r);
    }
  }
  // 2026-11-18 (audit): a matching NAME is not yet a call of THE helper. A call counts only when it can be the helper
  // itself: not a member call on another object (`other.name(`), unless the object is `this` or, in C#, the class that
  // declares the helper; not in a test whose own body declares a function, const, let, var or local of the same name
  // (it shadows the helper); and never inside a regex literal (executableText blanks it). THE LIMIT that stays: a
  // static check cannot follow every alias (`const f = expectNoRows; f(rows)` is not seen as a call, a parameter named
  // like the helper is not seen as a shadow, and a call that is never reached still counts).
  const nm = name.replace(/[$]/g, '\\$');
  const call = new RegExp('(?<!\\bfunction\\s*\\*?\\s*)\\b' + nm + '\\s*(?:<[^>()]*>)?\\s*\\(', 'g');
  const cs = isCs(spans[0]?.file || '');
  // 2026-11-18 (audit, round 2): a declaration of the same name in the test body shadows the helper in any form: a
  // destructuring pattern, a later declarator, a class, a method or type member declared in the body (a fake object),
  // and in C# a local function or delegate of any type (built-in, nested generic).
  const JS_SHADOW = '(?<![\\w$.])(?:function\\s*\\*?\\s*' + nm + '(?![\\w$])|class\\s+' + nm + '(?![\\w$])|(?:const|let|var)\\s+' + nm + '(?![\\w$])'
    + '|(?:const|let|var)\\s*[{\\[][^}\\]]*?(?<![\\w$.])' + nm + '(?![\\w$])(?!\\s*:)|(?:const|let|var)\\s+[^;\\n]*?,\\s*' + nm + '\\s*=(?![=>]))';
  const csShadow = (body) => {
    if (new RegExp('(?<![\\w$.])(?:void|var|Task(?:<[^>]*>)?|ValueTask(?:<[^>]*>)?)[ \\t]+' + nm + '\\s*(?:=(?!=)|<[^>()]*>\\s*\\(|\\()').test(body)) return true;
    const re = new RegExp('(?<![\\w$.])([A-Za-z_][\\w.]*(?:<[^;(){}=]*>)?(?:\\[\\])*\\??)[ \\t]+' + nm + '\\s*(=(?!=)|<[^>()]*>\\s*\\(|\\()', 'g');
    for (let m; (m = re.exec(body));) {
      if (/^(?:await|return|new|throw|yield|else|case|using|lock|goto|in|is|as|not|and|or|out|ref|when)$/.test(m[1])) continue;
      if (m[2] === '=') return true;
      const open = m.index + m[0].length - 1, close = closeOf(body, open);
      if (close >= 0 && /^\s*(?:\{|=>)/.test(body.slice(close + 1))) return true;
    }
    return false;
  };
  const jsShadow = new RegExp(JS_SHADOW);
  let owner = '', extension = false;
  if (cs) {
    const at = rows.slice(0, line - 1).join('\n').length + 1;
    owner = csClassAt(csClasses(rows.join('\n')), at)?.name || '';
    extension = /\(\s*(?:in\s+|ref\s+)?this\s/.test(rows[declRow]);
  }
  // A same-name declaration in a scope that holds the test (a describe-level const over a file-level helper), other
  // than the helper's own declaration. JavaScript only.
  const full = rows.join('\n'), starts = [];
  for (let a = 0, r = 0; r <= rows.length; r++) { starts.push(a); a += (rows[r] || '').length + 1; }
  let pairs = null;
  const scopeShadow = (s) => {
    if (cs) return false;
    if (!pairs) {
      pairs = [];
      const stack = [];
      for (let k = 0; k < full.length; k++) { if (full[k] === '{') stack.push(k); else if (full[k] === '}' && stack.length) pairs.push([stack.pop(), k]); }
    }
    const t = starts[s.line - 1];
    const re = new RegExp(JS_SHADOW, 'g');
    for (let m; (m = re.exec(full));) {
      if (m.index >= starts[declRow] && m.index < starts[declRow + 1]) continue;
      if (m.index >= t) break;
      if (pairs.some(([o, c]) => o < m.index && c > t)) return true;
    }
    return false;
  };
  const own = (body, s) => {
    const viaFactory = Boolean(factory) && new RegExp('(?<![\\w$.])' + factory.replace(/[$]/g, '\\$') + '\\s*\\(').test(body);
    if (!viaFactory && ((cs ? csShadow(body) : jsShadow.test(body)) || scopeShadow(s))) return false;
    call.lastIndex = 0;
    const found = [];
    for (let m; (m = call.exec(body));) {
      const open = m.index + m[0].length - 1, close = closeOf(body, open);
      const before = body.slice(0, m.index);
      // A method or type member written in the body (`name(x) {`, `{ name(x: T): void }`) is a declaration, not a call.
      if (close >= 0 && !viaFactory) {
        const after = body.slice(close + 1);
        if (/^[ \t]*\{/.test(after) || (/^\s*:/.test(after) && /(?:^|[{,;])\s*$/.test(before))) return false;
      }
      found.push([m, before]);
    }
    for (const [, before] of found) {
      const dot = /(?:([\w$]+)|[)\]'"`}])\s*[?!]?\.\s*$/.exec(before);
      if (!dot) return true;
      if (viaFactory) return true;
      const who = dot[1], head = before.slice(0, dot.index);
      if (who === 'this' && !/[\w$)\]]\s*[?!]?\.\s*$/.test(head)) return true;
      if (cs) {
        if (who === 'base' && !/[\w$)\]]\s*[?!]?\.\s*$/.test(head)) return true;
        if (who && owner && who === owner) return true;
        // A call through a member counts when C# can only reach the helper that way: an extension method, or a helper of
        // another class than the test's own (a fixture, a base class).
        if (extension || (owner && s.klass && s.klass !== owner)) return true;
      }
    }
    return false;
  };
  return spans.filter(s => !s.skipped && own(rows.slice(s.line - 1, s.end).join('\n'), s));
}

// Whether a mustFail part names a test: the part, in lower case, inside one of the test's titles, as red-proof's
// survivors() matches a part to the declared tests. A skipped test is never named: it cannot fail.
// 2026-12-21 (owner, 1.6.5 item 8): "one shared pattern" — the one reading is test-names.mjs partsName (words of the title
// as written, or of a title one of a table's rows prints); this name stays for its readers.
export function namedBy(parts, own) {
  return partsName(parts, own);
}

// What to tell the author of an unproven "nothing happens" check: the test that holds the line, and the mustFail
// name that would prove it. `own` is that test (a testSpans item) or null.
export function proofHint(own) {
  if (!own || !own.titles.length) return 'the test that holds this line cannot be worked out (it is in no it()/test() call or [Fact]/[Theory] method with a written title), so no break can prove it: move the check into its test';
  const names = own.titles.map(t => `"${t}"`).join(' / ');
  if (own.skipped) return `test ${names} is skipped: it never runs, so no break can make it fail`;
  return `its test ${names} is named by no caught break: a break of that test's rule whose mustFail names it (${JSON.stringify(own.titles[0])}) would prove it`;
}

// ---- Old entries (2026-11-25, owner: "an old entry blocks the ready check after the code or the test command moved on") ----
//
// Run 3 and test 4: a proof of one test file stayed in the record after a wider proof passed on today's code, and the ready
// check (sanad.mjs) refused it until the old command ran again, with no code change. The promise: the ready check says
// "proof done" only when every test that still exists and that any entry ever proved is proved, by a passing entry, on
// the code as it is now. Read only: nothing here writes the record, and no other reader changes.
//
// An entry that is not ok on today's code stops blocking only when EACH test file it named is released:
// - the file is no longer in the tree; or
// - the file is the one the entry saw (same hash): each test it named, by its line and title, is in a NEWER passing entry
//   on today's code that saw the file as it is now; or
// - the file changed: each test the file declares today (testSpans), by its line and title (provenHas), is in such newer
//   entries, and each test the old entry named with a printed name has that printed name among them too. The printed name
//   only ever blocks: it never releases a test by itself.
// And one newer passing entry, run in the same folder, holds every word of the old entry's command, so it ran every test
// file and folder the old one ran. A newer passing entry counts as provenTests counts an entry: ok, at least one break,
// today's code id, every break target as it was. An entry that is not ok (a failed or stopped proof) names no test, so nothing but a passing run of its own
// command (which replaces it) clears it: another proof's pass never does, unless the failed command names a test file no
// longer in the work tree (it can never run again) and the newer pass, in the same folder, holds every other word of it (bench 10 problem 8). An entry that names no test never stops blocking.
// 2026-11-28 (batch b task 1 item 5): entries of one command are kept apart by the spots their breaks change (entryKey).
// A not-ok entry is cleared only by a NEWER passing entry on today's code, of the same command in the same folder, whose
// breaks cover every spot of the failed one (sites); an entry written before 2026-11-28 has no sites, and a newer
// passing run of its command clears it, as before. Another break's pass never clears it.
// 2026-11-28 (batch b task 1 item 6): a narrower command never stands for a wider one. A test file added to a command that
// named no test file (`npx vitest run` → `npx vitest run t/a.test.js`) runs fewer tests: it no longer counts as running
// every part of the old command.
// Returns Map { <entry key> → { released, files: [{ file, released, why }], why? } } for every entry not ok on today's code.
export function oldEntries(top, record = readRecord(top), today = codeFingerprint(top)) {
  const out = new Map();
  const all = Object.entries(record?.entries || {}).filter(([, e]) => e && typeof e === 'object');
  const time = (e) => Date.parse(e.at || '') || 0;
  // Review of light path A (2026-12-01, task 2 hole 6): a passing one-run entry (no breaks) on today's code counts too, so a
  // wider one-run proof (a test file added after the review) releases the older entry its tests cover.
  const oneRun = (e) => e.oneRun === true && e.old === true;
  const counts = (e) => Boolean(today) && e.ok === true && (e.breaks >= 1 || oneRun(e)) && e.code === today && e.caught && typeof e.caught === 'object'
    && e.files && typeof e.files === 'object' && e.targets && typeof e.targets === 'object' && (Object.keys(e.targets).length > 0 || oneRun(e))
    && Object.entries(e.targets).every(([f, h]) => hashOrNull(top, f) === h);
  const live = all.filter(([, e]) => counts(e));
  for (const [key, old] of all) {
    if (old.ok === true && today && old.code === today) continue;
    const named = old.ok === true && old.caught && typeof old.caught === 'object' && !Array.isArray(old.caught) ? old.caught : {};
    const files = Object.keys(named).filter((f) => Array.isArray(named[f]) && named[f].length);
    if (old.ok !== true) {
      const oldSites = Array.isArray(old.sites) ? old.sites.map(String) : null;
      const same = (e) => Array.isArray(e.command) && Array.isArray(old.command) && e.command.map(String).join('\0') === old.command.map(String).join('\0') && String(e.cwd || '') === String(old.cwd || '');
      const covered = live.some(([k, e]) => k !== key && time(e) > time(old) && same(e) && (oldSites === null || oldSites.every((s) => Array.isArray(e.sites) && e.sites.includes(s))));
      // Bench 10 problem 8 (2026-12-07): a failed run whose command names a test file no longer in the work tree can never
      // run again, so it stops blocking once a NEWER counting passing entry on today's code, run in the same folder, holds
      // every word of its command except the gone test files, and adds only test files (as ranAll below). A pass of another
      // command never releases it: `a b` failed, b deleted, a pass of `c` leaves a unproved (review 2026-12-07). A word with
      // a glob character names no single file. A failed entry newer than every pass still blocks, and so does one whose
      // named test files are all here (owner case 2).
      const failedWords = Array.isArray(old.command) ? old.command.map(String) : [];
      const goneWords = new Set(failedWords.filter((w, i) => i > 0 && !w.startsWith('-') && !/[*?[\]{}]/.test(w)
        && TEST_FILE.test(w.replace(/\\/g, '/')) && !fs.existsSync(path.resolve(top, String(old.cwd || ''), w))));
      const newerPass = goneWords.size > 0 && live.some(([k, e]) => k !== key && time(e) > time(old) && String(e.cwd || '') === String(old.cwd || '')
        && Array.isArray(e.command) && failedWords.every((w) => goneWords.has(w) || e.command.map(String).includes(w))
        && e.command.map(String).every((w) => failedWords.includes(w) || (TEST_FILE.test(w) && !w.startsWith('-'))));
      out.set(key, covered ? { released: true, files: [], why: 'a newer passing run of its command, on today\'s code, covers each of its breaks' }
        : newerPass ? { released: true, files: [], why: 'its command names a test file no longer in the tree, and a newer passing entry on today\'s code, in the same folder, ran every other part of it' }
        : { released: false, files: [], why: 'its last run did not end PROVED: only a passing run of its own command clears it, and that run must cover each of its breaks' });
      continue;
    }
    if (!files.length) {
      out.set(key, { released: false, files: [], why: 'it names no test' });
      continue;
    }
    // Review (2026-11-25): a renamed test file is not gone. A file counts as no longer in the tree only when git, comparing the
    // old entry's code tree with today's, reads it as deleted (with rename detection). Any doubt keeps the entry blocking.
    let changes = null;
    const deleted = (file) => {
      if (changes === null) {
        changes = new Map();
        try {
          const outText = execFileSync('git', ['diff-tree', '-r', '-M', '--name-status', '-z', String(old.code || ''), String(today)], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
          const parts = outText.split('\0');
          for (let i = 0; i + 1 < parts.length;) {
            const status = parts[i];
            if (!status) { i++; continue; }
            if (/^[RC]/.test(status)) { changes.set(parts[i + 1], status[0]); i += 3; } else { changes.set(parts[i + 1], status[0]); i += 2; }
          }
        } catch { changes = new Map([['\0failed', 'X']]); }
      }
      return changes.get(file) === 'D';
    };
    // A test the old entry named with its printed name needs that printed name, with the same title, in a newer passing
    // entry (review: two rows of one test table share a line and a title). It only ever blocks.
    const printedIn = (t, newer) => !(t.ran !== undefined && t.ran !== null && String(t.ran)) || newer.some((n) => String(n.ran ?? '') === String(t.ran) && n.title === t.title);
    const rows = files.map((file) => {
      if (!fs.existsSync(path.join(top, file))) {
        return deleted(file) ? { file, released: true, why: 'no longer in the tree' } : { file, released: false, why: 'it is not here, and git does not read it as deleted since that proof (renamed, or not known)' };
      }
      const now = hashOrNull(top, file);
      // The newer passing entries that saw this file as it is now: their tests' lines are today's lines.
      const newer = live.filter(([k, e]) => k !== key && time(e) > time(old) && now && objOf(e.files)[file] === now)
        .flatMap(([, e]) => (Array.isArray(e.caught[file]) ? e.caught[file] : []).filter((t) => t && Number.isInteger(t.line) && typeof t.title === 'string'));
      const tests = named[file].filter((t) => t && typeof t === 'object');
      if (now && objOf(old.files)[file] === now) {
        const missing = tests.filter((t) => !newer.some((n) => n.line === t.line && n.title === t.title && (!(t.ran !== undefined && t.ran !== null && String(t.ran)) || String(n.ran ?? '') === String(t.ran))));
        return missing.length ? { file, released: false, why: `${missing.length} of its tests are in no newer passing entry on today's code` } : { file, released: true, why: 'each of its tests is in a newer passing entry' };
      }
      let text;
      try { text = fs.readFileSync(path.join(top, file), 'utf8'); } catch { return { file, released: false, why: 'the file cannot be read' }; }
      const spans = testSpans(text, file);
      // Review round 2 (T6): an old one-run entry proved only the new tests it named, never the file's older tests, so a
      // newer one-run entry on today's code releases it when each test it named (by title) is among the newer one's;
      // the file's unchanged older tests were never this entry's to prove. A break entry keeps the whole-file rule.
      if (oneRun(old) && live.some(([k, e]) => k !== key && oneRun(e) && time(e) > time(old) && now && objOf(e.files)[file] === now)) {
        const lost = tests.filter((t) => !newer.some((n) => n.title === t.title));
        return lost.length ? { file, released: false, why: `the file changed, and ${lost.length} of the tests it named are in no newer passing entry` } : { file, released: true, why: 'the file changed, and each test it named is in a newer passing one-run entry' };
      }
      const unproved = spans.filter((s) => !provenHas(newer, s));
      // 2026-12-09 (the Big walk): the tests are named, so the step that prints this can say which test needs a break.
      if (unproved.length) return { file, released: false, why: `the file changed, and ${unproved.length} of its ${spans.length} tests today are in no newer passing entry: ${unproved.map((s) => JSON.stringify(String(s.titles[0] ?? ''))).join(', ')}` };
      const gone = tests.filter((t) => !printedIn(t, newer));
      if (gone.length) return { file, released: false, why: `the file changed, and ${gone.length} of the tests it named by their printed name are in no newer passing entry` };
      return { file, released: true, why: 'the file changed, and every test it has today is in a newer passing entry' };
    });
    // Owner case 1: a rerun of one test file must not release a proof whose command also ran a folder. The tests an entry
    // ran are more than the tests it names, so a newer passing entry on today's code, run in the same folder, must hold
    // every word of the old entry's command (`node --test a.test.js more/` ⊄ `node --test a.test.js`), and add only test
    // files to it (review: an added `--exclude more/**` ran less). This only blocks.
    const words = Array.isArray(old.command) ? old.command.map(String) : [];
    // Item 6: an added test file widens only a command that already named test files or test folders; added to a command
    // that named none (it ran them all), it narrows it. Review (task 1 PR): a runner script (node_modules/vitest/vitest.mjs)
    // or a flag's value (--root ./web) names no test: a named folder is a word that ends in a slash, or one whose last
    // part has no file extension and that is not a flag's value (`--root ./web`).
    const afterFlag = (i, all) => i > 0 && /^--?[\w-]+$/.test(all[i - 1]);
    const namedFiles = words.slice(1).some((w, i, all) => !w.startsWith('-')
      && (TEST_FILE.test(w) || /[\\/]$/.test(w) || (/[\\/]/.test(w) && !/\.[A-Za-z0-9]+$/.test(w.split(/[\\/]/).pop()) && !afterFlag(i, all))));
    const ranAll = words.length > 0 && live.some(([k, e]) => k !== key && time(e) > time(old) && String(e.cwd || '') === String(old.cwd || '')
      && Array.isArray(e.command) && words.every((w) => e.command.map(String).includes(w))
      && e.command.map(String).every((w) => words.includes(w) || (namedFiles && TEST_FILE.test(w) && !w.startsWith('-'))));
    if (!ranAll) { out.set(key, { released: false, files: rows, why: 'no newer passing entry on today\'s code ran every part of its command (a test file or a folder it named)' }); continue; }
    out.set(key, { released: rows.every((r) => r.released), files: rows });
  }
  return out;
}
