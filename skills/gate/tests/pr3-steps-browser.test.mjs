// 2026-12-12 (owner, PR 3 item 6, D8): the browser check's accounts are asked once, at the plan stop, and the ready step
// prints the run line for every page change; the "not done … go on" line only after the owner declined.
//   - plan step: a page change with no accounts record that was never asked → BROWSER ACCOUNTS and the two save commands;
//   - ready step: no record and never asked → the run line (before: only the "not done" line, and no run);
//   - after a decline (asked, no record) → the "not done … go on" line, no run line; with a record → the run line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STEPS } from '../scripts/steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-steps-browser-'))).replace(/\\/g, '/');
process.env.SANAD_STATE_DIR = root + '/state';
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const notes = root + '/notes';
fs.mkdirSync(notes + '/linked', { recursive: true });

function facts(over = {}) {
  return {
    lane: 'small', size: 'small', testsOnly: false, round: 0, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: false, breaks: false },
    open: { places: 0, siblings: 0 }, git: { head: '', clean: true, ahead: 0 }, pins: [], lastPin: null,
    proof: { done: false }, checks: {}, suite: { done: false }, notes: { known: true, all: [], open: [] }, decisions: [],
    config: {},
    ...over,
  };
}
const lines = (id, c, f) => STEPS.find((s) => s.id === id).lines(c, f);
const shown = (ls) => ls.map((l) => (l.plain ? `  ${l.text}` : `  ${l.background ? 'BACKGROUND ' : ''}$ ${l.text}`)).join('\n');
const PAGE = { gate: '/g', repo: '/r', notes, base: 'b', engine: 'claude', size: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts' }] };
const SERVER = { ...PAGE, sides: [{ name: 'api', cwd: '/r/api', test: 'dotnet test Api.Tests', server: true }] };
const NONE = 'browser check: not done — no accounts record for r';
const DECLINED = 'browser check: not done — the owner declined: "no browser check"';
const RUN = /^ {2}\$ node \/g\/browser-check\.mjs run --notes \S+ --repo \/r --steps-file \S+try-it-steps\.json$/m;
const ASK = /^ {2}BROWSER ACCOUNTS: the change touches a page and no browser accounts are saved for this repository\. Ask once, in the plan: the app's address, and one test account per role/m;

test('[D8] the plan asks the browser accounts once: a page change with no record that was never asked', () => {
  const plan = shown(lines('size', PAGE, facts({ browser: { record: false, asked: false, line: NONE } })));
  assert.match(plan, ASK, plan);
  // 2026-12-13 (owner, rules 3 and 4): the same question asks for the signed-in marker; a decline is one of a fixed list.
  assert.match(plan, /In the same question: a text the app shows only once signed in \(the signed-in marker/, plan);
  assert.match(plan, /^ {2}\$ node \/g\/browser-check\.mjs accounts --repo \/r --url <address> --role "<Role>=<user name>" --password-env <VARIABLE> --signed-in-text "<text shown only once signed in>"$/m, plan);
  assert.match(plan, /^ {2}\$ node \/g\/browser-check\.mjs accounts --repo \/r --none --words "<the owner's whole message>"$/m, plan);
  assert.match(plan, /one of the fixed declines \("Skip the browser check for this project\."/, plan);
  // Asked already (a decline saved), a record saved, or no page in the change: no question.
  for (const [c, browser] of [[PAGE, { record: false, asked: true, line: DECLINED }], [PAGE, { record: true, asked: true, line: 'browser check: not done — not run yet' }], [SERVER, null]]) {
    const again = shown(lines('size', c, facts({ browser })));
    assert.doesNotMatch(again, /BROWSER ACCOUNTS|browser-check\.mjs accounts/, again);
  }
});

test('[D8] the ready step prints the run line for a page change with no accounts record that was never asked', () => {
  const ready = shown(lines('ready', PAGE, facts({ browser: { record: false, asked: false, line: NONE } })));
  assert.match(ready, RUN, ready);
  assert.doesNotMatch(ready, /not done — no accounts record for r: it goes in the final report; start no app for it and go on/, ready);
  // With a record: the run line, as before.
  const recorded = shown(lines('ready', PAGE, facts({ browser: { record: true, asked: true, line: 'browser check: not done — not run yet' } })));
  assert.match(recorded, RUN, recorded);
});

test('[D8] after the owner declined, the ready step prints the "not done … go on" line and no run line', () => {
  const declined = shown(lines('ready', PAGE, facts({ browser: { record: false, asked: true, line: DECLINED } })));
  assert.equal(declined.split('\n').filter((l) => l === `  ${DECLINED}: it goes in the final report; start no app for it and go on`).length, 1, declined);
  assert.doesNotMatch(declined, /browser-check\.mjs run /, declined);
  // Never asked: the run line, not the "not done" line (this is what changed).
  const never = shown(lines('ready', PAGE, facts({ browser: { record: false, line: NONE } })));
  assert.match(never, RUN, never);
  assert.doesNotMatch(never, /start no app for it and go on/, never);
  // A server-only change has no browser line at all.
  assert.doesNotMatch(shown(lines('ready', SERVER, facts({ browser: null }))), /browser-check\.mjs|browser check: not done/);
});
