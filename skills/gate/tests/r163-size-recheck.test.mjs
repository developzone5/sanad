import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-19 (owner, 1.6.3 item 3): "In the trial the task was set "big" before any code, the size was not shown in the plan
// I approved, and Sanad's own size check rated the finished change "medium" (11 files, 339 lines), yet it kept "big" and ran
// the heavier reviews. New rule: the size and its one-line reason appear in the plan. After the code is written, the size
// check runs again; if it comes out lower, the lighter review path for that size is used and Sanad says so in one line. It
// never goes lower than what the change's risk files require."
// size-recheck.mjs by itself, then the real readFacts / next on a temp repository with a Sanad task (temp state folder).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, readFacts } from '../scripts/sanad.mjs';

// The new module is read through `need`, so on the old code this file still loads and each test fails by its own assertion.
const recheck = await import('../scripts/size-recheck.mjs').catch(() => ({}));
const need = (name) => (...a) => { assert.equal(typeof recheck[name], 'function', `size-recheck.mjs exports ${name}`); return recheck[name](...a); };
const [measuredAgain, recheckSize, dueAgain, planSizeLine, sizeReason] = ['measuredAgain', 'recheckSize', 'dueAgain', 'planSizeLine', 'sizeReason'].map(need);

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r163-size-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const BIG = { tool: 'big', saved: 'big', risk: ['schema'], why: 'database schema or migration' };

test('[1.6.3 3] a lower size of the finished change is used, with one line that says so', () => {
  const got = measuredAgain({ rec: BIG, typed: 'big', live: { size: 'medium', signals: { query: true }, codeFiles: 11, lines: 339 }, commit: 'c1' });
  assert.equal(got.changed, true);
  assert.equal(got.rec.saved, 'medium');
  assert.equal(got.line, 'SIZE DOWN: big → medium — the finished change measures medium (11 code file(s), 339 line(s); database query shape), so it takes the lighter reviews of that size');
  assert.deepEqual(got.rec.risk, ['query'], 'the risk of the finished change, not the plan\'s');
  assert.deepEqual(got.rec.recheck, { commit: 'c1', size: 'medium', from: 'big', line: got.line });
  // Measured once per commit: the same commit is not measured again; a new commit is.
  assert.equal(dueAgain(BIG, 'c1'), true);
  assert.equal(dueAgain(got.rec, 'c1'), false, 'measured on this commit already');
  assert.equal(dueAgain(got.rec, 'c2'), true, 'medium is still above small: a new commit is measured');
  assert.equal(dueAgain({ tool: 'small', saved: 'small' }, 'c2'), false, 'small is the lowest');
});

test('[1.6.3 3] never lower than the risk of the finished change, and never below small', () => {
  // The finished change still holds the migration: the size check says big, so big stays and nothing is said.
  const risky = measuredAgain({ rec: BIG, typed: 'big', live: { size: 'big', signals: { schema: true } }, commit: 'c1' });
  assert.equal(risky.rec.saved, 'big');
  assert.equal(risky.line, '');
  // A text- or tests-only change measures tiny: the floor is small, which has the same two reviews.
  const tiny = measuredAgain({ rec: { tool: 'medium', saved: 'medium', risk: ['infra'] }, typed: 'medium', live: { size: 'tiny', signals: {} }, commit: 'c1' });
  assert.equal(tiny.rec.saved, 'small');
  assert.match(tiny.line, /^SIZE DOWN: medium → small — /);
  assert.equal(tiny.rec.risk, undefined, 'no risk is left');
  // A size that grew is never lowered here, and a larger answer changes the size nowhere: only the measure is noted.
  const grew = measuredAgain({ rec: { tool: 'small', saved: 'small' }, typed: 'small', live: { size: 'big', signals: { access: true } }, commit: 'c1' });
  assert.equal(grew.rec.saved, 'small');
  assert.equal(grew.line, '');
});

