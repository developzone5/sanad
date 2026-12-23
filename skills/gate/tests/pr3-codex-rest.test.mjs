// pr3-codex-rest.test.mjs — the Codex review of PR 111 (2026-12-12): one test per confirmed finding of this helper's files
// (F1, F2's start call, F3, F17, F20, F22, F23, F24, F25, F26). Each test runs the real code on the finding's input in its
// own temp folders (SANAD_STATE_DIR, an empty global git config, an empty projects folder for session logs).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..', '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-codex-rest-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects') });
delete process.env.CLAUDE_CODE_SESSION_ID;
fs.mkdirSync(process.env.SANAD_PROJECTS_DIR, { recursive: true });

const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function repoWith(files = { 'a.js': 'export const a = 1;\n' }) {
  const repo = path.join(root, 'repo-' + (++cases));
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'config', 'core.autocrlf', 'false');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  gitIn(repo, 'add', '--all');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  return repo;
}

// ---- F1: every agent and skill front matter is YAML a strict parser reads -----------------------------------------------
// A small YAML-safe check of one `key: value` line: a plain value never holds ": " or " #", never ends in ":" and never
// starts with an indicator; a double-quoted value escapes its quotes and backslashes; a single-quoted value doubles its
// quotes. It gives the value as a YAML parser reads it, or throws with the reason.
function yamlValue(raw) {
  const v = String(raw);
  if (v.startsWith('"')) {
    if (v.length < 2 || !v.endsWith('"')) throw new Error('a double-quoted value is not closed');
    const inner = v.slice(1, -1);
    let out = '';
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (ch === '"') throw new Error('an unescaped " inside a double-quoted value');
      if (ch === '\\') {
        const next = inner[++i];
        const map = { '"': '"', '\\': '\\', '/': '/', n: '\n', t: '\t', r: '\r', 0: '\0' };
        if (!(next in map)) throw new Error(`an unknown escape \\${next}`);
        out += map[next];
      } else out += ch;
    }
    return out;
  }
  if (v.startsWith("'")) {
    if (v.length < 2 || !v.endsWith("'")) throw new Error('a single-quoted value is not closed');
    const inner = v.slice(1, -1);
    if (/'(?!')/.test(inner.replace(/''/g, ''))) throw new Error("a lone ' inside a single-quoted value");
    return inner.replace(/''/g, "'");
  }
  if (/: /.test(v)) throw new Error('a plain value holds ": " (YAML reads a mapping there)');
  if (/\s#/.test(v)) throw new Error('a plain value holds " #" (YAML reads a comment there)');
  if (/:$/.test(v)) throw new Error('a plain value ends in ":"');
  if (/^(?:[[\]{}#&*!|>%@`,]|[-?:](?:\s|$))/.test(v)) throw new Error('a plain value starts with a YAML indicator');
  return v;
}
function frontMatter(file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(file, 'utf8'));
  assert.ok(m, file + ': no front matter');
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const kv = /^([\w-]+):(?: (.*))?$/.exec(line);
    assert.ok(kv, `${file}: "${line}" is no key: value line`);
    try { out[kv[1]] = yamlValue(kv[2] || ''); } catch (error) { assert.fail(`${path.relative(ROOT, file)} ${kv[1]}: ${error.message}`); }
  }
  return out;
}
const frontFiles = () => [
  ...fs.readdirSync(path.join(ROOT, 'agents')).filter((f) => f.endsWith('.md')).map((f) => path.join(ROOT, 'agents', f)),
  ...fs.readdirSync(path.join(ROOT, 'skills')).map((d) => path.join(ROOT, 'skills', d, 'SKILL.md')).filter((f) => fs.existsSync(f)),
  ...fs.readdirSync(path.join(ROOT, 'codex', 'skills')).map((d) => path.join(ROOT, 'codex', 'skills', d, 'SKILL.md')).filter((f) => fs.existsSync(f)),
];

test('[codex 111 F1] every agent and skill front matter parses as YAML; the Codex sanad entry keeps the canonical description', () => {
  // The check itself: the shapes the finding names are refused, the quoted forms are read back.
  assert.throws(() => yamlValue('ask once (no Codex: Claude, not asked)'), /": "/);
  assert.equal(yamlValue('"a: b \\"c\\""'), 'a: b "c"');
  assert.equal(yamlValue("'it''s: fine'"), "it's: fine");
  const files = frontFiles();
  for (const name of ['agents/second-reviewer.md', 'skills/sanad/SKILL.md', 'codex/skills/sanad/SKILL.md']) assert.ok(files.includes(path.join(ROOT, name)), name);
  const fronts = new Map(files.map((f) => [f, frontMatter(f)]));
  for (const [f, fm] of fronts) assert.ok(fm.name && fm.description, `${path.relative(ROOT, f)}: name and description`);
  const sanad = fronts.get(path.join(ROOT, 'skills', 'sanad', 'SKILL.md'));
  assert.match(sanad.description, /\(no Codex: Claude, not asked\)/, 'the words stay; only the quoting changed');
  assert.equal(fronts.get(path.join(ROOT, 'codex', 'skills', 'sanad', 'SKILL.md')).description, sanad.description);
  assert.match(fronts.get(path.join(ROOT, 'agents', 'second-reviewer.md')).description, /^Sanad second reviewer, the other engine's seat .*first words are "You are the independent reviewer"\.$/);
});

// ---- F2: `sanad.mjs start` saves the code writer before the background probe can change the account's list -------------
const { main } = await import('../scripts/sanad.mjs');
const run = async (...argv) => { const lines = []; const status = await main(argv, (l) => lines.push(l)); return { status, out: lines.join('\n') }; };

test('[codex 111 F2] start saves the writer; a later probe that finds Opus never makes the writer (Sonnet) the second reviewer', async () => {
  const { secondReviewer, writerFile } = await import('../scripts/models.mjs');
  const repo = repoWith();
  const notes = path.join(root, 'notes-f2');
  const before = process.env.SANAD_ACCOUNT_MODELS;
  try {
    process.env.SANAD_ACCOUNT_MODELS = 'sonnet';      // no Opus: Sonnet writes the code
    const r = await run('start', '--repo', repo, '--notes', notes, '--engine', 'claude');
    assert.equal(r.status, 0, r.out);
    assert.ok(fs.existsSync(writerFile(notes)), 'start saves writer.json in the notes folder');
    assert.equal(JSON.parse(fs.readFileSync(writerFile(notes), 'utf8')).model, 'sonnet', 'the writer is saved by start');
    process.env.SANAD_ACCOUNT_MODELS = 'opus,sonnet'; // the background probe found Opus later
    const second = secondReviewer({ notes });
    assert.match(String(second.blocker), /^SECOND REVIEWER BLOCKED: Sonnet writes the code of this task/, JSON.stringify(second));
    // A second start keeps the first save.
    await run('start', '--repo', repo, '--notes', notes, '--engine', 'claude');
    assert.equal(JSON.parse(fs.readFileSync(writerFile(notes), 'utf8')).model, 'sonnet');
  } finally { if (before === undefined) delete process.env.SANAD_ACCOUNT_MODELS; else process.env.SANAD_ACCOUNT_MODELS = before; }
});

// ---- F3: with no session log the notes come from the second reviewer's reports too --------------------------------------
test('[codex 111 F3] no session log: a Bug in second-review.md is read beside a passing claude-fresh.md', async () => {
  const { sessionNotes, reportFilesOf } = await import('../scripts/notes.mjs');
  const repo = repoWith();
  const notes = path.join(root, 'notes-f3');
  const r = await run('start', '--repo', repo, '--notes', notes, '--engine', 'claude');
  assert.equal(r.status, 0, r.out);
  fs.writeFileSync(path.join(notes, 'claude-fresh.md'), 'RECOMMEND: PASS\n\nNOTES: none\n');
  fs.writeFileSync(path.join(notes, 'second-review.md'), ['RECOMMEND: FAIL', '', 'NOTES:', 'Bug | a.js:1 | the value is never checked | a wrong value is saved', 'END NOTES', ''].join('\n'));
  fs.writeFileSync(path.join(notes, 'second-bigfix-1.md'), ['RECOMMEND: FAIL', '', 'NOTES:', 'Bug | a.js:2 | the fix skips the empty list | an empty list is saved', 'END NOTES', ''].join('\n'));
  assert.deepEqual(reportFilesOf(notes).map((f) => path.basename(f)).sort(), ['claude-fresh.md', 'second-bigfix-1.md', 'second-review.md']);
  const list = sessionNotes({ notes });
  assert.equal(list.source, 'reports');
  const bugs = [...list].filter((n) => n.kind === 'Bug' && n.state === 'open').map((n) => `${n.seat} ${n.place}`).sort();
  assert.deepEqual(bugs, ['second-bigfix-1.md a.js:2', 'second-review.md a.js:1'], JSON.stringify([...list]));
});

// ---- F17: a page file among a server side's fix files is a page change ----------------------------------------------------
const { STEPS, pageSide } = await import('../scripts/steps.mjs');
const F = {
  lane: 'small', size: 'small', base: 'b', installs: [], switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false }, open: { places: 0, siblings: 0 },
  git: { head: 'h', clean: true, ahead: 0 }, pins: [], lastPin: null, proof: { done: false }, checks: {}, suite: { done: false },
  notes: { known: true, all: [], open: [] }, decisions: [], ticket: {}, browser: null,
};
const ctx = (sides) => ({ gate: '/g', repo: '/r', notes: root + '/n17', base: 'b', engine: 'claude', size: 'small', sides });
const textOf = (step, c, f) => STEPS.find((s) => s.id === step).lines(c, f).map((l) => l.text).join('\n');

test('[codex 111 F17] --side server --fix-files Views/Home/Index.cshtml -- dotnet test: the plan asks for accounts and the end runs the browser check', () => {
  fs.mkdirSync(root + '/n17', { recursive: true });
  const page = ctx([{ name: 'server', test: 'dotnet test', fixFiles: ['Views/Home/Index.cshtml'] }]);
  assert.equal(pageSide(page), true);
  assert.match(textOf('ready', page, F), /browser-check\.mjs run --notes /);
  assert.match(textOf('size', page, { ...F, browser: { record: false, asked: false } }), /^BROWSER ACCOUNTS: /m);
  // A server side that changes no page file stays without the browser check.
  const server = ctx([{ name: 'server', test: 'dotnet test', fixFiles: ['Services/Rules.cs'] }]);
  assert.equal(pageSide(server), false);
  assert.doesNotMatch(textOf('ready', server, F), /browser-check\.mjs/);
});

// ---- F20: only second-review.md fills the second reviewer's first-round seat ----------------------------------------------
test('[codex 111 F20] a first round with only second-review-old.md (RECOMMEND: PASS) is missing the other engine', async () => {
  const { otherReports } = await import('../scripts/sanad.mjs');
  const { firstRound } = await import('../scripts/trusted.mjs');
  const dir = path.join(root, 'notes-f20');
  fs.mkdirSync(dir, { recursive: true });
  const put = (name, at) => { const f = path.join(dir, name); fs.writeFileSync(f, 'RECOMMEND: PASS\nNOTES: none\n'); fs.utimesSync(f, new Date(at), new Date(at)); };
  const fresh = { id: 'r1', seat: 'fresh eyes', launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:10:00Z' };
  const seats = ['fresh eyes', 'other engine'];
  put('second-review-old.md', '2026-11-28T09:15:00Z');
  assert.deepEqual(otherReports(dir, 'claude', false, { firstRoundOnly: true }), []);
  assert.deepEqual(firstRound(seats, [fresh], otherReports(dir, 'claude', false, { firstRoundOnly: true })), { need: 2, have: 1, missing: ['other engine'] });
  put('second-review.md', '2026-11-28T09:16:00Z');
  assert.deepEqual(firstRound(seats, [fresh], otherReports(dir, 'claude', false, { firstRoundOnly: true })), { need: 2, have: 2, missing: [] });
});

// ---- F22: a record that lacks its test evidence never counts ---------------------------------------------------------------
test('[codex 111 F22] a caught result of only { id, tree, state } and run facts of only { tree, green } prove nothing', async () => {
  const pr = await import('../scripts/proof-record.mjs');
  const F22 = 'src/rules.test.cjs', title = '[C1] returns the correct value';
  const repo = repoWith({ 'calc.cjs': 'module.exports = { value: () => 2 };\n', [F22]: `describe('rules', () => {\n  it('${title}', () => {\n    expect(1).toBe(1);\n  });\n});\n` });
  const KEY = pr.recordKey(['node', 'check.cjs'], '');
  const B1 = { name: 'value is wrong', file: 'calc.cjs', find: '() => 2', put: '() => 3', mustFail: ['[C1]'] };
  const tree = pr.codeFingerprint(repo);
  const line = pr.declaredTests(fs.readFileSync(path.join(repo, F22), 'utf8'), F22).find((d) => d.titles.includes(title)).line;
  pr.writeRunFacts(repo, KEY, { tree, run: 'run-1', green: true });
  pr.writeBreakResult(repo, KEY, B1, { state: 'caught', tree, run: 'run-1', caught: [{ file: F22, line, title, ran: 'rules > ' + title }] });
  assert.deepEqual(pr.breakStates(repo, KEY, [B1]).map((s) => [s.state, s.counts]), [['proved', true]], 'the whole record counts');
  const file = fs.readdirSync(pr.proofDir()).map((n) => path.join(pr.proofDir(), n)).find((f) => { try { return path.resolve(JSON.parse(fs.readFileSync(f, 'utf8')).top) === path.resolve(repo); } catch { return false; } });
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const id = pr.breakId(B1);
  record.perBreak[KEY][id] = { id, tree, state: 'caught' };
  record.runs[KEY][tree] = { tree, green: true };
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  assert.deepEqual(pr.breakStates(repo, KEY, [B1]).map((s) => [s.state, s.counts]), [['run', false]]);
  assert.equal(pr.provenTests(repo).size, 0);
  // Facts complete again, the result still incomplete: still nothing.
  record.runs[KEY][tree] = { tree, run: 'run-1', green: true, redOld: {}, files: {} };
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  assert.deepEqual(pr.breakStates(repo, KEY, [B1]).map((s) => [s.state, s.counts]), [['run', false]]);
});

// ---- F23: the documented end of a task runs the command that records the first task ---------------------------------------
test('[codex 111 F23] loop.md Step 5 finishes through sanad.mjs end, the command that writes first-task.json', () => {
  const loop = fs.readFileSync(path.join(ROOT, 'skills', 'sanad', 'reference', 'loop.md'), 'utf8');
  const step5 = loop.slice(loop.indexOf('## Step 5 —'));
  assert.match(step5, /Run `sanad\.mjs end`/);
  assert.doesNotMatch(step5, /`sanad\.mjs pr-body`|`notes\.mjs verdict --gate`/, 'no finishing route that skips the first-task record');
  assert.match(fs.readFileSync(path.join(ROOT, 'skills', 'gate', 'scripts', 'run-steps.mjs'), 'utf8'), /markFirstTaskDone\(/, 'end writes the record');
});

// ---- F24: `end` prints the three promised lines ------------------------------------------------------------------------------
test('[codex 111 F24] end prints the three EXPLAIN THE TASK lines, one per item, after its header', async () => {
  const { runCommand, EXPLAIN_TASK } = await import('../scripts/run-steps.mjs');
  const dir = `${root.replace(/\\/g, '/')}/f24`;
  const gate = `${dir}/gate`, notes = `${dir}/notes`, top = `${dir}/repo`;
  for (const d of [gate, notes, top]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(`${gate}/sanad.mjs`, 'console.log("PR text written");\n');
  fs.writeFileSync(`${gate}/notes.mjs`, 'console.log("GATE: PASS"); console.log("TASK REPORT: time — 1 min wall");\n');
  const f = { ...F, top, notesDir: notes };
  const c = { gate, repo: top, notes, base: 'b', engine: 'claude', size: 'small', sides: [] };
  const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => c };
  const lines = [];
  const code = await runCommand('end', { repo: top, notes, sanad }, (l) => lines.push(l));
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  const head = lines.indexOf(EXPLAIN_TASK);
  assert.ok(head >= 0, out);
  const three = lines.slice(head + 1, head + 4);
  assert.match(three[0], /^EXPLAIN THE TASK 1\/3: what was asked or wrong — .*ticket-text\.md/, out);
  assert.match(three[1], /^EXPLAIN THE TASK 2\/3: what changed — .*pr-body\.md/, out);
  assert.match(three[2], /^EXPLAIN THE TASK 3\/3: how it was checked — .*GATE and READY lines/, out);
  assert.equal(lines.filter((l) => /^EXPLAIN THE TASK \d\/3: /.test(l)).length, 3, out);
});

// ---- F25: the LANE line's recommendation follows the developer's language ----------------------------------------------------
test('[codex 111 F25] the plan keeps the LANE: label and says the recommendation in the developer\'s language', () => {
  const plan = textOf('size', ctx([]), F);
  const lane = plan.split('\n').find((l) => /LANE line the size command printed/.test(l));
  assert.ok(lane, plan);
  assert.doesNotMatch(lane, /printed, as it is/, 'no order to copy the English line unchanged');
  assert.match(lane, /keep its `LANE:` label as it is/);
  assert.match(lane, /in the developer's language \(Arabic: simple Arabic, no English inside a sentence\)/);
});

// ---- F26: EF Core with a version from an MSBuild property is database access ---------------------------------------------
test('[codex 111 F26] a .NET 9 project with Microsoft.EntityFrameworkCore Version="$(EfVersion)" gets the database seat', async () => {
  const { parse, guidesFor } = await import('../scripts/stack.mjs');
  const csproj = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="$(EfVersion)" /></ItemGroup></Project>';
  const stack = parse([['src/App/App.csproj', csproj]]);
  assert.equal(guidesFor(stack).seats.database, true, JSON.stringify(stack));
  assert.match(stack.line, /^\.NET 9 · EF Core$/, stack.line);
  // A readable version is named as before, once.
  const versioned = parse([['src/App/App.csproj', csproj.replace('$(EfVersion)', '9.0.1')]]);
  assert.equal(versioned.line, '.NET 9 · EF Core 9');
  assert.equal(guidesFor(versioned).seats.database, true);
});
