#!/usr/bin/env node
// review-services.mjs — the services a reviewed project's tests need, started for one review and removed after it.
//
// 2026-12-15 (owner, 1.6.0 item 5): "A project that needs services (database, cache, mail) gets them through one tool
// step that starts them under a name of this review only, checks they are up before the run, and removes them and their
// data after it, by id."
//
// How, the plain certain case only:
//   - The services come from the project's own compose file, which the review names (--file). A service is picked when
//     its `image:` is a known database, cache or mail image (SERVICE_IMAGES), or when the review names it (--services).
//     A compose file this reader cannot read plainly (no top-level `services:`, tabs, anchors, an include) starts nothing,
//     and the line says why: the tests then run without them and the review says what failed.
//   - The compose project is `sanad-review-<id>`: no other review and none of the owner's own projects share it.
//   - After `up --wait`, the ids of every container, volume and network of that project are written to
//     <notes>/review-services-<id>.json BEFORE the check, so a failed check still removes them. The check: every container
//     running, and healthy where it has a health check. A failed check removes them at once.
//   - `down` removes exactly the ids in that record (docker rm -f -v, docker volume rm, docker network rm), never by name
//     or by project, so nothing the review did not start is touched.
//   - With the second PC in use (review-place.mjs), every docker command goes there through ssh; none runs on this PC.
//     The compose file is the same file in the project's clone there (git config sanad.remoteRepo).
//
//   node review-services.mjs up   --notes <dir> --id <review id> --file <compose file> [--services a,b] [--repo <worktree>]
//   node review-services.mjs down --notes <dir> --id <review id>
// Exit 0: done. 1: the services are not up (they were removed) or could not be removed. 2: a wrong call.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

export const SERVICE_IMAGES = Object.freeze(['postgres', 'postgis', 'mysql', 'mariadb', 'mssql', 'sqlserver', 'mongo', 'redis', 'valkey', 'memcached', 'rabbitmq', 'mailhog', 'mailpit', 'smtp4dev', 'greenmail', 'elasticsearch', 'opensearch', 'azurite', 'minio', 'localstack']);
const VERSION = 1;

/** The compose project of one review: `sanad-review-<id>`, the id in lower-case letters, digits, `-` and `_` only. */
export function projectName(id) {
  const clean = String(id || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!clean) throw new Error('a review id is needed (letters or digits)');
  return `sanad-review-${clean}`;
}

export const recordFile = (notes, id) => path.join(notes, `review-services-${projectName(id).slice('sanad-review-'.length)}.json`);

/** An image's short name: `docker.io/library/postgres:16-alpine` → postgres; `bitnami/redis` → redis. */
const imageName = (image) => String(image || '').trim().replace(/^["']|["']$/g, '').split('@')[0].split('/').pop().split(':')[0].toLowerCase();

/**
 * The services of a compose file, read by the plain case: { services: [{ name, image }], unsure: '' } or { services: [],
 * unsure: why }. Only a top-level `services:` block with its names one level in and `image:` one level further.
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
      cur = { name: m[1], image: '' };
      out.push(cur);
    } else if (cur && indent > nameIndent) {
      // The service's own keys are on its first deeper line's indent; an `image:` deeper than that belongs to another key.
      if (cur.keyIndent === undefined) cur.keyIndent = indent;
      const m = /^\s*image\s*:\s*(\S+)\s*(?:#.*)?$/.exec(l);
      if (m && indent === cur.keyIndent) cur.image = m[1];
    } else if (indent < nameIndent) return { services: [], unsure: 'the services block is not indented plainly' };
  }
  if (!out.length) return { services: [], unsure: 'the services block names no service' };
  return { services: out.map(({ name, image }) => ({ name, image })), unsure: '' };
}

/** The services a review starts: the named ones (each must be in the file), else every known database, cache or mail image. */
export function pickServices(text, named = []) {
  const read = composeServices(text);
  if (read.unsure) return { services: [], why: `not sure — ${read.unsure}; no service is started` };
  if (named.length) {
    const missing = named.filter((n) => !read.services.some((s) => s.name === n));
    if (missing.length) return { services: [], why: `the compose file has no service named ${missing.join(', ')}; no service is started` };
    return { services: named, why: 'the services named for this review' };
  }
  const picked = read.services.filter((s) => SERVICE_IMAGES.some((k) => imageName(s.image).startsWith(k))).map((s) => s.name);
  if (!picked.length) return { services: [], why: 'no database, cache or mail image is in the compose file; no service is started' };
  return { services: picked, why: `database, cache or mail images in the compose file (${picked.join(', ')})` };
}

const quote = (a) => {
  const s = String(a);
  if (/["\r\n]/.test(s)) throw new Error(`cannot pass ${JSON.stringify(s)} to the second PC`);
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(s) ? s : `"${s}"`;
};

/** The default runner: a program and its words, here or through ssh on the second PC. */
export function defaultRun(argv) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.error ? r.error.message : r.stderr || '' };
}

/** One docker call where the place says: on this PC, or as one ssh line on the second PC. */
function docker(place, run, words) {
  if (place.where === 'second-pc') return run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', place.host, ['docker', ...words].map(quote).join(' ')]);
  return run(['docker', ...words]);
}

const idsOf = (r) => String(r.stdout || '').split(/\s+/).map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_.-]+$/.test(s));

