#!/usr/bin/env node
// context-cost.mjs — CI and PR helper: how much text Sanad puts in front of the model, per file and per launch.
// 2026-12-12 (owner, PR 3 item 8): the PR description shows the cost of Sanad's text, with the base value and the change.
// Cost is characters ÷ 4, rounded (approximate tokens), shown with the bytes. This file is not part of the plugin and is
// never loaded by it.
//
//   node context-cost.mjs [--repo <dir>] [--base <git ref>] [--markdown]
//
// Rows:
// - every session: CLAUDE.md as hooks/sanad-context.js injects it (its parts, with the header and part labels), and
//   output-styles/plain-short.md;
// - every helper agent: CLAUDE.md again (SubagentStart runs the same hook) + its agents/<name>.md, one row per agent;
// - every skill: skills/*/SKILL.md alone, and with each page it links (`reference/*.md`, `../…/*.md`,
//   `${CLAUDE_PLUGIN_ROOT}/…md`), one level;
// - each reference page (skills/*/reference/*.md and skills/*/<page>.md), expert guide and playbook;
//   codex/skills/*/SKILL.md, the other codex/skills/*/*.md pages and codex/agents/*.toml.
// --base: each row also gets the value at that ref (`git show <ref>:<path>`) and the change; a row that is new or gone
// shows `—` there. Text is counted with CRLF read as LF, so Windows and Linux checkouts give the same numbers.
// CLAUDE.md is measured by running the tree's own sanad-context.js parts() in a child process on a temp copy; its plugin
// folder is then written as SAMPLE_ROOT, so the number does not depend on where the temp copy was made.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SAMPLE_ROOT = '/home/developer/.claude/plugins/cache/sanad/sanad/1.0.0';
export const SAMPLE_DATA = '/home/developer/.claude/plugins/data/sanad-sanad';
const USAGE = 'usage: node context-cost.mjs [--repo <dir>] [--base <git ref>] [--markdown]';

/** Approximate tokens: characters ÷ 4, rounded. */
export function tokens(chars) {
  return Math.round(chars / 4);
}

/** Characters (code points) and UTF-8 bytes of a text, with CRLF read as LF. */
export function measureText(text) {
  const t = String(text).replace(/\r\n/g, '\n');
  return { chars: Array.from(t).length, bytes: Buffer.byteLength(t, 'utf8') };
}

// ---- the two trees: the working folder, or a git ref ----

const WALK_DIRS = ['agents', 'skills', 'codex', 'output-styles'];
const ROOT_FILES = ['CLAUDE.md', 'hooks/sanad-context.js'];

function walk(repo, rel, out) {
  let entries;
  try { entries = fs.readdirSync(path.join(repo, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(repo, child, out);
    else if (e.isFile()) out.push(child);
  }
}

/** The working folder: its file list (forward slashes) and a reader. */
export function folderTree(repo) {
  const files = [];
  for (const d of WALK_DIRS) walk(repo, d, files);
  for (const f of ROOT_FILES) if (fs.existsSync(path.join(repo, f))) files.push(f);
  return {
    files: files.sort(),
    read: (f) => { try { return fs.readFileSync(path.join(repo, f), 'utf8'); } catch { return null; } },
  };
}

function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** A git ref: its file list and a reader (`git show <ref>:<path>`). Throws when the ref is not a commit. */
export function refTree(repo, ref) {
  if (!ref || ref.startsWith('-')) throw new Error(`not a git ref: ${ref}`);
  const ok = git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (ok.status !== 0) throw new Error(`not a commit in ${repo}: ${ref}`);
  const commit = ok.stdout.trim();
  const ls = git(repo, ['ls-tree', '-r', '-z', '--name-only', commit]);
  if (ls.status !== 0) throw new Error(`git ls-tree failed: ${ls.stderr.trim()}`);
  const all = ls.stdout.split('\0').filter(Boolean);
  const files = all.filter((f) => ROOT_FILES.includes(f) || WALK_DIRS.some((d) => f.startsWith(`${d}/`)));
  const has = new Set(files);
  return {
    files: files.sort(),
    read: (f) => {
      if (!has.has(f)) return null;
      const r = git(repo, ['show', `${commit}:${f}`]);
      return r.status === 0 ? r.stdout : null;
    },
  };
}

// ---- CLAUDE.md as the hook injects it ----

/**
 * The text every session and every helper agent gets from CLAUDE.md: the tree's own sanad-context.js parts(), run in a
 * child process on a temp copy. A tree without that hook (or without parts()) gives CLAUDE.md as it is.
 * Returns { text, parts, how } or null when the tree has no CLAUDE.md.
 */
export function injectedClaudeMd(tree) {
  const rules = tree.read('CLAUDE.md');
  if (rules == null) return null;
  const hook = tree.read('hooks/sanad-context.js');
  if (hook == null) return { text: rules, parts: 1, how: 'CLAUDE.md as it is (no sanad-context.js)' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'context-cost-'));
  try {
    fs.mkdirSync(path.join(tmp, 'hooks'));
    fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), rules);
    fs.writeFileSync(path.join(tmp, 'hooks', 'sanad-context.js'), hook);
    const code = 'const m=require(process.argv[1]);if(typeof m.parts!=="function"){process.exit(3)}'
      + 'process.stdout.write(JSON.stringify(m.parts(process.argv[2])))';
    const env = { ...process.env, CLAUDE_PLUGIN_DATA: SAMPLE_DATA };
    const r = spawnSync(process.execPath, ['-e', code, path.join(tmp, 'hooks', 'sanad-context.js'), tmp],
      { cwd: tmp, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status === 3) return { text: rules, parts: 1, how: 'CLAUDE.md as it is (sanad-context.js has no parts())' };
    if (r.status !== 0) throw new Error(`sanad-context.js parts() failed: ${(r.stderr || '').trim().split('\n').pop()}`);
    const slashTmp = tmp.replace(/\\/g, '/');
    const list = JSON.parse(r.stdout).map((p) => String(p).split(slashTmp).join(SAMPLE_ROOT));
    return { text: list.join(''), parts: list.length, how: 'as sanad-context.js injects it' };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- the links a skill page names ----

const LINK = /(?<![A-Za-z0-9_./${}-])(?:\$\{CLAUDE_PLUGIN_ROOT\}\/|\.\.\/|reference\/)[A-Za-z0-9_./-]*\.md/g;

/** Repo paths of the pages a file links, one level: `reference/…`, `../…`, `${CLAUDE_PLUGIN_ROOT}/…`; existing only. */
export function linksOf(text, fromFile, exists) {
  const out = new Set();
  for (const m of String(text).matchAll(LINK)) {
    const tok = m[0];
    const rel = tok.startsWith('${CLAUDE_PLUGIN_ROOT}/')
      ? path.posix.normalize(tok.slice('${CLAUDE_PLUGIN_ROOT}/'.length))
      : path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), tok));
    if (rel.startsWith('../') || rel === fromFile) continue;
    if (exists(rel)) out.add(rel);
  }
  return [...out].sort();
}

