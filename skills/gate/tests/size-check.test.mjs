import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sizeTask } from '../scripts/size-check.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'size-check.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'size-check-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// 2026-11-17: no test here sees this machine's own git settings (an alias, a pager, autocrlf, a default branch name).
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

// A base commit with the given files, then the change on top (committed, or left in the work tree).
function change(baseFiles, changed, { commit = true } = {}) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = files => { for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); } };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write({ 'README.md': 'base\n', ...baseFiles }); git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  write(changed);
  if (commit) { git('add', '-A'); git('commit', '-qm', 'change', '--allow-empty'); }
  return repo;
}
const size = (repo, extra = {}) => sizeTask({ repo, base: 'base', ...extra });

// 2026-11-12: roles() said "no reviewer" for tiny and three reviewers for small, while launch.md starts
// one review for both (user rule 2026-11-11). The roles now say what launch.md really starts.
// 2026-11-28 (owner, batch c task 2): tiny and small get the fresh eyes and the other engine, launched together.
test('docs, tests, texts and styles only are tiny, with two reviews: the fresh eyes and the other engine', () => {
  const r = size(change({}, { 'docs/a.md': 'x\n', 'src/a.test.ts': "it('x', () => {});\n", 'src/locales/en/a.json': '{"a":"b"}\n', 'src/a.css': '.a{}\n' }));
  assert.equal(r.size, 'tiny');
  assert.equal(r.roles[0], 'two reviews together: fresh eyes and the other engine');
});

test('a plain behavior change is small; its changed functions are listed with their callers', () => {
  const page = 'export function Page() {\n  function pick(next) {\n    return next;\n  }\n  return [pick(1), pick(2)];\n}\n';
  const repo = change({ 'src/Page.tsx': page }, { 'src/Page.tsx': page.replace('return next;', 'return next + 1;') });
  const r = size(repo);
  assert.equal(r.size, 'small');
  assert.equal(r.roles[0], 'two reviews together: fresh eyes and the other engine');
  assert.doesNotMatch(r.roles.join(' '), /whole-diff|Codex/, 'a small change gets the two reviews launch.md starts');
  const pick = r.callers.find(c => c.name === 'pick');
  assert.ok(pick, JSON.stringify(r.callers));
  assert.equal(pick.count, 2);
});

test('a change deep in a large component names the component, not a small helper that ended above it', () => {
  const filler = Array.from({ length: 260 }, (_, i) => `      <li key="${i}">{label(${i})}</li>`).join('\n');
  const page = [
    'export default function Panel() {',
    '  const err = (message, id) =>',
    '    message ? <div id={id}>{message}</div> : null;',
    '  return (',
    '    <ul>',
    filler,
    '      <p className="hint">{err("x", "y")}</p>',
    '    </ul>',
    '  );',
    '}',
    '',
  ].join('\n');
  const user = "import Panel from './Panel';\nexport const a = <Panel />;\nexport const b = <Panel />;\n";
  const repo = change({ 'src/Panel.tsx': page, 'src/Use.tsx': user }, { 'src/Panel.tsx': page.replace('className="hint"', 'className="hint is-shown"') });
  const r = size(repo);
  assert.deepEqual(r.callers.map(c => c.name), ['Panel'], JSON.stringify(r.callers));
  // 2026-11-12 (audit C19): the import line is not a caller (this test counted it: ">= 3").
  assert.equal(r.callers[0].count, 2, 'the two uses');
  assert.equal(r.size, 'small');
});

test('a C# method with its brace on the next line is the enclosing function', () => {
  const svc = 'public class S\n{\n    public int Total(int a)\n    {\n        var x = a;\n        return x;\n    }\n}\n';
  const r = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('return x;', 'return x + 1;') }));
  assert.ok(r.callers.some(c => c.name === 'Total'), JSON.stringify(r.callers));
});

// 2026-11-13: a C# method whose parameters run over several lines (as CSharpier writes a long signature)
// was not found around a changed body line, so its callers were not counted and the size came out too low.
test('C#: a method whose signature runs over several lines is the enclosing function of a changed body line', () => {
  const controller = (signature) => [
    'public class HomeworkController : ControllerBase',
    '{',
    '    private readonly IHomeworkService _homework;',
    '',
    '    [HttpPost("{id:long}/publish")]',
    '    [ProducesResponseType(typeof(PublishResult), StatusCodes.Status200OK)]',
    ...signature,
    '    {',
    '        var result = await _homework.PublishAsync(id, request.At, ct);',
    '        return Ok(result);',
    '    }',
    '}',
    '',
  ].join('\n');
  const caller = 'public class HomeworkJobs\n{\n    private readonly HomeworkController _c;\n    public async Task Run(CancellationToken ct)\n    {\n        await _c.PublishNow(1, new PublishRequest(), ct);\n        await _c.PublishNow(2, new PublishRequest(), ct);\n    }\n}\n';
  const forms = {
    'parameters on their own lines, ")" alone (CSharpier)': ['    public async Task<IActionResult> PublishNow(', '        long id,', '        [FromBody] PublishRequest request,', '        CancellationToken ct', '    )'],
    'the last parameter closes the list': ['    public async Task<IActionResult> PublishNow(', '        long id,', '        [FromBody] PublishRequest request,', '        CancellationToken ct)'],
  };
  for (const [form, signature] of Object.entries(forms)) {
    const text = controller(signature);
    const r = size(change({ 'Api/Controllers/HomeworkController.cs': text, 'Api/Jobs/HomeworkJobs.cs': caller }, { 'Api/Controllers/HomeworkController.cs': text.replace('return Ok(result);', 'return Ok(result with { Shown = true });') }));
    const row = r.callers.find(c => c.name === 'PublishNow');
    assert.ok(row, `${form}: ` + JSON.stringify(r.callers));
    assert.equal(row.count, 2, form);
  }
});

test('C#: an expression-bodied method over several lines, and a changed attribute above a method, name that method', () => {
  const rules = [
    'public static class DueRules',
    '{',
    '    public static bool IsPastDue(',
    '        DateTime? dueAt,',
    '        DateTime nowUtc',
    '    ) =>',
    '        dueAt != null',
    '        && dueAt < nowUtc;',
    '',
    '    public static DateTime Shift(DateTime at, int minutes) => Clock.Round(at)',
    '        .AddMinutes(minutes);',
    '',
    '    [Obsolete("Use IsPastDue")]',
    '    public static bool Late(DateTime? dueAt, DateTime nowUtc)',
    '    {',
    '        return IsPastDue(dueAt, nowUtc);',
    '    }',
    '}',
    '',
  ].join('\n');
  const user = 'public class Report\n{\n    public bool A(DateTime? d) => DueRules.IsPastDue(d, DateTime.UtcNow) && DueRules.Late(d, DateTime.UtcNow);\n    public DateTime B(DateTime d) => DueRules.Shift(d, 1);\n}\n';
  const base = { 'Api/Rules/DueRules.cs': rules, 'Api/Report.cs': user };
  const named = (changed) => size(change(base, { 'Api/Rules/DueRules.cs': changed })).callers.map(c => c.name);
  assert.ok(named(rules.replace('&& dueAt < nowUtc;', '&& dueAt <= nowUtc;')).includes('IsPastDue'), 'a line of a multi-line expression body');
  assert.ok(named(rules.replace('.AddMinutes(minutes);', '.AddMinutes(minutes + 1);')).includes('Shift'), 'the next line of an expression body that calls a method on its first line');
  assert.ok(named(rules.replace('[Obsolete("Use IsPastDue")]', '[Obsolete("Use DueRules.IsPastDue")]')).includes('Late'), 'a changed attribute line names the method under it');
});

test('a local function counts only its own file; an exported one counts every file', () => {
  const a = 'function helper(x) {\n  return x;\n}\nexport function shared(y) {\n  return y;\n}\nhelper(1); shared(1);\n';
  const b = "import { shared } from './a';\nfunction helper() {}\nhelper(); shared(2); shared(3);\n";
  const repo = change({ 'src/a.ts': a, 'src/b.ts': b }, { 'src/a.ts': a.replace('return x;', 'return x * 2;').replace('return y;', 'return y * 2;') });
  const r = size(repo);
  assert.equal(r.callers.find(c => c.name === 'helper').count, 1, 'b.ts has its own helper');
  assert.ok(r.callers.find(c => c.name === 'shared').count >= 3);
});

test('more than 10 callers of a changed function is big', () => {
  const lib = 'export function formatDate(d) {\n  return d;\n}\n';
  const users = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`src/u${i}.ts`, "import { formatDate } from './lib';\nformatDate(1);\n"]));
  const r = size(change({ 'src/lib.ts': lib, ...users }, { 'src/lib.ts': lib.replace('return d;', 'return String(d);') }));
  assert.equal(r.size, 'big');
  assert.ok(r.signals.callersMany);
});

