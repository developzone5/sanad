#!/usr/bin/env node
// review-services.mjs — the services a reviewed project's tests need, started for one review and removed after it.
//
// 2026-12-15 (owner, 1.6.0 item 5): "A project that needs services (database, cache, mail) gets them through one tool
// step that starts them under a name of this review only, checks they are up before the run, and removes them and their
// data after it, by id."
//
// How, the plain certain case only (2026-12-16, Codex review of PR 114, families 40, 50, 51 and 52):
//   - The compose file is the reviewed commit's own: --file is relative to --repo, read with git (no inherited GIT_*
//     setting) from --at (default HEAD; a review plan in --notes of another commit starts nothing), and handed to docker on
//     its input (`-f -`). Picked: a service whose image's name is exactly in SERVICE_IMAGES (an image with `$` is not
//     known), or one the review names (--services), plus what they depend on. A file read unsure (a second YAML document,
//     a service name that is not plain), or a picked service with a HOST_KEYS key or a volume that is not a plain named
//     volume of this project (a bind mount, an external or fixed-name volume), starts nothing.
//   - Each start has its own project `sanad-review-<id>-<8 random hex>`, so its label is its own; the record
//     <notes>/review-services-<id>-<8 hex of the exact id>.json is created (never overwritten) before the start; it names
//     the commit, the machine (this PC's docker endpoint, or the second PC's host) and its state, then holds the ids docker
//     itself lists under that exact label. The check: every picked service has a container, each running (and healthy).
//   - `down` works only on the machine the record names, removes only recorded ids that docker still lists under that
//     label, and keeps in the record only what is still there. No ids: no touch. A start still running keeps its record.
//   - On this PC every call names this PC's own docker endpoint; DOCKER_HOST or a context pointing elsewhere starts nothing.
//   - With the second PC in use: the reviewed commit goes into a new folder of this run there (never deleted by this tool;
//     receipt <notes>/review-services-folder-<project>.json), compose runs with --project-directory in it, and every call
//     goes over ssh only while second-pc.mjs secondPc answers that same host at that call. No folder: this PC, one line.
//   - A record of the first version (review-services-<id>.json, version 1) is read by `down` the same safe way.
//
//   node review-services.mjs up   --notes <dir> --id <review id> --file <compose file> [--at <commit>] [--services a,b] [--repo <worktree>]
//   node review-services.mjs down --notes <dir> --id <review id> [--repo <worktree>]
// Exit 0: done. 1: the services are not up (they were removed) or could not be removed. 2: a wrong call.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { secondPc } from '../../../scripts/remote/second-pc.mjs';
import { isMain } from './is-main.mjs';

export const SERVICE_IMAGES = Object.freeze(['postgres', 'postgis', 'mysql', 'mariadb', 'mssql', 'sqlserver', 'mongo', 'redis', 'valkey', 'memcached', 'rabbitmq', 'mailhog', 'mailpit', 'smtp4dev', 'greenmail', 'elasticsearch', 'opensearch', 'azurite', 'minio', 'localstack']);
const HOST_KEYS = Object.freeze(['volumes_from', 'devices', 'configs', 'secrets']);
const NAMED_VOLUME = /^-\s*([A-Za-z0-9][\w.-]*):\/[^\s:]*(?::(?:ro|rw))?$/;
const KINDS = ['containers', 'volumes', 'networks'];
const VERSION = 2;

/** The compose project of one review: `sanad-review-<id>`, the id in lower-case letters, digits, `-` and `_` only. */
export function projectName(id) {
  const clean = String(id || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!clean) throw new Error('a review id is needed (letters or digits)');
  return `sanad-review-${clean}`;
}

/** The record of one review id: its plain name and 8 hex of the exact id's hash, so two ids never share a record. */
export const recordFile = (notes, id) => path.join(notes, `review-services-${projectName(id).slice('sanad-review-'.length)}-${createHash('sha256').update(String(id)).digest('hex').slice(0, 8)}.json`);

