#!/usr/bin/env node
// review-services.mjs — the services a reviewed project's tests need, started for one review and removed after it.
//
// 2026-12-15 (owner, 1.6.0 item 5): "A project that needs services (database, cache, mail) gets them through one tool
// step that starts them under a name of this review only, checks they are up before the run, and removes them and their
// data after it, by id."
//
// How, the plain certain case only (2026-12-16, Codex review of PR 114, families 40, 50, 51 and 52):
//   - The compose file is the reviewed commit's own: --file is relative to --repo, read with git (no inherited GIT_*
//     setting) from --at (default HEAD; a review plan in --notes of another commit, or of no full id, starts nothing), and
//     handed to docker on its input (`-f -`). Picked: a service whose image's last path segment is exactly in
//     SERVICE_IMAGES (`$` only as `${…}` in the tag), or one the review names (--services), plus what they depend on. A
//     file read unsure (a second YAML document, a line break other than a newline, a service name that is not plain), or
//     a picked service that may reach the host (a key outside ANY_KEYS / PLAIN_KEYS / CHECKED, a volume or network that
//     is not a plain one of this project, a file any service has compose read outside its folder or through a committed
//     link, a `$` value, a committed .env or env_file with a COMPOSE_*/DOCKER_* key), starts nothing. docker and ssh get
//     a scrubbed environment; on this PC compose reads a temporary clean export of the commit, never the worktree.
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
import { realSshInTest } from './test-ssh.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `review-services.mjs — the services a reviewed project's tests need, started for one review and removed after it.
Usage: node review-services.mjs up   --notes <dir> --id <review id> --file <compose file> [--at <commit>] [--services a,b] [--repo <worktree>]
       node review-services.mjs down --notes <dir> --id <review id> [--repo <worktree>]