// 2026-11-09: a two-line exam form change was sized "big": 35 hits of `buildSchema` were other
// pages' own local functions of that name, and some were words in docs.
test('a same-named function in a file that does not import the changed one, and a doc, are not callers', () => {
  const lib = 'export function buildSchema(t) {\n  return t;\n}\n';
  const others = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/page${i}.tsx`, 'function buildSchema() { return 1; }\nexport const x = buildSchema();\n']));
  const user = "import { buildSchema } from './lib';\nexport const s = buildSchema('t');\n";
  const doc = 'buildSchema buildSchema buildSchema buildSchema buildSchema buildSchema buildSchema buildSchema buildSchema buildSchema buildSchema\n';
  const repo = change({ 'src/lib.ts': lib, 'src/user.tsx': user, 'docs/plan.md': doc, ...others }, { 'src/lib.ts': lib.replace('return t;', 'return t + 1;') });
  const r = size(repo);
  const row = r.callers.find(c => c.name === 'buildSchema');
  // 2026-11-12 (audit C19): the import line is not a caller (this test counted it: 2).
  assert.equal(row.count, 1, 'the one use in src/user.tsx: ' + JSON.stringify(row));
  assert.equal(r.signals.callersMany, undefined);
  assert.equal(r.size, 'small');
});

// 2026-11-09 (LRK-839): rewording a JSX comment in a dialog with eleven callers sized a style fix "big".
test('a change to comments only changes no function; a code line in the same place still does', () => {
  const dialog = [
    "export default function Dialog() {",
    "  return (",
    "    <div>",
    "      {/* The tools show under the text",
    "          while the teacher is in it. */}",
    "      <p>text</p>",
    "    </div>",
    "  );",
    "}",
    "",
  ].join('\n');
  const users = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`src/u${i}.tsx`, "import Dialog from './Dialog';\nexport const x = <Dialog />;\n"]));
  const commentOnly = size(change({ 'src/Dialog.tsx': dialog, ...users }, { 'src/Dialog.tsx': dialog.replace('show under the text', 'show above the text').replace('while the teacher is in it.', 'always.') }));
  assert.equal(commentOnly.callers.find(c => c.name === 'Dialog'), undefined, JSON.stringify(commentOnly.callers));
  assert.equal(commentOnly.signals.callersMany, undefined);
  const codeToo = size(change({ 'src/Dialog.tsx': dialog, ...users }, { 'src/Dialog.tsx': dialog.replace('<p>text</p>', '<p>other</p>') }));
  assert.ok(codeToo.signals.callersMany, JSON.stringify(codeToo.callers));
});

test('codeOnly keeps code and empties strings and comments, in one pass', async () => {
  const { codeOnly } = await import('../scripts/size-check.mjs');
  assert.equal(codeOnly('x = "http://a"; // c'), 'x = ""; ');
  assert.equal(codeOnly("t('homework.uploadFile')"), "t('')");
  assert.equal(codeOnly('var n = 1; /* Select */ y'), 'var n = 1;   y');
  assert.equal(codeOnly("<p>Don't</p>; // don't .Where("), "<p>Don't</p>; ", 'a lone apostrophe in code does not hide the comment');
  assert.equal(codeOnly('[Authorize(Roles = "Admin")]'), '[Authorize(Roles = "")]');
  assert.equal(codeOnly('s = "a \\" b"; z'), 's = ""; z', 'an escaped quote stays inside the string');
});

test('codeLines tells comment-only lines from code', async () => {
  const { codeLines } = await import('../scripts/size-check.mjs');
  assert.deepEqual(codeLines('a();\n// c\n/* b\n still */\n{/* x */}\nx = 1; // y\n\n  {/* open\n close */}'),
    [true, false, false, false, false, true, false, false, false]);
});

test('importers through a re-export still count, so many real callers stay big', () => {
  const lib = 'export function formatDate(d) {\n  return d;\n}\n';
  const barrel = "export { formatDate } from './lib';\n";
  const users = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`src/u${i}.ts`, "import { formatDate } from './barrel';\nformatDate(1);\n"]));
  const r = size(change({ 'src/lib.ts': lib, 'src/barrel.ts': barrel, ...users }, { 'src/lib.ts': lib.replace('return d;', 'return String(d);') }));
  assert.ok(r.signals.callersMany, JSON.stringify(r.callers));
  assert.equal(r.size, 'big');
});

test('a migration, server access rules, server file handling and a new package are big, each with its seat', () => {
  const schema = size(change({}, { 'Api/Migrations/20260101_AddX.cs': 'public partial class AddX : Migration { protected override void Up(MigrationBuilder migrationBuilder) { } }\n' }));
  assert.equal(schema.size, 'big');
  assert.match(schema.roles.join(' '), /Database expert/);
  const ctl = 'public class XController {\n  public IActionResult Get() { return Ok(); }\n}\n';
  const access = size(change({ 'Api/XController.cs': ctl }, { 'Api/XController.cs': ctl.replace('public IActionResult', '[Authorize(Roles = "Admin")]\n  public IActionResult') }));
  assert.equal(access.size, 'big');
  assert.match(access.roles.join(' '), /Security auditor/);
  const svc = 'public class FileService {\n  public void Save() { }\n}\n';
  const files = size(change({ 'Api/FileService.cs': svc }, { 'Api/FileService.cs': svc.replace('Save() { }', 'Save(IFormFile file) { var p = Path.Combine(root, file.FileName); }') }));
  assert.equal(files.size, 'big');
  const dep = size(change({ 'package.json': '{\n  "dependencies": {\n    "react": "19.0.0"\n  }\n}\n' }, { 'package.json': '{\n  "dependencies": {\n    "react": "19.0.0",\n    "left-pad": "1.3.0"\n  }\n}\n' }));
  assert.equal(dep.size, 'big');
  assert.match(dep.roles.join(' '), /user approval/);
});

test('a query change is medium with a database seat only where a database is used', () => {
  const svc = 'public class S {\n  private readonly AppDbContext _context;\n  public object Get() { return _context.Items.ToList(); }\n}\n';
  const q = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('_context.Items.ToList()', '_context.Items.Where(i => i.Active).OrderBy(i => i.Id).ToList()') }));
  assert.equal(q.size, 'medium');
  // 2026-11-12 (three sizes, user-approved): Medium gets ONE review with the full brief; the boss and the
  // full round are for Big. 2026-11-25 (owner): Medium adds the other engine's review, launched together.
  assert.equal(q.roles[0], 'two reviews together: fresh eyes (full brief) and the other engine');
  assert.match(q.roles.join(' '), /Database expert/);
  assert.doesNotMatch(q.roles.join(' '), /boss|whole-diff|risk reviewer/, 'the boss and the full round are for big');
  const mem = 'public class M {\n  public int Get(List<int> xs) { return xs.Count; }\n}\n';
  assert.equal(size(change({ 'Api/M.cs': mem }, { 'Api/M.cs': mem.replace('xs.Count', 'xs.Where(x => x > 0).Count()') })).size, 'small', 'in-memory LINQ is not a query');
});

test('a DTO and the client type that mirrors it are the shared contract: medium', () => {
  const r = size(change({ 'Api/DTOs/UserDto.cs': 'public class UserDto { public int Id { get; set; } }\n', 'web/src/types/user.ts': 'export interface User { id: number }\n' },
    { 'Api/DTOs/UserDto.cs': 'public class UserDto { public int Id { get; set; } public string Name { get; set; } }\n', 'web/src/types/user.ts': 'export interface User { id: number; name: string }\n' }));
  assert.equal(r.size, 'medium');
  assert.ok(r.signals.contract.length >= 2);
});

test('Next.js: a server action is medium; middleware with access is big', () => {
  const action = size(change({}, { 'app/actions.ts': "'use server';\nexport async function save(form) {\n  return form;\n}\n" }));
  assert.equal(action.size, 'medium');
  assert.match(action.roles.join(' '), /access check in every new server entry/);
  const mw = size(change({}, { 'middleware.ts': 'export function middleware(req) {\n  if (!req.cookies.get("session")) return Response.redirect("/login");\n}\n' }));
  assert.equal(mw.size, 'big');
});

test('a URL or cache change stays small but adds the Client state checks', () => {
  const page = 'export function List() {\n  function pick(next) {\n    setParams(params => { params.set("tab", next); });\n  }\n  return pick;\n}\n';
  const r = size(change({ 'src/List.tsx': page }, { 'src/List.tsx': page.replace('params.set("tab", next);', 'params.set("tab", next); params.delete("count");') }));
  assert.equal(r.size, 'small');
  assert.ok(r.signals.clientState);
  assert.match(r.roles.join(' '), /Client state checks/);
  const server = 'public class C {\n  public void Go() { }\n}\n';
  assert.ok(!size(change({ 'Api/C.cs': server }, { 'Api/C.cs': server.replace('Go() { }', 'Go() { var queryKey = 1; }') })).signals.clientState, 'server code is not client state');
});

test('UI role gating is medium: the server must check too', () => {
  const nav = 'export const menu = [{ path: "/a", roles: ["Teacher"] }];\n';
  const r = size(change({ 'src/router.tsx': '<RoleGuard allowedRoles={["Admin"]} />\n' }, { 'src/router.tsx': '<RoleGuard allowedRoles={["Admin", "Manager"]} />\n', 'src/nav.ts': nav }));
  assert.equal(r.size, 'medium');
  assert.ok(r.signals.accessUi);
});

test('plan mode sizes the planned files by their paths', () => {
  const repo = change({}, {});
  assert.equal(sizeTask({ repo, files: ['Api/Migrations/20260101_X.cs'] }).size, 'big');
  assert.equal(sizeTask({ repo, files: ['web/src/pages/List.tsx'] }).size, 'small');
  assert.equal(sizeTask({ repo, files: ['web/src/types/user.ts'] }).size, 'medium');
});

// 2026-11-15: a plan that removed four controller actions deleting stored objects by a client key read only the file
// names and sized "small"; the same change measured on its diff sized "big". With --names (the places list names) the
// plan reads each named function whole: the attributes above it, its signature and its body.
const mediaController = [
  'public class QuestionsController : ControllerBase',
  '{',
  '    private readonly IFileStorageService _fileStorage;',
  '',
  '    [HttpGet("{id:long}")]',
  '    public IActionResult Get(long id)',
  '    {',
  '        return Ok(id);',
  '    }',
  '',
  '    public int Pages(int rows, int perPage)',
  '    {',
  '        return (rows + perPage - 1) / perPage;',
  '    }',
  '',
  '    // DELETE /api/questions/{id}/media',
  '    [HttpDelete("{id:long}/media")]',
  '    public async Task<IActionResult> DeleteQuestionMedia(',
  '        long id,',
  '        [FromQuery] string filePath',
  '    )',
  '    {',
  '        var deleted = await _fileStorage.DeleteAsync(filePath);',
  '        return deleted ? Ok() : NotFound();',
  '    }',
  '}',
  '',
].join('\n');
const controllerPath = 'Api/Controllers/QuestionsController.cs';

// 2026-12-21 (owner, 1.6.5 item 4): a big signal a plan reads in a named function is a LOOK line, not the size; a medium one
// (the route attribute: the shared API contract) still sizes it. The diff check grows the size (r165-size-look.test.mjs).
test('plan mode with --names: a named action that deletes a stored object by a client key is medium by its contract, its file handling a LOOK line, named file:Function', () => {
  const repo = change({ [controllerPath]: mediaController }, {});
  assert.equal(sizeTask({ repo, files: [controllerPath] }).size, 'small', 'by file name alone the plan sees no risk');
  const r = sizeTask({ repo, files: [controllerPath], names: ['DeleteQuestionMedia'] });
  assert.equal(r.size, 'medium', JSON.stringify(r.signals));
  assert.equal(r.signals.files, undefined, JSON.stringify(r.signals));
  assert.deepEqual(r.look.files, ['QuestionsController.cs:DeleteQuestionMedia']);
  assert.deepEqual(r.signals.contract, ['QuestionsController.cs:DeleteQuestionMedia'], 'its route attribute is read with it');
  assert.deepEqual(r.read, ['QuestionsController.cs:DeleteQuestionMedia']);
});

test('plan mode with --names: a named action with [HttpDelete("{id}/media")] is the shared API contract', () => {
  const ctl = [
    'public class ThingsController : ControllerBase',
    '{',
    '    /// <summary>Removes the thing\'s media.</summary>',
    '    [HttpDelete("{id}/media")]',
    '    public IActionResult RemoveMedia(long id)',
    '    {',
    '        return NoContent();',
    '    }',
    '}',
    '',
  ].join('\n');
  const repo = change({ 'Api/Controllers/ThingsController.cs': ctl }, {});
  const r = sizeTask({ repo, files: ['Api/Controllers/ThingsController.cs'], names: ['RemoveMedia'] });
  assert.deepEqual(r.signals.contract, ['ThingsController.cs:RemoveMedia'], JSON.stringify(r.signals));
  assert.equal(r.signals.files, undefined);
  assert.equal(r.size, 'medium');
});

test('plan mode with --names: a named method that is pure arithmetic raises nothing; other members of its file are not read', () => {
  const repo = change({ [controllerPath]: mediaController }, {});
  const r = sizeTask({ repo, files: [controllerPath], names: ['Pages'] });
  assert.deepEqual(Object.keys(r.signals), [], 'not the [HttpGet] of the action above it, not the storage call below it: ' + JSON.stringify(r.signals));
  assert.equal(r.size, 'small');
  assert.deepEqual(r.read, ['QuestionsController.cs:Pages']);
});

test('plan mode with --names: a TSX component that reads the URL adds the Client state checks; a sibling component does not', () => {
  const page = [
    "import { useSearchParams } from 'react-router-dom';",
    '',
    'export function QuestionList() {',
    '  const [params] = useSearchParams();',
    "  return <ul data-tab={params.get('tab')} />;",
    '}',
    '',
    'export function Empty() {',
    '  return <p>none</p>;',
    '}',
    '',
  ].join('\n');
  const repo = change({ 'web/src/pages/QuestionList.tsx': page }, {});
  const r = sizeTask({ repo, files: ['web/src/pages/QuestionList.tsx'], names: ['QuestionList'] });
  assert.deepEqual(r.signals.clientState, ['QuestionList.tsx:QuestionList'], JSON.stringify(r.signals));
  assert.equal(r.size, 'small');
  const sibling = sizeTask({ repo, files: ['web/src/pages/QuestionList.tsx'], names: ['Empty'] });
  assert.equal(sibling.signals.clientState, undefined, 'the import line sits in no named function: ' + JSON.stringify(sibling.signals));
});

test('plan mode without --names sizes by name as before and prints the --names hint; with --names it prints what it read', () => {
  const repo = change({ [controllerPath]: mediaController }, {});
  const plain = spawnSync(process.execPath, [script, '--repo', repo, '--files', controllerPath], { encoding: 'utf8', env: process.env });
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^SIZE: small \(plan\) — behavior code with no risk signal$/m, plain.stdout);
  assert.match(plain.stdout, /^ {2}hint: pass --names <the places list names> so the plan reads the code it will change$/m);
  const named = spawnSync(process.execPath, [script, '--repo', repo, '--files', controllerPath, '--names', 'DeleteQuestionMedia,QuestionImage'], { encoding: 'utf8', env: process.env });
  assert.equal(named.status, 0, named.stderr);
  assert.match(named.stdout, /^SIZE: medium \(plan\) — the shared API contract \(QuestionsController\.cs:DeleteQuestionMedia\)$/m, named.stdout);
  assert.match(named.stdout, /^ {2}LOOK \(not sized: .*server file or URL handling \(QuestionsController\.cs:DeleteQuestionMedia\)/m, named.stdout);
  assert.doesNotMatch(named.stdout, /hint:/);
  assert.match(named.stdout, /^ {2}read: QuestionsController\.cs:DeleteQuestionMedia$/m);
  assert.match(named.stdout, /^ {2}not read \(no definition in the planned files\): QuestionImage$/m, 'a field name is listed, not silently dropped');
});

test('--names is a usage error with --base, and when it names nothing', () => {
  const repo = change({ [controllerPath]: mediaController }, {});
  const withBase = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base', '--names', 'DeleteQuestionMedia'], { encoding: 'utf8', env: process.env });
  assert.equal(withBase.status, 2, withBase.stdout + withBase.stderr);
  assert.match(withBase.stderr, /--names goes with --files/);
  assert.match(withBase.stderr, /Usage: .*--names <n1,n2,\.\.\.>/);
  assert.equal(spawnSync(process.execPath, [script, '--repo', repo, '--files', controllerPath, '--names', ' , '], { encoding: 'utf8', env: process.env }).status, 2);
});

// 2026-11-17: before code the plan read each named function whole but did not count who calls it, so a task planned
// small turned big only on its diff (SIZE GREW), when the expert planning step before code was already missed. With
// --names the plan counts the callers of each named function by the rules of a diff: the import path (JS/TS), the
// declaring type (C#).
const dateLib = 'export function formatDate(d) {\n  return d;\n}\n';
const dateUsers = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/u${i}.ts`, "import { formatDate } from './lib';\nexport const day = formatDate(1);\n"]));
const planCli = (repo, ...more) => spawnSync(process.execPath, [script, '--repo', repo, ...more], { encoding: 'utf8', env: process.env });

test('plan mode with --names: a planned JS function with 11 importing callers plans big, with the callers signal and the callers line', () => {
  const repo = change({ 'src/lib.ts': dateLib, ...dateUsers(11) }, {});
  const r = sizeTask({ repo, files: ['src/lib.ts'], names: ['formatDate'] });
  assert.equal(r.size, 'big', JSON.stringify(r.callers));
  assert.deepEqual(r.signals.callersMany, ['lib.ts:formatDate ×11'], 'the hit is named file:Function, as the other hits of a plan');
  assert.match(r.roles.join('; '), /^boss \+ expert panel before code .*\+ Architect/, 'the experts are called before code, not after it');
  const out = planCli(repo, '--files', 'src/lib.ts', '--names', 'formatDate');
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^SIZE: big \(plan\) — a changed function with more than 10 callers \(lib\.ts:formatDate ×11\)$/m, out.stdout);
  assert.match(out.stdout, /^ {2}callers: formatDate ×11 \[src\/u\d+\.ts:2(?:, src\/u\d+\.ts:2){5}\]$/m, 'the line a diff prints: ' + out.stdout);
});

