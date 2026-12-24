// 2026-12-22 (review of 1.6.5): the reader of config files took a time that grew with the square of a line's length, so a
// long line could run past the hook's own limit, and a hook that is stopped blocks nothing. Each line is now read in one
// pass, and a text that still takes too long throws, which the guard answers by asking.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { secretsIn } = createRequire(import.meta.url)(path.join(hooks, 'lib', 'config-secrets.cjs'));
// A made-up value, put together here so no secret-shaped text stands in this file.
const VALUE = 'Zq' + '7!' + 'kP', KEY = 'pass' + 'word';
const keys = (file, text) => secretsIn(file, text, null).map((s) => s.line + ' ' + s.key);

test('past its time the reader throws instead of answering that nothing was found', () => {
  for (const [file, text] of [['a.json', '{"a":"b"}'], ['a.yml', 'a: b\n'], ['.env', 'A=b\n'], ['a.config', '<a b="c"/>']]) {
    assert.throws(() => secretsIn(file, text, null, 1), /too long to read/, file);
  }
});

test('a line of 100,000 characters is read in one pass', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const long = (s) => s.repeat(Math.ceil(100000 / s.length));
  for (const [name, file, text] of [
    ['dots in JSON', 'a.json', '{"v":"' + long('ab.') + '"}'], ['dots in .env', '.env', 'A=' + long('ab.')],
    ['spaces in a YAML key', 'a.yml', 'abc' + long(' ') + 'x'], ['spaces in a YAML value', 'a.yml', 'k: x' + long(' ') + 'y'],
    ['a long key', 'a.json', '{"' + long('A') + '":"x"}']]) {
    const start = Date.now();
    secretsIn(file, text, null);
    const took = Date.now() - start;
    assert.ok(took < 2000, `${name}: took ${took} ms`);
  }
});

test('control: the one-pass reader finds the same keys, also behind a long line', () => {
  assert.deepEqual(keys('a.yml', 'x: ' + 'ab.'.repeat(300) + '\ndb:\n  ' + KEY + ': ' + VALUE + '  # the login\n  "root_' + KEY + '" : "' + VALUE + '"\n'), ['3 ' + KEY, '4 root_' + KEY]);
  assert.deepEqual(keys('a.yml', 'url: https://x/y:z\na b: c\n# ' + KEY + ': ' + VALUE + '\n' + KEY + ':   # later\n' + KEY + ': ${X}\n'), []);
  assert.deepEqual(keys('.env', 'DB_' + KEY.toUpperCase() + '=' + VALUE + ' # note\nDB_' + KEY.toUpperCase() + '= # none\n'), ['1 DB_' + KEY.toUpperCase()]);
  assert.deepEqual(keys('a.json', '{"url":"postgres://app:' + VALUE + '@db/app"}'), ['1 url (the password in the address)']);
  assert.deepEqual(keys('a.config', '<c><!-- <add key="' + KEY + '" value="' + VALUE + '"/> -->\n<add key="' + KEY + '" value="' + VALUE + '"/></c>'), ['2 ' + KEY]);
});