/** An image's short name: `docker.io/library/postgres:16-alpine` → postgres; `bitnami/redis` → redis. */
const imageName = (image) => String(image || '').trim().replace(/^["']|["']$/g, '').split('@')[0].split('/').pop().split(':')[0].toLowerCase();

/**
 * The services of a compose file, read by the plain case: { services: [{ name, image, keys, items }], volumes, unsure: '' }
 * or { services: [], unsure: why }. Only a top-level `services:` block with its names one level in, plain `key:` lines one
 * level further, and each key's items (`items[key]`: its inline value and its first deeper lines). `volumes`: the names
 * of the top-level `volumes:` block declared with nothing under them (`data:` or `data: {}`).
 */
export function composeServices(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  if (lines.some((l) => /^\s*\t/.test(l))) return { services: [], unsure: 'the compose file is indented with tabs' };
  if (lines.some((l) => /(?:^|\s)[&*]\w/.test(l.replace(/#.*$/, '')) || /^\s*(?:include|extends)\s*:/.test(l) || /<<\s*:/.test(l))) return { services: [], unsure: 'the compose file uses anchors, include or extends' };
  // 2026-12-16 (Codex check s114): a later YAML document (after `---` or `...`) can add to a service; only a `---` before
  // anything else is one plain document.
  const content = (i) => lines.slice(0, i).some((l) => l.trim() && !/^\s*#/.test(l));
  if (lines.some((l, i) => /^(?:---|\.\.\.)(?:\s|$)/.test(l) && content(i))) return { services: [], unsure: 'the compose file has more than one YAML document' };
  const start = lines.findIndex((l) => /^services\s*:\s*(?:#.*)?$/.test(l));
  if (start < 0) return { services: [], unsure: 'the compose file has no top-level services block' };
  const out = [];
  let nameIndent = -1, cur = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const indent = l.length - l.trimStart().length;
    if (indent === 0) break;
    if (nameIndent < 0) nameIndent = indent;
    if (indent === nameIndent) {
      // A service name starts with a letter or digit: a name such as `--quiet-pull` would read as an option of compose.
      const m = /^\s*([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:\s*(?:#.*)?$/.exec(l);
      if (!m) return { services: [], unsure: `a service line is not plain: ${l.trim()}` };
      cur = { name: m[1], image: '', keys: [], items: {} };
      out.push(cur);
    } else if (cur && indent > nameIndent) {
      // The service's own keys are on its first deeper line's indent; the next level holds the last key's items.
      if (cur.keyIndent === undefined) cur.keyIndent = indent;
      if (indent > cur.keyIndent) {
        const it = cur.items[cur.key];
        if (it.indent === undefined) it.indent = indent;
        if (indent === it.indent) it.lines.push(l.trim().replace(/\s+#.*$/, ''));
        continue;
      }
      const k = indent === cur.keyIndent && /^\s*([A-Za-z_][\w.-]*)\s*:(?:\s+(.*))?$/.exec(l);
      if (!k) return { services: [], unsure: `a key of service ${cur.name} is not plain: ${l.trim()}` };
      cur.key = k[1];
      cur.keys.push(k[1]);
      cur.items[k[1]] = { inline: (k[2] || '').replace(/(?:^|\s+)#.*$/, '').trim(), lines: [] };
      // An image with `$` is filled in by compose from the environment: the image docker would start is not known here.
      if (k[1] === 'image' && /^[^\s$]+$/.test(cur.items.image.inline)) cur.image = cur.items.image.inline;
    } else if (indent < nameIndent) return { services: [], unsure: 'the services block is not indented plainly' };
  }
  if (!out.length) return { services: [], unsure: 'the services block names no service' };
  const volumes = new Set();
  let ind = -1, last = '';
  for (let i = lines.findIndex((l) => /^volumes\s*:\s*(?:#.*)?$/.test(l)) + 1; i > 0 && i < lines.length; i++) {
    const l = lines[i], n = l.length - l.trimStart().length;
    if (!l.trim() || /^\s*#/.test(l)) continue;
    if (n === 0) break;
    if (ind < 0) ind = n;
    const v = n === ind && /^\s*([\w.-]+)\s*:\s*(?:\{\s*\})?\s*(?:#.*)?$/.exec(l);
    if (v) volumes.add(last = v[1]);
    else if (n > ind) volumes.delete(last);   // external, name, driver_opts: not a plain volume of this project
  }
  return { services: out.map(({ name, image, keys, items }) => ({ name, image, keys, items })), volumes, unsure: '' };
}

/**
 * The services a review starts: the named ones (each must be in the file), else every service whose image's name is
 * exactly a known database, cache or mail image; then what they depend on, as compose would start it. Any of them with
 * a host key or a volume that is not a plain named volume starts nothing at all.
 */
export function pickServices(text, named = []) {
  const read = composeServices(text);
  if (read.unsure) return { services: [], why: `not sure — ${read.unsure}; no service is started` };
  const by = new Map(read.services.map((s) => [s.name, s]));
  const missing = named.filter((n) => !by.has(n));
  if (missing.length) return { services: [], why: `the compose file has no service named ${missing.join(', ')}; no service is started` };
  const all = read.services.filter((s) => (named.length ? named.includes(s.name) : SERVICE_IMAGES.includes(imageName(s.image)))).map((s) => s.name);
  if (!all.length) return { services: [], why: 'no database, cache or mail image is in the compose file; no service is started' };
  const first = all.length;
  for (let i = 0; i < all.length; i++) {
    const d = by.get(all[i]).items.depends_on;
    const deps = !d ? [] : d.inline ? [null] : d.lines.map((l) => (/^(?:-\s*)?([\w.-]+)\s*:?$/.exec(l) || [])[1]);
    if (deps.some((x) => !by.has(x))) return { services: [], why: `not sure — the depends_on of ${all[i]} is not plain; no service is started` };
    for (const x of deps) if (!all.includes(x)) all.push(x);
  }
  const host = all.filter((n) => {
    const s = by.get(n), v = s.items.volumes;
    return s.keys.some((k) => HOST_KEYS.includes(k)) || Boolean(v && (v.inline || v.lines.some((l) => !read.volumes.has((NAMED_VOLUME.exec(l) || [])[1]))));
  });
  if (host.length) return { services: [], why: `not sure — ${host.join(', ')} may mount from the host (a bind mount, an external or fixed-name volume, ${HOST_KEYS.join(', ')}); no service is started` };
  const deps = all.length > first ? ` and what they depend on (${all.slice(first).join(', ')})` : '';
  return { services: all, why: `${named.length ? 'the services named for this review' : `database, cache or mail images in the compose file (${all.slice(0, first).join(', ')})`}${deps}` };
}

const quote = (a) => {
  const s = String(a);
  if (/["\r\n]/.test(s)) throw new Error(`cannot pass ${JSON.stringify(s)} to the second PC`);
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(s) ? s : `"${s}"`;
};

/** The default runner: a program and its words (its input as text or from a file, in its folder), here or through ssh. */
export function defaultRun(argv, { input = '', inputFile = '', cwd } = {}) {
  let fd = null;
  try {
    if (inputFile) fd = fs.openSync(inputFile, 'r');
    const r = spawnSync(argv[0], argv.slice(1), { ...(fd === null ? { input } : {}), cwd, encoding: 'utf8', windowsHide: true, stdio: [fd === null ? 'pipe' : fd, 'pipe', 'pipe'], timeout: 15 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
    return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.error ? r.error.message : r.stderr || '' };
  } catch (e) {
    return { status: 127, stdout: '', stderr: e.message };
  } finally { if (fd !== null) fs.closeSync(fd); }
}

const lastLine = (r) => String(r.stderr || '').trim().split(/\r?\n/).pop() || `docker ended ${r.status}`;

/**
 * git in the reviewed worktree alone (2026-12-16, Codex check s114): no inherited GIT_* setting (GIT_DIR, an object folder,
 * injected config) points it at another repository, and no replace ref changes what a commit holds.
 */
function git(repo, env, args, more = {}) {
  const clean = Object.fromEntries(Object.entries(env || {}).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: repo, env: { ...clean, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5 * 60 * 1000, maxBuffer: 16 * 1024 * 1024, ...more });
}

// 2026-12-16 (Codex check s114, families 40 and 50): each step works on one machine, fixed when it starts. On this PC that
// is the docker endpoint this PC's docker answers then, which must be this PC's own (a socket or a named pipe): DOCKER_HOST
// or a docker context that points to the second PC or anywhere else never carries a call there. Every call names that
// endpoint (-H), so a context changed in the middle changes nothing. On the second PC it is the host the second-PC check
// answers when the step starts; every later call of the step asks the check again and goes only while it still answers
// that same host. Refused: nothing is sent.
const LOCAL = /^(?:unix:\/\/\/\S+|npipe:\/\/\S+)$/;
function pinHere(run, cwd) {
  const r = run(['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { cwd });
  const ep = r.status === 0 ? String(r.stdout || '').trim() : '';
  if (r.status !== 0) return { why: `docker on this PC could not say where it runs (${lastLine(r)})` };
  if (!LOCAL.test(ep)) return { why: `docker on this PC points to ${ep || 'no endpoint'}, not this PC's own docker (DOCKER_HOST or the docker context)` };
  return { there: { where: 'this-pc', host: ep, cwd } };
}
function askNow(ask) {
  try { const pc = ask(); return pc && pc.on === true && pc.host ? pc.host : ''; } catch { return ''; }
}
const NOT_ALLOWED = 'the second-PC check does not allow the second PC now; nothing was sent there';
function pinSecond(ask, cwd) {
  const host = askNow(ask);
  return host ? { there: { where: 'second-pc', host, ask, cwd } } : { why: NOT_ALLOWED };
}

/** One line to the second PC: sent only while the check answers this step's own host now; else { refused: true }. */
function remote(there, run, line, opts = {}) {
  const host = askNow(there.ask);
  if (host !== there.host) return { status: 1, stdout: '', stderr: host ? `the second-PC check now names ${host}, and this step runs on ${there.host}; nothing was sent there` : NOT_ALLOWED, refused: true };
  return run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', there.host, line], opts);
}

/** One docker call on the step's machine: this PC's own endpoint, or the second PC the check still answers. */
function docker(there, run, words, input = '') {
  if (there.where !== 'second-pc') return run(['docker', '-H', there.host, ...words], { input, cwd: there.cwd });
  return remote(there, run, ['docker', ...words].map(quote).join(' '), { input });
}

const PROJECT = 'com.docker.compose.project', SERVICE = 'com.docker.compose.service';
const labelOf = (labels, key) => { const m = new RegExp(`(?:^|,)${key.replace(/\./g, '\\.')}=([^,]*)`).exec(String(labels || '')); return m ? m[1] : null; };

/**
 * What docker lists under this run's exact label: { containers, volumes, networks, service: { id: name }, why }. Each row
 * is docker's own JSON with its labels (2026-12-16, Codex check s114): a line a shell prints, even another container's
 * full id, is no row, and a row counts only when docker itself gives it this run's exact project label.
 */
function owned(there, run, project) {
  const out = { why: '', service: {} };
  for (const [kind, words, key] of [['containers', ['ps', '-a', '--no-trunc'], 'ID'], ['volumes', ['volume', 'ls'], 'Name'], ['networks', ['network', 'ls', '--no-trunc'], 'ID']]) {
    const r = docker(there, run, [...words, '--filter', `label=${PROJECT}=${project}`, '--format', '{{json .}}']);
    if (r.status !== 0) { out[kind] = null; out.why = out.why || lastLine(r); continue; }
    const ids = [];
    for (const line of String(r.stdout || '').split(/\r?\n/)) {
      let row = null;
      try { row = JSON.parse(line); } catch { continue; }
      const id = row && typeof row[key] === 'string' ? row[key] : '';
      if (!row || labelOf(row.Labels, PROJECT) !== project) continue;
      if (kind === 'volumes' ? !(id.startsWith(`${project}_`) && /^[\w.-]+$/.test(id)) : !/^[0-9a-f]{64}$/.test(id)) continue;
      if (!ids.includes(id)) ids.push(id);
      if (kind === 'containers') out.service[id] = labelOf(row.Labels, SERVICE) || '';
    }
    out[kind] = ids;
  }
  return out;
}

/** '' when every picked service has a container of this run, each running (and healthy); else what is not up. */
function checkUp(there, run, rec, own) {
  for (const s of rec.services) if (!rec.containers.some((id) => own.service[id] === s)) return `service ${s} has no container of this review`;
  const st = docker(there, run, ['inspect', '-f', '{{.Id}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', ...rec.containers]);
  if (st.status !== 0) return 'the containers could not be checked';
  const got = new Map();
  for (const line of String(st.stdout || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) (\S+)(?: (\S+))?\s*$/.exec(line);
    if (m && rec.containers.includes(m[1])) got.set(m[1], m[3] ? `${m[2]} ${m[3]}` : m[2]);
  }
  if (got.size !== rec.containers.length) return 'the containers could not be checked';
  const down = [...got.values()].filter((s) => { const [state, health] = s.split(' '); return state !== 'running' || (health && health !== 'healthy'); });
  return down.length ? `${down.length} container(s) are not up (${down.join('; ')})` : '';
}

function writeRecord(file, rec) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(rec, null, 2) + '\n');
  fs.renameSync(temp, file);
}

/** A start's record is written again only while the file is still this start's own (its project). */
function writeOwn(file, rec) {
  let on = null;
  try { on = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { on = null; }
  if (!on || on.project !== rec.project) return false;
  writeRecord(file, rec);
  return true;
}

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/** The commit of the review plan in `notes` (review-level.mjs), '' when there is none; null when it cannot be read. */
function planCommit(notes) {
  let text;
  try { text = fs.readFileSync(path.join(notes, 'review-plan.json'), 'utf8'); } catch (e) { return e.code === 'ENOENT' ? '' : null; }
  try { const at = String(JSON.parse(text).at || ''); return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(at) ? at : ''; } catch { return null; }
}

/**
 * Owner decision 3 (2026-12-16, PR 114, through the hand-over): "a review service with relative paths on the second PC is
 * brought back". The reviewed commit (git archive) goes into one new folder of its own on the second PC, named after this
 * run (`mkdir` fails on a folder that is already there), in the ssh login folder; the tool never deletes it. The receipt
 * <notes>/review-services-folder-<project>.json names the host, the folder, the commit and how it ended (sending, ready,
 * failed). { ok, folder } or { ok: false, why, refused }.
 */
function makeFolder(there, run, { repo, env, commit, notes, project }) {
  const receipt = path.join(notes, `review-services-folder-${project}.json`);
  const put = (state, why = '') => writeRecord(receipt, { version: 1, project, host: there.host, folder: project, commit, state, why, at: new Date().toISOString() });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-review-commit-'));
  try {
    const tar = path.join(tmp, 'commit.tar');
    try { git(repo, env, ['archive', '--format=tar', '-o', tar, commit]); } catch { return { ok: false, why: 'git archive of the reviewed commit failed' }; }
    if (askNow(there.ask) !== there.host) return { ok: false, refused: true, why: NOT_ALLOWED };
    put('sending');
    const r = remote(there, run, `mkdir ${quote(project)} && tar -x -f - -C ${quote(project)}`, { inputFile: tar });
    if (r.refused) { fs.rmSync(receipt, { force: true }); return { ok: false, refused: true, why: r.stderr }; }
    if (r.status !== 0) { put('failed', lastLine(r)); return { ok: false, why: lastLine(r) }; }
    put('ready');
    return { ok: true, folder: project };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * Starts the services of the compose file `file` of commit `at` in `repo` and checks they are up; `place`: review-place's
 * answer, `ask`: the second-PC check. Returns { ok, line, record? }; `line` may hold two lines (the folder on the second PC
 * could not be made: the services run on this PC). On a failed check every started id is removed.
 */
export function servicesUp({ notes, id, repo = process.cwd(), at = 'HEAD', file, services: named = [], place = { where: 'this-pc' }, env = process.env, run = defaultRun, ask = () => secondPc(repo, { env }) } = {}) {
  const store = recordFile(notes, id);
  const rel = path.relative(repo, path.resolve(repo, String(file || ''))).replace(/\\/g, '/');
  let text, commit;
  try {
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/^(?:HEAD|[0-9a-f]{7,64})$/.test(String(at))) throw new Error('not plain');
    commit = git(repo, env, ['rev-parse', '--verify', '--quiet', `${at}^{commit}`]).trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error('no commit');
    text = git(repo, env, ['cat-file', 'blob', `${commit}:${rel}`]);
  } catch { return { ok: false, line: `SERVICES: none started — ${rel || 'the compose file'} could not be read from the reviewed commit (${at}) with git` }; }
  // 2026-12-16 (Codex check s114, family 52): the services are for the commit the review plan in this notes folder names.
  const planned = planCommit(notes);
  if (planned === null) return { ok: false, line: 'SERVICES: none started — the review plan in the notes folder could not be read' };
  if (planned && planned !== commit) return { ok: false, line: `SERVICES: none started — the review plan in the notes folder is of commit ${planned}, and ${at} is ${commit}; pass --at ${planned}` };
  const pick = pickServices(text, named);
  if (!pick.services.length) return { ok: true, line: `SERVICES: none — ${pick.why}`, record: null };
  const project = `${projectName(id)}-${randomBytes(4).toString('hex')}`;
  const rec = { version: VERSION, project, state: 'starting', pid: process.pid, commit, place: place.where === 'second-pc' ? 'second-pc' : 'this-pc', host: '', folder: '', services: pick.services, containers: [], volumes: [], networks: [], at: new Date().toISOString() };
  // The record exists before anything starts, and an earlier start's record is never overwritten (flag wx). While this
  // start runs (state starting, then composing, with this process's id), down keeps it (Codex check s114).
  try { fs.mkdirSync(notes, { recursive: true }); fs.writeFileSync(store, JSON.stringify(rec, null, 2) + '\n', { flag: 'wx' }); } catch (e) {
    return { ok: false, line: e.code === 'EEXIST' ? `SERVICES: none started — the record of an earlier start of this review is still there (${path.basename(store)}); run down for it first` : `SERVICES: none started — the record could not be written (${e.code || e.message})` };
  }
  const said = [];
  const stop = (line) => { fs.rmSync(store, { force: true }); return { ok: false, line: [...said, line].join('\n') }; };
  let there = null;
  if (rec.place === 'second-pc') {
    const pin = pinSecond(ask, repo);
    if (!pin.there) return stop(`SERVICES: none started — ${pin.why}`);
    const made = makeFolder(pin.there, run, { repo, env, commit, notes, project });
    if (made.ok) { there = pin.there; rec.folder = made.folder; }
    else if (made.refused) return stop(`SERVICES: none started — ${made.why}`);
    else said.push(`SERVICES: the reviewed commit could not be put in a folder on the second PC (${made.why}); the services run on this PC instead`);
  }
  if (!there) {
    const pin = pinHere(run, repo);
    if (!pin.there) return stop(`SERVICES: none started — ${pin.why}`);
    there = pin.there;
    rec.place = 'this-pc';
  }
  rec.host = there.host;
  rec.state = 'composing';
  if (!writeOwn(store, rec)) return { ok: false, line: [...said, `SERVICES: none started — the record of this start was changed by another step (${path.basename(store)})`].join('\n') };
  // Relative paths (env_file, label_file, build, .env) are read beside the compose file: in the reviewed worktree on this
  // PC, in the commit's own new folder on the second PC.
  const dir = there.where === 'this-pc' ? path.join(repo, path.dirname(rel)) : path.posix.join(rec.folder, path.posix.dirname(rel));
  const up = docker(there, run, ['compose', '-p', project, '-f', '-', '--project-directory', dir, 'up', '-d', '--wait', ...pick.services], text);
  const where = there.where === 'second-pc' ? `on the second PC (${there.host})` : 'on this PC';
  const folderSaid = there.where === 'second-pc' ? ` from its folder ${rec.folder} there (the reviewed commit; never deleted by this tool)` : '';
  const own = owned(there, run, project);
  if (own.why) {
    // Not listed: nothing is removed and nothing is claimed; the record keeps this run's own project for a later down.
    rec.state = 'unlisted';
    writeOwn(store, rec);
    const upWhy = up.status !== 0 ? `docker compose up ended ${up.status}: ${lastLine(up)}; ` : '';
    return { ok: false, line: [...said, `SERVICES: not sure what started ${where} — ${upWhy}the ids of ${project} could not be listed (${own.why}); nothing was removed; the record keeps ${project} for a down`].join('\n'), record: rec };
  }
  for (const k of KINDS) rec[k] = own[k];
  rec.state = 'started';
  if (!writeOwn(store, rec)) return { ok: false, line: [...said, `SERVICES: started ${where} as ${project}, but the record of this start was changed by another step; its ids are not removed by this tool`].join('\n'), record: rec };
  const bad = up.status !== 0 ? `docker compose up ended ${up.status}: ${lastLine(up)}` : checkUp(there, run, rec, own);
  if (bad) {
    const any = KINDS.some((k) => rec[k].length);
    const gone = servicesDown({ notes, id, repo, env, run, ask });
    const after = !any ? 'nothing of this run was listed; nothing was removed' : gone.ok ? 'the started containers, volumes and networks were removed by id' : gone.line;
    return { ok: false, line: [...said, `SERVICES: not up ${where} — ${bad}; ${after}`].join('\n'), record: rec };
  }
  return { ok: true, line: [...said, `SERVICES: ${pick.services.join(', ')} up ${where} as ${project}${folderSaid} (${pick.why}); ${rec.containers.length} container(s), removed by id after the review`].join('\n'), record: rec };
}

/**
 * Removes the recorded ids that docker still lists under this run's exact label, on the machine the record names, and
 * keeps in the record only what is still there. Also reads a record of the first version (version 1, b35114a:
 * review-services-<id>.json, project sanad-review-<id>) the same safe way, so its containers are not left for the owner.
 */
export function servicesDown({ notes, id, repo = process.cwd(), env = process.env, run = defaultRun, ask = () => secondPc(repo, { env }) } = {}) {
  const stores = [recordFile(notes, id), firstVersionFile(notes, id)].filter((f) => fs.existsSync(f));
  if (!stores.length) return { ok: true, line: 'SERVICES: nothing to remove — this review started none' };
  const done = stores.map((store) => downOne({ store, id, repo, run, ask }));
  return { ok: done.every((r) => r.ok), line: done.map((r) => r.line).join('\n') };
}

/** Where the first version (b35114a) kept the record of review `id`. */
const firstVersionFile = (notes, id) => path.join(notes, `review-services-${projectName(id).slice('sanad-review-'.length)}.json`);
const STATES = ['starting', 'composing', 'unlisted', 'started'];

function downOne({ store, id, repo, run, ask }) {
  const name = path.basename(store);
  let rec;
  try { rec = JSON.parse(fs.readFileSync(store, 'utf8')); } catch (e) {
    return e.code === 'ENOENT' ? { ok: true, line: 'SERVICES: nothing to remove — this review started none' } : { ok: false, line: `SERVICES: nothing removed — ${name} could not be read; it is kept` };
  }
  // A record names its own run and the machine its services run on, or nothing is touched (Codex check s114: a record with
  // no place went to this PC). Version 1 named its project sanad-review-<id> and its second PC by host; it had no state.
  const first = Boolean(rec) && rec.version === 1;
  const ownName = first ? rec.project === projectName(id) : new RegExp(`^${projectName(id)}-[0-9a-f]{8}$`).test(String(rec && rec.project));
  const hostOk = typeof (rec && rec.host) === 'string' && (rec.host !== '' || (first ? rec.place === 'this-pc' : rec.state === 'starting'));
  if (!rec || (!first && rec.version !== VERSION) || !ownName || !['this-pc', 'second-pc'].includes(rec.place) || !hostOk || (!first && !STATES.includes(rec.state))
    || !KINDS.every((k) => Array.isArray(rec[k]) && rec[k].every((x) => typeof x === 'string'))) {
    return { ok: false, line: `SERVICES: nothing removed — ${name} is not a record this tool wrote for this review; it is kept` };
  }
  // A start still running keeps its record; one whose process is gone before compose ran started nothing.
  if (!first && (rec.state === 'starting' || rec.state === 'composing') && alive(rec.pid)) {
    return { ok: false, line: `SERVICES: nothing removed — a start of this review is still being started (process ${rec.pid}); the record is kept` };
  }
  const unlisted = !first && (rec.state === 'unlisted' || rec.state === 'composing');
  if (!first && rec.state === 'starting') { fs.rmSync(store, { force: true }); return { ok: true, line: `SERVICES: nothing removed — this review recorded no id; anything labelled ${rec.project} is left for the owner` }; }
  if (!unlisted && !KINDS.some((k) => rec[k].length)) {
    fs.rmSync(store, { force: true });
    return { ok: true, line: `SERVICES: nothing removed — this review recorded no id; anything labelled ${rec.project} is left for the owner` };
  }
  // The machine: the one the record names, and only while the second-PC check answers that same host now.
  let there;
  if (rec.place === 'second-pc') {
    const now = askNow(ask);
    if (!now) return { ok: false, line: `SERVICES: nothing removed — ${NOT_ALLOWED}; the record keeps the ids of ${rec.project} for another down` };
    if (now !== rec.host) return { ok: false, line: `SERVICES: nothing removed — the services of ${rec.project} run on the second PC ${rec.host}, and the second-PC check now names ${now}; nothing was sent; the record is kept` };
    there = { where: 'second-pc', host: rec.host, ask, cwd: repo };
  } else {
    const pin = pinHere(run, repo);
    if (!pin.there) return { ok: false, line: `SERVICES: nothing removed — ${pin.why}; the record is kept` };
    if (!first && pin.there.host !== rec.host) return { ok: false, line: `SERVICES: nothing removed — the services of ${rec.project} ran on docker at ${rec.host}, and docker on this PC now points to ${pin.there.host}; the record is kept` };
    there = pin.there;
  }
  const now = owned(there, run, rec.project);
  if (now.why) return { ok: false, line: `SERVICES: nothing removed — ${now.why}; the record keeps the ids of ${rec.project} for another down` };
  if (unlisted) {
    // The start ran compose under this run's own project and could not list what it made: docker's list under that exact
    // label is this run's, read now and recorded before anything is removed.
    for (const k of KINDS) rec[k] = now[k];
    rec.state = 'started';
    writeRecord(store, rec);
    if (!KINDS.some((k) => rec[k].length)) { fs.rmSync(store, { force: true }); return { ok: true, line: `SERVICES: nothing removed — docker lists nothing under ${rec.project}` }; }
  }
  const was = Object.fromEntries(KINDS.map((k) => [k, rec[k].filter((x) => now[k].includes(x))]));
  const tried = {};
  if (was.containers.length) tried.containers = docker(there, run, ['rm', '-f', '-v', ...was.containers]);
  if (was.volumes.length) {
    // Volumes have no id but their name: docker itself removes them under this run's exact label (Codex check s114: a
    // volume made again under the same name with another label between a listing and a removal by name was removed).
    // Only when every volume docker lists under that label is this run's recorded one. The `all` filter (docker 23 and
    // later: named volumes too); an older docker refuses it and removes them without it.
    const extra = now.volumes.filter((x) => !rec.volumes.includes(x));
    const prune = (more) => docker(there, run, ['volume', 'prune', '-f', ...more, '--filter', `label=${PROJECT}=${rec.project}`]);
    if (extra.length) tried.volumes = { status: 1, stderr: `${extra.length} volume(s) under its label were not recorded by this run` };
    else {
      tried.volumes = prune(['--filter', 'all=true']);
      if (tried.volumes.status !== 0 && !tried.volumes.refused) tried.volumes = prune([]);
    }
  }
  if (was.networks.length) tried.networks = docker(there, run, ['network', 'rm', ...was.networks]);
  // What is left is what docker still lists: a removed id leaves the record, one still there stays (Codex check s114).
  const after = Object.keys(tried).length ? owned(there, run, rec.project) : now;
  const removed = {}, why = [];
  let gone = 0;
  for (const k of KINDS) {
    gone += rec[k].length - was[k].length;
    rec[k] = after.why ? (tried[k] ? was[k] : []) : was[k].filter((x) => after[k].includes(x));
    removed[k] = was[k].length - rec[k].length;
    if (rec[k].length && tried[k] && tried[k].status !== 0) why.push(lastLine(tried[k]));
  }
  const left = KINDS.filter((k) => rec[k].length);
  if (left.length) {
    writeRecord(store, rec);
    const because = after.why ? `what is left could not be listed: ${after.why}` : why.join('; ');
    return { ok: false, line: `SERVICES: not all removed — the ${left.join(', ')} of ${rec.project} are still there${because ? ` (${because})` : ''}; the record keeps only their ids for another down` };
  }
  fs.rmSync(store, { force: true });
  return { ok: true, line: `SERVICES: removed ${removed.containers} container(s), ${removed.volumes} volume(s) and ${removed.networks} network(s) of ${rec.project}, by id${gone ? `; ${gone} recorded id(s) no longer carry its label and were not touched` : ''}` };
}

function argsOf(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`); o[a.slice(2)] = v; i++; }
    else o._.push(a);
  }
  return o;
}

export const USAGE = 'usage: review-services.mjs up --notes <dir> --id <review id> --file <compose file> [--at <commit>] [--services a,b] [--repo <worktree>]\n       review-services.mjs down --notes <dir> --id <review id> [--repo <worktree>]';

if (isMain(import.meta.url)) {
  let o;
  try { o = argsOf(process.argv.slice(2)); } catch (e) { process.stderr.write(`${e.message}\n${USAGE}\n`); process.exitCode = 2; }
  if (o) {
    const cmd = o._[0];
    if (!['up', 'down'].includes(cmd) || !o.notes || !o.id || (cmd === 'up' && !o.file)) { process.stderr.write(USAGE + '\n'); process.exitCode = 2; }
    else {
      const repo = path.resolve(o.repo || process.cwd()), notes = path.resolve(o.notes);
      let r;
      try {
        if (cmd === 'down') r = servicesDown({ notes, id: o.id, repo });
        else {
          const { reviewPlace } = await import('./review-place.mjs');
          r = servicesUp({ notes, id: o.id, repo, at: o.at || 'HEAD', file: o.file, services: o.services ? o.services.split(',').map((s) => s.trim()).filter(Boolean) : [], place: reviewPlace({ top: repo }) });
        }
      } catch (e) { r = { ok: false, line: `SERVICES: ${e.message}`, code: 2 }; }
      process.stdout.write(r.line + '\n');
      process.exitCode = r.code || (r.ok ? 0 : 1);
    }
  }
}