test('plan mode with --names: a planned JS function with 2 importing callers stays small; a same-named local function elsewhere and the import lines are no callers', () => {
  const locals = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/page${i}.ts`, 'function formatDate() { return 1; }\nexport const x = formatDate();\n']));
  const repo = change({ 'src/lib.ts': dateLib, ...dateUsers(2), ...locals }, {});
  const r = sizeTask({ repo, files: ['src/lib.ts'], names: ['formatDate'] });
  assert.equal(r.callers.length, 1, JSON.stringify(r.callers));
  assert.equal(r.callers[0].count, 2, 'one call in each of the two importers: ' + JSON.stringify(r.callers[0]));
  assert.deepEqual([...r.callers[0].where].sort(), ['src/u0.ts:2', 'src/u1.ts:2']);
  assert.equal(r.signals.callersMany, undefined);
  assert.equal(r.size, 'small');
  const out = planCli(repo, '--files', 'src/lib.ts', '--names', 'formatDate');
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^SIZE: small \(plan\) — behavior code with no risk signal$/m, out.stdout);
  assert.match(out.stdout, /^ {2}callers: formatDate ×2 \[src\/u[01]\.ts:2, src\/u[01]\.ts:2\]$/m, out.stdout);
  const dotted = sizeTask({ repo, files: ['./src/lib.ts'], names: ['formatDate'] });
  assert.equal(dotted.callers.length && dotted.callers[0].count, 2, 'a planned path written ./src/lib.ts is the same file: ' + JSON.stringify(dotted.callers));
});

test('plan mode with --names: a planned C# method is counted by its declaring type, not by its bare name', () => {
  const rules = n => `internal static class ${n}\n{\n    public static void Apply<T>(Validator<T> v)\n    {\n        v.Rule(1);\n    }\n}\n`;
  const validator = n => `public class ${n} : Validator<Dto>\n{\n    public ${n}()\n    {\n        PublishRules.Apply(this);\n        SettingsRules.Apply(this);\n    }\n}\n`;
  const days = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Api/Days/Day${i}.cs`, `public class Day${i}\n{\n    public int Run(int q) => OnlineScope.Apply(q);\n}\n`]));
  const repo = change({
    'Api/Rules/PublishRules.cs': rules('PublishRules'), 'Api/Rules/SettingsRules.cs': rules('SettingsRules'),
    'Api/Rules/OnlineScope.cs': 'public static class OnlineScope\n{\n    public static int Apply(int q)\n    {\n        return q;\n    }\n}\n',
    'Api/CreateValidator.cs': validator('CreateValidator'), 'Api/UpdateValidator.cs': validator('UpdateValidator'), ...days,
  }, {});
  const r = sizeTask({ repo, files: ['Api/Rules/PublishRules.cs'], names: ['Apply'] });
  assert.equal(r.callers.length, 1, JSON.stringify(r.callers));
  assert.equal(r.callers[0].count, 2, 'PublishRules.Apply: one call in each validator, not the Apply of the other classes: ' + JSON.stringify(r.callers[0]));
  assert.deepEqual([...r.callers[0].where].sort(), ['Api/CreateValidator.cs:5', 'Api/UpdateValidator.cs:5']);
  assert.equal(r.signals.callersMany, undefined);
  assert.equal(r.size, 'small');
  const many = sizeTask({ repo, files: ['Api/Rules/OnlineScope.cs'], names: ['Apply'] });
  assert.deepEqual(many.signals.callersMany, ['OnlineScope.cs:Apply ×12'], 'the class with the twelve callers: ' + JSON.stringify(many.callers));
  assert.equal(many.size, 'big');
});

