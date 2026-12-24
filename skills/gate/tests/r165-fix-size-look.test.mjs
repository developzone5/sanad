// 2026-12-21 (Codex review of 1.6.5, findings 4 to 9 and 20): the size check's LOOK lines and the reviewers they owe. The
// owner's rule (1.6.5 item 4, corrected): "Only a signal whose size is big (access, money, concurrency, files or URLs, schema
// by content) becomes LOOK-only when it is found only in a named function's body. … A big LOOK signal adds the risk-files seat
// to the first review on Small as well as on Medium." The plan's LOOK lines are saved with the size (size.json `look`, by
// repository path) and read from there; a record that does not say is read as if it had one.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sizeTask } from '../scripts/size-check.mjs';
import { readFacts, trustedFacts } from '../scripts/sanad.mjs';
import { planRisk } from '../scripts/review-brief.mjs';
import { lookOf } from '../scripts/siblings.mjs';
import { parsePlaces } from '../scripts/places.mjs';
import { readPins, addPin } from '../scripts/notes-dir.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-fix-size-look-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The other engine is Codex in these plans (a stub on PATH, never run, and an empty Codex home), as r165-size-look does.
{
  const bin = path.join(root, 'codex-bin'), home = path.join(root, 'codex-home');
  fs.mkdirSync(bin); fs.mkdirSync(home);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  process.env[key] = bin + path.delimiter + (process.env[key] || '');
  process.env.SANAD_CODEX_HOME = home;
}
delete process.env.CLAUDE_CODE_SESSION_ID;
const node = (tool, ...args) => { const r = spawnSync(process.execPath, [path.join(scripts, tool), ...args], { encoding: 'utf8', windowsHide: true, timeout: 120000 }); return { status: r.status, out: (r.stdout || '') + (r.stderr || '') }; };

const SCOPE = 'Server/Services/ScopeService.cs';
/** A C# service: an access rule in the body of one method (`name`), and a method with no risk beside it. */
const service = (type, name = 'CanSee', same = 'return a == b;') => [
  `public class ${type}`, '{',
  `    public bool ${name}(long id)`, '    {', '        if (User.IsInRole("Admin")) return true;', '        return id > 0;', '    }', '',
  '    public bool IsSame(long a, long b)', '    {', `        ${same}`, '    }', '}', '',
].join('\n');
const PLAIN = ['public class Service', '{', '    public bool IsSame(long a, long b)', '    {', '        return a == b;', '    }', '}', ''].join('\n');

let n = 0;
/** A repository on branch `task` with `files` committed on main, and a started Sanad task. */
function taskWith(files, { sw = {} } = {}) {
  const dir = path.join(root, `case-${++n}`), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (all) => { for (const [name, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); } };
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  for (const [k, v] of Object.entries(sw)) git('config', k, v);
  write(files); git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  const started = node('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--base', 'main', '--side', 'server', '--', 'node', '--test', 'a.test.mjs');
  assert.ok(fs.existsSync(path.join(notes, 'task.json')), started.out);
  fs.writeFileSync(path.join(notes, 'ticket.md'), 'The rule holds.\n');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. The rule holds.\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] the rule holds\n');
  fs.writeFileSync(path.join(notes, 'none.md'), '');
  const size = (planned, names) => { const r = node('sanad.mjs', 'size', '--repo', repo, '--notes', notes, '--files', planned.join(','), '--names', names.join(',')); assert.equal(r.status, 0, r.out); return r.out; };
  const commit = (all) => { write(all); git('add', '-A'); git('commit', '-qm', 'task'); };
  const recordFile = path.join(notes, 'size.json');
  const record = () => JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  /** The record as an earlier version saved it: with no LOOK lines. */
  const legacy = () => { const { look, ...old } = record(); fs.writeFileSync(recordFile, JSON.stringify(old, null, 2) + '\n'); };
  const facts = () => readFacts({ repo, notes, sessionNotes: () => ({ known: false, all: [] }), trust: { size: 'small', runs: [], linkedLogs: [] } });
  const firstRound = (names) => {
    const places = path.join(notes, 'places.md');
    const p = node('places.mjs', '--repo', repo, '--names', names, '--out', places);
    assert.equal(p.status, 0, p.out);
    fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
    const r = node('review-brief.mjs', '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), '--pin', '--engine', 'claude');
    assert.equal(r.status, 0, r.out);
    return { out: r.out, seats: readPins(notes)[0].seats, launch: fs.readFileSync(path.join(notes, 'launch.md'), 'utf8') };
  };
  return { repo, notes, git, size, commit, record, legacy, facts, firstRound };
}
const pinWithout = (t) => addPin(t.notes, { kind: 'full', commit: t.git('rev-parse', 'HEAD'), tree: t.git('rev-parse', 'HEAD^{tree}'), mergeBase: t.git('rev-parse', 'main'), seats: ['fresh eyes', 'other engine'], frozen: '' });

