import './safe-env.mjs';
// 2026-12-21 (owner, 1.6.5 item 4, as corrected): "Only a signal whose size is big (access, money, concurrency, files or URLs,
// schema by content) becomes LOOK-only when it is found only in a named function's body. Medium signals (database query
// shape, the shared API contract, a server entry and the others) size the plan exactly as on main, so a planned query still
// gets its Database optimizer seat before code. A big LOOK signal adds the risk-files seat to the first review on Small as
// well as on Medium." The LOOK lines also go into the second look's brief as questions, and the diff check before the first
// review still grows the size when a changed line holds the signal (SIZE GREW, as today).
// The fixture has the shape of the trial that sized Big at the plan and medium once the code was written: a DTO and a page
// type (the shared API contract by their paths), server and page code together, and two named server functions whose
// unchanged bodies hold a query and an access rule (a current-user filter).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sizeTask } from '../scripts/size-check.mjs';
import * as sizeCheck from '../scripts/size-check.mjs';
import * as reviewBrief from '../scripts/review-brief.mjs';
import { readPins } from '../scripts/notes-dir.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-size-look-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The other engine is Codex in these plans (a stub on PATH, never run, and an empty Codex home), as review-brief's tests do.
{
  const bin = path.join(root, 'codex-bin'), home = path.join(root, 'codex-home');
  fs.mkdirSync(bin); fs.mkdirSync(home);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  process.env[key] = bin + path.delimiter + (process.env[key] || '');
  process.env.SANAD_CODEX_HOME = home;
}
const node = (tool, ...args) => spawnSync(process.execPath, [path.join(scripts, tool), ...args], { encoding: 'utf8', windowsHide: true, timeout: 120000 });

const DTO = 'Server/Application/DTOs/Lists/MyListDto.cs';
const LIST = 'Server/Infrastructure/Services/ListService.cs';
const SCOPE = 'Server/Infrastructure/Services/ScopeService.cs';
const TYPES = 'web/src/types/my-list.ts';
const PAGE = 'web/src/pages/MyListPage.tsx';
const PLANNED = [DTO, LIST, SCOPE, TYPES, PAGE];
const NAMES = ['GetMyListAsync', 'MyListDto', 'ApplyScope', 'IsSectionOf'];
const scope = (rule = '', same = 'return a == b;') => [
  'public class ScopeService',
  '{',
  '    private readonly AppDbContext _context;',
  '    private readonly ICurrentUserService _currentUser;',
  '',
  '    public IQueryable<Exam> ApplyScope(IQueryable<Exam> q)',
  '    {',
  '        if (_currentUser.Role == "Teacher") return q.Where(e => e.TeacherId == _currentUser.UserId);',
  ...(rule ? [rule] : []),
  '        return q;',
  '    }',
  '',
  '    public bool IsSectionOf(long a, long b)',
  '    {',
  `        ${same}`,
  '    }',
  '',
  '    public bool CanSee(long id)',
  '    {',
  '        if (User.IsInRole("Admin")) return true;',
  '        return id > 0;',
  '    }',
  '}',
  '',
].join('\n');
const FILES = {
  [DTO]: 'public class MyListDto\n{\n    public long Id { get; set; }\n}\n',
  [LIST]: [
    'public class ListService',
    '{',
    '    private readonly AppDbContext _context;',
    '',
    '    public async Task<List<MyListDto>> GetMyListAsync(long userId)',
    '    {',
    '        return await _context.Sections.Where(s => s.TeacherId == userId).Select(s => new MyListDto { Id = s.Id }).ToListAsync();',
    '    }',
    '}',
    '',
  ].join('\n'),
  [SCOPE]: scope(),
  'Server/Api/ExamsController.cs': 'public class ExamsController\n{\n    public object List(IQueryable<Exam> q) => _scope.ApplyScope(q);\n    public object Mine(long id) => _lists.GetMyListAsync(id);\n}\n',
  [TYPES]: 'export interface MyList {\n  id: number;\n}\n',
  [PAGE]: 'export function MyListPage() {\n  return null;\n}\n',
};

