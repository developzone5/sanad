// html.mjs: makes one page of a Markdown text. It escapes all it shows and loads nothing: the pictures stand inside the page.
// A page with numbered parts, a plan, shows the first six and folds the others. Its signs give the colors, and the page shows words in
// their place. Code has its explanation beside each line, and a block named `change` shows one file from git.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, textOf } from './lib.mjs';

const headOf = (isTech) =>
  `<meta charset="utf-8">\n<style>\n${(textOf(ROOT + '/page.css') + (isTech ? textOf(ROOT + '/tech.css') : '')).replace(/{font:(\w+)}/g, (_, name) => fs.readFileSync(`${ROOT}/font/${name}.woff2`, 'base64'))}</style>`;
const LIST = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const INLINE = /`([^`]+)`|!\[([^\]]*)\]\(((?:[^()]|\([^()]*\))+)\)|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)|[^`!*[]+|./g;
/** The path of a file: its folder and its name, maybe with a line. */
const PATH = /^((?:[^\s/:]+\/)+)([^\s/]+\.\w+(?::[\d-]+)?)$/;
/** Arabic words in a row with the numbers between them, or all that stands in brackets without a Latin letter. */
const ARABIC = /(?<=\()[^()A-Za-z]*\p{scx=Arabic}[^()A-Za-z]*(?=\))|\p{scx=Arabic}+(?:[\s\d.,:/-]+\p{scx=Arabic}+)*/gu;
/** Latin words in a row with all between them, such as `Release 5 (beta)`, and a number with a sign. */
const LATIN =
  /(?:(?<=^|[\s(«"'])[.@#$~/\\-]+)?(?:\d[\d.,]*)?[A-Za-z](?:[^\p{scx=Arabic}()]|\([^\p{scx=Arabic}()]*\))*|(?<![\d.,])[+−-]?\d+(?:[-–+/]\d+)+%?|(?<![\d.,])[+−-]\d[\d.,]*%?|\d[\d.,]*%/gu;

/** The words for the signs of a plan, by part. The row of the side says which language it is in. */
const SAYS = {
  side: {
    0: { '✔': 'Closed', '✘': 'Left', was: 'Before', now: 'Now' }, // in "What was done"
    1: { '✘': 'The cause:' },
    4: { '★': 'My advice:', '✔': 'If yes:', '✘': 'If no:', '§': 'Where it is said:' },
    5: { '✔': 'You should see:' },
    sides: { front: 'Front-end', back: 'Back-end' },
    skip: 'You can skip this.',
    passed: 'Passed:',
  },
  الجهة: {
    0: { '✔': 'ما أُغلق', '✘': 'ما بقي', was: 'قبل', now: 'الآن' },
    1: { '✘': 'السبب:' },
    4: { '★': 'رأيي:', '✔': 'إذا نعم:', '✘': 'إذا لا:', '§': 'أين ذُكر:' },
    5: { '✔': 'المفروض تشوف:' },
    sides: { front: 'فرونت اند', back: 'باك اند' },
    skip: 'تقدر تتخطاها.',
    passed: 'نجحت:',
  },
};
/** The row of the task that says which side changes, and how a text names each side. */
const SIDE_ROW = /^\s*\|[\s*]*(?:Side|الجهة)[\s*:]*\|/i;
const SIDES = { front: /front|فرونت/i, back: /back|باك/i };
/** `front-end: the page. back-end: the rule`: a piece for each, [its names, what is said]. */
const NEXT_SIDE = /(?<=:.*[.;؛،·]\s*)(?=(?:و\s?|and )?(?:the )?(?:(?:front|back)[- ]?end|(?:ال)?(?:فرونت|باك)[- ]?اند)\s*:)/i;
const sidesIn = (line) => (cellsOf(line)[1] ?? '').split(NEXT_SIDE).map((piece) => /^([^:]*):?\s*(.*)$/.exec(piece).slice(1));
/** The class of a line that begins with a sign. */
const KIND = { '✔': 'yes', '✘': 'no', '★': 'best', '§': 'said' };
const GOOD = { '✔': 'good', '✘': 'bad', '+': 'good', '-': 'bad' };
const SIGN = /^[\s*_]*([✘★✔§])\uFE0F?[\s*_:]*(.*)$/u;
/** The line of a task without a ticket. */
const NO_LINK = /^(\W*)(?:No link|بلا رابط):/i;
/** A line that is only a link or an address. */
const ONLY_LINK = /^\s*(?:\[[^\]]+\]\([^\s()]+\)|https?:\/\/\S+)[\s.]*$/;

const esc = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/**
 * The words that go the other way than their line stand alone, so they turn nothing around them. `right`: the line goes from right to left.
 * Its Latin words stand alone then, never its Arabic ones: between a Latin word and a number they would let both change places.
 */
function words(text, right = false) {
  if (!right) return esc(text).replace(ARABIC, '<bdi>$&</bdi>');
  let html = '',
    at = 0;
  for (const { index, 0: run } of text.matchAll(LATIN)) {
    const own = run.replace(/[^A-Za-z\d)#+%]+$/, ''); // the spaces and the point behind it belong to the line
    html += `${esc(text.slice(at, index))}<bdi dir="ltr">${esc(own)}</bdi>`;
    at = index + own.length;
  }
  return html + esc(text.slice(at));
}
const TOKEN =
  /("[^"]*"|'[^']*'|`[^`]*`)|(?<!\w)(\d[\w.]*)|\b(async|await|case|class|const|def|else|export|false|for|foreach|from|function|if|import|in|is|let|new|not|null|or|and|private|public|return|SELECT|FROM|WHERE|static|string|int|this|throw|true|try|using|var|void|where|while)\b|([\w$]+)(?=(?:<[\w, ]+>)?\()|([([{])|([)\]}])|[\w$]+|\s+|[^]/g;
/** Lines of code in colors, one for each pair of brackets. */
function colored(lines) {
  let deep = 0;
  return lines.map((line) =>
    line.replace(TOKEN, (all, text, number, word, call, open, close) => {
      if (close) deep = Math.max(0, deep - 1);
      const kind = text ? 't' : number ? 'n' : word ? 'k' : call ? 'c' : open || close ? 'b' + (deep % 3) : '';
      if (open) deep++;
      return kind ? `<i class="${kind}">${words(all)}</i>` : words(all);
    }),
  );
}
/** The way a text goes, as most of its words do. '' when none wins: as the page. Code and brackets do not count. */
function wayOf(text) {
  const own = text.replace(/`[^`]*`|\([^()]*\)/g, ''),
    count = (word) => own.match(word)?.length ?? 0,
    more = count(/\p{scx=Arabic}+/gu) - count(/[a-z]+/gi);
  return more ? (more > 0 ? 'rtl' : 'ltr') : '';
}
function tag(name, text, inner) {
  if (ONLY_LINK.test(text)) return `<${name}><bdi>${inner}</bdi></${name}>`; // it stands where the page begins, whatever its words are
  const way = wayOf(text);
  return `<${name}${way && ` dir="${way}"`}>${inner}</${name}>`;
}

/** Is most of this text Arabic? Code does not count. */
export const isArabic = (text) => {
  const own = text.replace(/```[^]*?```|`[^`]*`/g, '');
  return (own.match(/\p{scx=Arabic}+/gu)?.length ?? 0) > (own.match(/[a-z]+/gi)?.length ?? 0);
};
/** A line of code and the explanation at its end, a comment in the language of the page. '' when there is none. */
export function explained(line, arabic) {
  for (const { index, 0: sign } of line.matchAll(/(?<=\s|^)(?:\/\/|\{?\/\*|<!--|--|#)\s*/g)) {
    const why = line.slice(index + sign.length).replace(/\s*(?:\*\/\}?|-->)\s*$/, '');
    if (arabic ? /\p{scx=Arabic}{2}/u.test(why) : /\p{L}{2,}\s+\S*\p{L}/u.test(why))
      return { code: line.slice(0, index).trimEnd(), why: why.trim() };
  }
  return { code: line, why: '' };
}
/** The number of a part, from its heading: `## 3. The solution`. */
const numberOf = (line) => Number(/^##?\s+\**(\d+)[.)]/.exec(line)?.[1] ?? 0);
/** The parts of a text, each with its heading as the first line. */
export function partsOf(lines) {
  const parts = [[]];
  let inCode = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inCode = !inCode;
    if (!inCode && /^#{1,3}\s/.test(line)) parts.push([]);
    parts.at(-1).push(line);
  }
  return parts.filter((part) => part.length);
}
/** Lines of code without the space that all of them begin with. */
const flush = (code) => {
  const space = Math.min(...code.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  return code.map((line) => line.slice(space));
};
/** The lines of the numbered part, with the smaller headings in it. */
export function partOf(lines, number) {
  const parts = partsOf(lines),
    from = parts.findIndex(([line]) => numberOf(line) === number),
    after = parts.findIndex(([line], i) => i > from && /^##?\s/.test(line));
  return from < 0 ? null : parts.slice(from, after < 0 ? undefined : after).flat();
}

/** The cells of a table row. `\|` and a bar in code are no border. */
export const cellsOf = (line) => (line.trim().match(/(?:\\.|`[^`]*`|[^|])+/g) ?? []).map((cell) => cell.trim());

/** Gives the page. `isTech`: a technical plan. Picture paths start at one of the folders. */
export function pageOf(markdown, isTech, ...folders) {
  function picture(name, file) {
    const from = folders.map((folder) => path.resolve(folder, file)).find((f) => fs.existsSync(f)),
      type = /\.(png|jpe?g|gif|webp)$/i.exec(file)?.[1];
    if (type && from) {
      const image = `<img alt="${esc(name)}" src="data:image/${type};base64,${fs.readFileSync(from, 'base64')}">`;
      return `<label><input type="checkbox">${image}</label>`; // a click shows it in full size, without a script
    }
    console.log('This picture is not in the page: ' + file);
    return words(`${name} (${file})`);
  }
  const goesRight = (text) => (wayOf(text) || (arabic ? 'rtl' : '')) === 'rtl';
  const inline = (text, narrow = false, right = goesRight(text)) =>
    text.replace(INLINE, (all, code, name, file, bold, link, address) => {
      if (file) return picture(name, file);
      if (link) return `<a href="${esc(address)}">${words(link, right)}</a>`;
      if (bold) return `<strong>${inline(bold, narrow, right)}</strong>`;
      const [, folder, own] = (narrow && code?.length > 24 && PATH.exec(code)) || [];
      if (own) return `<code>${words(own)}</code><br><small dir="ltr">${words(folder)}</small>`;
      return code ? `<code>${words(code)}</code>` : words(all, right);
    });
  const fields = (partOf(markdown.split(/\r?\n/), 1) ?? []).map((line) => cellsOf(line)[0]?.replace(/[*:]/g, '').trim().toLowerCase()),
    says = SAYS[Object.keys(SAYS).find((side) => fields.includes(side))] ?? {}; // another language keeps its signs
  /** A line in its tag, with the words of its sign first. */
  function lined(name, text, part, more = '') {
    const [, sign, rest] = SIGN.exec(text) ?? [],
      label = says[part]?.[sign];
    if (!label) return tag(name, text, inline(text) + more);
    if (!part && name === 'li') return tag(name, rest, inline(rest) + more).replace('<li', `<li class="${KIND[sign]}"`); // its list has the label
    const own = rest.split('**').length % 2 ? rest : rest.replace('**', ''), // the sign stood inside bold words
      said = own.replace(/^(?:إذا|إن|If) [^:.]{2,12}:\s*/, ''),
      all = label + ' ' + said;
    return tag(name, all, `<strong>${label}</strong> ${inline(said, false, goesRight(all))}${more}`).replace(
      /^<\w+/,
      `$& class="${KIND[sign]}"`,
    );
  }
  const own = markdown.replace(/^```change\n[^]*?^```$/gm, ''), // the code of the project says nothing about the language of the page
    arabic = isArabic(own),
    classed = (kind) => (kind ? ` class="${kind}"` : '');
  /** The words that the form fixes in English, in Arabic on an Arabic page. */
  function inArabic(lines) {
    let inCode = false;
    return lines.map((line) => {
      if (/^\s*```/.test(line)) inCode = !inCode;
      if (inCode) return line;
      return line
        .replace(NO_LINK, '$1بلا رابط:')
        .replace(/`[^`]*`|\]\([^)]*\)|\bPart (\d+)\b/g, (all, number) => (number ? `الجزء ${number}` : all));
    });
  }
  /** One place in one moment, `B · ✘ C (an old copy)`: a tile for each thing. */
  const tiles = (cell) =>
    cell.split('·').map((it) => {
      const [, sign, text, note] = /^\s*([✘✔]?)\uFE0F?\s*(.*?)\s*(\([^()]*\))?\s*$/u.exec(it);
      return (text && tag('b', text, inline(text)).replace('<b', `<b${classed(GOOD[sign])}`)) + (note ? tag('i', note, inline(note)) : '');
    });
  /** What Sanad saw when it tried an example. */
  const seen = new Map();
  function row(line, name, part) {
    const [first, ...more] = cellsOf(line).map((cell) => cell.replaceAll('\\|', '|')),
      cell = (text, also = '') => tag(name, text, inline(text, true) + also);
    if (isTech && name === 'td' && more.length === 3)
      return `<tr>${cell(first)}${more.map((it, i) => (i < 2 ? `<td>${tiles((i ? '' : '✔ ') + it).join('')}</td>` : cell(it))).join('')}</tr>`;
    if (part === 1 && name === 'td')
      return `<tr>${cell(first.replace(/^[✘✔]\uFE0F?\s*/u, ''))}${more.map((it) => `<td>${tiles(it).join('')}</td>`).join('')}</tr>`;
    if (part < 7 || !/^E\d+$/.test(first)) return `<tr>${[first, ...more].map((it) => cell(it)).join('')}</tr>`;
    const [sign, text] = seen.get(first) ?? [],
      last = more.pop() ?? '';
    return `<tr class="try ${GOOD[sign] ?? ''}"><td>${first}</td>${more.map((it) => cell(it)).join('')}${cell(last, text ? tag('small', text, inline(text)) : '')}</tr>`;
  }

  /** `part`: its number. `inside`: the lines belong to a point of a list. */
  function blocks(lines, part = 0, inside = false) {
    const take = (fits) => {
      const end = lines.findIndex((line) => !fits(line));
      return lines.splice(0, end < 0 ? lines.length : end);
    };
    let html = '',
      place = '';
    while (lines.length) {
      const line = lines.shift(),
        [, marks, title] = /^(#{1,6})\s+(.*)$/.exec(line) ?? [],
        [, space, number, text] = LIST.exec((part ? part === 4 : /^[✔✘]/u.test(line)) && /^[★✔✘§]/u.test(line) ? '- ' + line : line) ?? [];
      const side = isTech && marks === '##' && Object.keys(SIDES).find((it) => SIDES[it].test(title));
      if (side) html += `<h2><span class="side ${side}">${words(title, goesRight(title))}</span></h2>`;
      else if (marks) html += tag('h' + marks.length, title, inline(title));
      else if (/^\s*```/.test(line)) {
        const code = take((l) => !/^\s*```/.test(l));
        lines.shift();
        if (/\bchange\s*$/.test(line)) html += changed(code);
        else
          html += [2, 3, 5].includes(part)
            ? `<div class="lines">${place}${withWhy(flush(code), part)}</div>`
            : `<pre dir="ltr">${words(code.join('\n'))}</pre>`;
        place = '';
      } else if (line.includes('|') && /^[\s:|]*-[\s:|-]*$/.test(lines[0])) {
        const [, ...rows] = take((l) => l.includes('|')),
          head = cellsOf(line).some(Boolean) ? row(line, 'th', part) : '';
        if (rows.length) html += `<table>${head}${rows.map((l) => row(l, 'td', part)).join('')}</table>`;
      } else if (text) {
        const below = blocks(
            take((l) => !l.trim() || l.search(/\S/) > space.length),
            part,
            true,
          ),
          [, bad, name, more] = ([2, 5].includes(part) && /^(?:(✘)\uFE0F?\s*)?\*\*(.+?)\*\*\s*(.*)$/u.exec(text)) || [],
          item = name
            ? `<li${classed(GOOD[bad])}>${tag('h3', name, inline(name))}${tag('p', more, inline(more))}${below}</li>`
            : lined('li', text, part, below),
          kind = part || inside ? '' : /^<li class="(yes|no)"/.exec(item)?.[1], // what is closed and what is left: a list of its own, with its name
          list = `<ul class="${kind}"><strong>${says[0]?.[kind === 'yes' ? '✔' : '✘']}</strong>`;
        if (kind && html.endsWith('</ul>') && html.lastIndexOf('<ul') === html.lastIndexOf(list)) html = html.slice(0, -5) + item + '</ul>';
        else html += number ? `<ol start="${number}">${item}</ol>` : `${kind ? list : '<ul>'}${item}</ul>`;
      } else if (/^\s*`.*:\d+(?:-\d+)?`\s*$/.test(line))
        place = `<header dir="ltr">${inline(line.trim(), true)}</header>`; // of the code below it
      else if (/[^\s-]/.test(line)) {
        const lead = part === 1 && !NO_LINK.test(line) && !SIGN.test(line); // the problem in plain words
        html += lined('p', line, part).replace(/^<p/, lead ? '<p class="lead"' : '$&');
      }
    }
    return html.replace(/<\/(ol|ul)><\1( start="\d+")?>/g, ''); // each item made a list of its own
  }
  /** Lines of code, and beside each what it does. */
  function withWhy(code, part) {
    const signs = code.map((line) => (part !== 2 && /^[+-](?![+-])/.exec(line)?.[0]) || '');
    const told = flush(code.map((line, i) => (signs[i] ? ' ' + line.slice(1) : line))).map((line) => explained(line, arabic)),
      shown = colored(told.map((it) => it.code));
    return told
      .map(
        ({ why }, i) =>
          `<div${classed(GOOD[signs[i]] ?? (/^(?:The fault|الخطأ):/i.test(why) && 'bad'))}>${tag('span', why, inline(why))}<code dir="ltr">${shown[i] || ' '}</code></div>`,
      )
      .join('');
  }
  /** The part of a line that its other side does not have, marked. */
  function marked(line, other) {
    if (other === undefined) return words(line);
    let from = 0,
      to = 0;
    while (from < line.length && line[from] === other[from]) from++;
    while (to < Math.min(line.length, other.length) - from && line.at(-1 - to) === other.at(-1 - to)) to++;
    const end = line.length - to;
    return from + to < 4 || from === end
      ? words(line)
      : `${words(line.slice(0, from))}<mark>${words(line.slice(from, end))}</mark>${words(line.slice(end))}`;
  }
  /** One file of the branch, folded: what it did and does now, then its old and new lines from git, with numbers. */
  function changed([row, ...lines]) {
    const [name, was, now] = cellsOf(row),
      [, folder, own] = /^(.*\/)?(.*)$/.exec(name.replace(/`/g, '')),
      told = (kind, text) =>
        tag('span', text, `<strong>${says[0]?.[kind] ?? { was: '-', now: '+' }[kind]}</strong> ${inline(text)}`).replace(
          '<span',
          `<span class="${kind}"`,
        ),
      size = { plus: lines.filter((l) => l[0] === '+').length, minus: lines.filter((l) => l[0] === '-').length };
    let html = '',
      at = { '-': 0, '+': 0 };
    while (lines.length) {
      const [, old, start] = /^@@ -(\d+)\S* \+(\d+)/.exec(lines[0]) ?? [];
      if (start) {
        html += html ? '<hr>' : '';
        at = { '-': Number(old), '+': Number(start) };
        lines.shift();
        continue;
      }
      const end = lines.findIndex((line) => line.startsWith('@@ ')),
        block = lines.splice(0, end < 0 ? lines.length : end),
        sides = { '-': block.filter((l) => l[0] === '-'), '+': block.filter((l) => l[0] === '+') },
        pairs = sides['-'].length === sides['+'].length;
      for (const [sign, side] of Object.entries(sides))
        for (const [i, line] of side.entries()) {
          const other = pairs ? sides[sign === '-' ? '+' : '-'][i].slice(1) : undefined;
          html += `<code dir="ltr" class="${sign === '-' ? 'bad' : 'good'}" data-line="${at[sign]++}" data-sign="${sign === '-' ? '−' : '+'}">${marked(line.slice(1), other)}</code>`;
        }
    }
    return `<details class="file"><summary><b dir="ltr">${words(own)}</b><small dir="ltr"><ins>+${size.plus}</ins> <del>−${size.minus}</del></small><small dir="ltr">${words(folder ?? '')}</small>${told('was', was)}${told('now', now)}</summary>${html && `<div class="code">${html}</div>`}</details>`;
  }
  /** `front-end: only the page of loans`: each side as a colored word, then what is said about it. */
  function sidesOf([names, more]) {
    const known = Object.keys(SIDES).filter((side) => SIDES[side].test(names)),
      shown = known.length ? known.map((side) => [side, says.sides?.[side] ?? side]) : [['', names.trim()]];
    return tag('p', names + more, shown.map(([side, name]) => `<b class="side ${side}">${words(name)}</b>`).join('') + ' ' + inline(more));
  }
  /** The order: the title with the ticket and the side that changes, the task, "What was done" when there is one, the rest of the plan.
   *  Folded: 7 and later, all without a number after the plan began, and the small parts of "What was done". */
  function whole(lines) {
    const parts = partsOf(lines),
      first = parts.findIndex(([line]) => numberOf(line) === 1);
    if (first < 0) return blocks(lines);
    const end = parts.findIndex(([line], i) => i > first && /^##?\s/.test(line)),
      task = parts.splice(first, (end < 0 ? parts.length : end) - first),
      done = new Set(parts.slice(1, first)),
      link = task[0].findIndex((line) => ONLY_LINK.test(line)),
      sides = task[0].filter((line) => SIDE_ROW.test(line)).flatMap((line) => sidesIn(line).map(sidesOf));
    if (first && link > 0) parts[0].splice(1, 0, ...task[0].splice(link, 1));
    task[0] = task[0].filter((line) => !SIDE_ROW.test(line));
    parts.splice(Math.min(first, 1), 0, ...task);
    for (const own of done)
      for (const line of own.splice(0)) {
        const [first = '', text = '', ...more] = cellsOf(line),
          [, sign, what] = /^([✔✘])\uFE0F?\s*(.*)$/u.exec(text) ?? [];
        if (sign && !more.length && /^E\d/.test(first)) for (const e of first.match(/E\d+/g)) seen.set(e, [sign, what]);
        else own.push(line);
      }
    let html = '',
      open = 0, // the size of the heading that is folded now
      part = 0;
    for (const own of parts) {
      const size = /^#*/.exec(own[0])[0].length,
        number = numberOf(own[0]);
      if (open && size <= open) {
        html += '</details>';
        open = 0;
      }
      if (size < 3 && size) part = number;
      if (!open && size > 1 && (done.has(own) ? size === 3 : size === 2 && (number > 6 || !number))) {
        const heading = own[0].replace(/^#+\s+(?:\d+[.)]\s*)?/, '');
        if (done.has(own) && !blocks(own.slice(1), part)) continue; // its rows went to the examples
        html += `<details${number === 7 ? ' class="check"' : /technical decision|القرارات التقنية/i.test(heading) ? ' open' : ''}><summary>${tag('h' + size, heading, inline(heading))}${number === 7 ? '<!-- sum -->' : ''}</summary>`;
        open = size;
        own.shift();
      }
      const body = blocks(own, part);
      html += part && part < 7 ? `<section class="${part === 4 ? 'ask' : 'p' + part}">${body}</section>` : body;
      if (own === parts[0]) html += sides.join('');
    }
    const [, checks = ''] = html.split('<!-- sum -->'),
      sizes = [...checks.matchAll(/<h3[^>]*>(.*?)<\/h3><table>(.*?)<\/table>/g)].map(
        ([, name, rows]) => `${name}: ${rows.split(/<tr[^>]*><td/).length - 1}`,
      ),
      passed = [...seen.values()].filter(([sign]) => sign === '✔').length,
      sum = seen.size ? `${says.passed ?? '✓'} ${passed}/${seen.size}` : `${sizes.slice(0, 3).join(' · ')}. ${says.skip ?? ''}`;
    if (passed < seen.size) html = html.replace('class="check"', '$& open');
    return html.replace('<!-- sum -->', () => `<span>${sum}</span>`) + (open ? '</details>' : '');
  }
  const title = markdown.split('\n')[0].replace(/^#+ /, ''),
    lines = markdown.split(/\r?\n/);
  return `<!DOCTYPE html>\n${tag('html', own, `${headOf(isTech)}\n<title>${esc(title.replaceAll('`', ''))}</title>\n${textOf(ROOT + '/look.html')}${whole(arabic ? inArabic(lines) : lines)}\n`)}`;
}
