#!/usr/bin/env node
// send-check.mjs — what may go to the second PC, asked before anything is sent.
//
// 2026-12-22 (owner, 1.6.5): "Copy no login, token, credential or env file." Before this file the check read file names only,
// only for a clone Sanad made, and only some time before the copy was made. Now it reads names AND contents, with the commit
// guard's own lists (hooks/lib/secret-patterns.cjs, hooks/lib/config-secrets.cjs), of exactly what is sent:
//   - a clone Sanad made (sanad.remoteMade): every file of every commit that is sent, the commit of the uncommitted work and
//     the commit messages too;
//   - a clone the owner made by hand keeps his own rules for what the integration branch holds: what is copied there is read,
//     that is every commit after it and every new or changed file of the uncommitted work. A line that stands in the same file at
//     the commit the copy starts after is there already (newAfter);
//   - the old versions of the files a proof packs beside the copy (whyOldFiles);
//   - the pack itself, once it is made: every file and commit in it (whyPacked, 1.6.8).
// A commit whose whole history passed is kept in Sanad's state folder, so the next check reads only the commits after it. A
// change of the lists reads everything once more. What cannot be read for certain is not sent. A reason names the file and
// the kind of secret, never the value.
// 2026-12-22 (owner, 1.6.5): "My plain typed yes allows it for that repository and is saved ... An untracked or ignored secrets
// file is still never sent, whatever I answer." What the history holds may go after his yes to that very list (history-yes.mjs);
// every check here reads the saved yes itself. A secret that is new or changed and not committed never goes.
// 2026-12-24 (owner, 1.6.8 item 1): "the owner is asked once, by the same command and rules, in a clone he made and in a clone Sanad
// made." What a check here refused of the commits for a clone he made is kept by name (keepRefused), and that list is the question.
//
//   node send-check.mjs <work folder> <commit> <its HEAD> [<commit>,... | whole [<bundle>]]    prints OK, or the one reason it is not sent
//        the commits the copy starts after, or `whole`: the whole history goes, also to a clone the owner made
//        <bundle>: read what this file holds, in place of what the commits should hold
//
// This file is never copied to the second PC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const req = createRequire(import.meta.url);
const LISTS = ['../../hooks/lib/secret-patterns.cjs', '../../hooks/lib/config-secrets.cjs'].map((f) => fileURLToPath(new URL(f, import.meta.url)));
const { SECRETS, isCredentialFile } = req(LISTS[0]);
const { configKind, secretsIn } = req(LISTS[1]);
export { isCredentialFile };

// The longest one check may take, one read of git's answer, and the largest file that is read. Over a limit: not sent.
const LIMIT_MS = 5 * 60 * 1000;
const READ_BYTES = 64 * 1024 * 1024;
const FILE_BYTES = 256 * 1024 * 1024;
const CONFIG_BYTES = 32 * 1024 * 1024;

const flat = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
// Git's own objects as a bundle packs them: no replaced or grafted history, and nothing fetched to answer.
const EXACT = { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: path.join(os.tmpdir(), `sanad-no-grafts-${process.pid}`, 'none'), GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' };
function git(top, args, { env = process.env, input = '', end = Date.now() + LIMIT_MS } = {}) {
  const r = spawnSync('git', args, { cwd: top, env: { ...env, ...EXACT }, input, windowsHide: true, timeout: Math.max(1, end - Date.now()), maxBuffer: 1024 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] });
  if (r.error || r.status !== 0) throw new Error(`git ${args[0]} gave no answer`);
  return r.stdout;
}
const text = (top, args, o) => git(top, args, o).toString('utf8').trim();

/** The git folder every work tree of the repository shares. */
export const commonDir = (top, env = process.env) => real(path.resolve(top, text(top, ['rev-parse', '--git-common-dir'], { env })));
/**
 * A folder as a name to compare and to hash. 2026-12-22 (review of 1.6.5): two repositories whose folders differ only in letter
 * case shared their records and the owner's yes. Case counts, except where the file system says that both spellings are one folder.
 */
