/*
 * secret-patterns.cjs — the one list of secret texts and credential file names.
 *
 * 2026-12-22: the list was inside precommit-guard.js, so the check of what goes to the second PC (scripts/remote/
 * send-check.mjs) could read file names only, and a tracked .npmrc with a registry token went there. Both read this file now:
 * what a commit or a push may not hold is never sent either.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const SECRETS = [
  [/-----BEGIN (?:RSA |EC |OPENSSL |PGP |DSA )?PRIVATE KEY-----/, 'a private key block'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key id'],
  [/(?:server|data source|host)\b[^\n]{0,80}?\b(?:password|pwd)\s*=\s*[^;\s"'){}<]{4,}/i, 'a connection string with an inline password'],
  [/(?:secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|apikey)["']?\s*[:=]\s*["'][A-Za-z0-9_\-.]{20,}["']/i, 'a hardcoded secret / API key'],
  // Vendor-fixed token prefixes with long random tails — effectively zero
  // false-positive rate on legitimate code:
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{22,}\b/, 'a GitHub fine-grained token'],
  [/\bxox[baprs]-\d{10,}\b/, 'a Slack token'],
  [/\b[sr]k_live_[A-Za-z0-9]{20,}\b/, 'a Stripe live key'],
  [/\bsk-ant-[A-Za-z0-9_-]{32,}\b/, 'an Anthropic API key'],
  // 2026-12-22: a package registry's login, as .npmrc keeps it (no quotes, so no line above saw it). A variable
  // (${NPM_TOKEN}, $NPM_TOKEN, %NPM_TOKEN%) or a <placeholder> is no login.
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm token'],
  [/^[ \t]*\/\/[^\s=]+:_(?:authToken|auth|password)[ \t]*=[ \t]*["']?(?![$%<{])[^\s"']{8,}/m, 'a package registry login'],
];

// .env variants (not .example/.template/.sample) and binary key stores, whose content a text scan never sees.
const isCredentialFile = (f) => (/(^|\/)\.env(\.|$)/.test(f) && !/\.env\.(example|template|sample)$/.test(f)) || /\.(?:pfx|p12|jks|keystore)$|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa)$/i.test(f);

module.exports = { SECRETS, isCredentialFile };