// 2026-12-20 (Codex attack on PR 117): a file moved whole, or a binary one, has no changed line, so the size check counted none.
test('[1.6.3 3] a migration or access file that was only moved, or that git calls binary, keeps the size its risk needs', async () => {
  const { sizeTask } = await import('../scripts/size-check.mjs');
  const repo = fs.mkdtempSync(path.join(root, 'moved-'));
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  git('init', '-q', '-b', 'main'); write('db/pending.sql', 'SELECT 1;\nSELECT 2;\n'); write('db/data.sql', Buffer.from([0, 1, 2])); write('docs/a.md', 'a\nb\nc\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  const again = (change) => {
    git('switch', '-q', '--detach', 'main'); change(); git('add', '-A'); git('commit', '-qm', 'change');
    return measuredAgain({ rec: BIG, typed: 'big', live: sizeTask({ repo, base: 'main', fresh: true }), commit: git('rev-parse', 'HEAD') });
  };
  const moved = again(() => { fs.mkdirSync(path.join(repo, 'db', 'Migrations')); git('mv', 'db/pending.sql', 'db/Migrations/001.sql'); });
  assert.equal(moved.rec.saved, 'big', moved.line);
  // 2026-12-20 (second Codex read of PR 117): moved away and edited in one commit, its old name is the risk; and the brief's
  // own measure (review-brief.mjs --pin before any next) hands that risk on.
  const old = '2026_01_01_000000_orders.rb';
  git('switch', '-q', 'main'); write(`db/migrate/${old}`, Array.from({ length: 12 }, (_, i) => `# step ${i}`).join('\n') + '\n'); git('add', '-A'); git('commit', '-qm', 'a migration');
  const away = again(() => { fs.mkdirSync(path.join(repo, 'archive')); git('mv', `db/migrate/${old}`, `archive/${old}`); write(`archive/${old}`, fs.readFileSync(path.join(repo, 'archive', old), 'utf8').replace('# step 3', '# step three')); });
  assert.equal(away.rec.saved, 'big', away.line);
  const { sizeFacts } = await import('../scripts/review-brief.mjs');
  assert.deepEqual(sizeFacts(repo, 'main').signals, { schema: [old] });
  // The measured size itself holds it, so a smaller planned size is raised too; and a binary one keeps its old name.
  assert.equal(sizeTask({ repo, base: 'main', fresh: true }).size, 'big');
  git('switch', '-q', 'main'); write('db/migrate/orders.rb', Buffer.concat([Buffer.alloc(4000, 7), Buffer.from([0, 1])])); git('add', '-A'); git('commit', '-qm', 'a binary one');
  again(() => { fs.mkdirSync(path.join(repo, 'archive')); git('mv', 'db/migrate/orders.rb', 'archive/orders.rb'); fs.appendFileSync(path.join(repo, 'archive', 'orders.rb'), Buffer.from([9])); });
  assert.equal(sizeTask({ repo, base: 'main', fresh: true }).size, 'big', 'a binary file moved and edited');
  assert.equal(again(() => write('db/data.sql', Buffer.from([0, 1, 3]))).rec.saved, 'big');
  // A page that only moved has no such risk: the lower size is used as before.
  assert.equal(again(() => git('mv', 'docs/a.md', 'docs/b.md')).rec.saved, 'small');
});

test('[1.6.3 3] a size set by hand stays:the owner\'s own words, a fact the size check cannot see, or a size.txt that differs', () => {
  const live = { size: 'small', signals: {} };
  for (const rec of [{ ...BIG, down: { to: 'big', words: 'keep it big, it is the payment page' } }, { ...BIG, up: { to: 'big', fact: 'the export feeds the yearly report' } }]) {
    const got = measuredAgain({ rec, typed: 'big', live, commit: 'c1' });
    assert.equal(got.changed, false);
    assert.equal(got.rec.saved, 'big');
    assert.equal(dueAgain(rec, 'c1'), false);
  }
  assert.equal(measuredAgain({ rec: BIG, typed: 'medium', live, commit: 'c1' }).changed, false, 'size.txt says another size');
  assert.equal(measuredAgain({ rec: BIG, typed: 'big', live: null, commit: 'c1' }).changed, false, 'no answer from the size check');
});

