/*
 * config-secrets.cjs — real passwords, secrets, signing keys and account keys in a config file (precommit-guard).
 *
 * 2026-12-22 (owner, 1.6.5): "In config files (appsettings*.json, other .json settings, .yml, .yaml, .env, .config), an
 * added line that gives a real value to a password, secret, signing key or account key asks the owner before the commit.
 * Placeholders pass (empty, <...>, ${...}, {{...}}, 'changeme', a user-secrets or environment reference). … The value is
 * never printed."
 *
 * Pure text in, findings out: secretsIn(file, text, added) → [{ line, key }], where `text` is the whole file as it will
 * be committed (an added `"Key": "…"` means a signing key only under its parent `Jwt`) and `added` the set of its new
 * line numbers (null: all). A finding carries the key's name and line, never the value or a part of it.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

// ---------------------------------------------------------------------------
// Which files
// ---------------------------------------------------------------------------

// Package lists, lock files, schemas and translations hold words such as "password" as names or labels, not as secrets.
const NOT_SETTINGS = [
  /(?:^|\/)(?:package|package-lock|npm-shrinkwrap|composer|packages\.lock|project\.assets|tsconfig[^/]*|jsconfig[^/]*|\.eslintrc|cspell)\.jsonc?$/i,
  /(?:^|\/)(?:pnpm-lock|pubspec)\.ya?ml$/i,
  /[.-]lock\.(?:json|ya?ml)$|\.(?:deps|schema)\.json$|(?:^|\/)schema\.json$/i,
  /(?:^|\/)_?(?:i18n|locales?|translations?|l10n|lang|langs|languages?)\//i,
  /(?:^|\/)(?:messages|strings|translations?|locales?)(?:[._-][a-z]{2}(?:[-_][a-z]{2,4})?)?\.(?:jsonc?|ya?ml)$/i,
  // en.json, ar-SA.json: a language, never any two letters (db.json and qa.yml are settings).
  /(?:^|\/)(?:ar|bg|bn|ca|cs|da|de|el|en|es|et|fa|fi|fr|he|hi|hr|hu|id|it|ja|ko|lt|lv|ms|nb|nl|no|pl|pt|ro|ru|sk|sl|sr|sv|th|tr|uk|ur|vi|zh)(?:[-_][a-z]{2,4})?\.(?:jsonc?|ya?ml)$/i,
];
/** 'json', 'yaml', 'env' or 'xml' for a config file whose secrets are looked for, else ''. */
function configKind(file) {
  const f = String(file || '').replace(/\\/g, '/');
  if (NOT_SETTINGS.some((re) => re.test(f))) return '';
  if (/\.jsonc?$/i.test(f)) return 'json';
  if (/\.ya?ml$/i.test(f)) return 'yaml';
  if (/(?:^|\/)\.env(?:\.[^/]+)?$|\.env$|(?:^|\/)\.envrc$/i.test(f)) return 'env';
  if (/\.config$/i.test(f)) return 'xml';
  return '';
}

// ---------------------------------------------------------------------------
// Which keys and which values
// ---------------------------------------------------------------------------

// 2026-12-22 (review of 1.6.5): a value of `ab.ab.ab.…` took a time that grew with the square of its length, past the
// hook's own limit, and a hook that is stopped blocks nothing. Every pattern here now reads a line in one pass, a name
// and a placeholder are judged on a bounded length, and a text that still takes too long throws: the guard then asks.
const KEY_CHARS = 200, VALUE_CHARS = 2000;
let stopAt = 0;
function inTime() { if (stopAt && Date.now() > stopAt) throw new Error('too long to read'); }

