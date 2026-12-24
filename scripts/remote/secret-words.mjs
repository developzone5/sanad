// secret-words.mjs — whether a command holds a login, a token or a password, so it never goes to the second PC.
//
// 2026-12-22 (owner, 1.6.5): "Copy no login, token, credential or env file." A command goes there word for word, so a literal
// value after `--token` was sent, and stood in the process list there. The words are judged by what evidence.mjs masks in its
// receipts and by the commit guard's list, plus what neither reads: a value in a word of its own, a key inside a word
// (`-p:ApiKey=x`) and a login inside an address. In doubt the answer is yes: the command then runs on this PC.
import { createRequire } from 'node:module';
import { isSensitiveKey, redactCommand } from '../../skills/gate/scripts/evidence.mjs';

const { SECRETS } = createRequire(import.meta.url)('../../hooks/lib/secret-patterns.cjs');

/** Why these command words stay on this PC, or ''. The reason never holds a word of the command. */
export function secretIn(words) {
  const list = (words || []).map(String);
  const found = list.some((w, i) => {
    if (redactCommand(w) !== w || SECRETS.some(([re]) => re.test(w)) || /:\/\/[^\s/@]*:[^\s/@]+@/.test(w)) return true;
    if (/^-{1,2}[A-Za-z][\w.-]*$/.test(w)) return i + 1 < list.length && isSensitiveKey(w, list[i + 1]);
    if (/\s/.test(w)) return false;
    const parts = w.split(/[:=]/);
    return parts.some((key, k) => k + 1 < parts.length && parts[k + 1] && isSensitiveKey(key, parts[k + 1]));
  });
  return found ? 'the command holds a login, token or password, which is never sent' : '';
}
