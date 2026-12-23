// 2026-12-22 (owner, 1.6.5): "Secrets in config files": the commit guard asks before a commit that gives a real value to a
// password, secret, signing key or account key in a config file, names the file, the line and the key, and never the
// value. The real hook runs on real staged files in temporary repositories; every value here is made up.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r165-config-secrets-'));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }); } catch { /* temp dir */ } });
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));
const state = path.join(root, 'state');
fs.mkdirSync(state);
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

let n = 0;
function repo(before = {}) {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', 'walk@example.com');
  gitIn(dir, 'config', 'user.name', 'walk');
  gitIn(dir, 'config', 'core.autocrlf', 'false');
  write(dir, { 'a.txt': 'x\n', ...before });
  gitIn(dir, 'add', '-A'); gitIn(dir, 'commit', '-q', '-m', 'test: seed');
  return dir;
}
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
}
function decide(dir, command = 'git commit -q -m x') {
  const r = spawnSync(process.execPath, [path.join(copy, 'precommit-guard.js')], { encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: state },
    input: JSON.stringify({ cwd: dir, session_id: 'r165-config', tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command } }) });
  assert.equal(r.status, 0, r.stderr);
  const h = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}
/** The answer to a commit of these new files, staged on their own. */
function staged(files, before) {
  const dir = repo(before);
  write(dir, files);
  gitIn(dir, 'add', '-A');
  return decide(dir);
}
// Made-up values, put together here so no secret-shaped text stands in this file.
const LONG = ['made', 'up', 'value', 'for', 'a', 'test', 'only'].join(' ');
const SHORT = 'Zq' + '7!' + 'kP';
const B64 = Buffer.from('made up account value for a test only').toString('base64');

/** Asks, names each `where` ("file, line n: key"), and shows no part of a value. */
function asksFor(d, ...where) {
  assert.equal(d.decision, 'ask', d.reason);
  for (const w of where) assert.ok(d.reason.includes(w), w + ' is named in: ' + d.reason);
  for (const v of [LONG, SHORT, B64, 'made up', B64.slice(0, 8), SHORT.slice(0, 4)]) assert.ok(!d.reason.includes(v), 'no part of the value is shown: ' + d.reason);
}

test('[I] the four lines that went through in a JSON settings file ask, with file, line and key and never the value', () => {
  const d = staged({ 'src/appsettings.json': ['{', '  "SecretKey": "' + LONG + '",', '  "Jwt": {', '    "Issuer": "app",', '    "Key": "' + LONG + '"', '  },',
    '  "Smtp": { "User": "app", "Password": "' + SHORT + '" },', '  "Storage": { "AccountKey": "' + B64 + '" }', '}', ''].join('\n') });
  asksFor(d, '`src/appsettings.json`, line 2: `SecretKey`', 'line 5: `Key`', 'line 7: `Password`', 'line 8: `AccountKey`');
});

test('[I] JSON shapes: one line, comments, a flat key, a name and value pair, a connection string, an address, a number', () => {
  asksFor(staged({ 'appsettings.Development.json': '{"Jwt":{"Key":"' + LONG + '"}}\n' }), 'line 1: `Key`');
  asksFor(staged({ 'config/app.json': '// settings\n{\n  /* the\n  login */ "Jwt:SigningKey": "' + LONG + '", // here\n}\n' }), 'line 4: `Jwt:SigningKey`');
  asksFor(staged({ 'params.json': '{ "adminPassword": { "value": "' + SHORT + '" }, "env": [ { "name": "DB_PASSWORD", "value": "' + SHORT + '" } ] }\n' }), '`adminPassword`', '`DB_PASSWORD`');
  asksFor(staged({ 'appsettings.json': '{ "ConnectionStrings": { "Blob": "AccountName=app;AccountKey=' + B64 + ';" } }\n' }), '`Blob (AccountKey)`');
  asksFor(staged({ 'settings.json': '{ "Database": "postgres://app:' + SHORT + '@db/app" }\n' }), '`Database (the password in the address)`');
  asksFor(staged({ 'settings.json': '{ "Password":\n  90817263 }\n' }), 'line 1: `Password`');
});

test('[I] YAML: a plain, a quoted, a listed, an inline and a kept file value ask', () => {
  const d = staged({ 'deploy/app.yml': ['db:', '  password: ' + SHORT + '  # the login', "  root_password: '" + SHORT + "'", 'services:', '  web:', '    environment:', '      - POSTGRES_PASSWORD=' + SHORT,
    '      - LOG=1', '    env:', '      - name: JWT_SECRET', '        value: "' + LONG + '"', 'jwt: { issuer: app, key: "' + LONG + '" }', 'data:', '  app.yaml: |', '    smtp:', '      password: ' + SHORT, ''].join('\n') });
  asksFor(d, '`deploy/app.yml`, line 2: `password`', 'line 3: `root_password`', 'line 7: `POSTGRES_PASSWORD`', 'line 11: `JWT_SECRET`', 'line 12: `key`', 'and 1 more');
  asksFor(staged({ 'k8s.yaml': 'data:\n  app.yaml: |\n    smtp:\n      password: ' + SHORT + '\n' }), 'line 4: `password`');
});