// JwtSigningKey, JWT_SIGNING_KEY, Jwt:Signing-Key → ['jwt', 'signing', 'key']
function wordsOf(key) {
  return String(key == null ? '' : key).slice(-KEY_CHARS).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).map((w) => w.replace(/^(\D+)\d+$/, '$1')).filter(Boolean);
}
const KEY_OF = /^(?:jwt|jws|jwk|signing|sign|signature|secret|account|private|encryption|encrypt|decryption|validation|crypto|hmac|symmetric|master|shared|access|api|auth|authentication|token|tokens|bearer|credential|credentials)$/;
const JOINED_KEY = /^(?:jwt|signing|secret|account|private|encryption|master|shared|access|api|auth|hmac)key$/;
/** 'password' (also a secret), 'key', or '' for a key that holds no secret. `parents`: the names above it, nearest last. */
function meaning(key, parents) {
  const words = wordsOf(key);
  while (words.length > 1 && /^(?:value|text|string|base|base64|b64|plain)$/.test(words[words.length - 1])) words.pop();
  const last = words[words.length - 1] || '';
  // ForgotPassword (a page), RequirePassword, MinPassword: about a password, not one.
  if (/^(?:forgot|reset|change|show|hide|save|remember|require|requires|allow|enable|min|max)$/.test(words[0] || '')) return '';
  if (/^(?:password|passwd|passphrase|pwd)$/.test(last) || /[a-z](?:password|passwd|passphrase)$/.test(last)) return 'password';
  if (last === 'secret' || /[a-z]secret$/.test(last) || (/^[A-Z0-9_]+$/.test(String(key)) && words.length > 1 && last === 'pass')) return 'password';
  const near = parents.slice(-2).map(wordsOf);
  if (words.includes('public') || near.some((w) => w.includes('public') || /^(?:ref|selector|items)$/.test(w[w.length - 1]))) return '';   // secretKeyRef: { key: … } names a key
  if (JOINED_KEY.test(last)) return 'key';
  if (last === 'key' && [words.slice(0, -1), ...near].some((w) => w.some((x) => KEY_OF.test(x)))) return 'key';
  return '';
}

