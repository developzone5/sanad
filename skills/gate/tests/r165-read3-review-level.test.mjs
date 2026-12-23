// 2026-12-22 (owner, 1.6.5 item K: "'session' and 'token' count beside an auth word, or in a server or auth folder […]
// anything not sure stays full"). Third read of 1.6.5: features/token/ExpiryWarning.tsx was a small review: "expiry" beside
// "token" counted in one name, and not when the two stood in a folder and its file.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickLevel } from '../scripts/review-level.mjs';

const levels = (paths) => paths.map((name) => `${name}: ${pickLevel({ files: [{ name, lines: 1 }], size: { size: 'tiny', signals: {} } }).level}`);
const all = (level, paths) => assert.deepEqual(levels(paths), paths.map((p) => `${p}: ${level}`));

test('a sign-in word in another part of the path counts for "token" and "session", also one about their life', () => {
  all('full', ['src/features/token/ExpiryWarning.tsx', 'src/features/sessions/IdleTimeout.tsx', 'src/features/expired/SessionCard.tsx', 'src/features/tokens/ResetForm.tsx', 'src/features/session/DeviceList.tsx', 'src/features/csrf/TokenInput.tsx']);
});

test('a plain page word there still says nothing about signing in', () => {
  all('small', ['src/features/sessions/SessionCard.tsx', 'src/features/sessions/UsersTable.tsx', 'src/features/settings/TokenBadge.tsx', 'src/features/sessions/Header.tsx', 'src/theme/tokenColors.ts', 'src/features/list/ExpiryWarning.tsx']);
});

test('a joined word on no list stays on the careful side, as the owner asked', () => {
  all('full', ['src/components/ScissorsTool.tsx', 'src/components/ssoclient.ts']);
});
