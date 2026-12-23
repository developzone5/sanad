// 2026-12-22 (third read of 1.6.5): the saved size record never lowers what is due. (1) A quick lane the owner's setting had
// taken stayed after a newer plan with a query risk was saved, and with a record that held only `{"look":{}}`. (2) The same
// size-up command run twice dropped the risk the plan's function holds, once the code had renamed it. (3) The printed size-up
// command was refused when the plan's own function already holds the query that made the change grow.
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
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-size-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
delete process.env.CLAUDE_CODE_SESSION_ID;

const SCOPE = 'Server/Services/ScopeService.cs';
const service = ({ name = 'CanSee', same = 'return a == b;' } = {}) => ['public class ScopeService', '{', `    public bool ${name}(long id)`, '    {', '        if (User.IsInRole("Admin")) return true;', '        return id > 0;', '    }', '',
  '    public bool IsSame(long a, long b)', '    {', `        ${same}`, '    }', '}', ''].join('\n');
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
  const node = (...a) => { const r = spawnSync(process.execPath, a, { encoding: 'utf8', windowsHide: true }); return { status: r.status, out: r.stdout + r.stderr }; };
  const sanad = (...a) => { const r = node(path.join(scripts, 'sanad.mjs'), ...a); assert.equal(r.status, 0, r.out); return r.out; };
  sanad('start', '--repo', repo, '--notes', notes, '--base', 'main', '--side', 'server', '--', 'node', '--test', 'a.test.mjs');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. The rule holds.\n');
  const file = path.join(notes, 'size.json');
  return {
    repo, notes, git, code, file, node,
    size: (...a) => sanad('size', '--repo', repo, '--notes', notes, '--files', SCOPE, ...a),
    record: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    save: (rec) => fs.writeFileSync(file, JSON.stringify(rec) + '\n'),
    facts: () => readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }) }),
  };
}

test('the quick lane the setting took ends with a saved plan that has a risk, or with a record that is not whole', () => {
  const t = task({ quickUpTo: 'medium' });
  t.size('--names', 'IsSame');
  const whole = t.record();
  assert.equal((t.facts().quick || {}).by, 'setting', 'no risk: the quick lane holds');
  for (const [why, rec] of [
    ['a newer Medium plan with a changed query', { ...whole, tool: 'medium', saved: 'medium', risk: ['query'], look: {} }],
    ['a risk that is no list', { ...whole, risk: 'query' }],
    ['a list that holds something else', { ...whole, risk: [null] }],
    ['only the LOOK lines', { look: {} }],
    ['a size this version does not know', { ...whole, saved: 'smal' }],
  ]) {
    t.save(rec);
    assert.equal(t.facts().quick, null, `the review is back: ${why}`);
  }
  t.save(whole);
  assert.equal((t.facts().quick || {}).by, 'setting');
});

test('a record that names no size does not say which risks the plan has, so the risk reviewer stays', () => {
  const t = task();
  t.save({ look: {} });
  assert.notEqual(planRisk(t.notes, t.repo), null);
  t.save({ saved: 'small', mode: 'plan', look: {} });
  assert.equal(planRisk(t.notes, t.repo), null, 'a whole record that says it has none');
});

test('the same size command run again keeps what was found for the plan, however often', () => {
  const t = task();
  t.size('--names', 'CanSee');
  t.code(service({ name: 'MaySee' }));
  for (let i = 0; i < 3; i++) {
    t.size('--names', 'CanSee', '--up', 'medium', '--fact', FACT);
    assert.deepEqual([t.record().saved, t.record().look], ['medium', LOOK], `run ${i + 1}`);
  }
  t.size('--names', 'CanSee');
  assert.deepEqual(t.record().look, LOOK, 'and with no size-up');
  assert.deepEqual(planRisk(t.notes, t.repo).signals, { access: [SCOPE] });
  // Other names are another plan: its own lines only.
  t.size('--names', 'IsSame');
  assert.deepEqual(t.record().look, {});
});

test('the printed size-up command runs when the plan\'s own function already holds what made the change grow', () => {
  const t = task();
  t.size('--names', 'IsSame');
  assert.equal(t.record().saved, 'small');
  t.code(service({ same: 'return _db.Orders.Where(o => o.Id == a).Any(o => o.Parent == b);' }));
  const line = fixLines([{ name: 'size', code: 1, out: 'SIZE GREW: small → medium. Add before review: a' }], { repo: t.repo, base: 'main', notes: t.notes })[0];
  const args = /: node (\S+sanad\.mjs) size .* --up (\w+) --fact "<[^>]*>" --names (\S+);/.exec(line);
  assert.ok(args, line);
  const run = (...a) => t.node(args[1], 'size', '--repo', t.repo, '--notes', t.notes, '--files', SCOPE, '--names', args[3], ...a);
  const r = run('--up', args[2], '--fact', FACT);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^SIZE UP: small → medium — the size check says so too now; the fact given: the export reads the same rule$/m);
  assert.deepEqual([t.record().saved, t.record().risk, t.record().up], ['medium', ['query'], { to: 'medium', fact: FACT }]);
  // Nothing grows any more: a size up to what is saved is refused, as before, and so is one with no fact.
  assert.equal(run('--up', 'small', '--fact', FACT).status, 2);
  assert.equal(run('--up', 'big').status, 2);
  assert.equal(t.record().saved, 'medium');
});
