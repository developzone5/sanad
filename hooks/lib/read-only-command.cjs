/*
 * read-only-command.cjs — is this Bash command, read to the last part, one that only reads and prints?
 *
 * 2026-12-22 (owner, 1.6.5): "Do not ask when every part of the command, and everything inside its substitutions, is
 * read fully and is a known read-only command, and 'commit' stands only in quoted text that goes to a printing command
 * such as echo. Any doubt still asks." precommit-guard.js asks this only for a command in which it found no commit and
 * no push, and which does not hold the word push.
 *
 * Everything here is a closed list: a character, a program, a git subcommand or an option that is not named below makes
 * the answer false, and the guard asks as before. To let one more command through, name it; never add a rule that
 * recognises a dangerous one. The parts and words are those of shell-command.cjs; only `$(…)`, which that grammar does
 * not open, is taken out here first.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const { splitSegments, tokenize } = require('./shell-command.cjs');

const COMMIT = /\bcommit\b/i;
const OUTPUT = '$OUTPUT';                             // stands for `$(…)`: like a variable, a word nobody can read
const VARIABLE = /\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*|[?#@*0-9])/y;
const NO_FILE = /(?:(?:[012]?>>?|&>>?) ?\/dev\/null|[12]?>&[12])(?=[\s;|&)]|$)/y;   // a redirect that writes no file
const DEPTH = 4;

function at(re, text, i) { re.lastIndex = i; const m = re.exec(text); return m ? m[0] : ''; }

// Reads from `i` to the end of the text, or to the `)` that closes a substitution (depth > 0). Adds the text, with each
// substitution in it replaced by OUTPUT, to `texts` (each substitution's own text too) and returns where it ended, or
// -1 when any of it is outside the plain grammar: a backtick, an escape, ( ) { }, a glob, a comment, a here-document,
// a redirect to a file,`$'…'`, `$((…))`, `${x…}`, or the word commit outside quotes.
function readText(s, i, depth, texts) {
  let text = '', bare = '', q = '';
  for (; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { text += c; if (c === q) q = ''; continue; }
    if (c === '\\' && q && /[A-Za-z0-9%]/.test(s[i + 1] || '')) { text += c + s[++i]; continue; }   // "\n" is plain text
    if (c === '\\' || c === '`') return -1;
    if (c === '$' && s[i + 1] === '(') {
      const end = depth < DEPTH && s[i + 2] !== '(' ? readText(s, i + 2, depth + 1, texts) : -1;
      if (end < 0) return -1;
      text += OUTPUT; i = end;
      continue;
    }
    if (c === '$') {
      const name = at(VARIABLE, s, i);
      if (!name) return -1;
      text += name; i += name.length - 1;
      continue;
    }
    if (q) { text += c; if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; text += c; bare += c; continue; }
    if (c === ')' && depth) break;
    const redirect = at(NO_FILE, s, i);
    if (redirect) { text += ' '; bare += ' '; i += redirect.length - 1; continue; }
    if (/[(){}<>*?[\]]/.test(c) || /[^\S \t\n]/.test(c) || (c === '#' && /(?:^|[\s;|&])$/.test(text.slice(-1)))) return -1;
    text += c; bare += c;
  }
  if (q || (depth && i >= s.length) || COMMIT.test(bare)) return -1;
  texts.push(text);
  return i;
}

// A name this command may set: no upper-case one (PATH, GIT_PAGER …), and not zsh's own path, fpath, cdpath.
const NAME = /^(?!\w*path$)[a-z_][a-z0-9_]*$/;
const PRINTS = /^(?:echo|printf)$/;
const READS = /^(?:true|:|cd|pwd|ls|cat|head|tail|wc|cut|tr|grep|basename|dirname)$/;   // no option of these writes a file or runs a program

const GIT_READS = /^(?:log|show|status|diff|rev-parse|rev-list|cat-file|for-each-ref|show-ref|ls-files|ls-tree|merge-base|name-rev|describe|shortlog)$/;
const GIT_OPTION = new RegExp('^(?:--|-[npsqtezu]|-[nu]?\\d+|--(?:' +
  'oneline|graph|stat|shortstat|numstat|name-only|name-status|summary|patch|no-patch|raw|cached|staged|quiet|exit-code|no-color|no-renames|' +
  'no-ext-diff|no-textconv|short|branch|porcelain|all|branches|tags|remotes|heads|merges|no-merges|first-parent|reverse|count|follow|decorate|' +
  'no-decorate|verify|abbrev-ref|symbolic-full-name|show-toplevel|show-prefix|git-dir|git-common-dir|is-inside-work-tree|is-ancestor|always|long|others|' +
  'exclude-standard|batch|batch-check|' +
  '(?:format|pretty|date|abbrev|max-count|skip|since|until|after|before|author|grep|sort|points-at|contains|merged|no-merged|untracked-files|unified|porcelain|short|decorate)=[^]*))$');

function gitOnlyReads(words) {
  let i = 1;
  while (/^(?:-C|--no-pager)$/.test(words[i] || '')) i += words[i] === '-C' ? 2 : 1;
  const args = words.slice(i + 1);
  // A word nobody can read could be an option (`--output=…`); `%G?` and every use of the field `signature`
  // (`%(signature)`, `%(*signature:grade)`, `--sort=signature:grade`) run the signing program.
  if (words.some((w) => w.includes('$')) || args.some((w) => /%G|signature/i.test(w))) return false;
  if (words[i] === 'branch') return args.length === 1 && args[0] === '--show-current';
  return GIT_READS.test(words[i] || '') && args.every((w) => !w.startsWith('-') || GIT_OPTION.test(w));
}

function onlyReads(words) {
  let i = 0;
  while (/^(?:if|elif|then|else|while|until|do)$/.test(words[i] || '')) i++;
  const w = words.slice(i), program = w[0], args = w.slice(1);
  if (!w.length) return true;
  if (PRINTS.test(program)) return program === 'echo' || !/^[-$]/.test(args[0] || '');       // `printf -v NAME` sets a variable
  if (w.some((x) => COMMIT.test(x))) return false;
  if (/^(?:done|fi)$/.test(program)) return !args.length;
  if (program === 'for') return NAME.test(args[0] || '') && args[1] === 'in';
  if (program === 'git') return gitOnlyReads(w);
  if (program === 'sort') return args.every((x) => /^-[bdfghnruV]+$/.test(x));               // -o writes a file
  if (program === 'uniq') return args.every((x) => /^-[cdiu]+$/.test(x));                    // a second name is written
  const set = /^(\w+)=/.exec(program);
  return set ? NAME.test(set[1]) && !args.length : READS.test(program);
}

function readOnlyCommand(cmd) {
  const texts = [];
  return readText(String(cmd), 0, 0, texts) >= 0 && texts.every((t) => splitSegments(t, 'Bash').every((part) => onlyReads(tokenize(part, 'Bash'))));
}

module.exports = { readOnlyCommand };
