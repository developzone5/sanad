import './safe-env.mjs';
// 2026-12-16 (Codex review of PR 114, family 40: remote steps skip the gate, items P20 and R2). The rule: every step that
// reaches the second PC asks the second-PC check (second-pc.mjs secondPc) when it connects, and the host comes only from
// that answer, never from a saved record or a name the caller passes. Refused: nothing is sent there, nothing runs here.
// Docker and ssh are the test's own (v16-fix-fake-docker.mjs records the ssh line it is handed; nothing is started).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempRoot, cleanRoots, makeRepo, gitEnv } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { servicesUp, servicesDown, recordFile } from '../scripts/review-services.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

test.after(cleanRoots);
// The real switch hook writes the owner's bot setting into the test's own state folder (as v16-review-walk.test.mjs does).
const switchHook = createRequire(import.meta.url)(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'hooks', 'sanad-switch.js'));

const setup = () => {
  const r = makeRepo('remote-check', { 'docker-compose.yml': COMPOSE });
  return { repo: r.repo, notes: path.join(tempRoot('remote-check-notes'), 'notes'), file: path.join(r.repo, 'docker-compose.yml') };
};
const second = { where: 'second-pc', host: 'saved-name' };
// A path in the shared clone: the old code needed one to start; the new code never reads it (family 52).
const there = 'C:/r/App/docker-compose.yml';
const hostsOf = (d) => d.calls.map((c) => (c.argv[0] === 'ssh' ? c.argv.at(-2) : 'here'));

test('R2: the host of every docker call is the one the check answers now, never the name the caller passed', () => {
  const s = setup();
  const d = fakeDocker();
  let host = 'pc2';
  const ask = () => ({ on: true, host });
  const up = servicesUp({ notes: s.notes, id: 'pr-1', repo: s.repo, file: s.file, thereFile: there, place: second, ask, run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.ok(d.calls.length > 3);
  assert.deepEqual([...new Set(hostsOf(d))], ['pc2']);
  const rec = JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-1'), 'utf8'));
  assert.ok(!JSON.stringify(rec).includes('saved-name'), 'no saved name in the record');
  d.calls.length = 0;
  host = 'pc3';
  // 2026-12-16 (Codex check s114): down asks again; the check now names another machine than the one the services run
  // on, so nothing is sent anywhere and the record is kept (it used to go to pc3, find nothing and drop the record).
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-1', repo: s.repo, ask, run: d.run }).ok, false);
  assert.deepEqual(d.calls, [], 'down asks again and sends nothing to a machine the services are not on');
  host = 'pc2';
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-1', repo: s.repo, ask, run: d.run }).ok, true);
  assert.deepEqual([...new Set(hostsOf(d))], ['pc2']);
});

test('P20/R2: cleanup after the second PC was turned off sends nothing there and keeps the record', () => {
  const s = setup();
  const d = fakeDocker();
  let on = true;
  const ask = () => (on ? { on: true, host: 'pc2' } : { on: false, host: 'pc2', why: 'not-asked' });
  assert.equal(servicesUp({ notes: s.notes, id: 'pr-2', repo: s.repo, file: s.file, thereFile: there, place: second, ask, run: d.run }).ok, true);
  on = false;
  d.calls.length = 0;
  const r = servicesDown({ notes: s.notes, id: 'pr-2', repo: s.repo, ask, run: d.run });
  assert.equal(r.ok, false);
  assert.match(r.line, /second PC/);
  assert.deepEqual(d.calls, [], 'no ssh and no docker here');
  assert.ok(fs.existsSync(recordFile(s.notes, 'pr-2')), 'the ids stay for a down the check allows');
  on = true;
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-2', repo: s.repo, ask, run: d.run }).ok, true);
});

test('R2: a start the check refuses sends nothing there, starts nothing here and writes no record', () => {
  const s = setup();
  const d = fakeDocker();
  const r = servicesUp({ notes: s.notes, id: 'pr-3', repo: s.repo, file: s.file, thereFile: there, place: second, ask: () => ({ on: false, host: 'pc2', why: 'not-asked' }), run: d.run });
  assert.equal(r.ok, false);
  assert.deepEqual(d.calls, []);
  assert.equal(fs.existsSync(recordFile(s.notes, 'pr-3')), false);
});

test('P20: in a bot session the real check answers: allowed by the owner\'s setting it reaches the host; revoked, cleanup sends nothing', () => {
  const r = makeRepo('remote-check-bot', { 'docker-compose.yml': COMPOSE });
  r.git('config', 'sanad.remoteHost', 'pc2');
  r.git('config', 'sanad.remoteRepo', 'C:/r/App');
  const dir = tempRoot('remote-check-state');
  const state = path.join(dir, 'state'), claude = path.join(dir, 'claude');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(claude, { recursive: true });
  const env = { ...gitEnv({ SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: claude }), ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' };
  const owner = (prompt) => switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt, session_id: 'owner-session', cwd: dir }, env);
  owner('The bot may use the second PC.');
  const notes = path.join(tempRoot('remote-check-notes'), 'notes');
  const d = fakeDocker();
  const up = servicesUp({ notes, id: 'pr-5', repo: r.repo, file: 'docker-compose.yml', place: { where: 'second-pc', host: 'saved-name' }, env, run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.deepEqual([...new Set(hostsOf(d))], ['pc2'], 'the host is the check\'s answer');
  owner('The bot may not use the second PC.');
  d.calls.length = 0;
  const down = servicesDown({ notes, id: 'pr-5', repo: r.repo, env, run: d.run });
  assert.equal(down.ok, false, down.line);
  assert.deepEqual(d.calls, [], 'revoked: nothing is sent to the second PC');
  assert.ok(fs.existsSync(recordFile(notes, 'pr-5')));
});

test('P20: with no check handed in, the real second-PC check answers; a repository with no second PC set reaches none', () => {
  const s = setup();
  const d = fakeDocker();
  fs.mkdirSync(s.notes, { recursive: true });
  fs.writeFileSync(recordFile(s.notes, 'pr-4'), JSON.stringify({ version: 2, project: 'sanad-review-pr-4-0123abcd', place: 'second-pc', host: 'pc2', services: ['db'], containers: ['a'.repeat(64)], volumes: [], networks: [] }));
  const r = servicesDown({ notes: s.notes, id: 'pr-4', repo: s.repo, env: gitEnv(), run: d.run });
  assert.equal(r.ok, false);
  assert.deepEqual(d.calls, [], 'the saved host is never reached');
});
