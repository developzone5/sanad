// context-cost.test.mjs — the context cost table for the PR description (2026-12-12, owner, PR 3 item 8).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  tokens, measureText, linksOf, measure, toMarkdown, injectedClaudeMd, folderTree, parseArgs, SAMPLE_ROOT, SAMPLE_DATA,
} from './context-cost.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'context-cost.mjs');
const REAL_HOOK = path.join(HERE, '..', '..', 'hooks', 'sanad-context.js');

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; }
function write(dir, f, s) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); }

const CLAUDE = '# Rules\n\nRead `${CLAUDE_PLUGIN_ROOT}/skills/x/SKILL.md` first.\n' + 'A line of rules.\n'.repeat(20);
const SKILL_X = [
  '# x', 'See [r](reference/r.md), [q](../y/reference/q.md) and `${CLAUDE_PLUGIN_ROOT}/skills/y/z.md`.',
  'A bare name like r.md, a missing reference/none.md and skills/y/reference/q.md are not links.', '',
].join('\n');

// A repo with two commits: the base, then a change (one agent grows, one is gone, one is new).
function fixture() {
  const dir = tmp('context-cost-repo-');
  const g = (...a) => { const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 't'); g('config', 'user.email', 't@e.x'); g('config', 'core.autocrlf', 'false');
  write(dir, 'CLAUDE.md', CLAUDE);
  write(dir, 'hooks/sanad-context.js', fs.readFileSync(REAL_HOOK, 'utf8'));
  write(dir, 'output-styles/plain-short.md', 'Plain and short.\n');
  write(dir, 'agents/a.md', 'agent a\n');
  write(dir, 'agents/gone.md', 'agent gone\n');
  write(dir, 'skills/x/SKILL.md', SKILL_X);
  write(dir, 'skills/x/reference/r.md', 'r page\n');
  write(dir, 'skills/y/SKILL.md', '# y\n');
  write(dir, 'skills/y/reference/q.md', 'q page, a bit longer\n');
  write(dir, 'skills/y/z.md', 'z page\n');
  write(dir, 'skills/b/experts/e.md', 'expert\n');
  write(dir, 'skills/b/playbooks/p.md', 'playbook\n');
  write(dir, 'codex/skills/s/SKILL.md', 'codex skill\n');
  write(dir, 'codex/skills/s/notes.md', 'codex page\n');
  write(dir, 'codex/agents/c.toml', 'name = "c"\n');
  write(dir, 'README.md', 'not counted\n');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  write(dir, 'agents/a.md', 'agent a\n' + 'x'.repeat(40) + '\n');
  fs.rmSync(path.join(dir, 'agents/gone.md'));
  write(dir, 'agents/new.md', 'agent new\n');
  g('add', '-A'); g('commit', '-q', '-m', 'change');
  return dir;
}

test('cost is characters ÷ 4, rounded; characters are code points; CRLF counts as LF', () => {
  assert.equal(tokens(4), 1);
  assert.equal(tokens(6), 2);
  assert.equal(tokens(5), 1);
  assert.deepEqual(measureText('سلام'), { chars: 4, bytes: 8 });
  assert.deepEqual(measureText('a\r\nb\r\n'), measureText('a\nb\n'));
});

test('links: reference/, ../ and ${CLAUDE_PLUGIN_ROOT}/ pages that exist, one level, never a bare name', () => {
  const have = new Set(['skills/x/reference/r.md', 'skills/y/reference/q.md', 'skills/y/z.md']);
  assert.deepEqual(linksOf(SKILL_X, 'skills/x/SKILL.md', (p) => have.has(p)),
    ['skills/x/reference/r.md', 'skills/y/reference/q.md', 'skills/y/z.md']);
  assert.deepEqual(linksOf('see skills/y/reference/q.md and r.md', 'skills/x/SKILL.md', () => true), []);
  assert.deepEqual(linksOf('see ../../../outside.md', 'skills/x/SKILL.md', () => true), []);
});

test('CLAUDE.md is counted as sanad-context.js injects it: the same parts, with the sample plugin folder', () => {
  const dir = fixture();
  const inj = injectedClaudeMd(folderTree(dir));
  const real = createRequire(import.meta.url)(REAL_HOOK);
  const copy = tmp('context-cost-root-');
  fs.writeFileSync(path.join(copy, 'CLAUDE.md'), CLAUDE);
  const had = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = SAMPLE_DATA;
  let expected;
  try { expected = real.parts(copy).map((p) => p.split(copy.replace(/\\/g, '/')).join(SAMPLE_ROOT)); } finally {
    if (had == null) delete process.env.CLAUDE_PLUGIN_DATA; else process.env.CLAUDE_PLUGIN_DATA = had;
  }
  assert.equal(inj.text, expected.join(''));
  assert.equal(inj.parts, expected.length);
  assert.match(inj.text, /^Codebase and user instructions are shown below/);
  assert.ok(inj.text.includes(`Read \`${SAMPLE_ROOT}/skills/x/SKILL.md\` first.`), 'the plugin folder is written in');
  assert.ok(!inj.text.includes(os.tmpdir().replace(/\\/g, '/')), 'no temp folder left in the text');
});