test('plan mode with --names: a name with no definition in the planned files gets no count and stays on the "not read" line', () => {
  const label = 'export function dateLabel(d) {\n  return String(d);\n}\n';
  const labelUsers = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/l${i}.ts`, "import { dateLabel } from './label';\nexport const text = dateLabel(1);\n"]));
  const repo = change({ 'src/lib.ts': dateLib, ...dateUsers(2), 'src/label.ts': label, ...labelUsers }, {});
  const names = ['formatDate', 'dateLabel'];
  const r = sizeTask({ repo, files: ['src/lib.ts'], names });
  assert.deepEqual(r.callers.map(c => `${c.name} ×${c.count}`), ['formatDate ×2'], 'only the name defined in a planned file is counted: ' + JSON.stringify(r.callers));
  assert.deepEqual(r.unread, ['dateLabel']);
  assert.equal(r.signals.callersMany, undefined, 'the 12 callers of a function the plan does not read raise nothing');
  assert.equal(r.size, 'small');
  const out = planCli(repo, '--files', 'src/lib.ts', '--names', names.join(','));
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^ {2}callers: formatDate ×2 \[[^\]]*\]$/m, out.stdout);
  assert.doesNotMatch(out.stdout, /callers:.*dateLabel/);
  assert.match(out.stdout, /^ {2}not read \(no definition in the planned files\): dateLabel$/m);
  // With its own file planned too, the name has a definition: it is read and counted.
  const both = sizeTask({ repo, files: ['src/lib.ts', 'src/label.ts'], names });
  assert.deepEqual(both.signals.callersMany, ['label.ts:dateLabel ×12'], JSON.stringify(both.callers));
  assert.deepEqual(both.unread, []);
});

test('plan mode with --names: --json carries the callers in the fields a diff gives, and a plan and its diff count alike', () => {
  const libTest = "import { formatDate } from './lib';\nit('formats', () => { formatDate(2); });\n";
  const repo = change({ 'src/lib.ts': dateLib, ...dateUsers(11), 'src/lib.test.ts': libTest }, { 'src/lib.ts': dateLib.replace('return d;', 'return String(d);') });
  const out = planCli(repo, '--files', 'src/lib.ts', '--names', 'formatDate', '--json');
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout);
  assert.equal(r.mode, 'plan');
  assert.equal(r.size, 'big');
  assert.deepEqual(r.signals.callersMany, ['lib.ts:formatDate ×11']);
  assert.equal(r.callers.length, 1, out.stdout);
  const { where, places, ...row } = r.callers[0];
  assert.deepEqual(row, { name: 'formatDate', file: 'src/lib.ts', count: 11, tests: 1 });
  // 2026-11-22: `places` holds every caller line with its repository path (the review brief's code copy reads it).
  assert.equal(places.length, 11, JSON.stringify(places));
  assert.ok(places.every(p => /^src\/u\d+\.ts:2$/.test(p)), JSON.stringify(places));
  assert.equal(where.length, 6, 'the first six places, as on a diff: ' + JSON.stringify(where));
  assert.equal(r.moreSymbols, 0);
  const diff = JSON.parse(planCli(repo, '--base', 'base', '--json').stdout);
  assert.deepEqual(r.callers, diff.callers, 'the diff of the same function gives the same rows');
  assert.deepEqual(Object.keys(r).sort(), Object.keys(diff).sort(), 'and the same fields');
  assert.deepEqual(diff.signals.callersMany, ['formatDate ×11'], 'a diff still names the function alone');
});

test('plan mode with --names: a local function counts only its own file and an exported one its importers, as on the diff of the same functions', () => {
  const a = 'function helper(x) {\n  return x;\n}\nexport function shared(y) {\n  return y;\n}\nhelper(1); shared(1);\n';
  const b = "import { shared } from './a';\nfunction helper() {}\nhelper(); shared(2); shared(3);\n";
  const repo = change({ 'src/a.ts': a, 'src/b.ts': b }, { 'src/a.ts': a.replace('return x;', 'return x * 2;').replace('return y;', 'return y * 2;') });
  const planned = sizeTask({ repo, files: ['src/a.ts'], names: ['helper', 'shared'] });
  assert.deepEqual(planned.callers.map(c => `${c.name} ×${c.count}`), ['helper ×1', 'shared ×3'], 'b.ts has its own helper: ' + JSON.stringify(planned.callers));
  assert.deepEqual(planned.callers, size(repo).callers, 'the plan and the diff count alike');
});

test('plan mode with --names: a name defined in two planned files is counted in each, with one search for the name', () => {
  const rules = n => `public static class ${n}\n{\n    public static int Total(int a)\n    {\n        return a;\n    }\n}\n`;
  const repo = change({
    'Api/Rules/PageRules.cs': rules('PageRules'), 'Api/Rules/ScoreRules.cs': rules('ScoreRules'),
    'Api/Pager.cs': 'public class Pager\n{\n    public int Pages(int rows) => PageRules.Total(rows);\n}\n',
    'Api/Report.cs': 'public class Report\n{\n    public int First(int a) => ScoreRules.Total(a);\n    public int Second(int a) => ScoreRules.Total(a + 1);\n}\n',
  }, {});
  const files = ['Api/Rules/PageRules.cs', 'Api/Rules/ScoreRules.cs'];
  const r = sizeTask({ repo, files, names: ['Total'] });
  assert.deepEqual(r.callers.map(c => `${c.file} ×${c.count}`), ['Api/Rules/PageRules.cs ×1', 'Api/Rules/ScoreRules.cs ×2'], JSON.stringify(r.callers));
  // Git writes each command it runs to the GIT_TRACE file: the search ran once for the name, not once per file.
  const trace = path.join(root, 'git-trace-two-files.log');
  const out = spawnSync(process.execPath, [script, '--repo', repo, '--files', files.join(','), '--names', 'Total'], { encoding: 'utf8', env: { ...process.env, GIT_TRACE: trace } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^ {2}callers: PageRules\.cs:Total ×1 \[Api\/Pager\.cs:3\]; ScoreRules\.cs:Total ×2 \[Api\/Report\.cs:3, Api\/Report\.cs:4\]$/m, 'two rows of one name carry their file: ' + out.stdout);
  const searches = fs.readFileSync(trace, 'utf8').split(/\r?\n/).filter(l => /\bgrep\b.*\bTotal\b/.test(l));
  assert.equal(searches.length, 1, searches.join('\n'));
});

test('plan mode with --names: several definitions of a name in one file are one row, shared when any of them is', () => {
  const fmt = 'public static class Fmt\n{\n    private static string Day(int d)\n    {\n        return d.ToString();\n    }\n\n    public static string Day(DateOnly at)\n    {\n        return Day(at.DayNumber);\n    }\n}\n';
  const users = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`Api/U${i}.cs`, `public class U${i}\n{\n    public string X(DateOnly at) => Fmt.Day(at);\n}\n`]));
  const r = sizeTask({ repo: change({ 'Api/Fmt.cs': fmt, ...users }, {}), files: ['Api/Fmt.cs'], names: ['Day'] });
  assert.equal(r.callers.length, 1, JSON.stringify(r.callers));
  assert.equal(r.callers[0].count, 4, 'the three callers in other files and the call in its own file: ' + JSON.stringify(r.callers[0]));
});

test('plan mode with --names: more than 12 named functions says how many were not counted', () => {
  const names = Array.from({ length: 15 }, (_, i) => `fn${i}`);
  const repo = change({ 'src/many.ts': names.map((n, i) => `export function ${n}(a) {\n  return a + ${i};\n}\n`).join('') }, {});
  const r = sizeTask({ repo, files: ['src/many.ts'], names });
  assert.equal(r.callers.length, 12);
  assert.equal(r.moreSymbols, 3);
  const out = planCli(repo, '--files', 'src/many.ts', '--names', names.join(','));
  // 2026-11-17: every function is analysed now; only the printed rows are capped.
  assert.match(out.stdout, /^ {2}callers: \(\+3 more named functions, all analysed; rows not printed\)$/m, out.stdout);
});

// Must not change: without --names a plan reads file names only and counts no callers.
test('plan mode without --names counts no callers, whatever the callers of the planned file (the hint line stays)', () => {
  const repo = change({ 'src/lib.ts': dateLib, ...dateUsers(11) }, {});
  const r = sizeTask({ repo, files: ['src/lib.ts'] });
  assert.equal(r.size, 'small');
  assert.deepEqual(r.callers, []);
  assert.equal(r.signals.callersMany, undefined);
  const out = planCli(repo, '--files', 'src/lib.ts');
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^SIZE: small \(plan\) — behavior code with no risk signal$/m, out.stdout);
  assert.doesNotMatch(out.stdout, /callers:/);
  assert.match(out.stdout, /^ {2}hint: pass --names <the places list names> so the plan reads the code it will change$/m);
});

test('uncommitted work counts; --was fails when the change grew, and usage errors exit 2', () => {
  const svc = 'public class S {\n  private readonly AppDbContext _context;\n  public object Get() { return _context.Items.ToList(); }\n}\n';
  const repo = change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('.ToList()', '.Where(i => i.Active).ToList()') }, { commit: false });
  const grew = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base', '--was', 'small'], { encoding: 'utf8', env: process.env });
  assert.equal(grew.status, 1, grew.stdout + grew.stderr);
  assert.match(grew.stdout, /SIZE GREW: small → medium/);
  assert.equal(spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base', '--was', 'big'], { encoding: 'utf8', env: process.env }).status, 0);
  assert.equal(spawnSync(process.execPath, [script, '--repo', repo], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base', '--was', 'huge'], { encoding: 'utf8' }).status, 2);
});

// 2026-11-12 (audit C3): the access-file rule ran in plan mode only, so a change in
// Api/Auth/LocalUserViewAuthorizer.cs with no access word on the changed line sized small.
test('diff mode: a file named like an access file, or under an Auth or Security folder, is an access change', () => {
  const plain = 'public class X {\n  public int Pick(int a) { return a; }\n}\n';
  const named = size(change({ 'Api/Auth/LocalUserViewAuthorizer.cs': plain }, { 'Api/Auth/LocalUserViewAuthorizer.cs': plain.replace('return a;', 'return a + 1;') }));
  assert.equal(named.size, 'big');
  assert.ok(named.signals.access, JSON.stringify(named.signals));
  const folder = size(change({ 'Api/Security/Hasher.cs': plain }, { 'Api/Security/Hasher.cs': plain.replace('return a;', 'return a + 1;') }));
  assert.ok(folder.signals.access, 'a file under a Security folder: ' + JSON.stringify(folder.signals));
  const store = 'export const keep = (a: number) => a;\n';
  const client = size(change({ 'web/src/stores/auth-store.ts': store }, { 'web/src/stores/auth-store.ts': store.replace('=> a;', '=> a + 1;') }));
  assert.ok(client.signals.accessUi, 'client code gets the UI access signal: ' + JSON.stringify(client.signals));
  assert.equal(client.signals.access, undefined);
});

// 2026-11-12: "Policy" names business rules as often as access rules. Larkspur's ExamPolicy.cs (exam
// settings) would size "big" on every edit once the name rule ran in diff mode.
test('diff mode: a file named Policy is an access change only when its text speaks of authorization', () => {
  const rules = 'public class ExamPolicy {\n  public int MaxAttempts(int a) { return a; }\n}\n';
  const business = size(change({ 'Domain/ExamPolicy.cs': rules }, { 'Domain/ExamPolicy.cs': rules.replace('return a;', 'return a + 1;') }));
  assert.equal(business.signals.access, undefined, JSON.stringify(business.signals));
  assert.equal(business.size, 'small');
  const access = 'public class GradePolicy : IAuthorizationRequirement {\n  public int Level(int a) { return a; }\n}\n';
  const real = size(change({ 'Api/GradePolicy.cs': access }, { 'Api/GradePolicy.cs': access.replace('return a;', 'return a + 1;') }));
  assert.ok(real.signals.access, JSON.stringify(real.signals));
  const both = size(change({ 'Api/AuthorizationPolicyProvider.cs': rules }, { 'Api/AuthorizationPolicyProvider.cs': rules.replace('return a;', 'return a + 1;') }));
  assert.ok(both.signals.access, 'a name that also says Authorization needs no text: ' + JSON.stringify(both.signals));
});

test('a test file whose name says Auth is not an access change', () => {
  const t = 'public class AuthTests {\n  [Fact] public void A() { Assert.True(true); }\n}\n';
  const r = size(change({ 'Api.Tests/AuthTests.cs': t, 'Api.Tests/Auth/LoginTests.cs': t }, { 'Api.Tests/AuthTests.cs': t.replace('true); }', 'true); var x = 1; }'), 'Api.Tests/Auth/LoginTests.cs': t.replace('true); }', 'true); var y = 1; }') }));
  assert.equal(r.signals.access, undefined, JSON.stringify(r.signals));
  assert.equal(r.size, 'tiny');
});

// 2026-11-12 (audit C4a): BulkImportWorker.cs takes its AppDbContext from the service provider into a
// local `context`; the old pattern needed `_context` or a bare `DbContext`, so its queries never counted.
test('a file that takes an AppDbContext from the service provider, or a context factory, is a database file', () => {
  const worker = [
    'public class Worker {',
    '  public async Task<long?> Next() {',
    '    var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();',
    '    return await context.Jobs.Select(j => (long?)j.Id).FirstOrDefaultAsync();',
    '  }',
    '}',
    '',
  ].join('\n');
  const r = size(change({ 'Api/Worker.cs': worker }, { 'Api/Worker.cs': worker.replace('context.Jobs.Select', 'context.Jobs.Where(j => j.Pending).Select') }));
  assert.ok(r.signals.query, JSON.stringify(r.signals));
  assert.equal(r.size, 'medium');
  const factory = 'public class F {\n  private readonly IDbContextFactory<Ctx> _f;\n  public int N(List<int> xs) { return xs.Count; }\n}\n';
  const viaFactory = size(change({ 'Api/F.cs': factory }, { 'Api/F.cs': factory.replace('xs.Count', 'xs.Where(x => x > 0).Count()') }));
  assert.ok(viaFactory.signals.query, 'a file with a context factory is a database file: ' + JSON.stringify(viaFactory.signals));
});

// 2026-11-12 (audit C4b): only changed lines holding `.Where(` counted, so a changed predicate on the
// wrapped line under `.Where(a =>` was no query change.
test('a changed predicate on the wrapped line under .Where( is a query change', () => {
  const svc = [
    'public class S {',
    '  private readonly AppDbContext _db;',
    '  public Task<List<Item>> Get(int campusId) {',
    '    return _db.Items',
    '      .Where(a =>',
    '        a.Active',
    '        && a.Year == 1)',
    '      .ToListAsync();',
    '  }',
    '}',
    '',
  ].join('\n');
  const r = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('&& a.Year == 1)', '&& a.Year == 2)') }));
  assert.ok(r.signals.query, JSON.stringify(r.signals));
  assert.equal(r.size, 'medium');
});

// 2026-11-14: a fix that only handed a query another cancellation token (`.FirstOrDefaultAsync(cancellationToken)`
// → `.FirstOrDefaultAsync(PostCommit)`) read as a query shape change, so a one-side fix grew to medium. The
// token never reaches the SQL; a changed predicate or a new argument still counts.
test('a query whose only change is the token its async call takes is no query change; a changed predicate still is', () => {
  const svc = [
    'public class S {',
    '  private readonly AppDbContext _db;',
    '  public async Task<long?> Get(long id, CancellationToken cancellationToken) {',
    '    var a = await _db.Items.Where(i => i.Id == id).Select(i => i.Owner).FirstOrDefaultAsync(cancellationToken);',
    '    var b = await _db.Items.FirstOrDefaultAsync(i => i.Id == id, cancellationToken);',
    '    return a ?? b?.Owner;',
    '  }',
    '}',
    '',
  ].join('\n');
  const tokenOnly = svc.replace('.FirstOrDefaultAsync(cancellationToken)', '.FirstOrDefaultAsync(PostCommit)')
    .replace('i.Id == id, cancellationToken)', 'i.Id == id, CancellationToken.None)');
  const r = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': tokenOnly }));
  assert.ok(!r.signals.query, 'a token-only change: ' + JSON.stringify(r.signals));
  const predicate = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('i.Id == id, cancellationToken)', 'i.Id == id + 1, cancellationToken)') }));
  assert.ok(predicate.signals.query, 'a changed predicate next to the token still counts');
  const added = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('.FirstOrDefaultAsync(cancellationToken)', '.FirstOrDefaultAsync(i => i.Active, cancellationToken)') }));
  assert.ok(added.signals.query, 'a new predicate argument still counts');
});

test('a comment-only change, or a line in another statement next to a query, stays small in a database file', () => {
  const svc = [
    'public class S {',
    '  private readonly AppDbContext _db;',
    '  public async Task<string> Get(int id) {',
    '    var item = await _db.Items.FirstOrDefaultAsync(i => i.Id == id);',
    '    // Pick the newest item first.',
    '    if (item == null)',
    '      return "none";',
    '    return item.Name;',
    '  }',
    '}',
    '',
  ].join('\n');
  const comment = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('Pick the newest item first.', 'Select the newest .Where( item first.') }));
  assert.equal(comment.signals.query, undefined, 'comment only: ' + JSON.stringify(comment.signals));
  assert.equal(comment.size, 'small');
  const near = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('return "none";', 'return "missing";') }));
  assert.equal(near.signals.query, undefined, 'a plain line after a finished query statement: ' + JSON.stringify(near.signals));
  assert.equal(near.size, 'small');
});

// 2026-11-12 (audit C17): every .ts under i18n/ counted as text, so the i18next setup code (i18n/index.ts)
// sized "tiny"; locale data modules under locales/ (Larkspur keeps 277 of them as .ts) stay text.
// 2026-11-12 (three sizes, user-approved): "Small: one side only (page or server)". A change with logic on
// both sides is Medium: its page rule and its server rule must agree (PR #773: a date rule fixed in the
// validator, the service and the form was sized small, and a teammate found the paths it missed).
test('server and page code in one change is medium; one side with its tests and texts stays small', () => {
  const svc = 'public class S {\n  public int Get(int x) { return x; }\n}\n';
  const page = 'export function rule(x) {\n  return x;\n}\n';
  const both = size(change({ 'Api/S.cs': svc, 'web/src/rule.ts': page }, { 'Api/S.cs': svc.replace('return x;', 'return x + 1;'), 'web/src/rule.ts': page.replace('return x;', 'return x + 1;') }));
  assert.equal(both.size, 'medium');
  assert.deepEqual(both.signals.bothSides, ['S.cs', 'rule.ts']);
  assert.match(both.roles.join(' '), /the page rule and the server rule agree/);
  const oneSide = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('return x;', 'return x + 1;'), 'Api.Tests/STests.cs': 'public class STests { }\n', 'web/src/rule.test.ts': "it('x', () => {});\n", 'web/src/locales/en/a.ts': "export default { a: 'b' };\n", 'web/src/a.css': '.a{}\n' }));
  assert.equal(oneSide.size, 'small', 'tests, texts and styles of the other side are not logic');
  assert.equal(oneSide.signals.bothSides, undefined);
  const repo = change({}, {});
  assert.equal(sizeTask({ repo, files: ['Api/Services/S.cs', 'web/src/pages/List.tsx'] }).size, 'medium', 'planned files are sized by name');
  assert.equal(sizeTask({ repo, files: ['web/src/pages/List.tsx', 'web/src/pages/Other.tsx'] }).size, 'small');
});

test('i18n setup code is code; locale data under a locales folder is text', () => {
  const setup = "export function getInitialLanguage() {\n  return 'ar';\n}\n";
  const code = size(change({ 'web/src/i18n/index.ts': setup }, { 'web/src/i18n/index.ts': setup.replace("'ar'", "'en'") }));
  assert.equal(code.size, 'small');
  assert.equal(code.codeFiles, 1);
  const text = size(change({ 'web/src/i18n/locales/en/actions.ts': "export default { save: 'Save' };\n", 'web/src/locales/ar/a.json': '{"a":"b"}\n', 'Api/Resources/messages.en.json': '{"a":"b"}\n' },
    { 'web/src/i18n/locales/en/actions.ts': "export default { save: 'Save it' };\n", 'web/src/locales/ar/a.json': '{"a":"c"}\n', 'Api/Resources/messages.en.json': '{"a":"c"}\n' }));
  assert.equal(text.size, 'tiny', JSON.stringify(text));
});

// User rule 2026-11-15 ("one job per PR"; "the risk size does not change"): a large change is a question
// for the user (one-job.mjs), never a larger risk size; generated code is not counted toward it.
test('over 400 logic lines is the one-job signal but keeps the risk size; generated files do not count', () => {
  const many = (n, w) => Array.from({ length: n }, (_, i) => `export const ${w}${i} = ${i};`).join('\n') + '\n';
  const big = size(change({ 'src/a.ts': 'export const a = 1;\n' }, { 'src/a.ts': many(450, 'a') }));
  assert.ok(big.signals.split, JSON.stringify(big.signals));
  assert.equal(big.size, 'small', 'the line count alone raises no risk size');
  const generated = size(change({ 'src/a.ts': 'export const a = 1;\n' }, {
    'src/a.ts': 'export const a = 2;\n',
    'Api/Migrations/20261115_Add.Designer.cs': many(450, 'd'),
    'Api/Forms/Main.Designer.cs': many(450, 'f'),
    'Api/Obj/Thing.g.cs': many(450, 'g'),
    'web/src/__generated__/types.ts': many(450, 't'),
  }));
  assert.equal(generated.signals.split, undefined, JSON.stringify(generated.signals));
  assert.equal(generated.codeFiles, 1, 'only src/a.ts holds logic lines');
});

test('JSON fixtures, snapshots, SVG and binary files are not logic lines; renames and binaries are listed by name', () => {
  const many = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 1, 2, 3]);
  const lib = 'export function f(a) {\n  return a;\n}\n';
  const moved = 'export const moved = 1;\n';
  const repo = change({ 'src/lib.ts': lib, 'src/old-name.ts': moved, 'src/logo.png': png }, {
    'src/lib.ts': lib.replace('return a;', 'return a + 1;'),
    'src/fixtures/exam.json': JSON.stringify({ rows: many(450).split('\n') }, null, 1),
    'src/__snapshots__/a.test.tsx.snap': many(450),
    'src/icon.svg': '<svg>\n' + many(450) + '</svg>\n',
  }, { commit: false });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.writeFileSync(path.join(repo, 'src/logo.png'), Buffer.concat([png, Buffer.from([9, 9, 0, 9])]));
  fs.writeFileSync(path.join(repo, 'src/new-photo.png'), Buffer.concat([png, Buffer.from(many(500))]));
  fs.renameSync(path.join(repo, 'src/old-name.ts'), path.join(repo, 'src/new-name.ts'));
  git('add', 'src/old-name.ts', 'src/new-name.ts');
  const r = size(repo);
  assert.equal(r.signals.split, undefined, JSON.stringify(r.signals));
  assert.equal(r.codeFiles, 1, 'only src/lib.ts holds logic lines');
  assert.ok(r.lines <= 4, 'logic lines: ' + r.lines);
  assert.deepEqual(r.renamed, ['src/old-name.ts → src/new-name.ts']);
  assert.deepEqual([...r.binary].sort(), ['src/logo.png', 'src/new-photo.png']);
  const out = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base'], { encoding: 'utf8', env: process.env }).stdout;
  assert.match(out, /^ {2}renamed: src\/old-name\.ts → src\/new-name\.ts$/m);
  assert.match(out, /^ {2}binary: src\/logo\.png, src\/new-photo\.png$/m);
});

// 2026-11-12 (audit C16): `git grep` without --untracked missed callers in new files, and only the first
// 12 changed functions were kept without a word.
test('callers in new untracked files count', () => {
  const lib = 'export function formatDate(d) {\n  return d;\n}\n';
  const repo = change({ 'src/lib.ts': lib }, { 'src/lib.ts': lib.replace('return d;', 'return String(d);') }, { commit: false });
  fs.writeFileSync(path.join(repo, 'src/NewPage.tsx'), "import { formatDate } from './lib';\nexport const a = formatDate(1);\nexport const b = formatDate(2);\n");
  const row = size(repo).callers.find(c => c.name === 'formatDate');
  assert.equal(row && row.count, 2, 'both calls in the new file (its import line is no caller): ' + JSON.stringify(row));
});

test('more than 12 changed functions says how many were not counted', () => {
  const fns = n => Array.from({ length: n }, (_, i) => `export function fn${i}(a) {\n  return a + ${i};\n}\n`).join('');
  const repo = change({ 'src/many.ts': fns(15) }, { 'src/many.ts': fns(15).replace(/return a \+ (\d+);/g, 'return a - $1;') });
  const r = size(repo);
  assert.equal(r.callers.length, 12);
  assert.equal(r.moreSymbols, 3);
  const out = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base'], { encoding: 'utf8', env: process.env }).stdout;
  assert.match(out, /^ {2}callers: .*\(\+3 more changed functions, all analysed; rows not printed\)$/m);
});

// 2026-11-12 (audit M6): LRK-843 changed AssignmentPublishRules.Apply; the bare name `Apply` matched every
// other class's Apply (18 "callers", sized big). A C# caller is a line in a file that names the class.
test('C#: a changed method counts callers only in files that name its class (two rule classes with an Apply each)', () => {
  const rules = n => `internal static class ${n}\n{\n    public static void Apply<T>(Validator<T> v)\n    {\n        v.Rule(1);\n    }\n}\n`;
  const validator = n => `public class ${n} : Validator<Dto>\n{\n    public ${n}()\n    {\n        PublishRules.Apply(this);\n        SettingsRules.Apply(this);\n    }\n}\n`;
  const others = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Api/Days/Day${i}.cs`, `public class Day${i}\n{\n    public int Run(int q) => OnlineScope.Apply(q);\n}\n`]));
  const baseFiles = {
    'Api/Rules/PublishRules.cs': rules('PublishRules'), 'Api/Rules/SettingsRules.cs': rules('SettingsRules'),
    'Api/Rules/OnlineScope.cs': 'public static class OnlineScope\n{\n    public static int Apply(int q)\n    {\n        return q;\n    }\n}\n',
    'Api/CreateValidator.cs': validator('CreateValidator'), 'Api/UpdateValidator.cs': validator('UpdateValidator'),
    'Api/Seed.cs': 'public class Seed\n{\n    public string Text = "Apply core concepts";\n}\n', ...others,
  };
  for (const n of ['PublishRules', 'SettingsRules']) {
    const r = size(change(baseFiles, { [`Api/Rules/${n}.cs`]: rules(n).replace('v.Rule(1);', 'v.Rule(2);') }));
    const row = r.callers.find(c => c.name === 'Apply');
    assert.equal(row && row.count, 2, `${n}.Apply: one call in each validator, not the other classes' Apply: ` + JSON.stringify(row));
    assert.equal(r.signals.callersMany, undefined);
    assert.equal(r.size, 'small');
  }
});