let n = 0;
function repoWith(task = {}) {
  const repo = path.join(root, `repo-${++n}`);
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (files) => { for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); } };
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write(FILES); git('add', '-A'); git('commit', '-qm', 'base');
  if (Object.keys(task).length) { git('checkout', '-q', '-b', 'task'); write(task); git('add', '-A'); git('commit', '-qm', 'task'); }
  return { repo, git };
}

// A notes folder for a first review round: the ticket files, a saved plan (size.json, size.txt) and a closed places list.
function notesFor(repo, { size, files, names, placeNames }) {
  const notes = path.join(root, `notes-rb-${++n}`);
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'ticket.md'), 'The rule holds.\n');
  fs.writeFileSync(path.join(notes, 'lines.md'), '- The rule holds.\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] the rule holds\n');
  fs.writeFileSync(path.join(notes, 'none.md'), '');
  // The record as `sanad.mjs size` writes it: the plan's LOOK lines by repository path (Codex review of 1.6.5, finding 5).
  const look = sizeTask({ repo, files, names }).lookAt;
  fs.writeFileSync(path.join(notes, 'size.json'), JSON.stringify({ tool: size, saved: size, mode: 'plan', files, names, look, at: '2026-12-21T06:53:10.000Z' }, null, 2) + '\n');
  fs.writeFileSync(path.join(notes, 'size.txt'), size + '\n');
  const places = path.join(notes, 'places.md');
  assert.equal(node('places.mjs', '--repo', repo, '--names', placeNames, '--out', places).status, 0);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  return notes;
}
const firstRound = (repo, notes) => node('review-brief.mjs', '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), '--pin', '--engine', 'claude');
const fileLine = (file, labels) => new RegExp('^- ' + file.replace(/[.]/g, '\\.') + ' — ' + labels + '$', 'm');

test('plan, the trial shape: medium by the query, the contract and both sides; the access rule in a named body is a LOOK line, not Big', () => {
  const { repo } = repoWith();
  const r = sizeTask({ repo, files: PLANNED, names: NAMES });
  assert.equal(r.size, 'medium', 'the trial\'s plan sized Big on the access rule in a named body: ' + JSON.stringify(r.signals));
  assert.deepEqual(Object.keys(r.signals).sort(), ['bothSides', 'contract', 'query'], JSON.stringify(r.signals));
  assert.deepEqual(r.signals.contract, ['MyListDto.cs', 'my-list.ts'], 'the shared API contract by the two paths');
  assert.deepEqual(r.signals.query, ['ListService.cs:GetMyListAsync', 'ScopeService.cs:ApplyScope'], 'a medium signal in a named body still sizes the plan');
  assert.equal(r.signals.access, undefined, JSON.stringify(r.signals));
  assert.deepEqual(r.look, { access: ['ScopeService.cs:ApplyScope'] }, JSON.stringify(r.look));
  assert.match(r.roles.join('; '), /\+ Database expert/, 'the planned query keeps its database seat before code');
  assert.doesNotMatch(r.roles.join('; '), /boss \+ expert panel/, 'no panel before code for a medium plan');
  const out = node('size-check.mjs', '--repo', repo, '--files', PLANNED.join(','), '--names', NAMES.join(','));
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^SIZE: medium \(plan\) — the shared API contract \(MyListDto\.cs, my-list\.ts\); database query shape \(ListService\.cs:GetMyListAsync, ScopeService\.cs:ApplyScope\); server and page code in one change/m, out.stdout);
  assert.match(out.stdout, /^ {2}LOOK \(not sized: .*server access rules \(ScopeService\.cs:ApplyScope\)/m, out.stdout);
  // planLook gives the same LOOK lines with no caller search, by repository path, for the second look.
  assert.equal(typeof sizeCheck.planLook, 'function', 'size-check.mjs exports planLook');
  assert.deepEqual(r.lookAt, { access: [SCOPE + ':ApplyScope'] }, JSON.stringify(r.lookAt));
  assert.deepEqual(sizeCheck.planLook({ repo, files: PLANNED, names: NAMES }), r.lookAt);
});

test('plan: a planned query alone still sizes medium, with its database seat, as on main', () => {
  const { repo } = repoWith();
  const r = sizeTask({ repo, files: [LIST], names: ['GetMyListAsync'] });
  assert.equal(r.size, 'medium', JSON.stringify(r.signals));
  assert.deepEqual(r.signals.query, ['ListService.cs:GetMyListAsync']);
  assert.deepEqual(r.look, {}, 'a medium signal is never a LOOK line');
  assert.match(r.roles.join('; '), /\+ Database expert/);
});

test('plan: path and file-name signals, the callers rule and the signals that never size still work as before', () => {
  const callers = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`web/src/u${i}.ts`, "import { roleWord } from './role';\nexport const w = roleWord(1);\n"]));
  const { repo } = repoWith({
    'Server/Migrations/20261221_AddIndex.cs': 'public partial class AddIndex { }\n',
    'Server/Auth/RoleGate.cs': 'public class RoleGate\n{\n    public bool Open() => true;\n}\n',
    'web/src/role.ts': 'export function roleWord(n) {\n  return String(n);\n}\n',
    'web/src/Tabs.tsx': "import { useSearchParams } from 'react-router-dom';\nexport function Tabs() {\n  const [p] = useSearchParams();\n  return p.get('tab');\n}\n",
    ...callers,
  });
  assert.equal(sizeTask({ repo, files: ['Server/Migrations/20261221_AddIndex.cs'], names: ['AddIndex'] }).size, 'big', 'a migration path sizes the plan');
  assert.equal(sizeTask({ repo, files: ['Server/Auth/RoleGate.cs'], names: ['Open'] }).size, 'big', 'an access file name sizes the plan');
  const many = sizeTask({ repo, files: ['web/src/role.ts'], names: ['roleWord'] });
  assert.equal(many.size, 'big', 'more than 10 callers size the plan: ' + JSON.stringify(many.signals));
  assert.deepEqual(sizeTask({ repo, files: ['web/src/Tabs.tsx'], names: ['Tabs'] }).signals.clientState, ['Tabs.tsx:Tabs'], 'a lens that never sizes stays a plan signal');
});