// A value that is no secret: the owner's list, and the marks a deploy step fills in.
const PLACEHOLDERS = [
  /^<[^<>]*>$/, /^\$[A-Z_][A-Z0-9_]*$/, /^\$env:\w+$/i, /^%\w+%$/, /^#\{[^}]*\}#?$/, /^__\w+__$/, /^([*x.•_-])\1*$/i,
  /^change[-_ ]?(?:me|this|it)[.!]*$/i, /^(?:placeholder|redacted|todo|replace[-_ ]?(?:me|this))$/i, /^your[-_ ][\w -]+$/i,
  /^(?:(?:from|in|use|see|set|stored|kept|set in|stored in|kept in)[-_ ]+)?(?:the[-_ ]+)?(?:dotnet[-_ ]+)?(?:user[-_ ]?secrets?|environment(?:[-_ ]variables?)?|env[-_ ]?vars?|key[-_ ]?vault)(?:[\s(].*)?$/i,
  /^AutoGenerate(?:,|$)/i,                                                    // web.config's machineKey
  /^(?:env|environment|vault|op|keyvault|secretref|process\.env|user-?secrets?)[:.(]\S*$/i, /^(?:env|vault)\.[\w.]+$/i, /^arn:aws:secretsmanager:\S+$/i,
  /^@Microsoft\.KeyVault\(.*\)$/i, /^ENC\[.*\]$/, /^!(?:secret|vault|ENV|env)\b/, /^\*\w+$/,
];
function isReal(value, kind) {
  const v = String(value == null ? '' : value).trim();
  if (v.length > VALUE_CHARS) return true;                                    // no placeholder is that long
  if (!v || /^(?:true|false|null|none|yes|no|on|off|~)$/i.test(v) || PLACEHOLDERS.some((re) => re.test(v))) return false;
  // ${NAME}, ${{ secrets.NAME }}, {{ name }}, $(Name): filled in later; nothing else with a letter or a digit may stand beside them.
  const rest = v.replace(/\$\{\{[\s\S]*?\}\}|\{\{[\s\S]*?\}\}|\$\{[^{}]*\}|\$\([^()]*\)/g, '');
  if (rest !== v && !/[\p{L}\p{N}]/u.test(rest)) return false;
  if (/^\d{1,3}$/.test(v)) return false;                                      // a length or a count, not a password
  if (kind !== 'key') return true;
  // A signing or account key is long; a short word there is a name. A path or a header name is no key either.
  return v.length >= 8 && !/^(?:\.{1,2}[\\/]|~[\\/]|[A-Za-z]:[\\/]|\/(?:etc|run|var|usr|home|opt|mnt|app|secrets?)\/)\S*$/.test(v) &&
    !/^\S+\.(?:pem|key|crt|cer|pub|pfx|p12)$/i.test(v) && !/^X(?:-[A-Za-z]+)+$/i.test(v);
}

// A password or an account key inside a longer value: a connection string, or an address with a login in it.
const IN_STRING = /(?<![\w-])-*([\w-]{0,40}(?:password|pwd|accountkey|sharedaccesskey|client_?secret))\s*=\s*("[^"]*"|'[^']*'|[^;"'&]*)/gi;
const IN_ADDRESS = /[a-z0-9+.-]:\/\/[^\s:@/]*:([^\s@/]+)@/gi;
function insideValue(value) {
  for (const m of String(value).matchAll(IN_STRING)) if (isReal(m[2].replace(/^["']|["']$/g, ''), 'password')) return m[1];
  for (const m of String(value).matchAll(IN_ADDRESS)) if (isReal(m[1], 'password')) return 'the password in the address';
  return '';
}

// ---------------------------------------------------------------------------
// Readers: each gives give(key, parents, value, firstLine, lastLine) for every value it sees
// ---------------------------------------------------------------------------

const unescapeJson = (s) => { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } };

// JSON with comments and trailing commas, and YAML's { a: b } form; a broken file is read as far as it goes.
function readJson(text, give, line = 1, parents = []) {
  const stack = [];
  let key = null, keyLine = line, pair = null;
  const top = () => stack[stack.length - 1];
  const path = () => [...parents, ...stack.map((s) => s.name).filter((n) => n !== null)];
  const value = (v, at) => {
    const box = top();
    // { "name": "DB_PASSWORD", "value": "…" }: the pair's own name says what the value is; without one, its parent does.
    if (key !== null && /^(?:name|key)$/i.test(key) && box) box.pair = v;
    if (key !== null && /^value$/i.test(key)) {
      const own = box && box.pair;
      const up = path();
      give(own || up[up.length - 1] || key, own ? up : up.slice(0, -1), v, keyLine, at);
    } else give(key === null ? path().pop() || '' : key, key === null ? path().slice(0, -1) : path(), v, key === null ? at : keyLine, at, key === null);
    key = null;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') { line++; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2), end = e < 0 ? text.length : e + 1; for (; i < end; i++) if (text[i] === '\n') line++; continue; }
    if (c === '{' || c === '[') { stack.push({ name: key, pair: null }); key = null; continue; }
    if (c === '}' || c === ']') { stack.pop(); key = null; continue; }
    if (c === ',') { key = null; continue; }
    if (/[\s:]/.test(c)) continue;
    inTime();
    const at = line;
    let word;
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      word = c === '"' ? unescapeJson(text.slice(i + 1, j)) : text.slice(i + 1, j);
      i = text[j] === '\n' ? j - 1 : j;
    } else {
      const m = /^(?:\$\{\{[^\n]*?\}\}|\{\{[^\n]*?\}\}|\$\{[^{}\n]*\}|[^,{}[\]\n:]|:(?!\s))+/.exec(text.slice(i, i + 4096));
      word = (m ? m[0] : c).trim();
      i += (m ? m[0].length : 1) - 1;
    }
    if (key === null && /^\s*:/.test(text.slice(i + 1, i + 200))) { key = word; keyLine = at; } else value(word, at);
  }
}

const unquote = (s) => {
  const m = /^"((?:[^"\\]|\\.)*)"|^'((?:[^']|'')*)'/.exec(s);
  return m ? (m[1] !== undefined ? unescapeJson(m[1]) : m[2].replace(/''/g, "'")) : null;
};
// The text before a comment: a `#` after a space (or, for an env value, at the start).
function beforeComment(s, atStart = false) {
  const m = (atStart ? /(?:^|\s)#/ : /\s#/).exec(s);
  return (m ? s.slice(0, m.index) : s).trim();
}
// `key: value` → [key as typed, value as typed], or null for a line that is none. A key ends at the first `:` with a
// space or the line's end after it, and holds no `#`.
function yamlPair(body) {
  const quoted = /^("(?:[^"\\]|\\.)*"|'[^']*')\s*:(?:\s+([^]*))?$/.exec(body);
  if (quoted) return [quoted[1], quoted[2] || ''];
  const start = /^(?:[^\s"'[\]{},#&*!|>%@`-]|-[^\s#])/.exec(body);
  if (!start) return null;
  const mark = /#|:(?=\s|$)/g;
  mark.lastIndex = start[0].length;
  const m = mark.exec(body);
  return m && m[0] === ':' ? [body.slice(0, m.index).trimEnd(), body.slice(m.index + 1).trimStart()] : null;
}
function readYaml(text, give, from = 1, outer = []) {
  const lines = text.split(/\r?\n/);
  let stack = [];                                       // { indent, name, pair }
  for (let n = 0; n < lines.length; n++) {
    inTime();
    const raw = lines[n];
    if (!raw.trim() || /^\s*#/.test(raw) || /^(?:---|\.\.\.)(?:\s|$)/.test(raw)) { if (/^---/.test(raw)) stack = []; continue; }
    const lead = /^(\s*)((?:-\s+)*)/.exec(raw);
    const indent = lead[0].length, body = raw.slice(indent), item = !!lead[2];
    // A list item's keys belong to the item: `- name: X` opens a new one at the same place.
    while (stack.length && (stack[stack.length - 1].indent > indent || (stack[stack.length - 1].indent === indent && (stack[stack.length - 1].name !== null || item)))) stack.pop();
    if (item) while (stack.length && stack[stack.length - 1].indent > lead[1].length) stack.pop();
    const pair = yamlPair(body);
    const parents = [...outer, ...stack.filter((s) => s.name !== null && s.indent < indent).map((s) => s.name)];
    const line = from + n;
    if (!pair) {
      // A plain item: `- POSTGRES_PASSWORD=…` (compose), or a value alone.
      if (/^[[{]/.test(body)) { const flow = flowText(lines, n, indent, body); readJson(flow.text, give, line, parents); n = flow.last; continue; }
      const plain = unquote(body) !== null ? unquote(body) : beforeComment(body);
      const env = /^([A-Za-z_][\w.-]*)=([\s\S]*)$/.exec(plain);
      if (env) give(env[1], parents, env[2], line, line); else give(parents[parents.length - 1] || '', parents.slice(0, -1), plain, line, line, true);
      continue;
    }
    const key = unquote(pair[0]) !== null ? unquote(pair[0]) : pair[0];
    let value = pair[1].replace(/^#[^]*$/, '').replace(/^&\S+\s*/, '').replace(/^!!\w+\s*/, '');
    const quoted = unquote(value);
    if (quoted !== null) value = quoted; else value = beforeComment(value);
    const box = stack.find((s) => s.indent === indent && s.name === null) || { indent, name: null, pair: null };
    if (!stack.includes(box)) stack.push(box);
    if (quoted === null && /^[|>][-+\d]*$/.test(value)) {
      let end = n + 1;
      while (end < lines.length && (!lines[end].trim() || /^\s*/.exec(lines[end])[0].length > lead[1].length)) end++;
      const block = lines.slice(n + 1, end);
      // A config file kept inside this one (a Kubernetes ConfigMap) is read as that file; other blocks line by line.
      if (configKind(key)) secretsWalk(configKind(key), block.join('\n'), give, line + 1);
      else block.forEach((text1, k) => give(key, parents, text1.trim(), line + 1 + k, line + 1 + k));
      n = end - 1;
      continue;
    }
    if (quoted === null && /^[[{](?!\{)/.test(value)) { const flow = flowText(lines, n, indent, value); readJson(flow.text, give, line, [...parents, key]); n = flow.last; continue; }
    if (value === '' && quoted === null) { stack.push({ indent, name: key, pair: null }); continue; }
    if (/^(?:name|key)$/i.test(key)) box.pair = value;
    if (/^value$/i.test(key)) { const up = parents; give(box.pair || up[up.length - 1] || key, box.pair ? up : up.slice(0, -1), value, line, line); } else give(key, parents, value, line, line);
  }
}
// A { … } or [ … ] value, with the lines it goes on over.
function flowText(lines, n, indent, first) {
  let text = first, last = n;
  const depth = (s) => { const t = s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, ''); return (t.match(/[[{]/g) || []).length - (t.match(/[\]}]/g) || []).length; };
  while (inTime(), depth(text) > 0 && last + 1 < lines.length && last - n < 2000) text += '\n' + lines[++last].replace(/^\s*#.*$/, '');
  return { text, last };
}

function readEnv(text, give, from = 1) {
  text.split(/\r?\n/).forEach((raw, n) => {
    const m = /^\s*(?:(?:export|set)\s+)?([A-Za-z_][\w.:-]*)\s*[=:]\s*([^]*)$/.exec(raw);
    if (!m) return;
    const quoted = unquote(m[2]);
    give(m[1], [], quoted !== null ? quoted : beforeComment(m[2], true), from + n, from + n);
  });
}

const entity = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function readXml(text, give, from = 1) {
  if (!/^\uFEFF?\s*</.test(text)) return readEnv(text, give, from);               // a .config that is no XML
  let clean = '', after = 0;
  for (let open; (open = text.indexOf('<!--', after)) >= 0;) {
    const end = text.indexOf('-->', open + 4);
    if (end < 0) break;
    clean += text.slice(after, open) + text.slice(open, end + 3).replace(/[^\n]/g, ' ');
    after = end + 3;
  }
  clean += text.slice(after);
  let seen = 0, count = from;                                                 // counted on from the last place, so a long file is read once
  const lineAt = (i) => { if (i < seen) { seen = 0; count = from; } for (; seen < i; seen++) if (clean[seen] === '\n') count++; return count; };
  const stack = [];
  for (const m of clean.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>([^<]*)/g)) {
    inTime();
    if (m[1]) { while (stack.length && stack.pop().tag !== m[2]); continue; }
    const parents = stack.map((s) => s.name);
    const first = lineAt(m.index);
    const attrs = [...m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => ({ name: a[1], value: entity(a[2] !== undefined ? a[2] : a[3]), at: m.index + 1 + m[2].length + a.index }));
    const named = attrs.find((a) => /^(?:key|name)$/i.test(a.name));
    for (const a of attrs) {
      if (a === named) continue;
      const line = lineAt(a.at), own = /^value$/i.test(a.name) && named;
      give(own ? named.value : a.name, own ? parents : [...parents, named ? named.value : m[2]], a.value, line, line + (a.value.match(/\n/g) || []).length);
    }
    const name = named ? named.value : /^value$/i.test(m[2]) && parents.length ? parents[parents.length - 1] : m[2];
    if (m[5].trim()) give(name, parents, entity(m[5]).trim(), first, first + ((m[0].match(/\n/g) || []).length));
    if (!m[4]) stack.push({ tag: m[2], name });
  }
}

function secretsWalk(kind, text, give, from) {
  if (kind === 'json') readJson(text, give, from);
  else if (kind === 'yaml') readYaml(text, give, from);
  else if (kind === 'env') readEnv(text, give, from);
  else readXml(text, give, from);
}

/**
 * The added lines of one config file that give a real value to a secret: [{ line, key }], each key once per line.
 * until: the time (ms) after which it throws instead of reading on.
 */
function secretsIn(file, text, added, until = 0) {
  const kind = configKind(file), out = new Map();
  if (!kind) return [];
  stopAt = until;
  const give = (key, parents, value, first, last, loose) => {
    inTime();
    let hit = 0;
    for (let l = first; l <= last && !hit; l++) if (!added || added.has(l)) hit = l;
    if (!hit) return;
    // A value alone (`loose`: a list item) is judged by the list's name only for a password or a secret.
    const what = meaning(key, parents);
    const inside = insideValue(value);
    if (!(what && !(loose && what === 'key') && isReal(value, what)) && !inside) return;
    const name = String(key || 'value').replace(/[^\w.:-]+/g, ' ').trim().slice(0, 60) || 'value';
    const shown = insideValue(key) ? 'a key' : name;                           // a key that itself holds a login is not shown
    out.set(hit + ' ' + shown, { line: hit, key: inside && !what ? shown + ' (' + inside + ')' : shown });
  };
  secretsWalk(kind, String(text || '').replace(/^\uFEFF/, ''), give, 1);
  return [...out.values()].sort((a, b) => a.line - b.line);
}

module.exports = { configKind, secretsIn };