test('C#: an instance method called through its interface counts in a file that names the interface', () => {
  const svc = 'public class ThingService : IThingService\n{\n    public async Task SaveAsync(int id)\n    {\n        await Task.Delay(id);\n    }\n}\n';
  const repo = change({
    'Api/Services/ThingService.cs': svc,
    'Api/Services/IThingService.cs': 'public interface IThingService\n{\n    Task SaveAsync(int id);\n}\n',
    'Api/Controllers/ThingController.cs': 'public class ThingController\n{\n    private readonly IThingService _thing;\n    public async Task Post()\n    {\n        await _thing.SaveAsync(1);\n    }\n}\n',
    'Api/Services/OtherService.cs': 'public class OtherService\n{\n    public Task SaveAsync(int id) => Task.CompletedTask;\n    public void Go()\n    {\n        SaveAsync(2);\n    }\n}\n',
  }, { 'Api/Services/ThingService.cs': svc.replace('Task.Delay(id)', 'Task.Delay(id + 1)') });
  const row = size(repo).callers.find(c => c.name === 'SaveAsync');
  assert.equal(row && row.count, 1, 'the controller call; not the interface declaration, not OtherService: ' + JSON.stringify(row));
  assert.deepEqual(row.where, ['Api/Controllers/ThingController.cs:6']);
  // An interface with another name, listed on the class line, reaches the method too.
  const clock = 'public sealed class SqlClock : ITimeSource, IDisposable\n{\n    public DateTime Now()\n    {\n        return DateTime.UtcNow;\n    }\n}\n';
  const viaOther = size(change({
    'Api/SqlClock.cs': clock,
    'Api/ITimeSource.cs': 'public interface ITimeSource\n{\n    DateTime Now();\n}\n',
    'Api/Report.cs': 'public class Report\n{\n    private readonly ITimeSource _time;\n    public DateTime At() => _time.Now();\n}\n',
  }, { 'Api/SqlClock.cs': clock.replace('DateTime.UtcNow', 'DateTime.UtcNow.AddSeconds(0)') }));
  assert.equal(viaOther.callers.find(c => c.name === 'Now').count, 1, JSON.stringify(viaOther.callers));
});

test('C#: eleven real callers of a method still give callersMany', () => {
  const fmt = 'public static class Fmt\n{\n    public static string Day(int d)\n    {\n        return d.ToString();\n    }\n}\n';
  const users = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`Api/U${i}.cs`, `public class U${i}\n{\n    public string X() => Fmt.Day(${i});\n}\n`]));
  const r = size(change({ 'Api/Fmt.cs': fmt, ...users }, { 'Api/Fmt.cs': fmt.replace('d.ToString()', 'd.ToString("D2")') }));
  assert.equal(r.callers.find(c => c.name === 'Day').count, 11);
  assert.ok(r.signals.callersMany);
  assert.equal(r.size, 'big');
});

// 2026-11-13 (PR #773): HomeworkLifecycle.MinuteOf became a one-line call to a new ApiInstant.MinuteOf that holds
// the same code. A moved body is not a change: the old function's callers are not counted; the new helper is.
const minuteBody = p => `        new(${p}.Ticks - ${p}.Ticks % TimeSpan.TicksPerMinute, ${p}.Kind);`;
const lifecycle = minuteOf => ['using Larkspur.Domain.Entities;', '', 'public static class HomeworkLifecycle', '{', '    /// <summary>The start of the minute; every deadline compares with it.</summary>', ...minuteOf, '}', ''].join('\n');
const instant = extra => ['public static class ApiInstant', '{', '    public static DateTime ToUtc(DateTime value) =>', '        value.Kind == DateTimeKind.Utc ? value : value.ToUniversalTime();', ...extra, '}', ''].join('\n');
const minuteHelper = (p = 'value', body = minuteBody(p)) => ['', '    /// <summary>The start of the minute, with its Kind kept.</summary>', `    public static DateTime MinuteOf(DateTime ${p}) =>`, body];
const minuteDelegate = (call, signature = 'public static DateTime MinuteOf(DateTime atUtc)') => lifecycle([`    ${signature} => ${call};`]);
const reports = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Api/Services/Reports/Report${i}.cs`, `public class Report${i}\n{\n    public DateTime Due(DateTime now) => HomeworkLifecycle.MinuteOf(now).AddMinutes(${i});\n}\n`]));
const minuteBase = { 'Api/Services/HomeworkLifecycle.cs': lifecycle(['    public static DateTime MinuteOf(DateTime atUtc) =>', minuteBody('atUtc')]), 'Api/Shared/ApiInstant.cs': instant([]), ...reports };

test('a moved body is not a change: a method that now only calls a new helper holding its old code is not counted; the helper is', () => {
  const repo = change(minuteBase, { 'Api/Services/HomeworkLifecycle.cs': minuteDelegate('ApiInstant.MinuteOf(atUtc)'), 'Api/Shared/ApiInstant.cs': instant(minuteHelper()) });
  const r = size(repo);
  assert.deepEqual(r.callers.filter(c => c.name === 'MinuteOf').map(c => c.file), ['Api/Shared/ApiInstant.cs'], 'only the new helper: ' + JSON.stringify(r.callers));
  assert.equal(r.signals.callersMany, undefined, JSON.stringify(r.callers));
  assert.equal(r.size, 'small');
  assert.deepEqual(r.moved, [{ name: 'MinuteOf', file: 'Api/Services/HomeworkLifecycle.cs', to: 'Api/Shared/ApiInstant.cs' }]);
  const out = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base'], { encoding: 'utf8', env: process.env }).stdout;
  assert.match(out, /^ {2}moved, callers not counted: MinuteOf \(Api\/Services\/HomeworkLifecycle\.cs → Api\/Shared\/ApiInstant\.cs\)$/m, out);
});

test('anything else stays counted: a helper with other code, one that already existed, other arguments, a changed signature, another type', () => {
  const counted = (baseFiles, changed, why) => {
    const r = size(change(baseFiles, changed));
    const row = r.callers.find(c => c.name === 'MinuteOf' && c.file === 'Api/Services/HomeworkLifecycle.cs');
    assert.equal(row && row.count, 12, why + ': ' + JSON.stringify(r.callers));
    assert.equal(r.size, 'big', why);
    assert.deepEqual(r.moved, [], why);
  };
  const helper = instant(minuteHelper());
  counted(minuteBase, { 'Api/Services/HomeworkLifecycle.cs': minuteDelegate('ApiInstant.MinuteOf(atUtc)'), 'Api/Shared/ApiInstant.cs': instant(minuteHelper('value', '        new(value.Ticks - value.Ticks % TimeSpan.TicksPerMinute, DateTimeKind.Utc);')) }, 'the helper body differs');
  counted({ ...minuteBase, 'Api/Shared/ApiInstant.cs': helper }, { 'Api/Services/HomeworkLifecycle.cs': minuteDelegate('ApiInstant.MinuteOf(atUtc)') }, 'the helper existed before');
  counted(minuteBase, { 'Api/Services/HomeworkLifecycle.cs': minuteDelegate('ApiInstant.MinuteOf(ApiInstant.ToUtc(atUtc))'), 'Api/Shared/ApiInstant.cs': helper }, 'the argument is not the parameter');
  counted(minuteBase, { 'Api/Services/HomeworkLifecycle.cs': minuteDelegate('ApiInstant.MinuteOf(atUtc)', 'public static DateTime MinuteOf(DateTimeOffset atUtc)'), 'Api/Shared/ApiInstant.cs': helper }, 'the signature changed');
  counted(minuteBase, { 'Api/Services/HomeworkLifecycle.cs': minuteDelegate('SchoolClock.MinuteOf(atUtc)'), 'Api/Shared/ApiInstant.cs': helper }, 'the call names another type than the new helper');
});

test('JS: a function whose body moved into a new helper it now calls is not counted; the helper is', () => {
  const dates = body => `export function minuteOf(value: Date): number {\n${body}\n}\n`;
  const users = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`src/pages/P${i}.tsx`, "import { minuteOf } from '../lib/dates';\nexport const a = minuteOf(new Date());\n"]));
  const r = size(change({ 'src/lib/dates.ts': dates('  // whole minutes only\n  const t = value.getTime();\n  return t - (t % 60000);'), ...users }, {
    'src/lib/dates.ts': "import { startOfMinute } from './time';\n\n" + dates('  return startOfMinute(value);'),
    'src/lib/time.ts': 'export function startOfMinute(at: Date): number {\n  const t = at.getTime();\n  return t - (t % 60000);\n}\n',
  }));
  assert.equal(r.callers.find(c => c.name === 'minuteOf'), undefined, JSON.stringify(r.callers));
  assert.equal(r.callers.find(c => c.name === 'startOfMinute').count, 1, 'the new helper and its one call: ' + JSON.stringify(r.callers));
  assert.equal(r.size, 'small');
});

// 2026-11-13 (PR #773, the real "MinuteOf ×14"): the row was ApiInstant.MinuteOf's, and its 14 "callers" were the
// unqualified MinuteOf( calls inside HomeworkLifecycle and AssignmentPublishRules, which C# binds to their own MinuteOf.
test('C#: an unqualified call in a class that declares its own method of that name is that class\'s call', () => {
  const rules = ['internal static class PublishRules', '{', '    public static bool Ok(DateTime due, DateTime at, DateTime now) =>', '        MinuteOf(due) > MinuteOf(at) && MinuteOf(due) > ApiInstant.MinuteOf(now);', '',
    '    private static DateTime MinuteOf(DateTime value) =>', '        ApiInstant.MinuteOf(ApiInstant.ToUtc(value));', '}', ''].join('\n');
  const uses = Array.from({ length: 10 }, (_, i) => `    public static bool Past${i}(DateTime? due, DateTime now) => due < MinuteOf(now).AddDays(${i});`);
  const life = lifecycle(['    public static DateTime MinuteOf(DateTime atUtc) => ApiInstant.MinuteOf(atUtc);', '', ...uses]);
  const helper = instant(minuteHelper());
  const r = size(change({ 'Api/Shared/ApiInstant.cs': helper, 'Api/Rules/PublishRules.cs': rules, 'Api/Services/HomeworkLifecycle.cs': life },
    { 'Api/Shared/ApiInstant.cs': helper.replace(minuteBody('value'), '        new(value.Ticks - value.Ticks % TimeSpan.TicksPerMinute, DateTimeKind.Utc);') }));
  const row = r.callers.find(c => c.name === 'MinuteOf');
  assert.equal(row && row.count, 2, 'the two ApiInstant.MinuteOf( calls in PublishRules, not the 13 calls of their own MinuteOf: ' + JSON.stringify(row));
  assert.equal(r.signals.callersMany, undefined);
  assert.equal(r.size, 'small');
  // The method's own file keeps every bare call, even when another class in it declares the same name.
  const clocks = ['public static class ApiInstant', '{', '    public static DateTime MinuteOf(DateTime value) =>', minuteBody('value'), ...uses, '    public static bool Late(DateTime d) => d > MinuteOf(d);', '}', '',
    'internal static class LegacyClock', '{', '    public static DateTime MinuteOf(DateTime value) => value;', '}', ''].join('\n');
  const own = size(change({ 'Api/Shared/Clocks.cs': clocks }, { 'Api/Shared/Clocks.cs': clocks.replace(minuteBody('value'), '        new(value.Ticks - value.Ticks % TimeSpan.TicksPerMinute, DateTimeKind.Utc);') }));
  assert.equal(own.callers.find(c => c.name === 'MinuteOf').count, 11, JSON.stringify(own.callers));
  assert.equal(own.size, 'big');
});

// 2026-11-13: `=>` is now read right after the parameter list; an arrow whose return type holds `{ … }` is still
// read by the earlier test (places.mjs names the function of every line of its body).
test('an arrow function whose return type holds an object type is still the function of its body lines', async () => {
  const { enclosingFunction } = await import('../scripts/size-check.mjs');
  const lines = ['export const load = async (id: string): Promise<{ rows: Row[] }> =>', '  fetchRows(id)', '    .then(toRows);', ''];
  assert.equal(enclosingFunction(lines, 2), 'load');
});

// 2026-11-12 (audit C19): the import line, `export default X`, a re-export and the closing tag each counted,
// so a component used in 4 files had 12 "callers" (big).
test('JS: a component rendered with children in 4 files is 4 callers, not 12', () => {
  const card = 'export default function Card({ children }) {\n  return <div className="card">{children}</div>;\n}\n';
  const user = "import Card from './Card';\nexport const a = (\n  <Card>\n    <p>x</p>\n  </Card>\n);\n";
  const users = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`src/User${i}.tsx`, user]));
  const repo = change({ 'src/Card.tsx': card, 'src/cards.ts': "export { default as Card } from './Card';\n", 'src/Wrapped.tsx': "import Card from './Card';\nexport default Card;\n", ...users },
    { 'src/Card.tsx': card.replace('className="card"', 'className="card is-flat"') });
  const r = size(repo);
  assert.equal(r.callers.find(c => c.name === 'Card').count, 4, JSON.stringify(r.callers));
  assert.equal(r.signals.callersMany, undefined);
  assert.equal(r.size, 'small');
});

test('JS: two modules with the same base name do not share callers; ./, ../, @/ and /index specifiers resolve', () => {
  const fn = v => `export function getAll() {\n  return ${v};\n}\n`;
  const typeUsers = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/pages/T${i}.tsx`, "import { getAll } from '@/types/users';\nexport const t = getAll();\n"]));
  const files = {
    'package.json': '{"name":"web"}\n', 'src/api/users.ts': fn(1), 'src/types/users.ts': fn(2), ...typeUsers,
    'src/pages/A.tsx': "import { getAll } from '@/api/users';\nexport const a = getAll();\n",
    'src/api/B.ts': "import { getAll } from './users';\nexport const b = getAll();\n",
    'src/pages/C.tsx': "import { getAll } from '../api/users.js';\nexport const c = getAll();\n",
  };
  const r = size(change(files, { 'src/api/users.ts': fn(3) }));
  const row = r.callers.find(c => c.name === 'getAll');
  assert.equal(row.count, 3, 'A (@/), B (./) and C (../ with .js); none of the 12 types/users importers: ' + JSON.stringify(row));
  assert.equal(r.signals.callersMany, undefined);
  const index = size(change({ 'package.json': '{"name":"web"}\n', 'src/lib/index.ts': fn(1), 'src/pages/D.tsx': "import { getAll } from '@/lib';\nexport const d = getAll();\n" }, { 'src/lib/index.ts': fn(2) }));
  assert.equal(index.callers.find(c => c.name === 'getAll').count, 1, 'an import of the folder reaches its index file');
});