test('[finding 4] sanad.quickUpTo = small never takes the quick lane for a Small plan with a big LOOK line', () => {
  const t = taskWith({ [SCOPE]: service('ScopeService') }, { sw: { 'sanad.quickUpTo': 'small' } });
  const out = t.size([SCOPE], ['CanSee']);
  assert.match(out, /^SIZE SAVED: small /m, out);
  assert.equal(fs.existsSync(path.join(t.notes, 'quick.json')), false, 'the setting skipped every reviewer: ' + out);
  assert.match(out, /^LANE: I recommend "go" \(the full lane\) — risk signal: server access rules; the review stays/m, out);
  // Control: with no risk at all the setting still takes the quick lane.
  assert.match(t.size([SCOPE], ['IsSame']), /^LANE: the quick lane, taken by your setting/m);
  assert.equal(fs.existsSync(path.join(t.notes, 'quick.json')), true);
});

test('[finding 4] a quick lane the setting took ends when the saved plan has a big LOOK line, or does not say', () => {
  const t = taskWith({ [SCOPE]: service('ScopeService') }, { sw: { 'sanad.quickUpTo': 'small' } });
  t.size([SCOPE], ['IsSame']);
  t.commit({ [SCOPE]: service('ScopeService', 'CanSee', 'return a == b && a > 0;') });
  assert.equal((t.facts().quick || {}).by, 'setting', 'no risk: the quick lane holds');
  const whole = t.record(), save = (rec) => fs.writeFileSync(path.join(t.notes, 'size.json'), JSON.stringify(rec) + '\n');
  save({ ...whole, look: { access: [SCOPE + ':CanSee'] } });
  assert.equal(t.facts().quick, null, 'the changed line holds no risk, the plan does');
  save(whole); t.legacy();
  assert.equal(t.facts().quick, null, 'a record from before the LOOK lines were saved: the stricter answer');
});

