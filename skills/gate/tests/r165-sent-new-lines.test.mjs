import './safe-env.mjs';
// 2026-12-23 (1.6.5): work that stayed on this PC without need, for a clone the owner made by hand.
//   - a clone there without the newest commits of the integration branch was sent the whole history, so one old settings file with a
//     password kept everything here;
//   - each changed file was read whole, so a plain line added to a test file with an old made-up token counted as a new secret;
//   - `start` said "this runs on this PC" and, on the next line, "two PCs".
// And what must stay here still does. Every value is made up and put together; the second PC is a stand-in (read2-stand-in.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REMOTE, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';
import { NPM, PLAIN, shopIn } from './history-shop.mjs';

const check = await import(pathToFileURL(path.join(REMOTE, 'send-check.mjs')).href);
const root = newRoot('r165-new-lines-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const OTHER = 'npm' + '_' + 'f7G8'.repeat(9), HAND = 'C:/r/App';
const head = (w, at = 'HEAD') => w.git('rev-parse', at);
const save = (w, files, message = 'more') => { write(w.repo, files); w.git('add', '-A'); w.git('commit', '-qm', message); return head(w); };
const tokenTest = (token, more = '') => `test('login', () => {\n  use('${token}');\n${more}});\n`;
const settings = (key, more = {}) => JSON.stringify({ Mail: { Host: 'a.example' }, Jwt: { SigningKey: key, ...more } }, null, 2) + '\n';
const pem = (body) => ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + `\n${body}${'A1b2'.repeat(12)}\nq83vEjRWeJA\n` + ['-----END', 'PRIVATE KEY-----'].join(' ') + '\n';
// The two end lines of a key on one line, and its text on another.
const PARTS = `const key = 'q83vEjRWeJA';\nexport const pem = '${pem('').split('\n')[0]}' + key + '${pem('').split('\n')[3]}';\n`;
const FILES = { 'a.js': '1\n', 'login.test.mjs': tokenTest(NPM), 'appsettings.json': settings(PLAIN), 'keys.txt': pem('MIIEvAIBADANBgkq') + 'a plain line\n', 'parts.mjs': PARTS };
/** The integration branch holds FILES, and so does the clone the owner made there; its own origin gets nothing after that. */
const shop = (files = FILES, p = standIn(root), w = repository(root, { files })) => {
  const origin = path.join(p.home, 'origin.git'), clone = path.join(p.home, 'mine').replace(/\\/g, '/');
  w.git('branch', 'staging'); w.git('clone', '-q', '--bare', w.repo, origin); w.git('clone', '-q', origin, clone);
  w.git('remote', 'add', 'origin', origin); w.git('fetch', '-q', 'origin');
  w.git('config', 'sanad.remoteRepo', clone);
  return { ...w, p, clone, sync: () => p.sync(w.repo), copies: () => p.calls().filter((c) => c[0] === 'scp').length };
};
const integration = (w) => w.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
const goes = async (w, about) => { const r = await w.sync(); assert.equal(r.code, 0, `${about}: ${r.all}`); assert.match(r.out, /^SYNCED /m, about); return r.out; };
const stays = async (w, says, about) => {
  const before = w.copies(), r = await w.sync();
  assert.equal(r.code, 3, `${about}: ${r.all}`);
  assert.match(r.out, says, about);
  assert.equal(w.copies(), before, `${about}: nothing was copied`);
  for (const secret of [NPM, OTHER, PLAIN]) assert.ok(!r.all.includes(secret), about);
};

test('[1.6.5] a clone there that lacks the newest integration commits gets only what comes after its own newest, and only that is read', windowsOnly, async () => {
  const w = shop({ 'a.js': '1\n', 'old/appsettings.json': settings(PLAIN), 'old/.env': `A=${PLAIN}\n` });
  save(w, { 'a.js': '2\n' }); integration(w);
  save(w, { 'a.js': '3\n' });
  const out = await goes(w, 'an old password that it has');
  assert.match(out, /^BASE: \S+ does not have the base commit [0-9a-f]{12}; the copy sends what comes after the newest commit it has$/m);
  // The next integration commits: a merge of two lines of work, still not on its origin.
  w.git('checkout', '-q', '-b', 'aside', 'staging'); save(w, { 'b.js': '1\n' });
  w.git('checkout', '-q', 'work'); w.git('merge', '-q', '--no-edit', 'aside'); integration(w);
  save(w, { 'a.js': '4\n' });
  await goes(w, 'a merge');
  save(w, { 'c.txt': `use ${OTHER}\n` }); w.git('rm', '-q', 'c.txt'); w.git('commit', '-qm', 'gone'); integration(w);
  save(w, { 'a.js': '5\n' });
  await stays(w, /^NO-REMOTE: the commits \S+ lacks would go to \S+, and it is not sent: c\.txt holds an npm token.*; run on this PC\.$/m, 'a new secret in a new integration commit');
});

test('[1.6.5] a clone there that is cut short gets the whole history, and all of it is read', windowsOnly, async () => {
  const w = shop({ 'a.js': '1\n', 'old/.env': `A=${PLAIN}\n` });
  w.git('-C', w.clone, 'fetch', '-q', '--depth', '1', pathToFileURL(path.join(w.p.home, 'origin.git')).href);
  fs.writeFileSync(path.join(w.clone, '.git', 'shallow'), head(w) + '\n');
  save(w, { 'a.js': '2\n' }); integration(w);
  await stays(w, /^NO-REMOTE: the whole history would go to \S+, and it is not sent: old\/\.env is a credential or env file/m, 'shallow');
});

test('[1.6.5] a clone there whose branches all hold a commit of its own gets what comes after the newest commit both hold', windowsOnly, async () => {
  const w = shop({ 'a.js': '1\n', 'old/.env': `A=${PLAIN}\n` }), own = (...a) => w.git('-C', w.clone, ...a);
  // Its origin is a fork whose branches all moved on to a commit this PC does not know.
  own('checkout', '-q', '-B', 'staging'); own('commit', '-q', '--allow-empty', '-m', 'its own');
  own('push', '-q', '-f', 'origin', 'HEAD:staging', 'HEAD:work'); own('fetch', '-q', 'origin');
  for (const b of own('branch', '--format=%(refname:short)').split(/\r?\n/)) if (b !== 'staging') own('branch', '-q', '-D', b);
  save(w, { 'a.js': '2\n' }); integration(w);
  save(w, { 'a.js': '3\n' });
  assert.match(await goes(w, 'a fork'), /the copy sends what comes after the newest commit it has$/m);
});

test('[1.6.5] an old secret that a commit removed and the unsaved work puts back is there already', windowsOnly, () => {
  const w = shop(), back = (files) => {
    save(w, { 'login.test.mjs': 'none\n' });
    const at = save(w, files);
    return check.whyCommit(w.repo, { commit: at, head: head(w, 'HEAD~1'), project: w.clone, after: head(w, 'staging') });
  };
  assert.equal(back({ 'login.test.mjs': tokenTest(NPM) }), '');
  assert.match(back({ 'login.test.mjs': tokenTest(OTHER) }), /login\.test\.mjs holds an npm token/, 'another value');
});

// Every case is asked of the check itself, saved and not saved; a few are really copied too (`copied`), as each copy takes seconds.
const asked = (w, from) => check.whyCommit(w.repo, { commit: head(w), head: from, project: w.clone, after: head(w, 'staging') });

test('[1.6.5] a line added beside an old secret goes there, saved or not', windowsOnly, async () => {
  const copied = [0, 2], plain = [
    ['a test file with an old token', { 'login.test.mjs': tokenTest(NPM, '  check(1);\n') }],
    ['another key of a settings file with an old signing key', { 'appsettings.json': settings(PLAIN).replace('a.example', 'b.example') }],
    ['a key added below that signing key', { 'appsettings.json': settings(PLAIN, { Hours: 8 }) }],
  ];
  for (const [i, [about, files]] of plain.entries()) {
    const w = shop();
    write(w.repo, files);
    if (copied.includes(i)) await goes(w, `${about}, not saved`);
    save(w, files);
    assert.equal(asked(w, head(w, 'HEAD~1')), '', `${about}, not saved`);
    assert.equal(asked(w, head(w)), '', about);
    if (copied.includes(i)) await goes(w, about);
  }
});

test('[1.6.5] a new or changed secret stays here, saved or not', windowsOnly, async () => {
  const [begin, first] = pem('MIIEvAIBADANBgkq').split('\n');
  const kept = [
    ['a new token', { 'login.test.mjs': tokenTest(NPM, `  use('${OTHER}');\n`) }, /login\.test\.mjs holds an npm token/],
    ['an old token with another value', { 'login.test.mjs': tokenTest(OTHER) }, /login\.test\.mjs holds an npm token/],
    ['an old signing key with another value', { 'appsettings.json': settings(PLAIN + 'x') }, /appsettings\.json gives a real value to `SigningKey`/],
    ['a private key with the same first lines', { 'keys.txt': FILES['keys.txt'].replace('q83vEjRWeJA', 'q83vEjRWeJB') }, /keys\.txt holds a private key block/],
    ['a private key that never ends', { 'keys.txt': `${begin}\n${first}\nq83vEjRWeJB\n` }, /keys\.txt holds a private key block/],
    ['a key text away from its two old end lines', { 'parts.mjs': PARTS.replace('q83vEjRWeJA', 'q83vEjRWeJB') }, /parts\.mjs holds a private key block/],
    ['an old token under another name', { 'moved.test.mjs': tokenTest(NPM) }, /moved\.test\.mjs holds an npm token/],
    ['a new env file', { '.env': `A=${PLAIN}\n` }, /\.env is a credential or env file/],
  ];
  const copied = new Set(['a new token', 'an old signing key with another value', 'a new env file']);
  for (const [about, files, says] of kept) {
    const w = shop();
    write(w.repo, files);
    if (copied.has(about)) await stays(w, says, `${about}, not saved`);
    save(w, files);
    assert.match(asked(w, head(w, 'HEAD~1')), says, `${about}, not saved`);
    assert.match(asked(w, head(w)), says, about);
    w.git('rm', '-q', '--', ...Object.keys(files)); w.git('commit', '-qm', 'gone');
    assert.match(asked(w, head(w)), says, `${about}, removed by the next commit`);
    if (about === 'a new token') await stays(w, says, `${about}, removed by the next commit`);
  }
});

test('[1.6.5] a value that goes on below its first line is never taken for an old one; a JSON settings file is read by its lines', () => {
  const [begin, , , end] = pem('').split('\n'), OLD = 'Old1-real-Pass', NEW = 'Zx9-real-Pass';
  const maker = `// ${begin}\n// the text of the key goes between the two, sixty-four characters to a line, as the tool wants it\n// ${end}\n`;
  const xml = (value, more = '') => `<configuration>\n  <add key="DbPassword" value=${value} />\n  <add key="Hours" value="8" />\n${more}</configuration>\n`;
  const yaml = (password, more = '') => `services:\n  db:\n    image: postgres:16 # the base\n    ports: ["5432:5432"]\n    environment:\n      POSTGRES_PASSWORD: ${password}\n      URL: \${DB_URL:-none}\n${more}`;
  const json = (first, password) => `{\n  "Note": "${first}",\n  "Password": "${password}"\n}\n`;
  const aws = (rest) => `export AWS_ACCESS_KEY_ID=${'AK' + 'IA'}${'Q7'.repeat(8)}\nexport AWS_SECRET_ACCESS_KEY=${rest}\n`;
  const slack = (rest) => `bot = ("${'xo' + 'xb'}-123456789012-"\n       "${rest}")\n`;
  const pair = (rest) => `connect({ ${'access' + 'Key'}: '${'k7'.repeat(10)}',\n  ${'secret' + 'Key'}: '${rest}' });\n`;
  const inner = (value) => `x ? ${'tok' + 'en'} = 'the-long-name-of-the-${'tok' + 'en'}'\n  : '${value}';\n`;
  const secret = /gives a real value to|holds a private key block/, cases = [
    ['a key in a helper with other text between the two end lines', 'k.mjs', maker, maker + "export const key = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC';\n", secret],
    ['the secret below an old AWS key id', 'deploy.sh', aws('changeme'), aws('wJalrXUtnFEMI' + 'K7MDENGbPxRfiCY'), /deploy\.sh holds an AWS access key id/],
    ['the rest of a Slack token below its start', 'bot.py', slack('changeme'), slack('Ab1'.repeat(8)), /bot\.py holds a Slack token/],
    ['the second half of a pair below its old first half', 'store.js', pair('changeme'), pair('Ab1/'.repeat(8)), /store\.js holds a hardcoded secret/],
    ['a second match that starts inside an old one', 'x.js', inner('a'.repeat(24)), inner('b1'.repeat(12)), /x\.js holds a hardcoded secret/],
    ['xml, a tag over two lines', 'web.config', xml('\n    "changeme"'), xml(`\n    "${NEW}"`), secret],
    ['yaml, a quoted value over two lines', 'a.yml', yaml(`"${OLD}\n        one"`), yaml(`"${OLD}\n        ${NEW}"`), secret],
    ['yaml, a plain value over two lines', 'a.yml', yaml(`${OLD}\n        one`), yaml(`${OLD}\n        ${NEW}`), secret],
    ['yaml, a second line that looks like a key', 'a.yml', yaml(`${OLD}\n        a: one`), yaml(`${OLD}\n        a: ${NEW}`), secret],
    ['env, a quoted value over two lines', 'prod.env', `DB_PASSWORD="${OLD}\none"\n`, `DB_PASSWORD="${OLD}\n${NEW}"\n`, secret],
    ['json, a line end after a backslash', 'a.json', json('a\\\nb', 'changeme'), json('a\\\nb', NEW), secret],
    ['xml, a new value on its line', 'web.config', xml(`"${OLD}"`), xml(`"${NEW}"`), secret],
    ['yaml, a new value on its line', 'a.yml', yaml(OLD), yaml(NEW), secret],
    ['yaml, an item that goes on below', 'a.yml', `db:\n  - DB_PASSWORD=${OLD}\n    one\n`, `db:\n  - DB_PASSWORD=${OLD}\n    ${NEW}\n`, secret],
    ['json, a comment with a backslash at its end', 'a.json', '{\n  "Port": 5432// was 80, "C:\\\n  , "Password": "changeme"\n}\n', `{\n  "Port": 5432// was 80, "C:\\\n  , "Password": "${NEW}"\n}\n`, secret],
    // Only JSON is certain line by line: the others are read whole, so an old secret in them keeps their changes here.
    ['xml, another line', 'web.config', xml(`"${OLD}"`), xml(`"${OLD}"`, '  <add key="Days" value="7" />\n'), secret],
    ['yaml, another line', 'a.yml', yaml(OLD), yaml(OLD, '  web:\n    image: node:22\n'), secret],
    ['env, another line', 'prod.env', `DB_PASSWORD="${OLD}"\n`, `DB_PASSWORD="${OLD}"\nDAYS=7\n`, secret],
    ['json, another line', 'a.json', json('a', OLD), json('b', OLD)],
    ['json with comments and Windows line ends, another line', 'a.json', '  // it\'s "here\n' + json('a', OLD), ('  // it\'s "here\n' + json('b', OLD)).replace(/\n/g, '\r\n')],
    ['yaml with no secret, another line', 'a.yml', yaml('${DB_PASS}'), yaml('${DB_PASS}', '  web:\n    image: node:22\n')],
  ];
  const w = repository(root, { clone: HAND });
  for (const [about, name, before, after, says] of cases) {
    const from = save(w, { [name]: before }, `before: ${about}`), at = save(w, { [name]: after }, about);
    for (const base of [from, at]) {
      const why = check.whyCommit(w.repo, { commit: at, head: base, project: HAND, after: from });
      if (says) assert.match(why, says, about); else assert.equal(why, '', about);
      assert.ok(!why.includes(NEW), about);
    }
  }
});

test('[1.6.5] start says once where the work runs, with the reason', windowsOnly, async () => {
  const t = shopIn(root)({ files: FILES, before: {}, clone: (p) => path.join(p.home, 'mine').replace(/\\/g, '/') }), w = shop(FILES, t.p, t);
  save(w, { 'c.txt': `use ${OTHER}\n` });
  const r = await t.start(), where = r.out.split(/\r?\n/).filter((l) => /^(?:MODE|SECOND PC): /.test(l));
  assert.equal(where.length, 1, r.all);
  assert.match(where[0], /^MODE: one PC — \S+ is saved; this repository is not sent there: c\.txt holds an npm token in a commit that is new to the clone there/);
  assert.ok(!r.all.includes(OTHER));
  w.git('reset', '-q', '--hard', 'HEAD~1');
  assert.match((await t.start()).out, /^MODE: two PCs/m, 'control');
});

test('[1.6.5] the old files of a proof: the branch\'s own older version goes when it adds no secret', () => {
  const w = repository(root, { clone: HAND, files: FILES });
  integration(w);
  const why = (at, file) => check.whyOldFiles(w.repo, { commit: at, project: HAND, files: [{ file, body: Buffer.from(w.git('show', `${at}:${file}`) + '\n') }] });
  const plain = save(w, { 'login.test.mjs': tokenTest(NPM, '  check(1);\n') }), other = save(w, { 'login.test.mjs': tokenTest(OTHER) });
  save(w, { 'login.test.mjs': tokenTest(NPM, '  check(2);\n') });
  assert.equal(why(plain, 'login.test.mjs'), '');
  assert.match(why(other, 'login.test.mjs'), /^login\.test\.mjs holds an npm token in the old version this proof needs/);
});

test('[1.6.5] a clone Sanad made is still read over its whole history', () => {
  const w = repository(root, { clone: HAND, files: FILES });
  w.git('config', 'sanad.remoteMade', `${HAND}|${'a'.repeat(32)}`);
  integration(w);
  const at = save(w, { 'a.js': '2\n' });
  for (const after of ['', head(w, 'HEAD~1')]) assert.match(check.whyCommit(w.repo, { commit: at, project: HAND, after }), / in the history, and none is copied/);
});