// ---- rows ----

const is = {
  agent: (f) => /^agents\/[^/]+\.md$/.test(f),
  skill: (f) => /^skills\/[^/]+\/SKILL\.md$/.test(f),
  page: (f) => /^skills\/[^/]+\/reference\/[^/]+\.md$/.test(f) || (/^skills\/[^/]+\/[^/]+\.md$/.test(f) && !f.endsWith('/SKILL.md')),
  expert: (f) => /^skills\/[^/]+\/experts\/[^/]+\.md$/.test(f),
  playbook: (f) => /^skills\/[^/]+\/playbooks\/[^/]+\.md$/.test(f),
  codexSkill: (f) => /^codex\/skills\/[^/]+\/SKILL\.md$/.test(f),
  codexPage: (f) => /^codex\/skills\/[^/]+\/[^/]+\.md$/.test(f) && !f.endsWith('/SKILL.md'),
  codexAgent: (f) => /^codex\/agents\/[^/]+\.toml$/.test(f),
};
const STYLE = 'output-styles/plain-short.md';

/** Every row of one tree, keyed, with characters and bytes; plus the files each row is made of. */
export function treeRows(tree) {
  const has = new Set(tree.files);
  const cache = new Map();
  const size = (f) => {
    if (!cache.has(f)) {
      const t = tree.read(f);
      cache.set(f, t == null ? null : measureText(t));
    }
    return cache.get(f);
  };
  const rows = [];
  const add = (key, kind, label, parts) => {
    const chars = parts.reduce((s, p) => s + p.chars, 0);
    const bytes = parts.reduce((s, p) => s + p.bytes, 0);
    rows.push({ key, kind, label, chars, bytes });
  };
  const inj = injectedClaudeMd(tree);
  const claude = inj ? measureText(inj.text) : null;
  const style = has.has(STYLE) ? size(STYLE) : null;
  const once = [];   // every file counted once, for the totals line
  if (claude) {
    add('claude', 'session', `CLAUDE.md ${inj.how} (${inj.parts} part${inj.parts === 1 ? '' : 's'})`, [claude]);
    once.push(claude);
  }
  if (style) { add('style', 'session', STYLE, [style]); once.push(style); }
  if (claude || style) add('session', 'session', 'every session: CLAUDE.md + output style', [claude, style].filter(Boolean));
  const files = tree.files;
  for (const f of files.filter(is.agent)) {
    const s = size(f); if (!s) continue;
    once.push(s);
    add(`agent:${f}`, 'agent', `${f} + CLAUDE.md`, claude ? [claude, s] : [s]);
  }
  for (const f of files.filter(is.skill)) {
    const s = size(f); if (!s) continue;
    once.push(s);
    add(`skill:${f}`, 'skill', f, [s]);
    const linked = linksOf(tree.read(f), f, (p) => has.has(p)).map(size).filter(Boolean);
    add(`skill+links:${f}`, 'skill + links', `${f} + ${linked.length} linked page${linked.length === 1 ? '' : 's'}`, [s, ...linked]);
  }
  const single = [['page', 'reference page'], ['expert', 'expert guide'], ['playbook', 'playbook'],
    ['codexSkill', 'codex skill'], ['codexPage', 'codex page'], ['codexAgent', 'codex agent']];
  for (const [test, kind] of single) {
    for (const f of files.filter(is[test])) {
      const s = size(f); if (!s) continue;
      once.push(s);
      add(`${test}:${f}`, kind, f, [s]);
    }
  }
  const sum = (list) => ({ chars: list.reduce((a, p) => a + p.chars, 0), bytes: list.reduce((a, p) => a + p.bytes, 0), files: list.length });
  const sessionRow = rows.find((r) => r.key === 'session');
  return { rows, totals: { session: sessionRow ? { chars: sessionRow.chars, bytes: sessionRow.bytes } : null, all: sum(once) } };
}

