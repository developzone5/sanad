#!/usr/bin/env node
// review-services.mjs — the services a reviewed project's tests need, started for one review and removed after it.
//
// 2026-12-15 (owner, 1.6.0 item 5): "A project that needs services (database, cache, mail) gets them through one tool
// step that starts them under a name of this review only, checks they are up before the run, and removes them and their
// data after it, by id."
//
// How, the plain certain case only (2026-12-16, Codex review of PR 114, families 40, 50, 51 and 52):
//   - The compose file is the reviewed commit's own (git cat-file in --repo), handed to docker on its input (`-f -`).
//     Picked: a service whose image's name is exactly in SERVICE_IMAGES, or one the review names (--services), plus what
//     they depend on. A file read unsure, or a picked service with a HOST_KEYS key or a volume that is not a plain named
//     volume of this project (a bind mount, an external or fixed-name volume), starts nothing.
//   - Each start has its own project `sanad-review-<id>-<8 random hex>`, so its label is its own; the record
//     <notes>/review-services-<id>-<8 hex of the exact id>.json is created (never overwritten) before the start, then
//     holds the ids docker lists by that label. The check: every picked service has a container, each running (and healthy).
//   - `down` removes only recorded ids that still carry that label, and drops each kind once removed. No ids: no touch.
//   - With the second PC in use, every docker call goes over ssh to the host second-pc.mjs secondPc answers at that call.
//
//   node review-services.mjs up   --notes <dir> --id <review id> --file <compose file> [--at <commit>] [--services a,b] [--repo <worktree>]
//   node review-services.mjs down --notes <dir> --id <review id> [--repo <worktree>]
// Exit 0: done. 1: the services are not up (they were removed) or could not be removed. 2: a wrong call.
import fs from 'node:fs';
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
      const m = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(?:#.*)?$/.exec(l);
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
      if (k[1] === 'image' && /^\S+$/.test(cur.items.image.inline)) cur.image = cur.items.image.inline;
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

/** The default runner: a program and its words (and its input, in its folder), here or through ssh on the second PC. */
export function defaultRun(argv, { input = '', cwd } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { input, cwd, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.error ? r.error.message : r.stderr || '' };
}

/** One docker call: on this PC in the reviewed folder, or over ssh to the host `at.ask` answers now; refused: nothing runs. */
function docker(at, run, words, input = '') {
  if (at.where !== 'second-pc') return run(['docker', ...words], { input, cwd: at.cwd });
  let pc = null;
  try { pc = at.ask(); } catch { pc = null; }
  if (!pc || pc.on !== true || !pc.host) return { status: 1, stdout: '', stderr: 'the second-PC check does not allow the second PC now; nothing was sent there' };
  at.host = pc.host;
  return run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', pc.host, ['docker', ...words].map(quote).join(' ')], { input });
}

/** The ids docker lists by this run's exact label, only in docker's own id shape: { containers, volumes, networks, why }. */
function owned(at, run, project) {
  const own = (s) => /^[0-9a-f]{64}$/.test(s) || (s.startsWith(`${project}_`) && /^[\w.-]+$/.test(s));
  const out = { why: '' };
  for (const [kind, words] of [['containers', ['ps', '-a', '-q', '--no-trunc']], ['volumes', ['volume', 'ls', '-q']], ['networks', ['network', 'ls', '-q', '--no-trunc']]]) {
    const r = docker(at, run, [...words, '--filter', `label=com.docker.compose.project=${project}`]);
    out[kind] = r.status === 0 ? String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(own) : null;
    if (r.status !== 0) out.why = lastLine(r);
  }
  return out;
}
const lastLine = (r) => String(r.stderr || '').trim().split(/\r?\n/).pop() || `docker ended ${r.status}`;

function writeRecord(file, rec) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(rec, null, 2) + '\n');
  fs.renameSync(temp, file);
}

/**
 * Starts the services of the compose file `file` of commit `at` in `repo` and checks they are up; `place`: review-place's
 * answer, `ask`: the second-PC check. Returns { ok, line, record? }. On a failed check every started id is removed.
 */