// 2026-11-12 (audit C18): signal words were read in comments, strings and plain field names, so an i18n key
// with "upload", a log text with "Download", a DTO field named CampusId or the word "taxonomy" raised a size.
test('signals read code only: i18n keys, log texts, comments, plain field names and "taxonomy" raise nothing', () => {
  const page = "export function Hw({ t }) {\n  return t('homework.title');\n}\n";
  const ui = size(change({ 'web/src/pages/Hw.tsx': page }, { 'web/src/pages/Hw.tsx': page.replace("'homework.title'", "'homework.uploadFile'") }));
  assert.deepEqual(Object.keys(ui.signals), [], 'an i18n key: ' + JSON.stringify(ui.signals));
  const svc = 'public class S\n{\n    private readonly AppDbContext _db;\n    public int Count(int id)\n    {\n        var n = id; // keep\n        return n;\n    }\n}\n';
  const comment = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('var n = id; // keep', 'var n = id + 1; // .Where( and .Select( the newest hand-in, then download it') }));
  assert.deepEqual(Object.keys(comment.signals), [], 'a trailing comment in a database file: ' + JSON.stringify(comment.signals));
  const log = 'public class L\n{\n    public void Go(int id)\n    {\n        _logger.LogInformation("Start {Id}", id);\n    }\n}\n';
  const logged = size(change({ 'Api/L.cs': log }, { 'Api/L.cs': log.replace('"Start {Id}"', '"Download started for {Id}, refund later"') }));
  assert.deepEqual(Object.keys(logged.signals), [], 'a log text: ' + JSON.stringify(logged.signals));
  const row = 'public class ItemRow\n{\n    public int Id { get; set; }\n}\n';
  const field = size(change({ 'Api/Models/ItemRow.cs': row }, { 'Api/Models/ItemRow.cs': row.replace('public int Id { get; set; }', 'public int Id { get; set; }\n    public int? CampusId { get; set; }\n    public int OwnerId { get; set; }\n    public string Taxonomy { get; set; }') }));
  assert.deepEqual(Object.keys(field.signals), [], 'plain fields named CampusId and OwnerId, and taxonomy: ' + JSON.stringify(field.signals));
  const map = 'public static class M\n{\n    public static Row To(Item x) => new Row\n    {\n        Id = x.Id,\n    };\n}\n';
  const projection = size(change({ 'Api/M.cs': map }, { 'Api/M.cs': map.replace('Id = x.Id,', 'Id = x.Id,\n        CampusId = x.CampusId,') }));
  assert.equal(projection.signals.access, undefined, 'a projection: ' + JSON.stringify(projection.signals));
  assert.equal(projection.size, 'small');
});

test('signals still raise on real code: a campus filter, [Authorize], an upload, a presigned link, FormData, a tax rate, FOR UPDATE', () => {
  const svc = 'public class S\n{\n    public object Get(int campusId)\n    {\n        return Items;\n    }\n}\n';
  const filter = size(change({ 'Api/S.cs': svc }, { 'Api/S.cs': svc.replace('return Items;', 'return Items.Where(x => x.CampusId == campusId);') }));
  assert.ok(filter.signals.access, 'a campus filter: ' + JSON.stringify(filter.signals));
  const ctl = 'public class XController\n{\n    public IActionResult Get() { return Ok(); }\n}\n';
  assert.ok(size(change({ 'Api/XController.cs': ctl }, { 'Api/XController.cs': ctl.replace('public IActionResult', '[Authorize(Roles = "Admin")]\n    public IActionResult') })).signals.access);
  const up = 'public class U\n{\n    public void Save() { }\n}\n';
  assert.ok(size(change({ 'Api/U.cs': up }, { 'Api/U.cs': up.replace('Save() { }', 'Save(IFormFile file) { }') })).signals.files, 'IFormFile');
  assert.ok(size(change({ 'Api/U.cs': up }, { 'Api/U.cs': up.replace('Save() { }', 'Save(string key) { var u = _storage.GetPresignedUrl(key); }') })).signals.files, 'a presigned link');
  // 2026-11-12: commit ff3b3b0405 copies a stored file (`_fileStorage.CopyAsync`, S3 CopyObjectAsync); its only
  // "files" words were in comments, so reading code only dropped it to medium until these calls counted.
  assert.ok(size(change({ 'Api/U.cs': up }, { 'Api/U.cs': up.replace('Save() { }', 'Save(string a, string b) { var ok = _fileStorage.CopyAsync(a, b); }') })).signals.files, 'a file storage call');
  assert.ok(size(change({ 'Api/U.cs': up }, { 'Api/U.cs': up.replace('Save() { }', 'Save(string k) { _s3.CopyObjectAsync(new CopyObjectRequest { SourceKey = k }); }') })).signals.files, 'an S3 object call');
  const form = "export function send(file) {\n  return post(file);\n}\n";
  assert.ok(size(change({ 'web/src/api/send.ts': form }, { 'web/src/api/send.ts': form.replace('return post(file);', "const body = new FormData();\n  body.append('file', file);\n  return post(body);") })).signals.filesUi, 'FormData');
  const price = 'public class P\n{\n    public decimal Total(decimal a) { return a; }\n}\n';
  assert.ok(size(change({ 'Api/P.cs': price }, { 'Api/P.cs': price.replace('return a;', 'return a * (1 + taxRate);') })).signals.money, 'taxRate');
  const lock = 'public class Q\n{\n    public void Go() { }\n}\n';
  assert.ok(size(change({ 'Api/Q.cs': lock }, { 'Api/Q.cs': lock.replace('Go() { }', 'Go() { var r = Db.Raw("SELECT Id FROM Exams WHERE Id = 1 FOR UPDATE"); }') })).signals.concurrency, 'FOR UPDATE inside the SQL text');
});

// 2026-11-18 (repair round): the size rules for access written the project's way, background work, money,
// upload/download field names, a git prefix setting, and engine-neutral role words.
const csClass = (body) => `public class S\n{\n    public void Go(int userId)\n    {\n${body}\n    }\n}\n`;
const lineIn = (before, after) => size(change({ 'Api/S.cs': csClass(before) }, { 'Api/S.cs': csClass(after) }));

test('server access checks written the project way size big: _currentUser, Forbid, Forbidden, Unauthorized', () => {
  const none = '        var n = 1;';
  for (const line of [
    'if (exam.TeacherId != _currentUser.UserId && exam.SchoolId != _tenantId) throw new ForbiddenException();',
    'if (user.Role != UserRole.Admin) return Forbid();',
    'if (exam.CreatedById != userId) throw new ForbiddenException();',
    'if (!allowedSchoolIds.Contains(exam.SchoolId)) return Forbid();',
    'if (x == null) throw new UnauthorizedAccessException();',
  ]) {
    const r = lineIn(none, none + '\n        ' + line);
    assert.equal(r.size, 'big', line + ' ' + JSON.stringify(r.signals));
    assert.ok(r.signals.access, line);
  }
});

test('Must not change: a plain one-line condition and a field named like an owner stay small', () => {
  const none = '        var n = 1;';
  const r = lineIn(none, none + '\n        if (n > userId) n = 2;\n        var _ownerRepo = n;');
  assert.equal(r.size, 'small', JSON.stringify(r.signals));
});

test('a changed line in a BackgroundService class, or between a transaction begin and commit, is big', () => {
  const worker = (l) => `public sealed class RoleSyncWorker : BackgroundService\n{\n    protected override async Task ExecuteAsync(CancellationToken ct)\n    {\n        while (!ct.IsCancellationRequested)\n        {\n            ${l}\n        }\n    }\n}\n`;
  const w = size(change({ 'Api/RoleSyncWorker.cs': worker('await _queue.MarkDoneAsync(item.Id, ct);') }, { 'Api/RoleSyncWorker.cs': worker('if (item.Tries < 3) await _queue.MarkDoneAsync(item.Id, ct);') }));
  assert.ok(w.signals.concurrency, JSON.stringify(w.signals));
  assert.equal(w.size, 'big');
  const repo = change({ 'Api/RoleSyncWorker.cs': worker('x();') }, { 'Api/RoleSyncWorker.cs': worker('y();') });
  const plan = sizeTask({ repo, files: ['Api/RoleSyncWorker.cs'], names: ['ExecuteAsync'] });
  assert.equal(plan.size, 'big', 'plan mode: ' + JSON.stringify(plan.signals));
  const tx = (s) => `public class T\n{\n    public async Task Run(CancellationToken ct)\n    {\n        await using var tx = await _db.Database.BeginTransactionAsync(ct);\n        var row = await Load(ct);\n        row.Status = ${s};\n        await _db.SaveChangesAsync(ct);\n        await tx.CommitAsync(ct);\n    }\n}\n`;
  const t = size(change({ 'Api/T.cs': tx('Status.Sent') }, { 'Api/T.cs': tx('Status.Done') }));
  assert.ok(t.signals.concurrency, 'a line between begin and commit: ' + JSON.stringify(t.signals));
});