function writeRecord(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(rec, null, 2) + '\n');
  fs.renameSync(temp, file);
}

/**
 * Starts the review's services and checks they are up. `file`: the compose file here; `thereFile`: the same file on the
 * second PC (with the second PC in use). Returns { ok, line, record? }. On a failed check every started id is removed.
 */
export function servicesUp({ notes, id, file, thereFile = '', services: named = [], place = { where: 'this-pc' }, run = defaultRun } = {}) {
  const project = projectName(id);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { ok: false, line: `SERVICES: none started — the compose file ${path.basename(String(file))} could not be read` }; }
  const pick = pickServices(text, named);
  if (!pick.services.length) return { ok: true, line: `SERVICES: none — ${pick.why}`, record: null };
  const where = place.where === 'second-pc' ? `on the second PC (${place.host})` : 'on this PC';
  const f = place.where === 'second-pc' ? thereFile : file;
  if (!f) return { ok: false, line: 'SERVICES: none started — the compose file\'s path on the second PC is not known (git config sanad.remoteRepo)' };
  const rec = { version: VERSION, project, place: place.where, host: place.host || '', file: f, services: pick.services, containers: [], volumes: [], networks: [], at: new Date().toISOString() };
  const store = recordFile(notes, id);
  // The record exists before anything starts: a stop in the middle leaves the project's name for `down` to find ids by.
  writeRecord(store, rec);
  const up = docker(place, run, ['compose', '-p', project, '-f', f, 'up', '-d', '--wait', ...pick.services]);
  const label = `label=com.docker.compose.project=${project}`;
  rec.containers = idsOf(docker(place, run, ['ps', '-a', '-q', '--no-trunc', '--filter', label]));
  rec.volumes = idsOf(docker(place, run, ['volume', 'ls', '-q', '--filter', label]));
  rec.networks = idsOf(docker(place, run, ['network', 'ls', '-q', '--no-trunc', '--filter', label]));
  writeRecord(store, rec);
  let bad = up.status !== 0 ? `docker compose up ended ${up.status}: ${String(up.stderr || '').trim().split(/\r?\n/).pop() || 'no output'}` : '';
  if (!bad && !rec.containers.length) bad = 'no container of this review was found after the start';
  if (!bad) {
    const st = docker(place, run, ['inspect', '-f', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', ...rec.containers]);
    const rows = String(st.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    if (st.status !== 0 || rows.length !== rec.containers.length) bad = 'the containers could not be checked';
    else {
      const down = rows.filter((r) => { const [state, health] = r.trim().split(/\s+/); return state !== 'running' || (health && health !== 'healthy'); });
      if (down.length) bad = `${down.length} container(s) are not up (${down.join('; ')})`;
    }
  }
  if (bad) {
    const gone = servicesDown({ notes, id, run });
    return { ok: false, line: `SERVICES: not up ${where} — ${bad}; ${gone.ok ? 'the started containers, volumes and networks were removed by id' : gone.line}`, record: rec };
  }
  return { ok: true, line: `SERVICES: ${pick.services.join(', ')} up ${where} as ${project} (${pick.why}); ${rec.containers.length} container(s), removed by id after the review`, record: rec };
}

/** Removes exactly the ids in the review's record, where they were started, then the record. Never by name. */
export function servicesDown({ notes, id, run = defaultRun } = {}) {
  const store = recordFile(notes, id);
  let rec;
  try { rec = JSON.parse(fs.readFileSync(store, 'utf8')); } catch { return { ok: true, line: 'SERVICES: nothing to remove — this review started none' }; }
  const place = rec.place === 'second-pc' ? { where: 'second-pc', host: rec.host } : { where: 'this-pc' };
  // A start stopped before its ids were written: they are read now, by this review's own project label.
  if (!rec.containers.length && !rec.volumes.length && !rec.networks.length && rec.project) {
    const label = `label=com.docker.compose.project=${rec.project}`;
    rec.containers = idsOf(docker(place, run, ['ps', '-a', '-q', '--no-trunc', '--filter', label]));
    rec.volumes = idsOf(docker(place, run, ['volume', 'ls', '-q', '--filter', label]));
    rec.networks = idsOf(docker(place, run, ['network', 'ls', '-q', '--no-trunc', '--filter', label]));
  }
  const failed = [];
  if (rec.containers.length && docker(place, run, ['rm', '-f', '-v', ...rec.containers]).status !== 0) failed.push('containers');
  if (rec.volumes.length && docker(place, run, ['volume', 'rm', ...rec.volumes]).status !== 0) failed.push('volumes');
  if (rec.networks.length && docker(place, run, ['network', 'rm', ...rec.networks]).status !== 0) failed.push('networks');
  if (failed.length) {
    writeRecord(store, rec);
    return { ok: false, line: `SERVICES: not all removed — the ${failed.join(', ')} of ${rec.project} are still there; the record keeps their ids for another down` };
  }
  try { fs.rmSync(store, { force: true }); } catch { /* removed below or kept */ }
  return { ok: true, line: `SERVICES: removed ${rec.containers.length} container(s), ${rec.volumes.length} volume(s) and ${rec.networks.length} network(s) of ${rec.project}, by id` };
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

export const USAGE = 'usage: review-services.mjs up --notes <dir> --id <review id> --file <compose file> [--services a,b] [--repo <worktree>]\n       review-services.mjs down --notes <dir> --id <review id>';

if (isMain(import.meta.url)) {
  let o;
  try { o = argsOf(process.argv.slice(2)); } catch (e) { process.stderr.write(`${e.message}\n${USAGE}\n`); process.exitCode = 2; }
  if (o) {
    const cmd = o._[0];
    if (!['up', 'down'].includes(cmd) || !o.notes || !o.id || (cmd === 'up' && !o.file)) { process.stderr.write(USAGE + '\n'); process.exitCode = 2; }
    else if (cmd === 'down') { const r = servicesDown({ notes: path.resolve(o.notes), id: o.id }); process.stdout.write(r.line + '\n'); process.exitCode = r.ok ? 0 : 1; }
    else {
      const top = path.resolve(o.repo || process.cwd());
      const { reviewPlace } = await import('./review-place.mjs');
      const place = reviewPlace({ top });
      let thereFile = '';
      if (place.where === 'second-pc') {
        const { secondPc } = await import('../../../scripts/remote/second-pc.mjs');
        const pc = secondPc(top);
        const rel = path.relative(top, path.resolve(o.file)).replace(/\\/g, '/');
        if (pc.project && rel && !rel.startsWith('..')) thereFile = `${pc.project}/${rel}`;
      }
      const r = servicesUp({ notes: path.resolve(o.notes), id: o.id, file: path.resolve(o.file), thereFile, services: o.services ? o.services.split(',').map((s) => s.trim()).filter(Boolean) : [], place });
      process.stdout.write(r.line + '\n');
      process.exitCode = r.ok ? 0 : 1;
    }
  }
}
