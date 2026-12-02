/*
 * content-edit.cjs — did a command whose writes cannot be read from its text change code? (2026-12-02, test 7)
 *
 * A script (`python - <<EOF`, `node fix.mjs`, a formatter) writes files the scanner cannot name. Before, such a call
 * either counted as "some edit" (a script that only wrote the PR text made the review stale) or was not seen at all
 * (a fix written by a script was refused as a fix). Now the CONTENT answers: the code of the work tree before the call
 * is compared with the code after it. Before = the newest known content: a check's source tree, a commit, or HEAD at
 * that time. After = the next check's source tree, or the files as they are now.
 *
 * judge() answers { edit: true, top, paths } | { edit: false } | null (cannot say: the caller keeps its old rule).
 * Reads only git objects and file times; any error or a spent budget is null.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { isCodePath } = require('./code-paths.cjs');

const ID = /^[0-9a-f]{7,64}$/i;
const slash = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const local = (p) => (process.platform === 'win32' ? slash(p).replace(/^\/([A-Za-z])(?=\/|$)/, '$1:') : slash(p));

// One judge per scan: its answers are kept for the scan, and all its git calls share one time budget.
function contentJudge(budgetMs = 6000) {
  const until = Date.now() + budgetMs;
  const tops = new Map(), diffs = new Map(), heads = new Map();
  const git = (dir, args) => {
    const left = until - Date.now();
    if (left <= 0) throw new Error('budget');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: left, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], env: { ...env, GIT_OPTIONAL_LOCKS: '0' } });
  };
  // The work tree a folder or file lies in, '' for none. A name that does not exist (yet) is judged by its nearest folder.
  const topOf = (given) => {
    const start = local(given);
    if (!/^(?:[A-Za-z]:\/|\/)/.test(start)) return '';
    if (tops.has(start)) return tops.get(start);
    let found = '';
    for (let dir = start, i = 0; i < 64; i++) {
      if (fs.existsSync(dir + '/.git')) { found = dir; break; }
      const up = slash(path.posix.dirname(dir));
      if (!up || up === dir || /^[A-Za-z]:$/.test(up)) break;
      dir = up;
    }
    tops.set(start, found);
    return found;
  };
  const codeNames = (text) => text.split('\0').filter((n) => n && !/\/$/.test(n) && isCodePath('repo/' + n));
  // HEAD of a work tree at a time, from its reflog (read once: a long session asks for hundreds of times).
  const headAt = (top, at) => {
    const t = Math.floor(Date.parse(at || '') / 1000);
    if (!Number.isFinite(t)) return '';
    if (!heads.has(top)) {
      heads.set(top, git(top, ['reflog', 'show', '--date=unix', '--format=%H %gd', 'HEAD']).split('\n')
        .map((l) => /^(\S+) .*@\{(\d+)\}$/.exec(l.trim())).filter(Boolean).map((m) => ({ id: m[1], t: Number(m[2]) })));
    }
    const log = heads.get(top);   // newest first
    const hit = log.find((e) => e.t <= t) || log[log.length - 1];
    return hit ? hit.id : '';
  };
  const idOf = (top, point) => point.id || headAt(top, point.at);
  // The code files that differ between two contents; after '' = the files as they are now.
  const changed = (top, before, after) => {
    const key = [top, before, after].join('\0');
    if (!diffs.has(key)) {
      if (!ID.test(before) || (after && !ID.test(after))) throw new Error('no id');
      let names;
      if (after) names = codeNames(git(top, ['diff', '--no-renames', '--name-only', '-z', before, after, '--']));
      else {
        // `git diff <tree>` reads tracked files only: a new file is compared by its own content.
        const fresh = codeNames(git(top, ['ls-files', '--others', '--exclude-standard', '-z']));
        const kept = new Map();
        if (fresh.length) {
          for (const row of git(top, ['ls-tree', '-r', '-z', before]).split('\0')) {
            const m = /^\S+ blob (\S+)\t([\s\S]+)$/.exec(row);
            if (m) kept.set(m[2], m[1]);
          }
        }
        const isFresh = new Set(fresh);
        names = codeNames(git(top, ['diff', '--no-renames', '--name-only', '-z', before, '--'])).filter((n) => !isFresh.has(n));
        for (const n of fresh) if (!kept.has(n) || git(top, ['hash-object', '--', n]).trim() !== kept.get(n)) names.push(n);
      }
      diffs.set(key, new Set(names));
    }
    return diffs.get(key);
  };
  // Was the file (for a deleted one: its folder) written at or after this time?
  const writtenSince = (top, name, at) => {
    const from = Date.parse(at || '');
    if (!Number.isFinite(from)) return true;
    for (let p = top + '/' + name; p.length >= top.length; p = path.posix.dirname(p)) {
      try { return fs.statSync(p).mtimeMs >= from - 1500; } catch (e) { /* gone: its folder */ }
    }
    return true;
  };

  /** item: { seq, at, dirs }; points: { seq, dir, id, at, full } (full: the whole work tree, not only HEAD). */
  function judge(item, points) {
    try {
      const all = new Set();
      // Only the task's work trees: the ones the call names or moved into, and the one last checked or committed before it.
      // Review (2026-12-02): another session's edit in the folder this session only stands in was blamed on this one.
      for (const d of item.dirs || []) { const t = /^cwd:/.test(d) ? '' : topOf(d); if (t) all.add(t); }
      const by = [...points].sort((a, b) => b.seq - a.seq), last = by.find((p) => p.seq < item.seq && topOf(p.dir)) || by.find((p) => topOf(p.dir));
      if (last) all.add(topOf(last.dir));
      else for (const d of item.dirs || []) { const t = /^cwd:/.test(d) ? topOf(d.slice(4)) : ''; if (t) all.add(t); }
      if (!all.size) return null;
      let unsure = false;
      for (const top of all) {
        try {
          const own = points.filter((p) => topOf(p.dir) === top).sort((a, b) => a.seq - b.seq);
          const before = own.filter((p) => p.seq < item.seq);
          const prev = before[before.length - 1], full = before.filter((p) => p.full).pop();
          const next = own.find((p) => p.full && p.seq > item.seq);
          const after = next ? next.id : '';
          let names = [...changed(top, prev ? idOf(top, prev) : headAt(top, item.at), after)];
          // A commit can leave a local change out of it: what the last check already held is not this call's.
          if (names.length && full && full !== prev) { const since = changed(top, full.id, after); names = names.filter((n) => since.has(n)); }
          if (!after) names = names.filter((n) => writtenSince(top, n, item.at));
          if (names.length) return { edit: true, top, paths: names };
        } catch (e) { unsure = true; }   // this work tree cannot be read; another one may still show the change
      }
      if (unsure) return null;
      return { edit: false };
    } catch (e) { return null; }
  }
  return { judge, topOf };
}

module.exports = { contentJudge };