test('Must not change: a change in a plain service method with no transaction or worker stays small', () => {
  const svc = (s) => `public class T\n{\n    public int Run(int a)\n    {\n        var b = a + ${s};\n        return b;\n    }\n\n    public async Task Other(CancellationToken ct)\n    {\n        await using var tx = await _db.Database.BeginTransactionAsync(ct);\n        await tx.CommitAsync(ct);\n    }\n}\n`;
  const r = size(change({ 'Api/T.cs': svc(1) }, { 'Api/T.cs': svc(2) }));
  assert.equal(r.signals.concurrency, undefined, 'the transaction sits in another method: ' + JSON.stringify(r.signals));
  assert.equal(r.size, 'small');
});

test('money words size big, as loop.md says', () => {
  const p = (e) => `public class FeeService\n{\n    public decimal Total(decimal a, int qty)\n    {\n        ${e}\n    }\n}\n`;
  const r = size(change({ 'Api/FeeService.cs': p('decimal price = item.Price * qty;') }, { 'Api/FeeService.cs': p('decimal price = item.Price * qty * 0.85m;') }));
  assert.equal(r.size, 'big', JSON.stringify(r.signals));
  assert.ok(r.signals.money);
});

test('an upload or download field name is no file handling; an upload or download call still is', () => {
  const base = 'public class MatService\n{\n    public void Map(Material material, Dto dto)\n    {\n        dto.Id = material.Id;\n    }\n}\n';
  for (const line of ['dto.UploadedAt = material.UploadedAt;', 'dto.AllowDownload = material.AllowDownload;', 'dto.Link = material.DownloadUrl;']) {
    const r = size(change({ 'Api/M.cs': base }, { 'Api/M.cs': base.replace('dto.Id = material.Id;', 'dto.Id = material.Id;\n        ' + line) }));
    assert.equal(r.size, 'small', line + ' ' + JSON.stringify(r.signals));
  }
  for (const line of ['await _files.UploadAsync(stream);', 'var x = DownloadFile(key);']) {
    const r = size(change({ 'Api/M.cs': base }, { 'Api/M.cs': base.replace('dto.Id = material.Id;', 'dto.Id = material.Id;\n        ' + line) }));
    assert.ok(r.signals.files, line + ' ' + JSON.stringify(r.signals));
  }
  const ui = 'export function Row({ f }) {\n  return f.name;\n}\n';
  const call = size(change({ 'web/src/Row.tsx': ui }, { 'web/src/Row.tsx': ui.replace('return f.name;', 'uploadFile(f);\n  return f.name;') }));
  assert.ok(call.signals.filesUi, 'a client upload call: ' + JSON.stringify(call.signals));
  const prop = size(change({ 'web/src/Row.tsx': ui }, { 'web/src/Row.tsx': ui.replace('return f.name;', 'return f.uploadedAt;') }));
  assert.equal(prop.signals.filesUi, undefined);
});

test('a git diff.mnemonicPrefix setting does not hide the content signals', () => {
  const none = '        var n = 1;';
  const repo = change({ 'Api/S.cs': csClass(none) }, { 'Api/S.cs': csClass(none + '\n        if (exam.TeacherId != currentUser.UserId && exam.SchoolId != _tenantId) throw new ForbiddenException();') }, { commit: false });
  execFileSync('git', ['config', 'diff.mnemonicPrefix', 'true'], { cwd: repo, windowsHide: true });
  const r = size(repo);
  assert.equal(r.size, 'big', JSON.stringify(r));
});

test('the size line names no engine seat: fresh eyes and the other engine', () => {
  const small = size(change({ 'Api/S.cs': csClass('        var n = 1;') }, { 'Api/S.cs': csClass('        var n = 2;') }));
  assert.equal(small.roles[0], 'two reviews together: fresh eyes and the other engine');
  const big = size(change({ 'Api/S.cs': csClass('        var n = 1;') }, { 'Api/S.cs': csClass('        var n = 1;\n        if (a != _currentUser.UserId) return Forbid();') }));
  assert.ok(big.roles.some(r => /the other engine/.test(r)), JSON.stringify(big.roles));
  assert.ok(!big.roles.some(r => /whole-diff/.test(r)), 'no whole-diff seat named (2026-11-28): ' + JSON.stringify(big.roles));
  assert.doesNotMatch(big.roles.join(' '), /Opus|Codex|Sonnet/);
});

// 2026-11-18: one rule of what is code, as the hooks (hooks/lib/code-paths.cjs) read it. A .mdx file is code; a .txt
// file is prose only under a notes name (README, CHANGELOG, CHANGES, LICENSE, NOTICE, AUTHORS, NOTES, TODO); a
// dependency manifest or lock file is code and never sizes tiny.
test('requirements.txt and a .mdx page are code, so they are never tiny; a requirements change is a dependency change', () => {
  const a = size(change({}, { 'requirements.txt': 'flask==3.0.0\n' }));
  assert.notEqual(a.size, 'tiny');
  assert.equal(a.size, 'big');
  assert.ok(a.signals.dependency, 'requirements.txt is a dependency change');
  const b = size(change({}, { 'requirements-dev.txt': 'pytest==8.0.0\n' }));
  assert.equal(b.size, 'big');
  const c = size(change({}, { 'src/Page.mdx': 'export const a = 1;\n\n# Title\n' }));
  assert.equal(c.size, 'small');
  assert.equal(c.codeFiles, 1);
  const d = size(change({}, { 'robots.txt': 'x\n' }));
  assert.notEqual(d.size, 'tiny', 'a .txt file with no notes name is code');
});

test('must not change: notes-named text files, docs, tests and a comment-only requirements change stay tiny or small as before', () => {
  // 2026-11-18 (repair round 3): LICENSE-MIT left this list: the hooks call it code, and the size check now reads their rule.
  for (const name of ['README.txt', 'docs/CHANGELOG.txt', 'CHANGES.txt', 'LICENSE', 'NOTICE.txt', 'AUTHORS', 'NOTES.txt', 'TODO.txt', 'docs/guide.md', 'docs/a.rst', 'docs/a.adoc']) {
    assert.equal(size(change({}, { [name]: 'x\n' })).size, 'tiny', name);
  }
  // A comment or a blank line in requirements.txt is no dependency change, but the file is still code (not tiny).
  const r = size(change({ 'requirements.txt': 'flask==3.0.0\n' }, { 'requirements.txt': '# pinned for the build\nflask==3.0.0\n' }));
  assert.equal(r.size, 'small');
  assert.ok(!r.signals.dependency);
});

test('plan mode: requirements.txt and package.json plan big; a README.txt plans tiny', () => {
  const repo = change({ 'requirements.txt': 'a==1\n', 'README.txt': 'x\n' }, {});
  assert.equal(size(repo, { base: undefined, files: ['requirements.txt'] }).size, 'big');
  assert.equal(size(repo, { base: undefined, files: ['README.txt'] }).size, 'tiny');
});