test('[1.6.3 3] the plan shows the size with its one-line reason', () => {
  assert.equal(planSizeLine(BIG), '▸ size: big — database schema or migration');
  assert.equal(planSizeLine({ tool: 'medium', saved: 'medium', risk: ['infra'] }), '▸ size: medium — infrastructure or startup config', 'a record of before 1.6.3: its risk says why');
  assert.equal(planSizeLine({ tool: 'tiny', saved: 'tiny', why: 'docs, tests, texts or styles only' }), '▸ size: text only — docs, tests, texts or styles only');
  assert.equal(sizeReason({ ...BIG, up: { to: 'big', fact: 'the export feeds the yearly report' } }), 'the export feeds the yearly report');
  assert.equal(planSizeLine(null), '');
});

test('[1.6.3 3] recheckSize saves the lower size in size.json and size.txt; a record it cannot write keeps the larger size', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'size.json'), JSON.stringify(BIG));
  fs.writeFileSync(path.join(notes, 'size.txt'), 'big\n');
  const got = recheckSize({ notesDir: notes, file: 'size.json', rec: BIG, typed: 'big', commit: 'c1', live: () => ({ size: 'small', signals: {} }) });
  assert.equal(got.rec.saved, 'small');
  assert.match(got.line, /^SIZE DOWN: big → small/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'size.json'), 'utf8')).saved, 'small');
  assert.equal(fs.readFileSync(path.join(notes, 'size.txt'), 'utf8'), 'small\n');
  const gone = recheckSize({ notesDir: path.join(notes, 'no-such-folder'), file: 'size.json', rec: BIG, typed: 'big', commit: 'c1', live: () => ({ size: 'small', signals: {} }) });
  assert.equal(gone.rec.saved, 'big');
  assert.equal(gone.line, '');
});

// The real readFacts and next, on a task whose plan was sized big and whose finished change is one small file.
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let k = 0;
async function task({ pinned = false } = {}) {
  const dir = path.join(root, `task-${++k}`), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', 'a.js'); gitIn(repo, 'commit', '-q', '-m', 'base'); gitIn(repo, 'checkout', '-q', '-b', 'feat');
  process.env.SANAD_STATE_DIR = state;
  const quiet = [];
  assert.equal(await main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--side', 'app', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs'], (l) => quiet.push(l)), 0, quiet.join('\n'));
  fs.writeFileSync(path.join(notes, 'size.json'), JSON.stringify(BIG));
  fs.writeFileSync(path.join(notes, 'size.txt'), 'big\n');
  if (pinned) fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: 'x', round: 1, seats: ['fresh eyes'], at: new Date().toISOString() }] }));
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  gitIn(repo, 'add', 'a.js'); gitIn(repo, 'commit', '-q', '-m', 'change');
  return { repo, notes, state };
}

test('[1.6.3 3] after the code, before the first review: next measures again and says the lower size in one line', async () => {
  const t = await task();
  const f = readFacts({ repo: t.repo, notes: t.notes });
  assert.equal(f.sizeRecord.saved, 'small', JSON.stringify(f.sizeRecord));
  assert.equal(f.lane, 'small');
  assert.equal(fs.readFileSync(path.join(t.notes, 'size.txt'), 'utf8'), 'small\n');
  const lines = [];
  await main(['next', '--repo', t.repo, '--notes', t.notes], (l) => lines.push(l));
  assert.ok(lines.some((l) => /^SIZE DOWN: big → small — the finished change measures small .*\(say it to the owner in one line\)$/.test(l)), lines.join('\n'));
});

test('[1.6.3 3] once a review of the PR is pinned, nothing lowers the size', async () => {
  const t = await task({ pinned: true });
  const f = readFacts({ repo: t.repo, notes: t.notes });
  assert.equal(f.sizeRecord.saved, 'big');
  assert.equal(JSON.parse(fs.readFileSync(path.join(t.notes, 'size.json'), 'utf8')).saved, 'big');
  assert.equal(fs.readFileSync(path.join(t.notes, 'size.txt'), 'utf8'), 'big\n');
});