Exit 0: done. 1: the services are not up (they were removed) or could not be removed. 2: a wrong call.
Example: node {script} up --notes /work/notes/pr-77 --id pr-77-1 --file docker-compose.yml --services postgres --repo /work/review/pr-77`);

// The image's last path segment, exactly (2026-12-17, round 4: bitnami/postgresql and bitnami/mongodb are known; mongo-express is not).
export const SERVICE_IMAGES = Object.freeze(['postgres', 'postgresql', 'postgis', 'mysql', 'mariadb', 'mssql', 'sqlserver', 'mongo', 'mongodb', 'redis', 'valkey', 'memcached', 'rabbitmq', 'mailhog', 'mailpit', 'smtp4dev', 'greenmail', 'elasticsearch', 'opensearch', 'azurite', 'minio', 'localstack']);
// 2026-12-17 (round 4, finding 1 and its Codex check): a picked service holds only keys this reader can check. Any other
// key (privileged, the docker socket, devices, host namespaces, links, post_start, …) starts nothing. ANY_KEYS reach
// nothing of the host whatever their value; PLAIN_KEYS only with the values listed; CHECKED keys are read below.
const ANY_KEYS = new Set(['image', 'command', 'entrypoint', 'environment', 'ports', 'expose', 'healthcheck', 'restart', 'labels', 'working_dir', 'user', 'tmpfs', 'shm_size', 'ulimits', 'container_name', 'hostname', 'domainname', 'platform', 'pull_policy', 'init', 'tty', 'stdin_open', 'stop_signal', 'stop_grace_period', 'mem_limit', 'mem_reservation', 'memswap_limit', 'cpus', 'cpu_shares', 'read_only', 'profiles', 'dns', 'dns_search', 'extra_hosts', 'oom_score_adj']);
const PLAIN_KEYS = Object.freeze({ privileged: ['false'], use_api_socket: ['false'], network_mode: ['none', 'bridge'], ipc: ['private', 'shareable', 'none'], cgroup: ['private'] });
const CHECKED = new Set(['volumes', 'networks', 'depends_on', 'env_file', 'label_file', 'build', 'deploy']);
const DEPLOY_KEYS = new Set(['resources', 'limits', 'reservations', 'cpus', 'memory', 'pids', 'replicas', 'restart_policy', 'condition', 'delay', 'max_attempts', 'window']);
// The keys of a `build:` block that read nothing outside the build's own folder (no ssh, secrets, entitlements, network,
// privileged); cache_from, cache_to and additional_contexts only with places inside it, isolation only default or process.
const BUILD_KEYS = Object.freeze(['context', 'dockerfile', 'dockerfile_inline', 'args', 'target', 'labels', 'tags', 'platforms', 'pull', 'no_cache', 'shm_size', 'cache_from', 'cache_to', 'extra_hosts', 'isolation', 'additional_contexts']);
// The settings under a top-level network that keep it a plain network of this project (no external, name or other driver).
const NET_KEYS = /^(?:driver\s*:\s*(["']?)bridge\1|(?:driver_opts|internal|attachable|labels|enable_ipv6|enable_ipv4|ipam)\s*:.*)$/;
const NAMED_VOLUME = /^([A-Za-z0-9][\w.-]*):\/[^\s:]*(?::(?:ro|rw))?$/;
const NAME = /^(["']?)([\w.-]+)\1\s*:(?:\s+(.*))?$/;   // a name line, quoted or not (one pair), and what follows it
const unquote = (s) => { const m = /^(["'])(.*)\1$/.exec(String(s)); return m ? m[2] : String(s); };
/** A `- ` item's value (one pair of matching quotes stripped); null for a line that is no item. */
const itemOf = (l) => { const m = /^-\s+(.*)$/.exec(l); return m ? unquote(m[1].trim()) : null; };
/** The values of an inline `[a, b]` list (quotes stripped), or null. */
const flowList = (s) => { const m = /^\[(.*)\]$/.exec(s); if (!m) return null; const a = m[1].split(',').map((x) => unquote(x.trim())); if (a.at(-1) === '') a.pop(); return a; };
/** The names a key lists (`[a, b]`, `- a`, `a:` with its settings), [] for no key; null when they are not plain names. */
function namesOf(it) {
  if (!it) return [];
  if (it.inline && it.lines.length) return null;
  const all = it.inline ? flowList(it.inline) : it.lines.map((l) => { const v = itemOf(l); return v !== null ? v : (NAME.exec(l) || [])[2]; });
  return all && all.every((n) => /^[\w.-]+$/.test(n || '')) ? all : null;
}
// 2026-12-17 (round 4, finding 3): a file compose reads for a service is a plain path in its folder: no `..`, no root, no `$`.
const plainPath = (p) => /^[\w.-]+(?:\/[\w.-]+)*\/?$/.test(p) && !p.split('/').includes('..');
// A place outside the build's folder in a cache_from / cache_to value: a root, home or drive, or `..`.
const outside = (v) => /(?:^|[=,])\s*(?:[/~\\]|[A-Za-z]:)/.test(v) || /(?:^|[/\\=,])\.\.(?:[/\\,]|$)/.test(v);
/** A key with no value takes the caller's value (`- KEY`, `KEY:`, under environment or build args): true. */
function takesEnv(it) {
  if (!it) return false;
  if (it.inline) { const a = flowList(it.inline); return a ? a.some((e) => !e.includes('=')) : !/^\{\s*\}$/.test(it.inline); }
  return it.lines.some((l) => { const v = itemOf(l); return v !== null ? !v.includes('=') : /^(["']?)[^\s:'"]+\1\s*:\s*(?:null|~)?$/.test(l); });
}
/**
 * What compose reads for a service beside the compose file: { files (env_file, label_file, build), envFiles, bare } with
 * bare true when it takes a value from the environment; null when a path or a build key is not plain.
 */
/** The env_file and label_file paths of a service (compose reads them for every service, started or not), or null. */
function fileList(s, k) {
  const it = s.items[k];
  if (!it) return [];
  if (it.inline && it.lines.length) return null;
  const list = it.inline ? flowList(it.inline) || [unquote(it.inline)] : it.lines.map((l) => { const v = itemOf(l); const m = v === null ? null : /^path\s*:\s*(.*)$/.exec(v); return m ? unquote(m[1].trim()) : v; });
  return list.every((p) => p !== null && plainPath(p)) ? list : null;
}
function readsOf(s) {
  const out = [], envFiles = fileList(s, 'env_file'), labels = fileList(s, 'label_file');
  if (!envFiles || !labels) return null;
  out.push(...envFiles, ...labels);
  let bare = takesEnv(s.items.environment);
  const b = s.items.build;
  if (b && b.inline) out.push(b.lines.length ? '' : unquote(b.inline));
  else if (b) {
    const subs = [];
    for (const { n, t } of b.all) {
      if (n > b.indent) { if (subs.length) subs.at(-1).items.push(t); continue; }
      const m = /^([A-Za-z_]+)\s*:\s*(.*)$/.exec(t);
      if (!m || !BUILD_KEYS.includes(m[1])) return null;
      subs.push({ key: m[1], value: unquote(m[2].trim()), items: [] });
    }
    const vals = (x) => (x.value ? flowList(x.value) || [x.value] : x.items.map((l) => itemOf(l) ?? l));
    for (const x of subs) {
      // A path written on the next line (a plain scalar that goes on) is not read here.
      if (/^(?:context|dockerfile|isolation)$/.test(x.key) && x.items.length) return null;
      if (/^cache_(?:from|to)$/.test(x.key) && vals(x).some(outside)) return null;
      if (x.key === 'isolation' && !['default', 'process'].includes(x.value)) return null;
      if (x.key === 'additional_contexts' && !vals(x).every((e) => { const v = unquote(((/^[\w.-]+\s*[:=]\s*(.*)$/.exec(e) || [])[1] || '').trim()); return plainPath(v) || /^(?:docker-image:\/\/|target:|service:)[\w./:@-]+$/.test(v); })) return null;
      if (x.key === 'args' && takesEnv({ inline: x.value, lines: x.items })) bare = true;
    }
    const get = (k) => (subs.find((x) => x.key === k) || { value: '' }).value;
    const ctx = get('context').replace(/(.)\/$/, '$1') || '.', df = get('dockerfile');
    out.push(ctx, ...(df ? [plainPath(df) ? `${ctx}/${df}` : ''] : []));
  }
  return out.every((p) => p !== null && plainPath(p)) ? { files: out, envFiles, bare } : null;
}
/**
 * The names a top-level block (volumes, networks) declares, and those that stay plain: nothing under them (`data:`,
 * `data: {}`), or only settings `under` allows. null when the block is written inline or (networks) a line of it is not plain.
 */
function topNames(lines, key, under = /^$/) {
  // The block's key may be quoted (`"networks":`, Codex check of round 4).
  const at = lines.findIndex((l) => new RegExp(`^(["']?)${key}\\1\\s*:`).test(l));
  const declared = new Set(), plain = new Set();
  if (at < 0) return { declared, plain };
  if (!new RegExp(`^(["']?)${key}\\1\\s*:\\s*(?:\\{\\s*\\})?\\s*(?:#.*)?$`).test(lines[at])) return null;
  let ind = -1, sub = -1, last = '';
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i], n = l.length - l.trimStart().length, t = l.trim().replace(/\s+#.*$/, '');
    if (!t || t.startsWith('#')) continue;
    if (n === 0) break;
    if (ind < 0) ind = n;
    if (n > ind) {
      if (sub < 0) sub = n;
      if (n === sub && !under.test(t)) plain.delete(last);
      continue;
    }
    const v = n === ind && NAME.exec(t);
    if (!v && key === 'volumes') { last = ''; continue; }   // as before: a volume read unsure is simply not plain
    if (!v) return null;
    declared.add(last = v[2]);
    sub = -1;
    if (!v[3] || /^\{\s*\}$/.test(v[3])) plain.add(last);
  }
  return { declared, plain };
}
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
  const raw = String(text || '').replace(/^﻿/, '');
  // 2026-12-17 (round 4, finding 2): YAML also ends a line at a bare CR, NEL, LS or PS; such a line is not read here.
  if (/\r(?!\n)/.test(raw) || [0x85, 0x2028, 0x2029].some((c) => raw.includes(String.fromCharCode(c)))) return { services: [], unsure: 'the compose file breaks a line with a character other than a newline' };
  const lines = raw.split(/\r?\n/);
  if (lines.some((l) => /^\s*\t/.test(l))) return { services: [], unsure: 'the compose file is indented with tabs' };
  if (lines.some((l) => /(?:^|\s)[&*]\w/.test(l.replace(/#.*$/, '')) || /^\s*(?:-\s+)?(["']?)(?:include|extends)\1\s*:/.test(l) || /<<\s*:/.test(l))) return { services: [], unsure: 'the compose file uses anchors, include or extends' };
  // Every top-level line is a plain key, quoted or not, named once (Codex check of round 4: `"networks":`, `"include":`).
  const top = lines.filter((l) => /^\S/.test(l) && !/^#/.test(l) && !/^---\s*$/.test(l)).map((l) => (NAME.exec(l.replace(/\s+#.*$/, '')) || [])[2]);
  if (top.some((k) => !k) || new Set(top).size !== top.length) return { services: [], unsure: 'a top-level key of the compose file is not plain or named twice' };
  // 2026-12-16 (Codex check s114): a later YAML document (after `---` or `...`) can add to a service; only a `---` before
  // anything else is one plain document.
  const content = (i) => lines.slice(0, i).some((l) => l.trim() && !/^\s*#/.test(l));
  if (lines.some((l, i) => /^(?:---|\.\.\.)(?:\s|$)/.test(l) && content(i))) return { services: [], unsure: 'the compose file has more than one YAML document' };
  const start = lines.findIndex((l) => /^(["']?)services\1\s*:\s*(?:#.*)?$/.test(l));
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
      cur = { name: m[1], image: '', keys: [], items: {}, raw: [] };
      out.push(cur);
    } else if (cur && indent > nameIndent) {
      // The service's own keys are on its first deeper line's indent; the next level holds the last key's items. A `- `
      // item on the key's own indent is that key's item too (a common YAML style; round 4, finding 6).
      const t = l.trim().replace(/\s+#.*$/, '');
      cur.raw.push(l.trim());   // comments kept: a `$` there is refused too (a `#` inside quotes is no comment)
      if (cur.keyIndent === undefined) cur.keyIndent = indent;
      const item = indent === cur.keyIndent && /^-(?:\s|$)/.test(t);
      if (indent > cur.keyIndent || item) {
        const it = cur.items[cur.key];
        if (!it || (item && (it.inline || (it.indent !== undefined && it.indent !== indent)))) return { services: [], unsure: `a key of service ${cur.name} is not plain: ${l.trim()}` };
        if (it.indent === undefined) it.indent = indent;
        if (indent === it.indent) it.lines.push(t);
        it.all.push({ n: indent, t });
        continue;
      }
      const k = indent === cur.keyIndent && /^\s*([A-Za-z_][\w.-]*)\s*:(?:\s+(.*))?$/.exec(l);
      if (!k) return { services: [], unsure: `a key of service ${cur.name} is not plain: ${l.trim()}` };
      cur.key = k[1];
      cur.keys.push(k[1]);
      cur.items[k[1]] = { inline: (k[2] || '').replace(/(?:^|\s+)#.*$/, '').trim(), lines: [], all: [], at: i };
    } else if (indent < nameIndent) return { services: [], unsure: 'the services block is not indented plainly' };
  }
  if (!out.length) return { services: [], unsure: 'the services block names no service' };
  for (const s of out) {
    // An image with `$` is filled in by compose from the environment: only a `${VAR:-default}` or `${VAR-default}` in its
    // tag keeps the image known (`redis:${REDIS_VERSION:-7}`, round 4, finding 6; servicesUp fills it in from the
    // committed .env or the default, never from the caller); one written over more lines is not known.
    const img = s.items.image && !s.items.image.lines.length ? unquote(s.items.image.inline) : '';
    if (/^[^\s$]+$/.test(img) || /^[^\s$]+:(?:[\w.-]|\$\{[A-Za-z_]\w*:?-[\w.-]*\})+$/.test(img)) s.image = img;
  }
  // Volumes: external, name, driver_opts make one not a plain volume of this project. Networks: external, name, a driver
  // other than bridge (round 4, finding 1: the host's network).
  const volumes = (topNames(lines, 'volumes') || { plain: new Set() }).plain;
  return { services: out.map(({ name, image, keys, items, raw }) => ({ name, image, keys, items, raw })), volumes, networks: topNames(lines, 'networks', NET_KEYS), unsure: '' };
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
    const deps = namesOf(by.get(all[i]).items.depends_on);
    if (!deps || deps.some((x) => !by.has(x))) return { services: [], why: `not sure — the depends_on of ${all[i]} is not plain; no service is started` };
    for (const x of deps) if (!all.includes(x)) all.push(x);
  }
  // links and `network_mode: service:x` would start their targets too: neither is an allowed key, so none is followed.
  const nets = read.networks, files = [], envFiles = [], bare = [], tags = [];
  const host = all.filter((n) => {
    const s = by.get(n), v = s.items.volumes, f = readsOf(s), d = s.items.deploy;
    const listed = s.items.networks ? namesOf(s.items.networks) : [];
    const net = listed && (listed.length ? listed : ['default']);   // `networks: []` is the default network
    if (f) { files.push(...f.files); envFiles.push(...f.envFiles); if (f.bare) bare.push(n); }
    if (s.image.includes('$')) tags.push(s.items.image.at);
    return !f || !s.keys.every((k) => ANY_KEYS.has(k) || CHECKED.has(k) || k.startsWith('x-') || (PLAIN_KEYS[k] && !s.items[k].lines.length && PLAIN_KEYS[k].includes(unquote(s.items[k].inline))))
      || Boolean(d && (d.inline || !d.all.every(({ t }) => DEPLOY_KEYS.has((/^(?:-\s+)?(["']?)([\w.-]+)\1\s*:/.exec(t) || [])[2]))))
      // Round 4: a `$` reads the caller's environment; only `$$` (a literal $) and a default in the image tag are plain.
      || s.raw.some((l) => l.replace(/\$\$/g, '').includes('$') && !(/^image\s*:/.test(l) && s.image.includes('$')))
      || Boolean(v && (v.inline || v.lines.some((l) => !read.volumes.has((NAMED_VOLUME.exec(itemOf(l) || '') || [])[1]))))
      || !nets || !net || net.some((x) => !nets.plain.has(x) && !(x === 'default' && !nets.declared.has(x)));
  });
  if (host.length) return { services: [], why: `not sure — ${host.join(', ')} may mount from the host or reach it (a key this reader does not check, a bind mount, an external or fixed-name volume or network, a file outside its folder, a $ value); no service is started` };
  // Compose reads every service's env_file and label_file, started or not: each is a plain path in the folder too.
  const other = read.services.filter((s) => !all.includes(s.name)).map((s) => [s.name, fileList(s, 'env_file'), fileList(s, 'label_file')]);
  const away = other.filter(([, e, l]) => !e || !l).map(([name]) => name);
  if (away.length) return { services: [], why: `not sure — ${away.join(', ')} (not started) has compose read a file outside its folder; no service is started` };
  for (const [, e, l] of other) files.push(...e, ...l);
  const deps = all.length > first ? ` and what they depend on (${all.slice(first).join(', ')})` : '';
  return { services: all, files, envFiles, bare, tags, why: `${named.length ? 'the services named for this review' : `database, cache or mail images in the compose file (${all.slice(0, first).join(', ')})`}${deps}` };
}

const quote = (a) => {
  const s = String(a);
  if (/["\r\n]/.test(s)) throw new Error(`cannot pass ${JSON.stringify(s)} to the second PC`);
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(s) ? s : `"${s}"`;
};

/** The default runner: a program and its words (its input as text or from a file, in its folder), here or through ssh. */
export function defaultRun(argv, { input = '', inputFile = '', cwd, env } = {}) {
  let fd = null;
  try {
    if (inputFile) fd = fs.openSync(inputFile, 'r');
    const r = spawnSync(argv[0], argv.slice(1), { ...(fd === null ? { input } : {}), ...(env ? { env } : {}), cwd, encoding: 'utf8', windowsHide: true, stdio: [fd === null ? 'pipe' : fd, 'pipe', 'pipe'], timeout: 15 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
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
// Round 4 (finding 5): a named pipe is this PC's own only as \\.\pipe\… (`npipe:////./pipe/…`); `npipe:////pc2/…` is another's.
const LOCAL = /^(?:unix:\/\/\/\S+|npipe:\/\/\/\/\.\/pipe\/\S+)$/;
// Round 4 (coordinator C): docker and ssh get only what they need to run (the system's folders, the home, the ssh agent,
// DOCKER_CONFIG for registry logins), so no variable of the caller reaches compose's interpolation or a container. Which
// docker: DOCKER_HOST and DOCKER_CONTEXT reach only the call that asks where docker runs; every later call names it (-H).
const DOCKER_ENV = /^(?:PATH|PATHEXT|SystemRoot|SystemDrive|windir|ComSpec|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|ProgramW6432|XDG_RUNTIME_DIR|SSH_AUTH_SOCK|DOCKER_CONFIG)$/i;
const scrub = (env, more = /^$/) => Object.fromEntries(Object.entries(env || {}).filter(([k]) => DOCKER_ENV.test(k) || more.test(k)));
function pinHere(run, cwd, env) {
  const r = run(['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { cwd, env: scrub(env, /^DOCKER_(?:HOST|CONTEXT)$/i) });
  const ep = r.status === 0 ? String(r.stdout || '').trim() : '';
  if (r.status !== 0) return { why: `docker on this PC could not say where it runs (${lastLine(r)})` };
  if (!LOCAL.test(ep)) return { why: `docker on this PC points to ${ep || 'no endpoint'}, not this PC's own docker (DOCKER_HOST or the docker context)` };
  return { there: { where: 'this-pc', host: ep, cwd, env: scrub(env) } };
}
function askNow(ask) {
  try { const pc = ask(); return pc && pc.on === true && pc.host ? pc.host : ''; } catch { return ''; }
}
const NOT_ALLOWED = 'the second-PC check does not allow the second PC now; nothing was sent there';
function pinSecond(ask, cwd, env) {
  const host = askNow(ask);
  return host ? { there: { where: 'second-pc', host, ask, cwd, env: scrub(env) } } : { why: NOT_ALLOWED };
}

/** One line to the second PC: sent only while the check answers this step's own host now; else { refused: true }. */
function remote(there, run, line, opts = {}) {
  const host = askNow(there.ask);
  if (host !== there.host) return { status: 1, stdout: '', stderr: host ? `the second-PC check now names ${host}, and this step runs on ${there.host}; nothing was sent there` : NOT_ALLOWED, refused: true };
  // 2026-12-22 (third review of 1.6.5): no test reaches the real second PC, by any tool that starts ssh.
  if (run === defaultRun && realSshInTest({ env: there.env })) return { status: 1, stdout: '', stderr: NOT_ALLOWED, refused: true };
  return run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', there.host, line], { ...opts, env: there.env });
}

/** One docker call on the step's machine: this PC's own endpoint, or the second PC the check still answers. */
function docker(there, run, words, input = '') {
  if (there.where !== 'second-pc') return run(['docker', '-H', there.host, ...words], { input, cwd: there.cwd, env: there.env });
  return remote(there, run, ['docker', ...words].map(quote).join(' '), { input });
}

const PROJECT = 'com.docker.compose.project', SERVICE = 'com.docker.compose.service';
// docker joins labels with commas in any order, and a value may hold `,<key>=…`: a key that appears more than once is not read.
const labelOf = (labels, key) => { const m = [...String(labels || '').matchAll(new RegExp(`(?:^|,)${key.replace(/\./g, '\\.')}=([^,]*)`, 'g'))]; return m.length === 1 ? m[0][1] : null; };

/**
 * What docker lists under this run's exact label: { containers, volumes, networks, service: { id: name }, why }. Each row
 * is docker's own JSON with its labels (2026-12-16, Codex check s114): a line a shell prints (not a `{` line), even
 * another container's full id, is no row. Round 4 (finding 7): a row that cannot be read, or whose labels do not name
 * this run's project (and a container's service) exactly once, makes the whole listing "not sure" (why), never "gone".
 */
function owned(there, run, project) {
  const out = { why: '', service: {} };
  for (const [kind, words, key] of [['containers', ['ps', '-a', '--no-trunc'], 'ID'], ['volumes', ['volume', 'ls'], 'Name'], ['networks', ['network', 'ls', '--no-trunc'], 'ID']]) {
    const r = docker(there, run, [...words, '--filter', `label=${PROJECT}=${project}`, '--format', '{{json .}}']);
    if (r.status !== 0) { out[kind] = null; out.why = out.why || lastLine(r); continue; }
    const ids = [];
    // A line with no brace is a shell's text; one with a brace must be one whole `{…}` row (a banner glued to a row is not).
    for (const line of String(r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /[{}]/.test(l))) {
      let row = null;
      try { row = /^\{.*\}$/.test(line) ? JSON.parse(line) : null; } catch { row = null; }
      const id = row && typeof row[key] === 'string' ? row[key] : '';
      const service = kind === 'containers' ? labelOf(row && row.Labels, SERVICE) : '';
      if (!row || labelOf(row.Labels, PROJECT) !== project || service === null || (kind === 'volumes' ? !(id.startsWith(`${project}_`) && /^[\w.-]+$/.test(id)) : !/^[0-9a-f]{64}$/.test(id))) {
        out[kind] = null; out.why = out.why || `docker listed ${kind} not certainly of ${project}: ${line.slice(0, 120)}`; break;
      }
      if (!ids.includes(id)) ids.push(id);
      if (kind === 'containers') out.service[id] = service;
    }
    if (out[kind] !== null) out[kind] = ids;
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

/**
 * Round 4 (finding 8 and its Codex check): every change of a record — made, rewritten, removed — happens while this step
 * holds <record>.lock (made exclusively, holding its process id; a lock whose process is gone is taken over). fn's
 * answer, or null when another live step holds the lock (nothing waits).
 */
function locked(file, fn) {
  const lock = `${file}.lock`;
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(fs.readFileSync(lock, 'utf8')); } catch { /* gone meanwhile */ }
      if (alive(pid)) return null;
      try { fs.unlinkSync(lock); } catch { /* taken by another */ }
      continue;
    }
    try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* best effort */ } }
  }
  return null;
}
const lockBusy = (file) => { try { return alive(Number(fs.readFileSync(`${file}.lock`, 'utf8'))); } catch { return false; } };
/** A record is written again, or removed, only while the file still names this run's project (and under the lock). */
function isOwn(file, project) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).project === project; } catch { return false; }
}
const writeOwn = (file, rec) => locked(file, () => (isOwn(file, rec.project) ? (writeRecord(file, rec), true) : false)) === true;
// A down never removes a record a newer start of the same review made meanwhile.
const removeOwn = (file, project) => locked(file, () => (isOwn(file, project) ? (fs.rmSync(file, { force: true }), true) : false)) === true;

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/** The commit of the review plan in `notes` (review-level.mjs), '' when there is none; null when it cannot be read. */
function planCommit(notes) {
  let text;
  try { text = fs.readFileSync(path.join(notes, 'review-plan.json'), 'utf8'); } catch (e) { return e.code === 'ENOENT' ? '' : null; }
  // Round 4 (finding 9): review-level.mjs saves the name as given when git cannot resolve it; that plan cannot be read.
  try { const at = JSON.parse(text).at; return typeof at === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(at) ? at : null; } catch { return null; }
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
 * This PC's clean export of the reviewed commit: the paths compose reads (git archive; '' is the whole commit, for a
 * build context at the top) unpacked by tar in a new temporary folder <tmp>/tree. Returns <tmp>; the caller removes it.
 */
function exportHere(repo, env, commit, paths) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-review-export-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tree'));
    if (paths.length) {
      git(repo, env, ['--literal-pathspecs', 'archive', '--format=tar', '-o', path.join(tmp, 'commit.tar'), commit, ...(paths.includes('') ? [] : ['--', ...paths])]);
      const r = spawnSync('tar', ['-x', '-f', 'commit.tar', '-C', 'tree'], { cwd: tmp, env: scrub(env), windowsHide: true, stdio: 'ignore', timeout: 5 * 60 * 1000 });
      if (r.error || r.status !== 0) throw new Error('tar');
    }
    return tmp;
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
}

/**
 * Starts the services of the compose file `file` of commit `at` in `repo` and checks they are up; `place`: review-place's
 * answer, `ask`: the second-PC check. Returns { ok, line, record? }; `line` may hold two lines (the folder on the second PC
 * could not be made: the services run on this PC). On a failed check every started id is removed.
 */
export function servicesUp({ notes, id, repo = process.cwd(), at = 'HEAD', file, services: named = [], place = { where: 'this-pc' }, env = process.env, run = defaultRun, ask = () => secondPc(repo, { env }) } = {}) {
  const store = recordFile(notes, id);
  const rel = path.relative(repo, path.resolve(repo, String(file || ''))).replace(/\\/g, '/');
  // Round 4 (finding 4): the path reaches a shell on the second PC; only letters, digits, _ . / - are passed.
  if (rel && !/^[A-Za-z0-9_./-]+$/.test(rel)) return { ok: false, line: `SERVICES: none started — the compose path ${JSON.stringify(rel)} holds a character other than letters, digits, _ . / -` };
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
  // Round 4 (finding 3): no file compose reads for them (nor .env) is reached through a link of the reviewed commit.
  const full = (f) => path.posix.normalize(path.posix.join(path.posix.dirname(rel), f)).split('/').filter((x) => x && x !== '.').join('/');
  const parts = [...pick.files, '.env'].map((f) => full(f).split('/'));
  const tree = new Map(), envs = new Map(), none = (why) => ({ ok: true, line: `SERVICES: none — not sure — ${why}; no service is started`, record: null });
  try {
    for (const e of git(repo, env, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', ...new Set(parts.flatMap((p) => p.map((_, i) => p.slice(0, i + 1).join('/'))).filter(Boolean))]).split('\0')) {
      const m = /^(\d+) \w+ ([0-9a-f]+)\t([^]*)$/.exec(e);
      if (m) tree.set(m[3], { mode: m[1], sha: m[2] });
    }
    for (const f of ['.env', ...pick.envFiles]) { const e = tree.get(full(f)); if (e && /^100/.test(e.mode)) envs.set(full(f), { dot: f === '.env', text: git(repo, env, ['cat-file', 'blob', e.sha]) }); }
  } catch { return { ok: false, line: 'SERVICES: none started — the files the services read could not be checked with git' }; }
  const links = [...tree].filter(([, e]) => e.mode === '120000').map(([p]) => p);
  if (links.length) return none(`${links.join(', ')} is a link in the reviewed commit, which may point outside its folder`);
  // Round 4 (coordinator C): the committed .env and env_files set no compose or docker setting and fill nothing in from the
  // environment ($). A key with no value takes the caller's value: those services run on this PC, whose docker gets none.
  const dotenv = new Map();
  let bareFile = false;
  for (const [p, { dot, text: t }] of envs) {
    for (const l of t.split(/\r?\n/)) {
      if (!l.trim() || /^\s*#/.test(l)) continue;
      const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*(?:=(.*))?$/.exec(l);
      const why = !m ? 'a line that is not KEY=value' : /^(?:COMPOSE|DOCKER)_/i.test(m[1]) ? `${m[1]}, a compose or docker setting` : m[2] !== undefined && m[2].includes('$') && !/^\s*'[^']*'\s*$/.test(m[2]) ? `a $ value in ${m[1]}` : '';
      if (why) return none(`${p} in the reviewed commit holds ${why}`);
      if (m[2] === undefined) bareFile = bareFile || !dot;
      else if (dot) dotenv.set(m[1], unquote(m[2].trim()));
    }
  }
  // The image tag's `${VAR:-default}` is filled in here, from the committed .env or the default: compose reads no variable.
  const sentLines = text.split('\n');
  let badTag = '';
  for (const at of pick.tags) {
    sentLines[at] = sentLines[at].replace(/\$\{([A-Za-z_]\w*)(:?)-([\w.-]*)\}/g, (_, k, colon, def) => {
      const v = dotenv.get(k);
      if (v === undefined || (colon && v === '')) return def;
      if (!/^[\w.-]*$/.test(v)) badTag = k;
      return v;
    });
  }
  if (badTag) return none(`the image tag variable ${badTag} in the committed .env is not a plain tag`);
  const sent = sentLines.join('\n');
  const bare = [...pick.bare, ...(bareFile ? ['an env_file'] : [])];
  const project = `${projectName(id)}-${randomBytes(4).toString('hex')}`;
  const rec = { version: VERSION, project, state: 'starting', pid: process.pid, commit, place: place.where === 'second-pc' && !bare.length ? 'second-pc' : 'this-pc', host: '', folder: '', services: pick.services, containers: [], volumes: [], networks: [], at: new Date().toISOString() };
  // The record exists before anything starts, and an earlier start's record is never overwritten (flag wx). While this
  // start runs (state starting, then composing, with this process's id), down keeps it (Codex check s114).
  try {
    fs.mkdirSync(notes, { recursive: true });
    if (locked(store, () => fs.writeFileSync(store, JSON.stringify(rec, null, 2) + '\n', { flag: 'wx' })) === null) return { ok: false, line: `SERVICES: none started — another step is changing the record of this review (${path.basename(store)}.lock)` };
  } catch (e) {
    return { ok: false, line: e.code === 'EEXIST' ? `SERVICES: none started — the record of an earlier start of this review is still there (${path.basename(store)}); run down for it first` : `SERVICES: none started — the record could not be written (${e.code || e.message})` };
  }
  const said = place.where === 'second-pc' && bare.length ? [`SERVICES: ${bare.join(', ')} take a value from the environment (a key with no value); the services run on this PC, where docker gets no variable of the owner`] : [];
  const stop = (line) => { removeOwn(store, project); return { ok: false, line: [...said, line].join('\n') }; };
  let there = null;
  if (rec.place === 'second-pc') {
    const pin = pinSecond(ask, repo, env);
    if (!pin.there) return stop(`SERVICES: none started — ${pin.why}`);
    const made = makeFolder(pin.there, run, { repo, env, commit, notes, project });
    if (made.ok) { there = pin.there; rec.folder = made.folder; }
    else if (made.refused) return stop(`SERVICES: none started — ${made.why}`);
    else said.push(`SERVICES: the reviewed commit could not be put in a folder on the second PC (${made.why}); the services run on this PC instead`);
  }
  let exported = '';
  if (!there) {
    const pin = pinHere(run, repo, env);
    if (!pin.there) return stop(`SERVICES: none started — ${pin.why}`);
    there = pin.there;
    rec.place = 'this-pc';
    // Round 4 (Codex check, coordinator): on this PC too compose reads a clean export of the reviewed commit, never the
    // worktree (the owner's own .env, a changed env_file, untracked files in a build context): only the files it reads.
    const paths = [...new Set([...pick.files, '.env'].map(full))].filter((p) => p === '' || tree.has(p));
    try { exported = exportHere(repo, env, commit, paths); } catch { return stop('SERVICES: none started — the reviewed commit could not be exported on this PC (git archive and tar)'); }
  }
  rec.host = there.host;
  rec.state = 'composing';
  const clean = () => { if (exported) fs.rmSync(exported, { recursive: true, force: true }); };
  if (!writeOwn(store, rec)) { clean(); return { ok: false, line: [...said, `SERVICES: none started — the record of this start was changed by another step (${path.basename(store)})`].join('\n') }; }
  // Relative paths (env_file, label_file, build, .env) are read beside the compose file, in the commit's own folder: a
  // temporary export on this PC (removed after the start), a new folder of this run on the second PC.
  const dir = there.where === 'this-pc' ? path.join(exported, 'tree', path.dirname(rel)) : path.posix.join(rec.folder, path.posix.dirname(rel));
  let up;
  try {
    if (exported) fs.mkdirSync(dir, { recursive: true });
    up = docker(there, run, ['compose', '-p', project, '-f', '-', '--project-directory', dir, 'up', '-d', '--wait', ...pick.services], sent);
  } finally { clean(); }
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
    // Only this run's own record and ids: a newer start that took the record meanwhile is never touched (Codex check).
    const gone = downOne({ store, id, repo, run, ask, env, only: project });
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
  const done = stores.map((store) => downOne({ store, id, repo, run, ask, env }));
  return { ok: done.every((r) => r.ok), line: done.map((r) => r.line).join('\n') };
}

/** Where the first version (b35114a) kept the record of review `id`. */
const firstVersionFile = (notes, id) => path.join(notes, `review-services-${projectName(id).slice('sanad-review-'.length)}.json`);
const STATES = ['starting', 'composing', 'unlisted', 'started'];

function downOne({ store, id, repo, run, ask, env, only = '' }) {
  const name = path.basename(store);
  if (lockBusy(store)) return { ok: false, line: `SERVICES: nothing removed — another step is changing ${name} (its lock is held); it is kept` };
  let rec;
  try { rec = JSON.parse(fs.readFileSync(store, 'utf8')); } catch (e) {
    return e.code === 'ENOENT' ? { ok: true, line: 'SERVICES: nothing to remove — this review started none' } : { ok: false, line: `SERVICES: nothing removed — ${name} could not be read; it is kept` };
  }
  // A failed start removes its own run only: a newer start that took the record meanwhile is not touched.
  if (only && (!rec || rec.project !== only)) return { ok: false, line: `SERVICES: nothing removed — ${name} now holds another start of this review; the ids of ${only} are left for the owner` };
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
  if (!first && rec.state === 'starting') { removeOwn(store, rec.project); return { ok: true, line: `SERVICES: nothing removed — this review recorded no id; anything labelled ${rec.project} is left for the owner` }; }
  if (!unlisted && !KINDS.some((k) => rec[k].length)) {
    removeOwn(store, rec.project);
    return { ok: true, line: `SERVICES: nothing removed — this review recorded no id; anything labelled ${rec.project} is left for the owner` };
  }
  // The machine: the one the record names, and only while the second-PC check answers that same host now.
  let there;
  if (rec.place === 'second-pc') {
    const now = askNow(ask);
    if (!now) return { ok: false, line: `SERVICES: nothing removed — ${NOT_ALLOWED}; the record keeps the ids of ${rec.project} for another down` };
    if (now !== rec.host) return { ok: false, line: `SERVICES: nothing removed — the services of ${rec.project} run on the second PC ${rec.host}, and the second-PC check now names ${now}; nothing was sent; the record is kept` };
    there = { where: 'second-pc', host: rec.host, ask, cwd: repo, env: scrub(env) };
  } else {
    const pin = pinHere(run, repo, env);
    if (!pin.there) return { ok: false, line: `SERVICES: nothing removed — ${pin.why}; the record is kept` };
    if (!first && pin.there.host !== rec.host) return { ok: false, line: `SERVICES: nothing removed — the services of ${rec.project} ran on docker at ${rec.host}, and docker on this PC now points to ${pin.there.host}; the record is kept` };
    there = pin.there;
  }
  const now = owned(there, run, rec.project);
  if (now.why) return { ok: false, line: `SERVICES: nothing removed — ${now.why}; the record keeps the ids of ${rec.project} for another down` };
  // Codex check of round 4: a container under this run's label that the record does not hold (or, for a start that could
  // not list, of a service it did not start) is not certainly this run's: not sure, nothing is removed.
  const strange = now.containers.filter((x) => (unlisted ? !rec.services.includes(now.service[x]) : !rec.containers.includes(x)));
  if (strange.length) return { ok: false, line: `SERVICES: nothing removed — docker lists ${strange.length} container(s) under ${rec.project} that this run did not record; not sure; the record is kept` };
  if (unlisted) {
    // The start ran compose under this run's own project and could not list what it made: docker's list under that exact
    // label is this run's, read now and recorded before anything is removed.
    for (const k of KINDS) rec[k] = now[k];
    rec.state = 'started';
    if (!writeOwn(store, rec)) return { ok: false, line: `SERVICES: nothing removed — the record of ${rec.project} was changed by another step` };
    if (!KINDS.some((k) => rec[k].length)) { removeOwn(store, rec.project); return { ok: true, line: `SERVICES: nothing removed — docker lists nothing under ${rec.project}` }; }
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
    const kept = writeOwn(store, rec);
    const because = after.why ? `what is left could not be listed: ${after.why}` : why.join('; ');
    return { ok: false, line: `SERVICES: not all removed — the ${left.join(', ')} of ${rec.project} are still there${because ? ` (${because})` : ''}; ${kept ? 'the record keeps only their ids for another down' : `the record now holds a newer start of this review and is not changed; left for the owner: ${left.map((k) => rec[k].join(' ')).join(' ')}`}` };
  }
  removeOwn(store, rec.project);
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