export function servicesUp({ notes, id, repo = process.cwd(), at = 'HEAD', file, services: named = [], place = { where: 'this-pc' }, env = process.env, run = defaultRun, ask = () => secondPc(repo, { env }) } = {}) {
  const store = recordFile(notes, id);
  const rel = path.relative(repo, path.resolve(repo, String(file || ''))).replace(/\\/g, '/');
  let text;
  try {
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/^(?:HEAD|[0-9a-f]{7,64})$/.test(String(at))) throw new Error('not plain');
    text = execFileSync('git', ['cat-file', 'blob', `${at}:${rel}`], { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 });
  } catch { return { ok: false, line: `SERVICES: none started — ${rel || 'the compose file'} could not be read from the reviewed commit (${at}) with git` }; }
  const pick = pickServices(text, named);
  if (!pick.services.length) return { ok: true, line: `SERVICES: none — ${pick.why}`, record: null };
  const there = { where: place.where === 'second-pc' ? 'second-pc' : 'this-pc', ask, cwd: repo };
  const project = `${projectName(id)}-${randomBytes(4).toString('hex')}`;
  const rec = { version: VERSION, project, place: there.where, services: pick.services, containers: [], volumes: [], networks: [], at: new Date().toISOString() };
  // The record exists before anything starts, and an earlier start's record is never overwritten (flag wx).
  try { fs.mkdirSync(notes, { recursive: true }); fs.writeFileSync(store, JSON.stringify(rec, null, 2) + '\n', { flag: 'wx' }); } catch (e) {
    return { ok: false, line: e.code === 'EEXIST' ? `SERVICES: none started — the record of an earlier start of this review is still there (${path.basename(store)}); run down for it first` : `SERVICES: none started — the record could not be written (${e.code || e.message})` };
  }
  // On this PC its relative paths (env_file, build, .env) are read beside the file in the reviewed worktree, as before.
  const dir = there.where === 'this-pc' ? ['--project-directory', path.join(repo, path.dirname(rel))] : [];
  const up = docker(there, run, ['compose', '-p', project, '-f', '-', ...dir, 'up', '-d', '--wait', ...pick.services], text);
  const where = there.where === 'second-pc' ? `on the second PC${there.host ? ` (${there.host})` : ''}` : 'on this PC';
  const own = owned(there, run, project);
  for (const k of KINDS) rec[k] = own[k] || [];
  writeRecord(store, rec);
  let bad = up.status !== 0 ? `docker compose up ended ${up.status}: ${lastLine(up)}` : own.why ? `the ids of this review could not be listed (${own.why})` : '';
  for (const s of bad ? [] : pick.services) {
    const r = docker(there, run, ['ps', '-a', '-q', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`, '--filter', `label=com.docker.compose.service=${s}`]);
    if (r.status !== 0 || !String(r.stdout || '').split(/\r?\n/).some((x) => rec.containers.includes(x.trim()))) { bad = `service ${s} has no container of this review`; break; }
  }
  if (!bad) {
    const st = docker(there, run, ['inspect', '-f', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', ...rec.containers]);
    const rows = String(st.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    if (st.status !== 0 || rows.length !== rec.containers.length) bad = 'the containers could not be checked';
    else {
      const down = rows.filter((r) => { const [state, health] = r.trim().split(/\s+/); return state !== 'running' || (health && health !== 'healthy'); });
      if (down.length) bad = `${down.length} container(s) are not up (${down.join('; ')})`;
    }
  }
  if (bad) {
    const gone = servicesDown({ notes, id, repo, env, run, ask });
    return { ok: false, line: `SERVICES: not up ${where} — ${bad}; ${gone.ok ? 'the started containers, volumes and networks were removed by id' : gone.line}`, record: rec };
  }
  return { ok: true, line: `SERVICES: ${pick.services.join(', ')} up ${where} as ${project} (${pick.why}); ${rec.containers.length} container(s), removed by id after the review`, record: rec };
}

/** Removes the recorded ids that still carry this run's label, where they were started, and drops each kind once removed. */
export function servicesDown({ notes, id, repo = process.cwd(), env = process.env, run = defaultRun, ask = () => secondPc(repo, { env }) } = {}) {
  const store = recordFile(notes, id);
  let rec;
  try { rec = JSON.parse(fs.readFileSync(store, 'utf8')); } catch (e) {
    return e.code === 'ENOENT' ? { ok: true, line: 'SERVICES: nothing to remove — this review started none' } : { ok: false, line: `SERVICES: nothing removed — ${path.basename(store)} could not be read; it is kept` };
  }
  if (!rec || rec.version !== VERSION || !new RegExp(`^${projectName(id)}-[0-9a-f]{8}$`).test(String(rec.project)) || !KINDS.every((k) => Array.isArray(rec[k]))) {
    return { ok: false, line: `SERVICES: nothing removed — ${path.basename(store)} is not a record this tool wrote for this review; it is kept` };
  }
  if (!KINDS.some((k) => rec[k].length)) {
    fs.rmSync(store, { force: true });
    return { ok: true, line: `SERVICES: nothing removed — this review recorded no id; anything labelled ${rec.project} is left for the owner` };
  }
  const there = { where: rec.place === 'second-pc' ? 'second-pc' : 'this-pc', ask, cwd: repo };
  const now = owned(there, run, rec.project);
  if (now.why) return { ok: false, line: `SERVICES: nothing removed — ${now.why}; the record keeps the ids of ${rec.project} for another down` };
  const failed = [], removed = {};
  let left = 0;
  for (const [k, words] of [['containers', ['rm', '-f', '-v']], ['volumes', ['volume', 'rm']], ['networks', ['network', 'rm']]]) {
    const ids = rec[k].filter((x) => now[k].includes(x));
    left += rec[k].length - ids.length;
    const done = !ids.length || docker(there, run, [...words, ...ids]).status === 0;
    removed[k] = done ? ids.length : 0;
    rec[k] = done ? [] : ids;
    if (!done) failed.push(k);
  }
  if (failed.length) {
    writeRecord(store, rec);
    return { ok: false, line: `SERVICES: not all removed — the ${failed.join(', ')} of ${rec.project} are still there; the record keeps only their ids for another down` };
  }
  fs.rmSync(store, { force: true });
  return { ok: true, line: `SERVICES: removed ${removed.containers} container(s), ${removed.volumes} volume(s) and ${removed.networks} network(s) of ${rec.project}, by id${left ? `; ${left} recorded id(s) no longer carry its label and were not touched` : ''}` };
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
