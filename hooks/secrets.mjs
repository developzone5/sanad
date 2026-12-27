// secrets.mjs: what may never reach GitHub: a secret, a credential file, an AI name. It never prints a value it found.

const SECRETS = [
  [/-----BEGIN (?:RSA |EC |OPENSSL |PGP |DSA |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/, 'a private key'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/(?:server|data source|host)\b[^\n]{0,80}?\b(?:password|pwd)\s*=\s*[^;\s"'){}<]{4,}/i, 'a connection string with a password'],
  [
    /(?:secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|apikey)["']?\s*[:=]\s*["'][A-Za-z0-9_\-.]{20,}["']/i,
    'a secret or API key',
  ],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}\b/, 'a GitHub token'],
  [/\bxox[baprs]-\d{10,}\b/, 'a Slack token'],
  [/\b[sr]k_live_[A-Za-z0-9]{20,}\b/, 'a Stripe live key'],
  [/\bsk-ant-[A-Za-z0-9_-]{32,}\b/, 'an Anthropic API key'],
  [/\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{48}\b)/, 'an OpenAI API key'],
  [/\baws_?secret\w*["']?\s*[:=]\s*["']?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/i, 'an AWS secret key'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm token'],
  [/^[ \t]*\/\/[^\s=]+:_(?:authToken|auth|password)[ \t]*=[ \t]*["']?(?![$%<{])[^\s"']{8,}/m, 'a package registry login'],
];
const isCredentialFile = (f) =>
  (/(^|\/)\.env(\.|$)/i.test(f) && !/\.env\.(example|template|sample)$/i.test(f)) ||
  /\.(?:pfx|p12|jks|keystore)$|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa)$/i.test(f);

const AI =
  /(?<![\w-])(?:claude|anthropic|codex|openai|chat-?gpt|gpt[- ]?\d[\w.]*|copilot|gemini|devin|aider|cursor[- ]?(?:ai|agent|bot)|codeium|windsurf|deepseek|mistral|qwen|grok|sanad-snapshot)(?![\w-])/i;
const SIGNED =
  /(?:^|["'\n])[ \t>*-]*(?:(?:co-?author(?:ed)?|signed-off|assisted|generated|created|written|reviewed|(?:co-)?developed|on-behalf)-(?:by|of)|claude-session|author|committer)\s*[:=].*$/gim;
const MADE = /\b(?:generated|created|written|made|built|authored|assisted|produced|powered)\s+(?:with|by|using)\b[^\n]{0,60}/gi;
const IN_CODE = /Co-Authored-By:\s*Claude|Generated with \[?Claude Code|noreply@anthropic\.com/i;

/** An AI named as author, co-author or maker in a message, a PR text, a comment or the command itself. */
export function aiIn(text) {
  const s = String(text);
  if (IN_CODE.test(s) || /claude\.ai\/code|claude\.com\/claude-code/i.test(s)) return true;
  return [SIGNED, MADE, /--author(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/g].some((re) => s.match(re)?.some((line) => AI.test(line)));
}
export const isAiName = (who) => AI.test(who);

/** The faults of any text that goes out: a message, a PR text, a comment. */
export function faultsOfText(text, where) {
  const out = SECRETS.filter(([re]) => re.test(text)).map(([, what]) => `${what} is in ${where}`);
  if (aiIn(text)) out.push(`an AI is named as author or maker in ${where}`);
  return out;
}

/** Reads `git diff` or `git log -p` output made with --raw: the added lines of each file, and the names of files that stay. */
export function readPatch(patch) {
  const added = new Map(),
    names = [];
  let file = '';
  for (const line of patch.replaceAll('\0', '').split('\n')) {
    // Windows writes some texts with a zero byte after each letter
    const raw = /^::*\d{6} .*? ([A-Z]+)\d*\t(.+)$/.exec(line);
    if (raw) {
      if (!/^D+$/.test(raw[1])) names.push(...raw[2].split('\t').map((n) => n.replace(/^"(.*)"$/, '$1')));
      continue;
    }
    const head = /^\+\+\+ (?:"?b\/(.*?)"?|\/dev\/null)\t?\r?$/.exec(line);
    if (head) {
      file = head[1] ?? '';
      continue;
    }
    if (/^ *\+/.test(line)) added.set(file, (added.get(file) ?? '') + line.replace(/^[ +]*?\+(?!\+)|^\++/, '') + '\n');
  }
  return { added, names };
}

export function faultsOfPatch({ added, names }, where) {
  const out = names.filter(isCredentialFile).map((f) => `the credential file ${f} is in ${where}`);
  for (const [file, text] of added) {
    for (const [re, what] of SECRETS) if (re.test(text)) out.push(`${what} is in ${where}, file ${file}`);
    if (IN_CODE.test(text)) out.push(`an AI is named as author or maker in ${where}, file ${file}`);
  }
  return out;
}

const CONFIG = /\.(?:jsonc?|ya?ml|config|xml|ini|toml|properties)$|(^|\/)\.env/i;
const NO_CONFIG =
  /(^|\/)(?:package(?:-lock)?|tsconfig[^/]*|pnpm-lock|composer)\.\w+$|[.-]lock\.|\.(?:schema|deps)\.json$|(^|\/)_?(?:i18n|locales?|translations?|lang|messages)(?:\/|\.)|(^|\/)[a-z]{2}(?:-[a-z]{2})?\.json$/i;
const SECRET_KEY =
  /(?:pass(?:word|wd|phrase)|pwd|secret|(?:signing|account|api|access|private|encryption|jwt|shared|master|client|auth)[-_ .]?key|token)$/i;
const FILLED_LATER =
  /^(?:true|false|null|none|yes|no|\d{1,3}|<.*>|\$\{.*\}|\{\{.*\}\}|\$\(.*\)|\$\w+|%\w+%|#\{.*\}#?|__\w+__|([*x.-])\1*|change[-_ ]?(?:me|this|it)|placeholder|your[-_ ].*|.*(?:user[-_ ]?secrets?|environment variable|key ?vault).*)$/i;

/** Added lines of a config file that give a real value to a password, secret or key, and logins in addresses of any file: file and key, never the value. */
export function configSecrets({ added }) {
  const out = new Set();
  for (const [file, text] of added) {
    if (/:\/\/[^\s:@/]+:(?![<${%])[^\s@/]+@(?!localhost|127\.|\[::1)/.test(text)) out.add(`${file}: a login inside an address`);
    if (!CONFIG.test(file) || NO_CONFIG.test(file)) continue;
    for (const line of text.split('\n')) {
      const pairs = [
        ...line.matchAll(/"([\w.: -]{1,80})"\s*:\s*"([^"]*)"/g),
        ...line.matchAll(/(?:key|name)="([^"]{1,80})"\s+value="([^"]*)"/gi),
        ...line.matchAll(/<([\w.:-]{1,80})>([^<]+)<\//g),
        ...line.matchAll(/\b(password|pwd|accountkey|sharedaccesskey)\s*=\s*([^;"'\s]+)/gi),
      ];
      const plain = /^\s*(?:-\s+|export\s+)?([\w.:-]{1,80})\s*[:=]\s*["']?(.*?)["']?\s*(?:#.*)?$/.exec(line);
      if (plain) pairs.push(plain);
      if (/:\/\/[^\s:@/]*:(?![<${%])[^\s@/]+@/.test(line)) out.add(`${file}: a login inside an address`);
      for (const [, key, raw] of pairs) {
        const value = raw.trim();
        if (value.length < 4 || FILLED_LATER.test(value)) continue;
        if (SECRET_KEY.test(key) || (/(?:^|[:._-])key$/i.test(key) && /^\S{16,}$/.test(value))) out.add(`${file}: ${key}`);
      }
    }
  }
  return [...out];
}