test('the diff check before the first review still grows the size when a changed line holds the signal (SIZE GREW), and not when it does not', () => {
  const grew = repoWith({ [SCOPE]: scope('        if (_currentUser.Role == "Admin") return q;') });
  const out = node('size-check.mjs', '--repo', grew.repo, '--base', 'main', '--was', 'medium');
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stdout, /^SIZE: big \(diff\) — .*server access rules \(ScopeService\.cs\)/m, out.stdout);
  assert.match(out.stdout, /^SIZE GREW: medium → big\. Add before review: /m, out.stdout);
  const same = repoWith({ [SCOPE]: scope('', 'return a == b && a > 0;') });
  const quiet = node('size-check.mjs', '--repo', same.repo, '--base', 'main', '--was', 'medium');
  assert.equal(quiet.status, 0, 'a changed line with no signal in the same function does not grow it: ' + quiet.stdout + quiet.stderr);
  assert.doesNotMatch(quiet.stdout, /SIZE GREW/);
  assert.doesNotMatch(quiet.stdout, /server access rules/, quiet.stdout);
});

test('the second look\'s brief asks each big LOOK line as a question, and no medium one', () => {
  const { repo } = repoWith();
  const notes = path.join(root, `notes-sib-${++n}`);
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'lines.md'), '# Lines\n\nT1. A teacher sees only the lists of their own sections.\n');
  assert.equal(node('places.mjs', '--repo', repo, '--names', 'ApplyScope,GetMyListAsync', '--out', path.join(notes, 'places.md')).status, 0);
  const b = node('siblings.mjs', '--brief', '--notes', notes, '--repo', repo);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  const brief = fs.readFileSync(path.join(notes, 'siblings-brief.md'), 'utf8');
  assert.match(brief, /^## Risk in the code the change reads \(LOOK\) — questions$/m, brief);
  assert.match(brief, /^- LOOK: server access rules in Server\/Infrastructure\/Services\/ScopeService\.cs:ApplyScope — does this ticket need to change that part, or does its rule reach it\? If yes, write a SIBLING line for that place\.$/m, brief);
  assert.doesNotMatch(brief, /^- LOOK: database query shape/m, 'a query sizes the plan; it is no question here');
  assert.match(b.stdout, / · 1 LOOK question\(s\)/, b.stdout);
});

