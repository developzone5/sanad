// 2026-12-22 (owner, 1.6.5 item K: "match whole words of the path […]. 'session' and 'token' count beside an auth word, or in
// a server or auth folder […] anything not sure stays full"). Second read of 1.6.5: "sso" in Lasso made a one-line change
// full, and a token file in a csrf folder was small.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickLevel } from '../scripts/review-level.mjs';

const levels = (paths) => paths.map((name) => `${name}: ${pickLevel({ files: [{ name, lines: 1 }], size: { size: 'tiny', signals: {} } }).level}`);
const all = (level, paths) => assert.deepEqual(levels(paths), paths.map((p) => `${p}: ${level}`));

test('a plain word that only holds the letters of "sso" is small', () => {
  all('small', ['src/components/LassoTool.tsx', 'src/components/lasso.ts', 'src/components/Lassos.tsx', 'src/components/EspressoCard.tsx', 'src/components/CrossoverChart.tsx']);
});

test('the real "sso" names, and joined words on no list, stay full', () => {
  all('full', ['src/SsoLogin.tsx', 'src/sso/Button.tsx', 'src/components/ssoclient.ts', 'src/components/lassoauth.ts', 'src/components/LassoSso.tsx', 'src/openid.ts', 'src/password.ts', 'src/webhook.ts', 'src/invoicing.ts']);
});

test('"token" and "session" count when another part of the path speaks of signing in', () => {
  all('full', ['src/features/csrf/TokenInput.tsx', 'src/features/csrf/parts/TokenInput.tsx', 'src/features/refresh/TokenCard.tsx', 'src/features/tokens/CsrfInput.tsx', 'src/features/cookies/SessionCard.tsx']);
});

test('a session or a token of the page itself stays small', () => {
  all('small', ['src/features/sessions/SessionCard.tsx', 'src/features/sessions/UsersTable.tsx', 'src/features/settings/TokenBadge.tsx', 'src/theme/tokenColors.ts', 'src/widgets/TokenBadge.vue', 'src/features/csrf/Input.tsx']);
});