export function placeKey(folder) {
  const at = flat(folder), low = at.toLowerCase();
  if (at === low) return at;
  try {
    const [a, b] = [at, low].map((p) => fs.statSync(p, { bigint: true }));
    return a.ino && a.ino === b.ino && a.dev === b.dev ? low : at;
  } catch { return at; }
}
/** One file of the repository in Sanad's state folder: <hash of its shared git folder><end>. */
export const stateFile = (common, env, ending) => path.join(env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'), 'second-pc-setup', crypto.createHash('sha1').update(placeKey(common)).digest('hex').slice(0, 16) + ending);
// 2026-12-23 (GitHub's Windows, two sessions that started together): Windows refuses to replace a file that another process reads
// or replaces at that moment, so one session's check ended as "could not be read for certain". Such a refusal is tried again.
const BUSY = ['EPERM', 'EBUSY', 'EACCES'];
function steady(act) {
  for (let tries = 0; ; tries++) {
    try { return act(); }
    catch (e) { if (tries >= 20 || !BUSY.includes(e && e.code)) throw e; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
  }
}
export const readJson = (file) => { try { const r = JSON.parse(steady(() => fs.readFileSync(file, 'utf8'))); return r && typeof r === 'object' ? r : {}; } catch { return {}; } };
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  steady(() => fs.renameSync(temp, file));
}

/**
 * Whether Sanad itself made the clone `project` (git config sanad.remoteMade, "<folder there>|<the clone's own id>"): null for a
 * clone the owner made by hand; else { id }, '' when the id saved here cannot be read (such a clone is never written to).
 */
export function madeClone(top, project, env = process.env) {
  let saved = '';
  try { saved = execFileSync('git', ['config', '--get', 'sanad.remoteMade'], { cwd: top, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
  const [dir, id = ''] = saved.split('|');
  if (!project || flat(dir) !== flat(project)) return null;
  return { id: /^[0-9a-f]{32,64}$/.test(id) ? id : '' };
}

// `git diff-tree --raw -z`: what each change leaves behind as { id, mode, name }; a merge's line names every parent first.
function entriesIn(raw) {
  const out = [], parts = raw.toString('utf8').split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:+((?:\d{6} )+)((?:[0-9a-f]{40,64} )+)\S+$/.exec(parts[i]);
    if (!m) throw new Error('git diff-tree gave an answer that could not be read');
    const mode = m[1].trim().split(' ').pop(), id = m[2].trim().split(' ').pop();
    if (!/^0+$/.test(id)) out.push({ id, mode, name: fileName(parts[i + 1]) });
  }
  return out;
}
// A file that is really called like a commit message's entry is no message.
const fileName = (name) => (name === MESSAGE ? `./${MESSAGE}` : name);
const DIFF = ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames'];
const NAMED = 'is a credential or env file';
export const MESSAGE = 'a commit message';
const LARGE = 'is too large to look for secrets in';
const NO_TEXT = 'is a settings file that could not be read as text';
const NEVER = ', and none is ever copied';
const IN_HISTORY = ' in the history, and none is copied without the owner\'s own yes';
const NEW_THERE = ' in a commit that is new to the clone there, and none is copied without the owner\'s own yes';
const OLD_FILE = ' in the old version this proof needs, so it is not copied';

// 2026-12-22 (review of 1.6.5): the first zero byte made a whole file "no text", so a settings file saved as UTF-16 went there with
// its password. UTF-16 is read now, a mark never hides the first line, and a settings file that is no certain text stays here.
const CONTROL = /[\u0000-\u0008\u000e-\u001f\ufffe\uffff]/;
const utf16 = (body, turned) => { const even = Buffer.from(body.subarray(0, body.length - (body.length % 2))); return (turned ? even.swap16() : even).toString('utf16le'); };
/** `body` as UTF-8, in each way it may be read: { texts, sure }. `sure`: this is its text for certain. */
function textsOf(body) {
  const starts = (...bytes) => bytes.every((b, i) => body[i] === b);
  if (starts(0xff, 0xfe) || starts(0xfe, 0xff)) { const t = utf16(body.subarray(2), body[0] === 0xfe); return { texts: [Buffer.from(t)], sure: body.length % 2 === 0 && !CONTROL.test(t) }; }
  const marked = starts(0xef, 0xbb, 0xbf);
  if (marked || !body.includes(0)) return { texts: [marked ? body.subarray(3) : body], sure: !body.includes(0) };
  // No mark and a zero byte: UTF-16 as often as no text at all, so both ways are looked at and neither is certain.
  return { texts: [false, true].filter((turned) => !CONTROL.test(utf16(body.subarray(0, 4096), turned))).map((turned) => Buffer.from(utf16(body, turned))), sure: false };
}
// Settings files whose keys config-secrets.cjs does not read; one that is no text is not known, as with those it reads.
const settings = (name) => configKind(name) || /\.(?:ini|conf|cfg|cnf|toml|properties|tfvars)$|(?:^|\/)[._](?:npmrc|yarnrc|netrc|pypirc|pgpass)$/i.test(name);

/** What the text `body` of a file with these names holds: [{ name, says }], never a value. `unread`: it could not be looked at. */
function inText(names, body) {
  const { texts, sure } = textsOf(body);
  const hit = SECRETS.find(([re]) => texts.some((t) => re.test(t.toString('latin1'))));
  if (hit) return names.map((name) => ({ name, says: `holds ${hit[1]}` }));
  // Any other file that is no text is known by its name only, as the commit guard does.
  if (!sure) return names.filter((n) => n !== MESSAGE && settings(n)).map((name) => ({ name, says: NO_TEXT, unread: true }));
  return names.filter((n) => n !== MESSAGE && configKind(n)).flatMap((name) => {
    if (body.length > CONFIG_BYTES) return [{ name, says: LARGE, unread: true }];
    const found = texts.map((t) => secretsIn(name, t.toString('utf8'), null)[0]).find(Boolean);
    return found ? [{ name, says: `gives a real value to \`${found.key}\`` }] : [];
  });
}

// A name that looks like a secret itself is not shown, so nobody can say yes to it.
const findOf = (id, { name, says, unread }) => (name === MESSAGE || !SECRETS.some(([re]) => re.test(name)) ? { id, name, says, ...(unread ? { unread } : {}) } : { id, name: 'a file', says: 'has a name that looks like a secret itself', unread: true });

/**
 * Every find in these objects: [{ id, name, says, unread? }]. `entries`: { id, mode, name }. 2026-12-22 (owner, 1.6.5: "it shows
 * the file names (never a value) and asks me once"): all of them, where the first one was enough before.
 */
function findsIn(top, entries, { env, end }) {
  const out = new Map(), names = new Map();
  const add = (id, f) => { if (!out.has(`${id} ${f.name}`)) out.set(`${id} ${f.name}`, findOf(id, f)); };
  for (const e of entries) {
    if (isCredentialFile(e.name)) add(e.id, { name: e.name, says: NAMED });
    if (e.mode !== '160000') names.set(e.id, (names.get(e.id) || new Set()).add(e.name));
  }
  const ids = [...names.keys()];
  if (!ids.length) return [...out.values()];
  const sizes = text(top, ['cat-file', '--batch-check=%(objectsize)'], { env, end, input: ids.join('\n') + '\n' }).split('\n').map(Number);
  if (sizes.length !== ids.length || !sizes.every(Number.isInteger)) throw new Error('git cat-file gave an answer that could not be read');
  for (let i = 0; i < ids.length;) {
    if (sizes[i] > FILE_BYTES) { add(ids[i], { name: [...names.get(ids[i])][0], says: LARGE, unread: true }); i++; continue; }
    let last = i, bytes = 0;
    while (last < ids.length && (last === i || bytes + sizes[last] <= READ_BYTES)) bytes += sizes[last++];
    const out = git(top, ['cat-file', '--batch'], { env, end, input: ids.slice(i, last).join('\n') + '\n' });
    for (let at = 0; i < last; i++) {
      const from = out.indexOf(10, at) + 1, body = out.subarray(from, from + sizes[i]);
      if (!from || !out.toString('latin1', at, from).startsWith(ids[i] + ' ') || body.length !== sizes[i]) throw new Error('git cat-file gave an answer that could not be read');
      at = from + sizes[i] + 1;
      if (Date.now() > end) throw new Error('the check took too long');
      for (const f of inText([...names.get(ids[i])], body)) add(ids[i], f);
    }
  }
  return [...out.values()];
}
const reason = (f, end) => (f ? `${f.name} ${f.says}${f.unread ? '' : end}` : '');

// The lists as they are now: another version of them reads every commit once more. READING: how this file reads a history; a record
// made another way counts for nothing (2: only a whole history is recorded, and UTF-16 is read; review of 1.6.5).
const READING = '2';
const rules = () => crypto.createHash('sha1').update([READING, ...LISTS.map((f) => fs.readFileSync(f, 'utf8'))].join('\0')).digest('hex');

/**
 * Why the history here is not whole, or ''. 2026-12-22 (review of 1.6.5): a shallow clone's commit was kept as "its whole history
 * passed"; once the clone was completed, the older commits went there unread. So this is asked before a record is read or written.
 */
export function cutShort(top, env = process.env) {
  if (text(top, ['rev-parse', '--is-shallow-repository'], { env }) !== 'false') return 'its history here is cut short (a shallow clone)';
  const r = spawnSync('git', ['config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$'], { cwd: top, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.error || ![0, 1].includes(r.status)) throw new Error('git config gave no answer');
  return r.stdout.trim() ? 'its history here is not whole (a partial clone)' : '';
}

const isId = (c) => /^[0-9a-f]{40,64}$/.test(c);
// The commits of `ids` that are here: one that is gone (an old branch, cleaned up) is no start.
const present = (top, ids, o) => (ids.length ? text(top, ['cat-file', '--batch-check=%(objecttype) %(objectname)'], { ...o, input: ids.join('\n') + '\n' }).split('\n').filter((l) => l.startsWith('commit ')).map((l) => l.slice(7)) : []);
// Every find in `commit` and the commits before it that `without` do not hold; null when there is no such commit.
function findsOf(top, commit, without, o) {
  const commits = text(top, ['rev-list', '--stdin'], { ...o, input: [commit, ...without.map((c) => '^' + c)].join('\n') + '\n' }).split('\n').filter(Boolean);
  return commits.length ? findsIn(top, entriesOf(top, commits, o), o) : null;
}
// What each of `commits` leaves behind, and its message.
const entriesOf = (top, commits, o) => (commits.length ? [...entriesIn(git(top, [...DIFF, '--stdin', '-c', '--root', '--no-commit-id'], { ...o, input: commits.join('\n') + '\n' })), ...commits.map((id) => ({ id, mode: '', name: MESSAGE }))] : []);

/**
 * Every find in the whole history of `commit`: [{ id, name, says, unread? }], [] when it holds none. A commit with none is kept in
 * <...>-sent.json; one with some in <...>-finds.json with its list, and counts only for a history that holds that commit. Throws
 * for a history that is not whole here.
 */
export function historyFinds(top, commit, { env = process.env, limitMs = LIMIT_MS } = {}) {
  const o = { env, end: Date.now() + limitMs }, common = commonDir(top, env), now = rules();
  const whole = () => { const why = cutShort(top, env); if (why) throw new Error(why); };
  const keep = (file, data) => { whole(); writeJson(file, data); };
  whole();
  const cleanFile = stateFile(common, env, '-sent.json'), findsFile = stateFile(common, env, '-finds.json');
  const saved = readJson(cleanFile), had = readJson(findsFile);
  const clean = present(top, saved.rules === now && Array.isArray(saved.commits) ? saved.commits.filter(isId) : [], o);
  const tips = had.rules === now && Array.isArray(had.tips) ? had.tips.filter((t) => t && isId(t.commit) && Array.isArray(t.finds)) : [];
  const here = present(top, tips.map((t) => t.commit), o);
  const before = tips.filter((t) => here.includes(t.commit) && text(top, ['rev-list', '--max-count=1', t.commit, '^' + commit], o) === '');
  const more = findsOf(top, commit, [...clean, ...before.map((t) => t.commit)], o);
  // A commit kept as clean holds every commit before it, so nothing kept with a list can be in it.
  const all = clean.includes(commit) ? [] : [...new Map([...before.flatMap((t) => t.finds), ...(more || [])].map((f) => [`${f.id} ${f.name}`, f])).values()];
  if (!all.length) { if (more && !clean.includes(commit)) keep(cleanFile, { version: 1, rules: now, commits: [commit, ...clean].slice(0, 30) }); }
  else if (!before.some((t) => t.commit === commit)) keep(findsFile, { version: 1, rules: now, tips: [{ commit, finds: all }, ...tips].slice(0, 10) });
  return all;
}

// The owner's saved answers about the history of one repository (history-yes.mjs writes them). The file's name is the one the lock
// guard keeps every tool away from (hooks/check-lock-guard.js OWNER_RECORD).
export const answersFile = (common, env = process.env) => { const file = stateFile(common, env, ''); return path.join(path.dirname(path.dirname(file)), 'second-pc', `repo-${path.basename(file)}`, 'second-pc.json'); };
const confirmed = new Map();
/**
 * The finds of the history that no saved yes of the owner's covers. A yes covers the very git objects, under the very names, that he
 * was shown. history-yes.mjs looks each yes up in his session log again: a record with no such typed answer gives nothing.
 */
export function openFinds(top, finds, env = process.env) {
  if (!finds.length) return finds;
  const common = commonDir(top, env), file = answersFile(common, env);
  let raw = '';
  try { raw = steady(() => fs.readFileSync(file, 'utf8')); } catch { return finds; }
  const key = `${file}\n${raw}`;
  if (!confirmed.has(key)) {
    let seen = new Set();
    try {
      const r = spawnSync(process.execPath, [fileURLToPath(new URL('./history-yes.mjs', import.meta.url)), 'confirm', common], { env, input: raw, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] });
      const answers = JSON.parse(raw).answers;
      if (r.status === 0) seen = new Set(JSON.parse(r.stdout).flatMap((i) => answers[i].finds.map((f) => `${f.id} ${f.name}`)));
    } catch { /* not certain: no yes */ }
    confirmed.set(key, seen);
  }
  return finds.filter((f) => f.unread || !confirmed.get(key).has(`${f.id} ${f.name}`));
}
const whyHistory = (top, commit, { env, end }, says = IN_HISTORY) => cutShort(top, env) || reason(openFinds(top, historyFinds(top, commit, { env, limitMs: end - Date.now() }), env)[0], says);

// The commit a copy into a clone the owner made starts after: where `commit` left the integration branch, as remote-sync.sh asks it;
// [] when there is none, and then the whole history goes. 2026-12-23 (last read of 1.6.5): every branch this PC knew of `origin`
// counted as "there already", so the commits of another branch went into the copy with nobody having read them.
function sentAfter(top, commit, o) {
  try {
    const r = spawnSync('git', ['config', '--get', 'sanad.integration'], { cwd: top, env: o.env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return [text(top, ['merge-base', `origin/${(r.stdout || '').trim() || 'staging'}`, commit], o)].filter(isId);
  } catch { return []; }
}
/**
 * For a clone the owner made by hand: why the commits of `head` that are copied there stay here, or ''. 2026-12-22 (review of
 * 1.6.5): only new files of the uncommitted work were read, so a changed settings file and a new commit went there with a
 * password. What is on the integration branch keeps his own rules. `after`: the commits the copy starts after, with commas, when the
 * caller knows them; 'whole': the whole history goes. Throws.
 */
export function whyOwnCommits(top, { head = '', after = '', env = process.env, limitMs = LIMIT_MS } = {}) {
  const o = { env, end: Date.now() + limitMs }, commit = head || headOf(top, o), from = startsOf(top, commit, after, o);
  return (from.length ? '' : cutShort(top, env)) || reason(keepRefused(top, commit, ownFinds(top, commit, from, o), o)[0], NEW_THERE);
}
const headOf = (top, o) => text(top, ['rev-parse', '--verify', 'HEAD^{commit}'], o);
const startsOf = (top, commit, after, o) => (after === 'whole' ? [] : after ? after.split(',') : sentAfter(top, commit, o));
// The finds no yes covers in the commits of `commit` that a clone the owner made does not have; no `from`: in its whole history.
const ownFinds = (top, commit, from, o) => openFinds(top, from.length ? newAfter(top, findsOf(top, commit, from, o) || [], from, o) : historyFinds(top, commit, { env: o.env, limitMs: o.end - Date.now() }), o.env);

// 2026-12-24 (owner, 1.6.8 item 1): only a copy knows what the clone there has, so the list for the question is what the checks
// refused at this very HEAD (names and kinds, never a value), and what the early look says now.
const refusedFile = (top, env) => stateFile(commonDir(top, env), env, '-refused.json');
const refusedAt = (top, head, env) => { const r = readJson(refusedFile(top, env)); return r.head === head && Array.isArray(r.finds) ? r.finds.filter((f) => f && [f.id, f.name, f.says].every((v) => typeof v === 'string')) : []; };
const oneEach = (finds) => [...new Map(finds.map((f) => [`${f.id} ${f.name}`, f])).values()];
/** Keeps what a check refused of the commits for a clone the owner made, and gives it back. A list that cannot be kept is no fault. */
function keepRefused(top, head, finds, { env }) {
  if (finds.length) try { writeJson(refusedFile(top, env), { version: 1, head, finds: oneEach([...refusedAt(top, head, env), ...finds.map(({ id, name, says, unread }) => ({ id, name, says, ...(unread ? { unread } : {}) }))]) }); } catch { /* he is asked at a later step */ }
  return finds;
}
/**
 * For the owner's question about a clone he made (history-yes.mjs): every find in the commits of HEAD that keeps the work here and
 * that no yes covers; [] when there is none, or when a file that is not committed keeps it here too (his yes never covers that). Throws.
 */
export function ownQuestion(top, { env = process.env, limitMs = LIMIT_MS } = {}) {
  const o = { env, end: Date.now() + limitMs }, head = headOf(top, o), from = startsOf(top, head, '', o);
  if (whyChanged(top, { env, texts: true, there: [head, ...from], o })) return [];
  return openFinds(top, oneEach([...(from.length || !cutShort(top, env) ? ownFinds(top, head, from, o) : []), ...refusedAt(top, head, env)]), env);
}

// 2026-12-23 (1.6.5): each changed file was read whole, so one plain line added to a test file that held a made-up token on the
// integration branch kept all the work on this PC. The commit guard reads added lines only, and so does this: a find counts when a
// line that makes it stands in the same file at none of the commits `from`, which the copy starts after. A file's name, a commit
// message and a file that could not be read always count.
const newAfter = (top, finds, from, o) => finds.filter((f) => f.unread || f.name === MESSAGE || f.says === NAMED || addsSecret(top, f.name, git(top, ['cat-file', 'blob', f.id], o), from, o));
// A line as it is compared: without the space around it, and without the comma that a key added below puts after a quoted value.
const linesOf = (body) => body.toString('latin1').split('\n').map((l) => l.replace(/^[ \t]+|[ \t\r]+$/g, '').replace(/(["'])[ \t]*,$/, '$1'));
// The kinds whose match is the whole secret. Of any other kind (a private key's first line, an AWS key id, the start of a Slack token, a
// key given to a name) the secret, or its other half, may stand on another line: such a file with a new line is read whole.
const WHOLE_SECRET = new Set(['a connection string with an inline password', 'a GitHub token', 'a GitHub fine-grained token', 'a Stripe live key', 'an Anthropic API key', 'an npm token', 'a package registry login']);
function addsSecret(top, name, body, from, o) {
  const old = new Set();
  for (const c of from) {
    let there;
    try { there = textsOf(git(top, ['cat-file', 'blob', `${c}:${name}`], o)); } catch { continue; }   // not in that commit
    if (there.sure) for (const l of linesOf(there.texts[0])) old.add(l);
  }
  const { texts: [now], sure } = textsOf(body);
  if (!old.size || !sure) return true;
  const added = new Set(linesOf(now).flatMap((l, i) => (old.has(l) ? [] : [i + 1])));
  if (!added.size) return false;
  const text = now.toString('utf8'), kind = configKind(name);
  return SECRETS.some(([re, says]) => (WHOLE_SECRET.has(says) ? standsOn(re, now.toString('latin1'), added) : re.test(now.toString('latin1')))) || (Boolean(kind) && secretsIn(name, text, lineByLine(kind, text) ? added : null).length > 0);
}
// A settings file is compared by its lines only when it is strict JSON (lines that are a comment aside): there no value goes on over a
// line end, so the reader names the very lines of each. In YAML, XML and env files a value that goes on below its first line could
// change unseen, so such a file with a new line is read whole.
function lineByLine(kind, text) {
  if (kind !== 'json' || /\r(?!\n)/.test(text)) return false;
  try { JSON.parse(text.replace(/^[ \t]*\/\/[^\n]*/gm, '')); return true; } catch { return false; }
}
/**
 * Whether a match of `re` in `body` stands on one of the lines `added` (numbers from 1).
 */
function standsOn(re, body, added) {
  const all = new RegExp(re.source, `${re.flags}g`);
  let line = 1, at = 0;
  // From the next character on, not from the match's end: a second match may start inside the first one.
  for (let m; (m = all.exec(body)); all.lastIndex = m.index + 1) {
    for (; at < m.index; at++) if (body[at] === '\n') line++;
    const last = line + m[0].split('\n').length - 1;
    for (let l = line; l <= last; l++) if (added.has(l)) return true;
  }
  return false;
}

/**
 * The first file that is new or changed here and not committed, as a reason, or ''. By its name; with `texts` by its text too.
 * 2026-12-22: a file git tracks and that did not change is the history's, and the owner may say yes to it. `there`: commits whose
 * lines count as there already (newAfter).
 */
function whyChanged(top, { env, texts = false, there = [], o = {} }) {
  const rows = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], { env }).toString('utf8').split('\0').filter(Boolean);
  const files = rows.filter((r) => /^(?!D |.D)/.test(r)).map((r) => r.slice(3)), named = files.find((f) => isCredentialFile(f));
  // 2026-12-23 (last read of 1.6.5): findOf, so a name that looks like a secret itself is never printed.
  if (named) return reason(findOf('', { name: named, says: `${NAMED} that is new or changed here` }), NEVER);
  for (const f of texts ? files : []) {
    const at = path.join(top, f), stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) continue;
    const body = stat.size > FILE_BYTES ? null : fs.readFileSync(at), [found] = body ? inText([f], body) : [{ name: f, says: LARGE, unread: true }];
    if (found && (found.unread || !there.length || addsSecret(top, f, body, there, o))) return reason(findOf('', found), NEVER);
  }
  return '';
}

/**
 * Early, before a run is planned: why a clone Sanad made gets nothing from this work folder, or ''. The names of the files that are
 * new or changed here and the whole history of `commit` (HEAD). Throws when git cannot say. The copy itself is asked again
 * (whyCommit). `history` false: every other reason, and the texts of those files too (history-yes.mjs: is the history the only one?).
 */
export function whyWorkFolder(top, { env = process.env, commit = '', limitMs = LIMIT_MS, history = true } = {}) {
  return whyChanged(top, { env, texts: !history }) || (history ? whyHistory(top, commit || text(top, ['rev-parse', '--verify', 'HEAD^{commit}'], { env }), { env, end: Date.now() + limitMs }) : '');
}

/** Early, for a clone the owner made by hand: a new or changed file, not committed, with a credential file's name, as a reason, or ''. */
export const whyChangedNames = (top, { env = process.env } = {}) => whyChanged(top, { env });

/** The last word, on the very commit that is sent (remote-sync.sh, second-pc-setup.mjs): the reason it may not go, or ''. Never throws. */
export function whyCommit(top, { commit, head = commit, project = '', whole = false, after = '', env = process.env, limitMs = LIMIT_MS } = {}) {
  try {
    const o = { env, end: Date.now() + limitMs };
    const all = whole || madeClone(top, project, env);
    const why = all ? whyHistory(top, head, o) : whyOwnCommits(top, { head, after, env, limitMs });
    if (why || commit === head) return why;
    return whyWork(top, findsOf(top, commit, [head], o) || [], [head, ...(all ? [] : startsOf(top, head, after, o))], o);
  } catch { return UNREAD; }
}
// The owner's yes is for the history alone: what the commit of the uncommitted work adds to it (`finds`) is never covered.
const whyWork = (top, finds, there, o) => reason(newAfter(top, finds, there, o)[0], NEVER);

/**
 * What the pack in the bundle `file` sends: { commits, blobs }. Git builds the pack on files that are there already (a thin pack) and
 * adds those at its end when it is read here; the pack's own count says where that end begins. Throws for anything that is no pack.
 */
function packOf(top, file, temp, o) {
  const bundle = fs.readFileSync(file), at = bundle.indexOf('\n\nPACK') + 2, pack = path.join(temp, 'sent.pack');
  if (at < 2) throw new Error('the bundle holds no pack');
  git(top, ['index-pack', '--fix-thin', '--stdin', pack], { ...o, input: bundle.subarray(at) });
  const rows = text(top, ['show-index'], { ...o, input: fs.readFileSync(pack.replace(/pack$/, 'idx')) }).split('\n').map((l) => l.split(' ')).sort((a, b) => a[0] - b[0]);
  const ids = rows.slice(0, bundle.readUInt32BE(at + 8)).map((r) => r[1]), kinds = text(top, ['cat-file', '--batch-check=%(objecttype)'], { ...o, input: ids.join('\n') + '\n' }).split('\n');
  if (!ids.length || !ids.every(isId) || kinds.length !== ids.length || kinds.some((k) => !['commit', 'tree', 'blob'].includes(k))) throw new Error('the pack holds something that could not be read');
  const of = (kind) => ids.filter((_, i) => kinds[i] === kind);
  return { commits: of('commit'), blobs: of('blob') };
}
/**
 * 2026-12-24 (owner, 1.6.8 item 2): "What is sent is checked as it is packed. … after the pack is made and before it is sent, check
 * every file and commit the pack itself holds. What cannot be read is not sent." The checks before it read the commits that should go;
 * git may pack others (a `.git/info/grafts` file, a tree it takes from an older commit). The reason the pack stays here, or ''. The
 * options are whyCommit's. Never throws.
 */
export function whyPacked(top, { file, commit, head = commit, project = '', whole = false, after = '', env = process.env, limitMs = LIMIT_MS } = {}) {
  let temp = '';
  try {
    const o = { env, end: Date.now() + limitMs }, all = whole || Boolean(madeClone(top, project, env)), from = all ? [] : startsOf(top, head, after, o);
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-packed-'));
    const { commits, blobs } = packOf(top, file, temp, o), isWork = (c) => c === commit && commit !== head;
    const work = entriesOf(top, commits.filter(isWork), o), sent = entriesOf(top, commits.filter((c) => !isWork(c)), o);
    // A file no commit of the pack brings by its own change: by its place in one of their trees.
    const named = new Set([...work, ...sent].map((e) => e.id)), loose = blobs.filter((id) => !named.has(id));
    if (loose.length) {
      const places = new Map(git(top, ['rev-list', '--objects', '--no-walk', '--stdin'], { ...o, input: commits.join('\n') + '\n' }).toString('utf8').split('\n').map((l) => [l.split(' ', 1)[0], l.slice(l.indexOf(' ') + 1)]));
      for (const id of loose) { if (!places.get(id)) throw new Error('a file in the pack stands in none of its commits'); sent.push({ id, mode: '100644', name: fileName(places.get(id)) }); }
    }
    const finds = findsIn(top, sent, o), open = openFinds(top, from.length ? newAfter(top, finds, from, o) : finds, env);
    return reason((all ? open : keepRefused(top, head, open, o))[0], all ? IN_HISTORY : NEW_THERE) || whyWork(top, findsIn(top, work, o), [head, ...from], o);
  } catch { return UNREAD; }
  finally { if (temp) try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* the temp cleaner */ } }
}

/**
 * Why the old versions of files at `commit`, which a proof packs beside the copy (red-proof.mjs --old), may not go, or ''.
 * `files`: [{ file, body }], the very bytes that are packed. 2026-12-22 (review of 1.6.5): they went unread, and the old commit
 * may be on a branch that no other check here reads. Never throws.
 */
export function whyOldFiles(top, { commit, files, project = '', env = process.env, limitMs = LIMIT_MS } = {}) {
  try {
    const o = { env, end: Date.now() + limitMs };
    const finds = files.flatMap(({ file, body }) => {
      const name = path.posix.normalize(flat(file)), id = crypto.createHash(commit.length === 64 ? 'sha256' : 'sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
      return [...(isCredentialFile(name) ? [{ name, says: NAMED }] : []), ...(body.length > FILE_BYTES ? [{ name, says: LARGE, unread: true }] : inText([name], body))].map((f) => ({ ...findOf(id, f), body }));
    });
    const open = openFinds(top, finds, env);
    if (!open.length) return '';
    // For a clone the owner made, what the file held where the copy starts is there already (newAfter). 2026-12-24 (owner, 1.6.8
    // item 2: "a proof against an old commit can pack a token that was added and removed again"): any old version from before that
    // start counted as there; a clone that is cut short there never had it.
    const own = !madeClone(top, project, env), head = headOf(top, o), from = own ? sentAfter(top, head, o) : [];
    const refused = open.filter((f) => f.unread || f.says === NAMED || addsSecret(top, f.name, f.body, from, o));
    return reason((own ? keepRefused(top, head, refused, o) : refused)[0], OLD_FILE);
  } catch { return UNREAD; }
}
export const UNREAD = 'its files could not be read for certain (a repository with no commit, a git error, or a check that took too long)';

if (process.argv[1] && real(process.argv[1]).toLowerCase() === real(fileURLToPath(import.meta.url)).toLowerCase()) {
  const [top, commit, head, after = '', file = ''] = process.argv.slice(2);
  if (!top || !isId(commit || '') || !isId(head || '') || !(['', 'whole'].includes(after) || after.split(',').every(isId))) { console.error('usage: send-check.mjs <work folder> <commit> <its HEAD> [<the commits the copy starts after, with commas> | whole [<bundle>]]'); process.exitCode = 2; }
  else {
    let project = '';
    try { project = text(top, ['config', '--get', 'sanad.remoteRepo']); } catch { /* none: nothing is sent */ }
    console.log((file ? whyPacked : whyCommit)(top, { commit, head, project, after, file }) || 'OK');
  }
}