test('a big LOOK line adds the risk-files seat to the first review of a Medium task, with its file and question', () => {
  assert.equal(typeof reviewBrief.planRisk, 'function', 'review-brief.mjs exports planRisk');
  const look = { signals: { access: [SCOPE] }, line: 'x' };
  assert.deepEqual(reviewBrief.reviewSeats('medium', 'claude', { look }), ['fresh eyes', 'risk files', 'other engine']);
  assert.deepEqual(reviewBrief.reviewSeats('medium', 'claude'), ['fresh eyes', 'other engine'], 'no LOOK line: the two reviews of today');
  assert.deepEqual(reviewBrief.reviewSeats('tiny', 'claude', { look }), ['fresh eyes', 'other engine'], 'a text-only change gets no risk seat');
  // The whole first round: the task changes the DTO only (medium by its path), and its plan had the access LOOK line.
  const { repo } = repoWith({ [DTO]: 'public class MyListDto\n{\n    public long Id { get; set; }\n    public string Name { get; set; } = "";\n}\n' });
  const notes = notesFor(repo, { size: 'medium', files: PLANNED, names: NAMES, placeNames: 'MyListDto' });
  const risk = reviewBrief.planRisk(notes, repo);
  assert.deepEqual(risk.signals, { access: [SCOPE] }, 'the big LOOK file by its planned path; the query sized the plan: ' + JSON.stringify(risk));
  const r = firstRound(repo, notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^LOOK: the plan's LOOK lines add the risk files seat to this first medium round /m, r.stdout);
  assert.deepEqual(readPins(notes)[0].seats, ['fresh eyes', 'risk files', 'other engine']);
  const launch = fs.readFileSync(path.join(notes, 'launch.md'), 'utf8');
  assert.match(launch, /^## Risk files \(Claude\) — Agent sanad:independent-reviewer/m, launch);
  assert.match(launch, fileLine(SCOPE, 'server access rules'), launch);
  assert.match(launch, /^LOOK at the plan \(not sized: .*server access rules \(Server\/Infrastructure\/Services\/ScopeService\.cs:ApplyScope\)/m, launch);
  assert.match(launch, /^## Fresh eyes \(Codex\)/m, 'the two reviews stay: ' + launch);
});

test('a big LOOK line adds the risk-files seat to the first review of a Small task too', () => {
  assert.deepEqual(reviewBrief.reviewSeats('small', 'claude', { look: { signals: { access: [SCOPE] }, line: 'x' } }), ['fresh eyes', 'risk files', 'other engine']);
  // A small plan (one server file, one named function with an access rule in its body) and a small change beside it.
  const { repo } = repoWith({ [SCOPE]: scope('', 'return a == b && a > 0;') });
  const plan = sizeTask({ repo, files: [SCOPE], names: ['IsSectionOf', 'CanSee'] });
  assert.equal(plan.size, 'small', JSON.stringify(plan.signals));
  assert.deepEqual(plan.look, { access: ['ScopeService.cs:CanSee'] });
  const notes = notesFor(repo, { size: 'small', files: [SCOPE], names: ['IsSectionOf', 'CanSee'], placeNames: 'IsSectionOf' });
  const r = firstRound(repo, notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^LOOK: the plan's LOOK lines add the risk files seat to this first small round /m, r.stdout);
  assert.deepEqual(readPins(notes)[0].seats, ['fresh eyes', 'risk files', 'other engine']);
  const launch = fs.readFileSync(path.join(notes, 'launch.md'), 'utf8');
  assert.match(launch, /^## Risk files \(Claude\) — Agent sanad:independent-reviewer/m, launch);
  assert.match(launch, fileLine(SCOPE, 'server access rules'), launch);
  assert.match(launch, /^LOOK at the plan \(not sized: .*server access rules \(Server\/Infrastructure\/Services\/ScopeService\.cs:CanSee\)/m, launch);
});