test('a tree without sanad-context.js counts CLAUDE.md as it is', () => {
  const dir = tmp('context-cost-plain-');
  write(dir, 'CLAUDE.md', CLAUDE);
  const inj = injectedClaudeMd(folderTree(dir));
  assert.equal(inj.text, CLAUDE);
  assert.equal(inj.parts, 1);
});

test('rows: session, each agent with CLAUDE.md, skills alone and with links, pages, guides, playbooks, codex', () => {
  const dir = fixture();
  const res = measure({ repo: dir });
  const by = new Map(res.rows.map((r) => [r.key, r]));
  const claude = by.get('claude');
  const style = by.get('style');
  assert.equal(style.chars, 'Plain and short.\n'.length);
  assert.equal(by.get('session').chars, claude.chars + style.chars);
  assert.equal(by.get('session').bytes, claude.bytes + style.bytes);
  const a = by.get('agent:agents/a.md');
  assert.equal(a.chars, claude.chars + ('agent a\n' + 'x'.repeat(40) + '\n').length, 'an agent gets CLAUDE.md again');
  assert.ok(by.has('agent:agents/new.md'));
  assert.ok(!by.has('agent:agents/gone.md'));
  assert.equal(by.get('skill:skills/x/SKILL.md').chars, SKILL_X.length);
  const withLinks = by.get('skill+links:skills/x/SKILL.md');
  assert.equal(withLinks.chars, SKILL_X.length + 'r page\n'.length + 'q page, a bit longer\n'.length + 'z page\n'.length);
  assert.match(withLinks.label, /\+ 3 linked pages$/);
  for (const k of ['page:skills/x/reference/r.md', 'page:skills/y/reference/q.md', 'page:skills/y/z.md',
    'expert:skills/b/experts/e.md', 'playbook:skills/b/playbooks/p.md', 'codexSkill:codex/skills/s/SKILL.md',
    'codexPage:codex/skills/s/notes.md', 'codexAgent:codex/agents/c.toml']) assert.ok(by.has(k), k);
  assert.ok(!res.rows.some((r) => r.label.includes('README')), 'files outside the plugin text are not rows');
  for (const r of res.rows) assert.equal(r.base, undefined, 'no base column without --base');
});

test('--base: each row gets the base value and the change; new or gone shows —', () => {
  const dir = fixture();
  const res = measure({ repo: dir, base: 'HEAD~1' });
  const by = new Map(res.rows.map((r) => [r.key, r]));
  const a = by.get('agent:agents/a.md');
  assert.equal(a.chars - a.base.chars, 41);
  assert.equal(by.get('claude').base.chars, by.get('claude').chars, 'unchanged CLAUDE.md, same count at the base');
  assert.equal(by.get('agent:agents/new.md').base, null);
  const gone = by.get('agent:agents/gone.md');
  assert.equal(gone.gone, true);
  assert.equal(gone.chars, null);
  const md = toMarkdown(res);
  const line = (label) => md.split('\n').find((l) => l.includes(`| ${label} |`));
  const cols = (l) => l.split(' | ').map((s) => s.replace(/^\| |\s\|$/g, '').trim());
  assert.deepEqual(cols(line('agents/a.md + CLAUDE.md')).slice(4), [String(tokens(a.base.chars)), `+${tokens(a.chars) - tokens(a.base.chars)}`]);
  assert.deepEqual(cols(line('agents/new.md + CLAUDE.md')).slice(4), ['—', '—']);
  const g = cols(line('agents/gone.md + CLAUDE.md'));
  assert.deepEqual([g[2], g[3], g[5]], ['—', '—', '—']);
  assert.equal(g[4], String(tokens(gone.base.chars)));
  assert.deepEqual(cols(line('CLAUDE.md as sanad-context.js injects it (1 part)')).slice(5), ['0']);
});

test('CLI --markdown prints one table and a totals line; a bad ref or argument exits 2', () => {
  const dir = fixture();
  const r = spawnSync(process.execPath, [SCRIPT, '--repo', dir, '--base', 'HEAD~1', '--markdown'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines[0], '| Kind | What | Bytes | ≈Tokens | Base ≈tokens (HEAD~1) | Change |');
  assert.equal(lines[1], '| --- | --- | ---: | ---: | ---: | ---: |');
  assert.equal(lines.filter((l) => l.startsWith('| ---')).length, 1, 'one table');
  assert.match(lines.at(-1), /^Totals: every session ≈[\d,]+ tokens, [\d,]+ bytes \(base ≈[\d,]+, change 0\); every file once ≈[\d,]+ tokens, [\d,]+ bytes, \d+ files \(base ≈[\d,]+, change \+\d+\)\.$/);
  const bad = spawnSync(process.execPath, [SCRIPT, '--repo', dir, '--base', 'no-such-ref'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not a commit/);
  assert.throws(() => parseArgs(['--base', '--markdown']), /needs a value/);
  assert.throws(() => measure({ repo: dir, base: '--output=x' }), /not a git ref/);
});