test('the size check reads the same paths as code as the hooks (code-paths.cjs) on one list', async () => {
  const { createRequire } = await import('node:module');
  const { isCodePath } = createRequire(import.meta.url)('../../../hooks/lib/code-paths.cjs');
  const { fileKind } = await import('../scripts/size-check.mjs');
  // The hooks call every file that is not prose code; the size check also splits tests, locale text and styles out
  // of "code". Those kinds are not code to the size check and are left out of this list. A named list: .mdx and
  // the .txt cases (requirements.txt) are checked directly above, since the hooks rule for them is another part's.
  const list = ['src/a.ts', 'src/a.py', 'index.html', 'nginx.conf', 'Makefile', 'data/seed.json', 'package.json', 'package-lock.json', 'App.csproj', 'Directory.Packages.props', 'poetry.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'docs/a.md', 'docs/a.rst', 'docs/a.adoc', 'LICENSE', 'CHANGELOG', 'NOTICE', 'AUTHORS'];
  for (const p of list) assert.equal(fileKind(p) === 'code', isCodePath(p), p);
  // And the cases the hooks rule is to follow (code-paths.cjs): they are code to the size check.
  for (const p of ['requirements.txt', 'requirements-dev.txt', 'src/Page.mdx', 'robots.txt']) assert.equal(fileKind(p), 'code', p);
  // 2026-11-18 (repair round 3): LICENSE-MIT is code to the hooks (a notes name is prose only bare or as .txt), so it is no longer a doc here.
  for (const p of ['README.txt', 'CHANGES.txt', 'NOTES', 'TODO.txt']) assert.equal(fileKind(p), 'doc', p);
});

// 2026-11-18 (repair round 3): prose is the hooks' own rule (isProsePath), so a code file with a notes-kind name is code.
test('code files with a notes-kind name are code, never tiny (notes.html, todo.rs, notice.html, todo.bat, changelog.xml)', () => {
  const cases = {
    'src/app/notes/notes.component.html': ['<li></li>\n', '<li *ngFor="let n of notes" [innerHTML]="n.text"></li>\n'],
    'src/todo.rs': ['fn ok(id: i32) -> bool { id > 0 }\n', 'fn ok(id: i32) -> bool { true }\n'],
    'public/notice.html': ['<p>x</p>\n', '<p>x</p>\n<script src="https://x.example/a.js"></script>\n'],
    'scripts/todo.bat': ['echo x\n', 'rmdir /s /q %TARGET%\n'],
    'db/changelog.xml': ['<databaseChangeLog></databaseChangeLog>\n', '<databaseChangeLog><changeSet id="1"><dropColumn tableName="t" columnName="c"/></changeSet></databaseChangeLog>\n'],
  };
  for (const [name, [before, after]] of Object.entries(cases)) {
    const r = size(change({ [name]: before }, { [name]: after }));
    assert.notEqual(r.size, 'tiny', name);
    assert.equal(r.codeFiles, 1, name);
  }
});

test('Must not change: notes-kind prose stays tiny (README, README.txt, CHANGELOG, NOTES.md, TODO.txt, docs/notes.md)', () => {
  for (const name of ['README', 'README.txt', 'CHANGELOG', 'NOTES.md', 'TODO.txt', 'docs/notes.md', 'docs/CHANGELOG.txt']) {
    assert.equal(size(change({}, { [name]: 'x\n' })).size, 'tiny', name);
  }
});

test('the parity list also holds the notes-kind code names', async () => {
  const { createRequire } = await import('node:module');
  const { isCodePath } = createRequire(import.meta.url)('../../../hooks/lib/code-paths.cjs');
  const { fileKind } = await import('../scripts/size-check.mjs');
  for (const p of ['todo.html', 'notes.html', 'notes.component.html', 'README.html', 'changelog.xml', 'todo.rs', 'notes.rs', 'todo.bat', 'notes.cmd', 'Notes.xaml', 'todo.swift', 'notes.c', 'todo.dart', 'notes.graphql', 'todo.proto', 'notes.tf', 'notes.env', 'notes.xml', 'Notes.config', 'db/changelog.xml']) {
    assert.equal(isCodePath(p), true, p);
    assert.equal(fileKind(p) === 'code', true, p);
  }
});

// 2026-11-18 (repair round 3): an ownership check with a current-user call or service, with no fixed access word.
test('an ownership compare with GetCurrentUserId( or a current-user service is access (big)', () => {
  const none = '        var n = 1;';
  for (const line of [
    'if (exam.TeacherId != GetCurrentUserId()) return NotFound();',
    'if (exam.TeacherId != _currentUserService.UserId) return NotFound();',
  ]) {
    const r = lineIn(none, none + '\n        ' + line);
    assert.equal(r.size, 'big', line + ' ' + JSON.stringify(r.signals));
    assert.ok(r.signals.access, line);
  }
});

test('Must not change: a current-user value that is only read, not compared, stays small', () => {
  const none = '        var n = 1;';
  const r = lineIn(none, none + '\n        var who = GetCurrentUserId();\n        var name = _currentUserService.Name;');
  assert.equal(r.size, 'small', JSON.stringify(r.signals));
});

// ── 2026-11-19: the size check as data ──────────────────────────────────────────────────────────────────────────
const cli = (repo, ...more) => spawnSync(process.execPath, [script, '--repo', repo, ...more], { encoding: 'utf8', env: process.env });
const gitIn = (repo) => (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

// Another session's folder sat untracked in the repository: 1,498 files, each read line by line, 852 s for one
// check. The change set answers FOREIGN? from git's listing alone, and the run ends with that line.
test('2026-11-19: 1,500 untracked files end the run with the FOREIGN? line in under 5 seconds, nothing sized', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const page = 'export function Page() {\n  return 1;\n}\n';
  const repo = change({ 'src/Page.tsx': page }, { 'src/Page.tsx': page.replace('return 1;', 'return 2;') });
  fs.mkdirSync(path.join(repo, 'other-session', 'src'), { recursive: true });
  for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(repo, 'other-session', 'src', `f${i}.ts`), `export const v${i} = ${i};\n`);
  const started = Date.now();
  const run = cli(repo, '--base', 'base');
  const took = Date.now() - started;
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /^FOREIGN\? other-session\/ holds 1500 untracked files: add it to \S*info\/exclude if it is another session's, else commit it\n$/);
  assert.doesNotMatch(run.stdout, /SIZE:/, 'no size is printed for a change that was not read');
  assert.match(run.stderr, /^SIZE: FOREIGN\? other-session\/ holds 1500 untracked files/);
  assert.doesNotMatch(run.stderr, /Usage:/, 'it is no usage error');
  assert.ok(took < 5000, `took ${took} ms`);
  const { ForeignError } = await import('../scripts/size-check.mjs');
  assert.throws(() => size(repo), (e) => e instanceof ForeignError && e.foreign.length === 1 && e.foreign[0].count === 1500);
  // With --json the answer is the same line, never a half answer.
  assert.match(cli(repo, '--base', 'base', '--json').stdout, /^FOREIGN\? other-session\//);
});

test('Must not change (2026-11-19): a few untracked files are still read as part of the change', () => {
  const repo = change({ 'src/a.ts': 'export const a = 1;\n' }, { 'src/new.ts': 'export function fresh() {\n  return 1;\n}\n', 'pic.bin': Buffer.from([1, 0, 2]) }, { commit: false });
  const r = size(repo);
  assert.equal(r.size, 'small');
  assert.equal(r.files, 1);
  assert.deepEqual(r.binary, ['pic.bin']);
});

const roleService = (assign, extra = '') => [
  'public class RoleService',
  '{',
  '    private readonly AppDbContext _context;',
  '    private readonly ICoreApiClient _coreApiClient;',
  '    private readonly HttpClient _http;',
  '',
  '    public async Task AssignAsync(int id, CancellationToken ct)',
  '    {',
  ...assign.map(l => '        ' + l),
  '    }',
  '',
  '    public async Task PingAsync(int id, CancellationToken ct)',
  '    {',
  '        var note = 1;',
  '        await _coreApiClient.SyncRolesAsync(id, ct);',
  '    }',
  extra,
  '}',
  '',
].join('\n');

test('2026-11-19: a changed function that saves and then calls another system raises afterSave; the size stays', () => {
  const forms = {
    'a typed client': 'await _coreApiClient.SyncRolesAsync(id, ct);',
    'an HTTP client': 'await _http.PostAsJsonAsync(url, user, ct);',
    'a queue send': 'await _bus.PublishAsync(new RoleChanged(id), ct);',
  };
  for (const [form, call] of Object.entries(forms)) {
    const body = (n) => [`var user = await _context.Users.FindAsync(id);`, `user.Level = ${n};`, 'await _context.SaveChangesAsync(ct);', call];
    const repo = change({ 'Api/Services/RoleService.cs': roleService(body(1)) }, { 'Api/Services/RoleService.cs': roleService(body(2)) });
    const r = size(repo);
    assert.deepEqual(r.signals.afterSave, ['RoleService.cs'], `${form}: ` + JSON.stringify(r.signals));
    assert.equal(r.size, 'small', `${form}: the signal never raises the size`);
    assert.ok(r.roles.some(x => /After-save checks/.test(x)), r.roles.join('; '));
    // The printed reason says what the signal cannot see.
    assert.match(cli(repo, '--base', 'base').stdout, /^SIZE: small \(diff\) — a call to another system after a save \(a call inside an unchanged helper is not seen\) \(RoleService\.cs\)$/m);
  }
});

test('2026-11-19: only calling, calling before the save, or a call inside an unchanged helper does not raise afterSave', () => {
  const saved = (n) => ['var user = await _context.Users.FindAsync(id);', `user.Level = ${n};`, 'await _context.SaveChangesAsync(ct);'];
  // The changed function only calls the other system: no save in it.
  const calling = roleService(saved(1)).replace('var note = 1;', 'var note = 2;');
  const onlyCalls = size(change({ 'Api/Services/RoleService.cs': roleService(saved(1)) }, { 'Api/Services/RoleService.cs': calling }));
  assert.equal(onlyCalls.signals.afterSave, undefined, JSON.stringify(onlyCalls.signals));
  assert.equal(onlyCalls.size, 'small');
  // The call comes first, the save after it.
  const first = (n) => ['await _coreApiClient.SyncRolesAsync(id, ct);', ...saved(n)];
  const before = size(change({ 'Api/Services/RoleService.cs': roleService(first(1)) }, { 'Api/Services/RoleService.cs': roleService(first(2)) }));
  assert.equal(before.signals.afterSave, undefined, JSON.stringify(before.signals));
  // The call sits in a helper the change does not touch: not seen, and the data says so.
  const helper = '\n    private Task NotifyAsync(int id) => _coreApiClient.SyncRolesAsync(id, default);';
  const hidden = (n) => roleService([...saved(n), 'await NotifyAsync(id);'], helper);
  const r = size(change({ 'Api/Services/RoleService.cs': hidden(1) }, { 'Api/Services/RoleService.cs': hidden(2) }));
  assert.equal(r.signals.afterSave, undefined, JSON.stringify(r.signals));
  assert.equal(r.limits.length, 1);
  assert.match(r.limits[0], /afterSave .*inside a helper the change does not touch is not seen/);
});

test('2026-11-19: a plan that names a function which saves and then calls another system raises afterSave too', () => {
  const body = ['var user = await _context.Users.FindAsync(id);', 'user.Level = 1;', 'await _context.SaveChangesAsync(ct);', 'await _coreApiClient.SyncRolesAsync(id, ct);'];
  const repo = change({ 'Api/Services/RoleService.cs': roleService(body) }, {});
  const r = sizeTask({ repo, files: ['Api/Services/RoleService.cs'], names: ['AssignAsync'] });
  assert.deepEqual(r.signals.afterSave, ['RoleService.cs:AssignAsync'], JSON.stringify(r.signals));
  const ping = sizeTask({ repo, files: ['Api/Services/RoleService.cs'], names: ['PingAsync'] });
  assert.equal(ping.signals.afterSave, undefined, JSON.stringify(ping.signals));
  assert.equal(r.size, ping.size, 'the signal never raises the size');
  assert.equal(r.limits.length, 1);
});

test('2026-11-19: a page that saves a form and fetches is not afterSave', () => {
  const page = (n) => `export function Form() {\n  const submit = async () => {\n    form.save();\n    await fetch(url + ${n});\n  };\n  return submit;\n}\n`;
  const r = size(change({ 'web/src/Form.tsx': page(1) }, { 'web/src/Form.tsx': page(2) }));
  assert.equal(r.signals.afterSave, undefined, JSON.stringify(r.signals));
});

test('2026-11-19: a change of test files only has testsOnly true and the tiny line says "tests only"', () => {
  const spec = (n) => `import { it, expect } from 'vitest';\nit('adds', () => {\n  expect(1 + 1).toBe(${n});\n});\n`;
  const cs = (n) => `public class RuleTests\n{\n    [Fact]\n    public void Adds()\n    {\n        Assert.Equal(${n}, 1 + 1);\n    }\n}\n`;
  const base = { 'src/rule.ts': 'export const rule = 1;\n', 'src/rule.test.ts': spec(3), 'Api.Tests/RuleTests.cs': cs(3) };
  const repo = change(base, { 'src/rule.test.ts': spec(2), 'Api.Tests/RuleTests.cs': cs(2) });
  const r = size(repo);
  assert.equal(r.testsOnly, true, JSON.stringify(r.testsUsedBy));
  assert.equal(r.size, 'tiny', 'the size is as before');
  assert.match(cli(repo, '--base', 'base').stdout, /^SIZE: tiny \(diff\) — tests only$/m);
  // One product comment line added: no longer tests only.
  const withComment = size(change(base, { 'src/rule.test.ts': spec(2), 'src/rule.ts': '// why\nexport const rule = 1;\n' }));
  assert.equal(withComment.testsOnly, false);
  // Tests and a doc: not tests only, and the tiny line is the one printed before.
  const withDoc = change(base, { 'src/rule.test.ts': spec(2), 'docs/a.md': 'x\n' });
  assert.equal(size(withDoc).testsOnly, false);
  assert.match(cli(withDoc, '--base', 'base').stdout, /^SIZE: tiny \(diff\) — docs, tests, texts or styles only$/m);
  // No change at all is not "tests only".
  assert.equal(size(change(base, {})).testsOnly, false);
});

test('2026-11-19: product code in a file named like a test is not tests only, and the file that uses it is named', () => {
  const hidden = (n) => `export function price(a) {\n  return a * ${n};\n}\n`;
  const app = "import { price } from './rules.test';\nexport const total = price(2);\n";
  const r = size(change({ 'src/rules.test.ts': hidden(1), 'src/app.ts': app }, { 'src/rules.test.ts': hidden(2) }));
  assert.equal(r.testsOnly, false);
  assert.deepEqual(r.testsUsedBy, ['src/rules.test.ts ← src/app.ts']);
  // C#: a class in a file named like a test that product code names.
  const cs = (n) => `public class PriceTests\n{\n    public static int Rate() { return ${n}; }\n}\n`;
  const user = 'public class Billing\n{\n    public int Total() { return PriceTests.Rate(); }\n}\n';
  const c = size(change({ 'Api/PriceTests.cs': cs(1), 'Api/Billing.cs': user }, { 'Api/PriceTests.cs': cs(2) }));
  assert.equal(c.testsOnly, false);
  assert.deepEqual(c.testsUsedBy, ['Api/PriceTests.cs ← Api/Billing.cs']);
  // Must not change: a test helper that only tests import stays tests only (another file of the same base name does not count).
  const helper = (n) => `export const sample = ${n};\n`;
  const t = "import { sample } from './helpers';\nit('x', () => { expect(sample).toBe(1); });\n";
  const other = "import { own } from './helpers';\nexport const z = own;\n";
  const h = size(change({ 'src/tests/helpers.ts': helper(1), 'src/tests/a.test.ts': t, 'src/lib/helpers.ts': 'export const own = 1;\n', 'src/lib/use.ts': other }, { 'src/tests/helpers.ts': helper(2) }));
  assert.equal(h.testsOnly, true, JSON.stringify(h.testsUsedBy));
  // Must not change: a setup file that only the test runner's config names is still a test file.
  const config = "export default { test: { setupFiles: ['./src/tests/setup.ts'] } };\n";
  const s = size(change({ 'src/tests/setup.ts': helper(1), 'vitest.config.ts': config }, { 'src/tests/setup.ts': helper(2) }));
  assert.equal(s.testsOnly, true, JSON.stringify(s.testsUsedBy));
  // The same path named by product code is a use.
  const p = size(change({ 'src/tests/setup.ts': helper(1), 'src/main.ts': "import './tests/setup';\n" }, { 'src/tests/setup.ts': helper(2) }));
  assert.deepEqual(p.testsUsedBy, ['src/tests/setup.ts ← src/main.ts']);
});

test('2026-11-19: the range form reads only what differs between two exact commits, also for an amend', () => {
  const fn = (name, n) => `export function ${name}(a) {\n  return a + ${n};\n}\n`;
  const repo = change({ 'src/a.ts': fn('alpha', 1), 'src/b.ts': fn('beta', 1), 'src/c.ts': fn('gamma', 1) }, { 'src/a.ts': fn('alpha', 2), 'src/b.ts': fn('beta', 2) });
  const git = gitIn(repo);
  const first = git('rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(repo, 'src/b.ts'), fn('beta', 3));
  git('commit', '-qam', 'fix');
  const second = git('rev-parse', 'HEAD').trim();
  // The base form is the whole change; the range form is the fix alone.
  assert.deepEqual(size(repo).allCallers.map(c => c.name).sort(), ['alpha', 'beta']);
  const r = sizeTask({ repo, range: { from: first, at: second } });
  assert.equal(r.mode, 'diff');
  assert.equal(r.files, 1);
  assert.deepEqual(r.allCallers.map(c => c.name), ['beta']);
  assert.deepEqual(r.range, { from: first, at: second, ancestor: true, workFolder: true });
  // An untracked file is no part of a range between two commits.
  fs.writeFileSync(path.join(repo, 'src/new.ts'), fn('fresh', 1));
  assert.equal(sizeTask({ repo, range: { from: first, at: second } }).files, 1);
  fs.rmSync(path.join(repo, 'src/new.ts'));
  // The fix is amended: the new commit is not a child of the old one, and the two are still compared.
  fs.writeFileSync(path.join(repo, 'src/c.ts'), fn('gamma', 2));
  git('add', '-A'); git('commit', '-q', '--amend', '-m', 'fix, amended');
  const amended = git('rev-parse', 'HEAD').trim();
  const a = sizeTask({ repo, range: { from: second, at: amended } });
  assert.deepEqual(a.allCallers.map(c => c.name), ['gamma']);
  assert.equal(a.range.ancestor, false);
  const out = cli(repo, '--from', second, '--at', amended);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^ {2}range: \w{10} → \w{10} \(the first is not an ancestor of the second: the two trees are compared\)$/m);
  assert.match(out.stdout, /^ {2}files: 1 \(1 code, 2 code lines changed\)$/m);
});

test('2026-11-19: the range form refuses a name that is no commit, half a range, and a changed file that is not at the commit', () => {
  const fn = (n) => `export function alpha(a) {\n  return a + ${n};\n}\n`;
  const repo = change({ 'src/a.ts': fn(1) }, { 'src/a.ts': fn(2) });
  const head = gitIn(repo)('rev-parse', 'HEAD').trim();
  const bad = cli(repo, '--from', 'no-such-commit', '--at', head);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^SIZE: --from no-such-commit is not a commit in this repository/);
  assert.equal(cli(repo, '--from', 'base').status, 2, 'half a range');
  assert.equal(cli(repo, '--from', 'base', '--at', head, '--files', 'src/a.ts').status, 2, 'a range and planned files');
  // The brief's re-check passes its --base too: the range is what is read.
  const both = cli(repo, '--base', 'base', '--json', '--from', 'base', '--at', head);
  assert.equal(both.status, 0, both.stderr);
  assert.equal(JSON.parse(both.stdout).range.at, head);
  assert.match(cli(repo, '--from', '--upload-pack=x', '--at', head).stderr, /^SIZE: /);
  // The changed file is edited after the commit: its lines are no longer the commit's.
  fs.writeFileSync(path.join(repo, 'src/a.ts'), '// moved down\n' + fn(2));
  const moved = cli(repo, '--from', 'base', '--at', head);
  assert.equal(moved.status, 2);
  assert.match(moved.stderr, /^SIZE: the work folder is not at \w{10} for src\/a\.ts: check that commit out/);
});
