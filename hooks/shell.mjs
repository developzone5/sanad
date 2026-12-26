// shell.mjs: cuts a Bash or PowerShell command into its single commands, also those inside $( ), backticks and ( ).
// ok is false when the text could not be read for certain; the guard then refuses by words.
// odd[i]: word i holds something only the shell can work out ($x, `...`). body: what the command reads or where it
// writes (<<TAG texts, > files). inner: it runs inside $( ), backticks or ( ).
export function readCommand(text, powershell) {
  const parts = [],
    stack = [],
    waiting = [],
    esc = powershell ? '`' : '\\';
  let ok = true;
  const open = (close) => ({ close, depth: 0, quoted: false, word: null, odd: false, skip: false, part: newPart() });
  const newPart = () => ({ words: [], odd: [], body: '', inner: false });
  let at = open('');
  const add = (s, odd = false) => {
    at.word = (at.word ?? '') + s;
    at.odd ||= odd;
  };
  const endWord = () => {
    if (at.word !== null) {
      if (at.skip) at.part.body += '\n' + at.word;
      else {
        at.part.words.push(at.word);
        at.part.odd.push(at.odd);
      }
      at.skip = false;
    }
    at.word = null;
    at.odd = false;
  };
  const endPart = () => {
    endWord();
    at.part.inner = stack.length > 0 || at.depth > 0;
    if (at.part.words.length || at.part.body) parts.push(at.part);
    at.part = newPart();
  };
  const enter = (close) => {
    add('', true);
    stack.push(at);
    at = open(close);
  };
  const leave = () => {
    endPart();
    at = stack.pop();
  };

  /** Reads what stands at i. Gives the place after it, or 0 when it cannot be read. */
  const step = (i) => {
    const c = text[i],
      next = text[i + 1];
    if (powershell && !at.quoted && c === '@' && /^@(['"])[ \t]*\r?\n/.test(text.slice(i, i + 40))) {
      // a here-string
      const end = text.indexOf('\n' + next + '@', i + 2);
      if (end < 0) return 0;
      const body = text.slice(text.indexOf('\n', i) + 1, end);
      if (next === '"' && body.includes('$(')) ok = false;
      add(body, next === '"' && body.includes('$'));
      return end + 3;
    }
    if (c === "'" && !at.quoted) {
      let end = text.indexOf("'", i + 1);
      while (powershell && end >= 0 && text[end + 1] === "'") end = text.indexOf("'", end + 2);
      if (end >= 0) add(text.slice(i + 1, end));
      return end + 1;
    }
    if (c === '"') {
      const doubled = powershell && at.quoted && next === '"';
      add(doubled ? '"' : '');
      if (doubled) return i + 2;
      at.quoted = !at.quoted;
      return i + 1;
    }
    if (c === esc) {
      if (next === undefined) return 0;
      const wrapped = /^\r?\n/.exec(text.slice(i + 1, i + 3));
      if (wrapped) return i + 1 + wrapped[0].length;
      add((!powershell && at.quoted && !/[$`"\\]/.test(next) ? c : '') + next);
      return i + 2;
    }
    if (c === '$') {
      if (next === '(') {
        enter(')');
        return i + 2;
      }
      const whole = next === '{' ? /^\$\{[^}`(]*\}/ : next === "'" && !powershell && !at.quoted ? /^\$'(?:\\[^]|[^'\\])*'/ : /^\$/,
        m = whole.exec(text.slice(i));
      if (!m) return 0;
      add(m[0], true);
      return i + m[0].length;
    }
    if (c === '`') {
      // Bash only
      if (at.close === '`' && !at.quoted) leave();
      else enter('`');
      return i + 1;
    }
    if (at.quoted) {
      add(c);
      return i + 1;
    }

    if (c === '#' && at.word === null) {
      while (i < text.length && text[i] !== '\n') i++;
      return i;
    }
    if (c === '\n') {
      endPart();
      i++;
      for (const doc of waiting.splice(0)) {
        // the texts of <<TAG
        for (let end = false; !end;) {
          if (i >= text.length) {
            ok = false;
            break;
          }
          const stop = text.indexOf('\n', i),
            line = text.slice(i, stop < 0 ? text.length : stop).replace(/\r$/, '');
          i = stop < 0 ? text.length : stop + 1;
          end = (doc.tabs ? line.replace(/^\t+/, '') : line) === doc.tag;
          if (!end) doc.part.body += '\n' + line;
        }
        if (!doc.literal && /\$\(|`/.test(doc.part.body)) ok = false;
      }
      return i;
    }
    if (/\s/.test(c)) {
      endWord();
      return i + 1;
    }
    if (!powershell && c === '<' && next === '<' && text[i + 2] !== '<') {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))/.exec(text.slice(i, i + 200));
      if (!m) return 0;
      endWord();
      waiting.push({ part: at.part, tabs: !!m[1], tag: m[2] ?? m[3] ?? m[5], literal: m[5] === undefined || !!m[4] });
      return i + m[0].length;
    }
    if (c === '>' || c === '<' || (c === '&' && next === '>')) {
      if (next === '(') {
        enter(')'); // <( ... )
        return i + 2;
      }
      if (at.word !== null && /^(?:\d+|\*)$/.test(at.word)) at.word = null;
      else endWord();
      while (/[<>&|]/.test(text[i] ?? '')) i++;
      if (/[<>&]&$/.test(text.slice(0, i)) && /[\d-]/.test(text[i] ?? '')) return i + 1; // 2>&1
      at.skip = true;
      return i;
    }
    if (c === '|' || c === '&' || c === ';') {
      endPart();
      return i + (next === c ? 2 : 1);
    }
    if (c === '(') {
      endPart();
      at.depth++;
    } else if (c === ')') {
      if (at.depth === 0 && at.close === ')') leave();
      else {
        if (at.depth > 0) at.depth--;
        endPart();
      }
    } else if (c === '{' || c === '}') {
      if (powershell || (at.word === null && (next === undefined || /[\s;]/.test(next)))) endPart();
      else add(c, true);
    } else add(c);
    return i + 1;
  };
  for (let i = 0; i < text.length;) {
    i = step(i);
    if (i > 0) continue;
    ok = false;
    break;
  }
  if (stack.length || at.quoted || waiting.length) ok = false;
  while (stack.length) leave();
  endPart();
  return { parts, ok };
}

/** Puts plain values set in the same command (`x=git; $x status`, `$x = 'git'`) in place, and cuts such words again. */
export function resolveWords(parts, powershell) {
  const values = new Map();
  const put = (word) => word.replace(/\$(?:\{(\w+)\}|(?:env:)?(\w+))/g, (all, a, b) => values.get((a ?? b).toLowerCase()) ?? all);
  for (const part of parts) {
    const words = [],
      odd = [];
    part.words.forEach((word, k) => {
      const text = part.odd[k] ? put(word) : word;
      // PowerShell never cuts a value into words, and nobody means to cut "C:/Program Files/Git/cmd/git.exe".
      const whole = powershell || text === word || /^[^-]*[\\/](?:git|gh)(?:\.exe|\.cmd)?$/i.test(text);
      const cut = whole ? [text] : text.split(/\s+/).filter(Boolean);
      for (const w of cut) {
        words.push(w);
        odd.push(part.odd[k] && (text === word || /[$`]/.test(text)));
      }
    });
    for (const w of part.words) {
      const m = /^(\w+)=([^]*)$/.exec(w);
      if (m) values.set(m[1].toLowerCase(), put(m[2]));
    }
    const set = /^\$(?:env:)?(\w+)$/.exec(part.words[0] ?? '');
    if (set && part.words[1] === '=') {
      if (part.words.length > 2) values.set(set[1].toLowerCase(), put(part.words.slice(2).join(' ')));
      else values.delete(set[1].toLowerCase()); // = (a command): nobody knows
    }
    part.words = words;
    part.odd = odd;
  }
  return parts;
}