test('[finding 5] a renamed function keeps the risk reviewer: the first review reads the saved LOOK lines', () => {
  const t = taskWith({ [SCOPE]: service('ScopeService') });
  t.size([SCOPE], ['CanSee']);
  t.commit({ [SCOPE]: service('ScopeService', 'MaySee') });
  const r = t.firstRound('MaySee');
  assert.deepEqual(r.seats, ['fresh eyes', 'risk files', 'other engine'], r.out);
  assert.match(r.launch, /^LOOK at the plan \(not sized: .*server access rules \(Server\/Services\/ScopeService\.cs:CanSee\)/m, r.launch);
});

test('[finding 5] a size record with no LOOK lines, or a damaged one, adds the risk reviewer too', () => {
  const t = taskWith({ [SCOPE]: service('ScopeService') });
  t.size([SCOPE], ['IsSame']);
  assert.equal(planRisk(t.notes, t.repo), null, 'a plan that says it has none adds no seat');
  t.legacy();
  t.commit({ [SCOPE]: service('ScopeService', 'CanSee', 'return a == b && a > 0;') });
  const r = t.firstRound('IsSame');
  assert.deepEqual(r.seats, ['fresh eyes', 'risk files', 'other engine'], r.out);
  assert.match(r.launch, /^LOOK at the plan: its saved size record does not say which big risks/m, r.launch);
  for (const [text, why] of [['{"saved": "sm', 'cut short'], ['[]', 'not a record'], [JSON.stringify({ saved: 'small', mode: 'plan', look: { access: 'CanSee' } }), 'LOOK lines of another shape'], [JSON.stringify({ saved: 'small', mode: 'plan', look: { other: [] } }), 'a risk this version does not know']]) {
    fs.writeFileSync(path.join(t.notes, 'size.json'), text);
    assert.notEqual(planRisk(t.notes, t.repo), null, why);
  }
  fs.rmSync(path.join(t.notes, 'size.json'));
  assert.equal(planRisk(t.notes, t.repo), null, 'no saved plan at all: the size\'s own reviews, as before');
});

test('[finding 6] the ready check owes the risk reviewer from the saved plan, whatever the saved round names', async () => {
  const t = taskWith({ [SCOPE]: service('ScopeService') });
  t.size([SCOPE], ['CanSee']);
  t.commit({ [SCOPE]: service('ScopeService', 'CanSee', 'return a == b && a > 0;') });
  pinWithout(t);
  assert.deepEqual((await trustedFacts(t.facts())).seats, ['fresh eyes', 'risk files', 'other engine'], 'the round was saved without the risk seat');
  t.legacy();
  assert.deepEqual((await trustedFacts(t.facts())).seats, ['fresh eyes', 'risk files', 'other engine'], 'a record that does not say');
  t.size([SCOPE], ['IsSame']);
  assert.deepEqual((await trustedFacts(t.facts())).seats, ['fresh eyes', 'other engine'], 'a plan with no LOOK line: the two reviews of today');
});

test('[finding 7] a big risk in the attributes or the signature of a named function sizes the plan; one only in the body is a LOOK line', () => {
  const file = 'Server/Services/Rules.cs';
  const body = ['    {', '        return id > 0;', '    }'], risky = ['    {', '        return User.IsInRole("Admin");', '    }'];
  const { repo } = taskWith({ [file]: PLAIN });
  const plan = (lines) => { fs.writeFileSync(path.join(repo, file), ['public class Rules', '{', ...lines, '}', ''].join('\n')); return sizeTask({ repo, files: [file], names: ['CanSee'] }); };
  for (const [why, lines] of [
    ['an attribute above', ['    [Authorize(Roles = "Admin")]', '    public bool CanSee(long id)', ...body]],
    ['an attribute, the risk in the body too', ['    [Authorize]', '    public bool CanSee(long id)', ...risky]],
    ['a parameter', ['    public bool CanSee(long id, bool isAdmin)', ...body]],
    ['a parameter on its own line', ['    public bool CanSee(', '        long id,', '        bool isAdmin', '    )', ...body]],
    ['a one-line block, whose body is not told apart', ['    public bool CanSee(long id) { return User.IsInRole("Admin"); }']],
  ]) {
    const r = plan(lines);
    assert.equal(r.size, 'big', why + ': ' + JSON.stringify([r.signals, r.look]));
    assert.deepEqual(r.signals.access, ['Rules.cs:CanSee'], why);
  }
  // Controls, the owner's rule: found only in the body, the risk does not size the plan.
  for (const [why, lines] of [
    ['a block body', ['    public bool CanSee(long id)', ...risky]],
    ['a block body under a harmless attribute', ['    [Obsolete]', '    public bool CanSee(long id)', ...risky]],
    ['an expression body on the signature\'s line', ['    public bool CanSee(long id) => User.IsInRole("Admin");']],
    ['an expression body on the next line', ['    public bool CanSee(long id) =>', '        User.IsInRole("Admin");']],
  ]) {
    const r = plan(lines);
    assert.equal(r.size, 'small', why + ': ' + JSON.stringify(r.signals));
    assert.deepEqual(r.look, { access: ['Rules.cs:CanSee'] }, why);
  }
});

test('[finding 8] two planned files of one name: the risk reviewer gets the one that holds the risky function', () => {
  const t = taskWith({ 'Server/A/Service.cs': PLAIN, 'Server/B/Service.cs': service('Service') });
  t.size(['Server/A/Service.cs', 'Server/B/Service.cs'], ['CanSee']);
  assert.deepEqual(planRisk(t.notes, t.repo).signals, { access: ['Server/B/Service.cs'] });
  assert.deepEqual(t.record().look, { access: ['Server/B/Service.cs:CanSee'] });
});

test('[finding 9] a caller in an Auth folder never removes the planned function\'s question from the second look', () => {
  const t = taskWith({ [SCOPE]: service('ScopeService'), 'Server/Auth/Gate.cs': 'public class Gate\n{\n    public bool Open(long id)\n    {\n        return _scope.CanSee(id);\n    }\n}\n' });
  t.size([SCOPE], ['CanSee']);
  const places = path.join(t.notes, 'places.md');
  assert.equal(node('places.mjs', '--repo', t.repo, '--names', 'CanSee', '--out', places).status, 0);
  const list = parsePlaces(fs.readFileSync(places, 'utf8'));
  assert.ok(list.places.some((p) => p.file === 'Server/Auth/Gate.cs'), 'the caller is a place');
  const asked = lookOf({ notes: t.notes, repo: t.repo, list });
  assert.ok((asked.access || []).some((w) => w.endsWith('ScopeService.cs:CanSee')), 'the access question is gone: ' + JSON.stringify(asked));
  t.legacy();
  assert.deepEqual(lookOf({ notes: t.notes, repo: t.repo, list }), { access: [SCOPE + ':CanSee'] }, 'an old record: its functions are read now');
});

test('[finding 9] on a split task the second look reads the current PR\'s own size record', () => {
  const t = taskWith({ [SCOPE]: service('ScopeService') });
  fs.writeFileSync(path.join(t.notes, 'lines.md'), 'T1. One.\nT2. Two.\n');
  fs.writeFileSync(path.join(t.notes, 'split.json'), JSON.stringify({ prs: 2, current: 2, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-21T10:00:00.000Z' }));
  const rec = { tool: 'small', saved: 'small', mode: 'plan', files: [SCOPE], names: ['CanSee'], at: '2026-12-21T10:00:00.000Z' };
  fs.writeFileSync(path.join(t.notes, 'size-pr2.json'), JSON.stringify({ ...rec, look: { access: [SCOPE + ':CanSee'] }, pr: 2 }));
  fs.writeFileSync(path.join(t.notes, 'size.json'), JSON.stringify({ ...rec, look: { money: ['Server/Other.cs:Pay'] } }));
  assert.deepEqual(lookOf({ notes: t.notes, repo: t.repo, list: { names: [], places: [] } }), { access: [SCOPE + ':CanSee'] }, 'PR 2\'s record, never PR 1\'s');
});

test('[finding 20] loop.md names the risk reviewer a big LOOK line adds, and stays one page', () => {
  const loop = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'loop.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.match((/\*\*Launch\*\*[^\n]*/.exec(loop) || [''])[0], /Big, or a big `LOOK`, adds risk files/);
  assert.ok(Buffer.byteLength(loop) < 14000);
});
