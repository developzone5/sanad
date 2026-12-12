// 2026-12-12 (owner, PR 3 item 6, D8): a finished browser run ends with FOR YOUR CHECK: the link, each role with its user
// name (never a password), and up to 3 lines for the owner's own check: the failed rows first, then the ticket lines.
import test from 'node:test';
import assert from 'node:assert/strict';
// A namespace import: on code without handoffText the test fails by its first assertion, not a load error.
import * as bc from '../scripts/browser-check.mjs';

const handoff = (...a) => { assert.equal(typeof bc.handoffText, 'function', 'browser-check.mjs exports handoffText'); return bc.handoffText(...a); };
const PW = 'Handoff-Secret-404';
const SITE = { url: 'http://localhost:3000', accounts: { Teacher: { user: 'teacher@example.test', password: PW }, Admin: { user: 'admin@example.test', passwordEnv: 'HO_ADMIN_PW' } } };
const site = () => bc.readSite(JSON.stringify(SITE), ['Teacher', 'Admin'], { HO_ADMIN_PW: 'Admin-Secret-505' });
const PLAN = { url: 'http://localhost:3000', pages: ['/settings', '/users'], roles: ['Teacher', 'Admin'], languages: ['ar', 'en'],
  lines: [{ id: 'T1', see: { ar: ['معلم'], en: ['Teacher'] }, roles: ['Teacher'] }, { id: 'T2', see: ['Larkspur'], pages: ['/users'] }] };
const row = (page, role, lang, more = {}) => ({ page, role, lang, loaded: true, why: '', consoleErrors: [], failedRequests: [], lines: [], screenshot: 's.png', ...more });

test('the block from fixed results: link, roles with user names, failed rows first, at most 3 lines, no password', () => {
  const plan = bc.readPlan(JSON.stringify(PLAN));
  const results = [
    row('/settings', 'Teacher', 'ar', { lines: [{ id: 'T1', seen: true, missing: [] }] }),
    row('/users', 'Admin', 'en', { consoleErrors: [`TypeError: token ${PW} is undefined`] }),
    row('/users', 'Teacher', 'en', { loaded: false, why: 'status 500' }),
  ];
  const text = handoff({ base: 'http://localhost:3000', plan, site: site(), results });
  assert.equal(text, [
    'FOR YOUR CHECK:',
    '  open: http://localhost:3000/settings (then /users)',
    '  sign in as Teacher: teacher@example.test — password: the saved test password',
    '  sign in as Admin: admin@example.test — password: the variable HO_ADMIN_PW',
    '  1. /users as Admin (en): the browser run failed here (TypeError: token [hidden] is undefined); look at it yourself',
    '  2. /users as Teacher (en): the browser run failed here (status 500); look at it yourself',
    '  3. /settings as Teacher (ar): you see "معلم" (T1)',
  ].join('\n') + '\n');
  assert.doesNotMatch(text, /Handoff-Secret-404|Admin-Secret-505/);
});

test('every row passed: the ticket lines, each at its first row; no line at all: the page opens with no error', () => {
  const plan = bc.readPlan(JSON.stringify(PLAN));
  const text = handoff({ base: 'http://localhost:3000', plan, site: site(), results: [row('/settings', 'Teacher', 'ar', { lines: [{ id: 'T1', seen: true, missing: [] }] })] });
  assert.match(text, /^ {2}1\. \/settings as Teacher \(ar\): you see "معلم" \(T1\)$/m);
  assert.match(text, /^ {2}2\. \/users as Teacher \(ar\): you see "Larkspur" \(T2\)$/m);
  assert.doesNotMatch(text, /^ {2}3\./m);
  const bare = bc.readPlan(JSON.stringify({ pages: ['/a', '/b', '/c', '/d', '/e', '/f'], roles: ['Teacher'] }));
  const plain = handoff({ base: 'http://h:1', plan: bare, site: site(), results: [] });
  assert.match(plain, /^ {2}open: http:\/\/h:1\/a \(then \/b, \/c, \/d, and 2 more\)$/m);
  assert.match(plain, /^ {2}1\. \/a as Teacher: the page opens with no error message$/m);
  assert.doesNotMatch(plain, /Admin/, 'only the plan\'s roles');
});
