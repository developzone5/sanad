// 2026-12-22 (second read of 1.6.5): the saved size record never lowers what is due. (1) A Small plan with an access rule in
// a named function grew to Medium by the printed size-up command, which had no --names: the new record held no LOOK line, so
// the risk reviewer was gone. (2) With a damaged size record, a quick lane the owner's setting had taken earlier stayed, and
// skipped every reviewer.
// The real sanad.mjs in child processes, on temp repositories, notes folders and state folders of this test's own.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFacts } from '../scripts/sanad.mjs';
import { planRisk } from '../scripts/review-brief.mjs';
import { fixLines } from '../scripts/pre-review.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-size-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
delete process.env.CLAUDE_CODE_SESSION_ID;

const SCOPE = 'Server/Services/ScopeService.cs';
const service = (name = 'CanSee') => ['public class ScopeService', '{', `    public bool ${name}(long id)`, '    {', '        if (User.IsInRole("Admin")) return true;', '        return id > 0;', '    }', '',
  '    public bool IsSame(long a, long b)', '    {', '        return a == b;', '    }', '}', ''].join('\n');
const LOOK = { access: [SCOPE + ':CanSee'] };
const FACT = 'the export reads the same rule';
let n = 0;

function task({ quickUpTo = '' } = {}) {
  const dir = path.join(root, `case-${++n}`), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(repo, 'Server', 'Services'), { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const code = (text) => fs.writeFileSync(path.join(repo, SCOPE), text);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  if (quickUpTo) git('config', 'sanad.quickUpTo', quickUpTo);
  code(service()); git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  const sanad = (...a) => { const r = spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), ...a], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  sanad('start', '--repo', repo, '--notes', notes, '--base', 'main', '--side', 'server', '--', 'node', '--test', 'a.test.mjs');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. The rule holds.\n');
  const file = path.join(notes, 'size.json');
  return {
    repo, notes, git, code, file,
    size: (...a) => sanad('size', '--repo', repo, '--notes', notes, '--files', SCOPE, ...a),
    record: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    facts: () => readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }) }),
  };
}

test('a size up with no --names keeps the names and the LOOK lines of the plan, so the risk reviewer stays', () => {
  const t = task();
  t.size('--names', 'CanSee');
  assert.deepEqual([t.record().saved, t.record().look], ['small', LOOK]);
  t.size('--up', 'medium', '--fact', FACT);
  assert.deepEqual([t.record().saved, t.record().names, t.record().look], ['medium', ['CanSee'], LOOK]);
  assert.deepEqual(planRisk(t.notes, t.repo).signals, { access: [SCOPE] });
});

test('a size that grows keeps the LOOK lines too when the code renamed the function, or other names are given', () => {
  const t = task();
  t.size('--names', 'CanSee');
  t.code(service('MaySee'));
  t.size('--up', 'medium', '--fact', FACT);
  assert.deepEqual(t.record().look, LOOK, 'renamed: the size check finds nothing by the old name');
  const u = task();
  u.size('--names', 'CanSee');
  u.size('--names', 'IsSame', '--up', 'medium', '--fact', FACT);
  assert.deepEqual(u.record().look, LOOK, 'other names');
  // The same size sized again with names of its own is a new plan, as before. 2026-12-22 (third read of 1.6.5): the names
  // are other ones here: this line repeated the command above, and the same plan twice now keeps what was found for it.
  u.size('--names', 'IsSame,ScopeService', '--up', 'medium', '--fact', FACT);
  assert.deepEqual(u.record().look, {});
});

test('a damaged record saved again with no names still does not say which risks the plan has', () => {
  const t = task();
  t.size('--names', 'CanSee');
  fs.writeFileSync(t.file, '{"saved": "sm');
  t.size();
  assert.notEqual(planRisk(t.notes, t.repo), null, 'the risk reviewer stays');
  t.size('--names', 'IsSame');
  assert.equal(planRisk(t.notes, t.repo), null, 'sized again with its names: the record says it has none');
});

test('the printed size-up command names the functions the plan was sized with', () => {
  const t = task();
  const line = () => fixLines([{ name: 'size', code: 1, out: 'SIZE GREW: small → medium. Add before review: a' }], { repo: t.repo, base: 'main', notes: t.notes })[0];
  assert.match(line(), / --up medium --fact "<the fact the size check missed>" --names <the planned names>;/);
  t.size('--names', 'CanSee,IsSame');
  assert.match(line(), / --up medium --fact "<the fact the size check missed>" --names CanSee,IsSame;/);
});

test('a damaged or missing size record ends the quick lane the setting took, and a damaged one asks for the size again', () => {
  const t = task({ quickUpTo: 'small' });
  t.size('--names', 'IsSame');
  const whole = fs.readFileSync(t.file, 'utf8');
  assert.equal((t.facts().quick || {}).by, 'setting', 'no risk: the quick lane holds');
  for (const text of ['{"saved": "sm', '', '[]', '{}', '0']) {
    fs.writeFileSync(t.file, text);
    const f = t.facts();
    assert.equal(f.quick, null, `the review is back: ${text}`);
    assert.equal(f.has.size, false, `the size step is due again: ${text}`);
  }
  fs.rmSync(t.file);
  assert.equal(t.facts().quick, null, 'no record at all');
  fs.writeFileSync(t.file, whole);
  assert.equal((t.facts().quick || {}).by, 'setting');
  // The owner's own "go quick" words are his: no record is asked for them.
  fs.writeFileSync(path.join(t.notes, 'quick.json'), JSON.stringify({ words: 'go quick', at: new Date().toISOString() }));
  fs.rmSync(t.file);
  assert.equal(t.facts().quick.words, 'go quick');
});
