// history-shop.mjs — a repository whose history holds a secret, for the tests of the owner's yes to it (not a test file itself).
//
// 2026-12-22 (review of 1.6.5): moved here from r165-read2-history-yes.test.mjs, as a second file uses it. The second PC is a
// stand-in (read2-stand-in.mjs), every value is made up and put together, and every session log is a file of the test. The log
// is the owner's own session now: its name is the session's id, which the tools get in their environment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repository, standIn, write } from './read2-stand-in.mjs';

export const NPM = 'npm' + '_' + 'c3D4'.repeat(9), PLAIN = 'made' + 'Up' + 'History5Value';
export const NPMRC = `//registry.example.com/:_authToken=${NPM}\n`, ENV = `SHOP_KEY=${PLAIN}\n`;
export const SESSION_ID = 'session';
export const iso = (ms) => new Date(ms).toISOString();
export const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
export const due = (r) => (r.out.match(/^OWNER QUESTION: /gm) || []).length;

let made = 0;
/**
 * shopIn(root)(...): a repository whose history holds an env file, a login and a message with a login, all gone from its files
 * now; its own stand-in PC, notes and session log. `names`: files that only the history has, by names this PC's disk may refuse.
 * `clone(p)`: sanad.remoteRepo.
 */
export const shopIn = (root) => ({ files = { 'app.js': 'one\n' }, before = { 'old/.env': ENV, 'old/login.txt': NPMRC }, message = `use ${NPM}`, clone, names = [], text = NPMRC } = {}) => {
  const w = repository(root, { files: { ...files, ...before } }), p = standIn(root);
  if (clone) w.git('config', 'sanad.remoteRepo', clone(p));
  if (Object.keys(before).length) { w.git('rm', '-q', ...Object.keys(before)); w.git('commit', '-qm', message); }
  if (names.length) {
    write(w.repo, { 'one-text': text });
    const id = w.git('hash-object', '-w', 'one-text');
    fs.rmSync(path.join(w.repo, 'one-text'));
    for (const n of names) w.git('update-index', '--add', '--cacheinfo', `100644,${id},${n}`);
    w.git('commit', '-qm', 'names');
    w.git('read-tree', 'HEAD~1'); w.git('commit', '-qm', 'names gone');
  }
  const dir = path.join(root, 'task-' + (++made)), notes = path.join(dir, 'notes'), logs = path.join(dir, 'logs'), empty = path.join(dir, 'codex');
  for (const d of [notes, logs, empty]) fs.mkdirSync(d, { recursive: true });
  const top = w.git('rev-parse', '--show-toplevel'), folder = path.join(logs, path.resolve(top).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder);
  const log = path.join(folder, `${SESSION_ID}.jsonl`), rows = [];
  Object.assign(p.forNode, { SANAD_PROJECTS_DIR: logs, SANAD_CODEX_DIR: empty, CLAUDE_CODE_SESSION_ID: SESSION_ID });
  const add = (row) => { rows.push({ sessionId: SESSION_ID, entrypoint: 'cli', ...row }); fs.writeFileSync(log, rows.map((r) => JSON.stringify(r) + '\n').join('')); };
  const typed = (words, at = Date.now()) => add({ type: 'user', message: { role: 'user', content: words }, timestamp: iso(at), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + rows.length });
  const says = (words, at = Date.now()) => add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: words }] }, timestamp: iso(at) });
  typed('Fix the page as the ticket says.', Date.now() - 60000);
  const run = async (args, more = {}) => { const old = { ...p.forNode }; Object.assign(p.forNode, more); try { return await p.sanad(w.repo, args); } finally { for (const k of Object.keys(p.forNode)) if (!(k in old)) delete p.forNode[k]; Object.assign(p.forNode, old); } };
  const t = {
    ...w, p, notes, logs, log, rows, add, typed, says, top, codex: empty,
    start: () => p.sanad(w.repo, ['start', '--repo', w.repo, '--notes', notes]),
    next: () => p.sanad(w.repo, ['next', '--repo', w.repo, '--notes', notes]),
    ask: (more) => run(['history-ask', '--repo', w.repo, '--notes', notes], more),
    answer: (words, more) => run(['history-yes', '--repo', w.repo, '--notes', notes, '--words', words], more),
    question: () => { try { return String(JSON.parse(fs.readFileSync(path.join(notes, 'yes-no.json'), 'utf8')).asked.pop().question); } catch { return ''; } },
    sync: () => p.sync(w.repo, { SANAD_PROJECTS_DIR: logs, SANAD_CODEX_DIR: empty }),
    record: () => { const at = path.join(p.state, 'second-pc'); return fs.existsSync(at) ? fs.readdirSync(at).filter((d) => d.startsWith('repo-')).map((d) => path.join(at, d, 'second-pc.json')).find((f) => fs.existsSync(f)) || '' : ''; },
    /** Asked by Sanad, shown (`shown`: what stands above the question), and answered by the owner. */
    reply: async (words, { shown = (out) => out, env } = {}) => {
      const asked = await t.ask();
      assert.ok(t.question(), `the question is saved: ${asked.all}`);
      await tick(); says(`${shown(asked.out.replace(/^AFTER HIS REPLY: .*$/m, ''))}\n${t.question()}`); await tick(); typed(words);
      return { ...await t.answer(words, env), asked };
    },
  };
  return t;
};