/** The whole measure: current rows, and with a base, each row's base value and change. */
export function measure({ repo, base } = {}) {
  const dir = path.resolve(repo || path.resolve(SCRIPT_DIR, '..', '..'));
  if (!fs.existsSync(dir)) throw new Error(`no such folder: ${dir}`);
  const now = treeRows(folderTree(dir));
  if (!base) return { repo: dir, base: null, rows: now.rows, totals: now.totals };
  const then = treeRows(refTree(dir, base));
  const byKey = new Map(then.rows.map((r) => [r.key, r]));
  const rows = now.rows.map((r) => ({ ...r, base: byKey.get(r.key) || null }));
  const seen = new Set(now.rows.map((r) => r.key));
  for (const r of then.rows) if (!seen.has(r.key)) rows.push({ key: r.key, kind: r.kind, label: r.label, chars: null, bytes: null, base: r, gone: true });
  return { repo: dir, base, rows, totals: now.totals, baseTotals: then.totals };
}

// ---- output ----

const DASH = '—';
const num = (n) => n.toLocaleString('en-US');
function change(now, then) {
  if (now == null || then == null) return DASH;
  const d = tokens(now) - tokens(then);
  return d > 0 ? `+${num(d)}` : d < 0 ? `−${num(-d)}` : '0';
}
function cells(r, withBase) {
  const out = [r.kind, r.label, r.bytes == null ? DASH : num(r.bytes), r.chars == null ? DASH : num(tokens(r.chars))];
  if (withBase) out.push(r.base ? num(tokens(r.base.chars)) : DASH, r.gone ? DASH : change(r.chars, r.base && r.base.chars));
  return out;
}
function totalsLine(res) {
  const t = res.totals; const b = res.baseTotals;
  const part = (now, then, extra = '') => {
    if (!now) return `${DASH}`;
    const base = b ? (then ? ` (base ≈${num(tokens(then.chars))}, change ${change(now.chars, then.chars)})` : ` (base ${DASH})`) : '';
    return `≈${num(tokens(now.chars))} tokens, ${num(now.bytes)} bytes${extra}${base}`;
  };
  return `Totals: every session ${part(t.session, b && b.session)}; every file once ${part(t.all, b && b.all, `, ${t.all.files} files`)}.`;
}

export function toMarkdown(res) {
  const withBase = !!res.base;
  const head = ['Kind', 'What', 'Bytes', '≈Tokens'];
  if (withBase) head.push(`Base ≈tokens (${res.base})`, 'Change');
  const esc = (s) => String(s).replace(/\|/g, '\\|');
  const lines = [`| ${head.join(' | ')} |`, `| ${head.map((_, i) => (i < 2 ? '---' : '---:')).join(' | ')} |`];
  for (const r of res.rows) lines.push(`| ${cells(r, withBase).map(esc).join(' | ')} |`);
  lines.push('', totalsLine(res));
  return lines.join('\n') + '\n';
}

export function toText(res) {
  const withBase = !!res.base;
  const head = ['kind', 'what', 'bytes', '≈tokens'];
  if (withBase) head.push(`base ≈tokens (${res.base})`, 'change');
  const table = [head, ...res.rows.map((r) => cells(r, withBase))];
  const width = head.map((_, i) => Math.max(...table.map((row) => Array.from(row[i]).length)));
  const pad = (s, i) => (i < 2 ? s.padEnd(width[i]) : s.padStart(width[i]));
  return table.map((row) => row.map(pad).join('  ').trimEnd()).join('\n') + '\n\n' + totalsLine(res) + '\n';
}

export function parseArgs(argv) {
  const o = { repo: null, base: null, markdown: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--markdown') o.markdown = true;
    else if (a === '--repo' || a === '--base') {
      const v = argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(`${a} needs a value`);
      o[a.slice(2)] = v;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  let res;
  try {
    const o = parseArgs(process.argv.slice(2));
    res = measure(o);
    process.stdout.write(o.markdown ? toMarkdown(res) : toText(res));
  } catch (e) {
    process.stderr.write(`context-cost: ${e.message}\n${USAGE}\n`);
    process.exit(2);
  }
}