test('[I] .env and XML .config files ask', () => {
  asksFor(staged({ '.env.example': '# app\nexport DB_PASSWORD="' + SHORT + '"\nJWT_SECRET=' + SHORT + '\nPORT=80\n' }), '`.env.example`, line 2: `DB_PASSWORD`', 'line 3: `JWT_SECRET`');
  const d = staged({ 'Web.config': ['<?xml version="1.0"?>', '<configuration>', '  <appSettings>', '    <add key="Password" value="' + SHORT + '"/>', '    <add key="Page" value="1"/>', '  </appSettings>',
    '  <connectionStrings>', '    <add name="Db"', '         connectionString="Initial Catalog=app;Password=' + SHORT + '"/>', '  </connectionStrings>',
    '  <setting name="SmtpPassword"><value>' + SHORT + '</value></setting>', '</configuration>', ''].join('\n') });
  asksFor(d, '`Web.config`, line 4: `Password`', 'line 9: `connectionString (Password)`', 'line 11: `SmtpPassword`');
});

test('[I] only the added lines count, and an added key is read under the parent that was there before', () => {
  const file = (key, extra = '') => '{\n  "Smtp": { "Password": "' + SHORT + '" },\n  "Jwt": {\n    "Key": "' + key + '"\n  }' + extra + '\n}\n';
  assert.equal(staged({ 'appsettings.json': file('', ',\n  "Page": 1') }, { 'appsettings.json': file('') }).decision, 'allow', 'the old password line is not in this change');
  const d = staged({ 'appsettings.json': file(LONG) }, { 'appsettings.json': file('') });
  asksFor(d, 'line 4: `Key`');
  assert.ok(!d.reason.includes('`Password`'), d.reason);
});

test('[I] a file this commit stages itself is read; one it does not take is left alone', () => {
  const files = { 'appsettings.json': '{ "Password": "" }\n', 'b.js': '1\n' };
  const dir = repo(files);
  write(dir, { 'appsettings.json': '{ "Password": "' + SHORT + '" }\n', 'b.js': '2\n', 'local.yml': 'password: ' + SHORT + '\n' });
  for (const c of ['git commit -q -am x', 'git add appsettings.json && git commit -q -m x', 'git commit -q -m x appsettings.json', 'git add . && git commit -q -m x', 'git add *.json && git commit -q -m x']) asksFor(decide(dir, c), '`appsettings.json`, line 1: `Password`');
  asksFor(decide(dir, 'git add local.yml && git commit -q -m x'), '`local.yml`, line 1: `password`');
  for (const c of ['git commit -q -m x', 'git add b.js && git commit -q -m x', 'git commit -q -m x b.js']) assert.equal(decide(dir, c).decision, 'allow', c);
});

test('[I] control: placeholders and references pass', () => {
  const values = ['', '<your password>', '${DB_PASSWORD}', '{{ db_password }}', 'changeme', 'CHANGE_ME', '$(DbPassword)', '%DB_PASSWORD%', '#{DbPassword}#', '****', 'set in user-secrets', 'env:DB_PASSWORD', '@Microsoft.KeyVault(SecretUri=x)'];
  const json = '{\n' + values.map((v, i) => '  "S' + i + '": { "Password": "' + v + '", "SecretKey": "' + v + '" }').join(',\n') + ',\n  "Db": "Password=${DB_PASSWORD};AccountKey=<key>;", "Url": "https://app:${PASS}@db/x"\n}\n';
  const yaml = values.map((v, i) => 's' + i + ':\n  password: "' + v + '"').join('\n') + '\nempty:\n  password:\n  secret: ~\ngh:\n  password: ${{ secrets.DB_PASSWORD }}\n  api_key: $API_KEY\n# password: old\n';
  const d = staged({ 'appsettings.json': json, 'ci/app.yml': yaml, '.env.example': 'DB_PASSWORD=\nJWT_SECRET=changeme\nAPI_KEY=${API_KEY} # later\n', 'web.config': '<c><!-- <add key="Password" value="old"/> --><add key="Password" value="&lt;password&gt;"/></c>\n' });
  assert.equal(d.decision, 'allow', d.reason);
});

test('[I] control: a key that is no secret, and files that only use the words, pass', () => {
  const d = staged({
    'appsettings.json': '{ "Key": "' + LONG + '", "Password": { "RequiredLength": 8, "RequireDigit": true }, "ShowPassword": true, "PublicKey": "' + LONG + '", "PasswordFile": "/run/x", "Auth": { "Key": "name" }, "ApiKeyHeader": "X-Api-Key", "Cache": { "Key": "customer-list-v2" } }\n',
    'src/locales/en.json': '{ "password": "Password", "secret": "The secret word" }\n', 'src/i18n/app.json': '{ "password": "Mot de passe" }\n', 'public/ar.json': '{ "Password": "x y" }\n',
    'package.json': '{ "dependencies": { "generate-password": "^1.7.1" } }\n', 'package-lock.json': '{ "packages": { "secret": "1.0.0" } }\n',
    'user.schema.json': '{ "properties": { "password": { "type": "string", "minLength": 8 } }, "required": ["password"] }\n', 'openapi.json': '{ "properties": { "password": { "type": "string" } }, "required": ["email", "password"] }\n',
    'k8s.yml': 'env:\n  - name: DB_PASSWORD\n    valueFrom:\n      secretKeyRef:\n        name: app-secret-name\n        key: database-password\nsecrets:\n  - database-password\nwith:\n  key: linux-npm-cache-v2\n',
    'src/app.js': 'const password = "' + SHORT + '";\n', 'docs/a.md': 'password: ' + SHORT + '\n' });
  assert.equal(d.decision, 'allow', d.reason);
});

test('[I] control: what is refused today stays refused', () => {
  const key = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
  const d = staged({ 'appsettings.json': '{ "Password": "' + SHORT + '", "Id": "' + key + '" }\n' });
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, /AWS access key id/);
  assert.equal(staged({ '.env': 'PORT=1\n' }).decision, 'deny');
});
