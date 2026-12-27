// html.mjs: makes one page of a Markdown text. It escapes all it shows and loads nothing: the pictures stand inside the page.
// A page with numbered parts, a plan, shows the first four and folds the others. Its signs give the colors, and the page shows words in
// their place. A code block named `before` or `after` shows each line with its explanation below it, and `change` what git says of one file.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, textOf } from './lib.mjs';

const HEAD = `<meta charset="utf-8">\n<style>\n${textOf(ROOT + '/page.css').replace(/{font:(\w+)}/g, (_, name) => fs.readFileSync(`${ROOT}/font/${name}.woff2`, 'base64'))}</style>`;
const LIST = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const INLINE = /`([^`]+)`|!\[([^\]]*)\]\(((?:[^()]|\([^()]*\))+)\)|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)|[^`!*[]+|./g;
/** The path of a file: its folder and its name, maybe with a line. */
const PATH = /^((?:[^\s/:]+\/)+)([^\s/]+\.\w+(?::[\d-]+)?)$/;
/** Arabic words in a row with the numbers between them, or all that stands in brackets without a Latin letter. */
const ARABIC = /(?<=\()[^()A-Za-z]*\p{scx=Arabic}[^()A-Za-z]*(?=\))|\p{scx=Arabic}+(?:[\s\d.,:/-]+\p{scx=Arabic}+)*/gu;
/** Latin words in a row with all between them, such as `.NET`, `C#` or `Release 5 (beta)`, and a number with a sign, such as 2026-12-27, -5 or 90%. */
const LATIN =
  /(?:(?<=^|[\s(«"'])[.@#$~/\\-]+)?(?:\d[\d.,]*)?[A-Za-z](?:[^\p{scx=Arabic}()]|\([^\p{scx=Arabic}()]*\))*|(?<![\d.,])[+−-]?\d+(?:[-–+/]\d+)+%?|(?<![\d.,])[+−-]\d[\d.,]*%?|\d[\d.,]*%/gu;

/** The words for the signs of a plan, by the part where they stand. The first field of the task says which language the plan is in. */
const SAYS = {
  who: {
    0: { '✔': 'Closed', '✘': 'Left', was: 'Before', now: 'Now' }, // in "What was done"
    2: { '✘': 'The cause:' },
    3: { '★': 'Why this one:', '☆': 'What else was possible:', before: 'Before', after: 'After' },
    4: { '★': 'My advice:', '✔': 'If yes:', '✘': 'If no:', '§': 'Where it is said:' },
    sides: { front: 'Front-end', back: 'Back-end' },
  },
  من: {
    0: { '✔': 'ما أُغلق', '✘': 'ما بقي', was: 'قبل', now: 'الآن' },
    2: { '✘': 'السبب:' },
    3: { '★': 'لماذا هذا الحل:', '☆': 'ما البديل:', before: 'قبل', after: 'بعد' },
    4: { '★': 'رأيي:', '✔': 'إذا نعم:', '✘': 'إذا لا:', '§': 'أين ذُكر:' },
    sides: { front: 'فرونت اند', back: 'باك اند' },
  },
};
/** The row of the task that says which side changes, and how a text names each side. */
const SIDE_ROW = /^\s*\|[\s*]*(?:Side|الجهة)[\s*:]*\|/i;
const SIDES = { front: /front|فرونت/i, back: /back|باك/i };
/** The class of a line that begins with a sign: page.css gives each its place and its color. */
const KIND = { '✔': 'yes', '✘': 'no', '★': 'best', '☆': 'other', '§': 'said' };
const SIGN = /^[\s*_]*([✘★☆✔§])\uFE0F?[\s*_:]*(.*)$/u;
/** The line of a task without a ticket, as the form names it and as an Arabic page shows it. */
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
/** The way a text goes, as most of its words do. '' when none wins: as the page. Code and brackets, the place of a translation, do not count. */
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
/** The parts of a text, each with its heading as the first line. A # in a block of code begins none. */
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
/** The lines of the numbered part, with the smaller headings in it. */
export function partOf(lines, number) {
  const parts = partsOf(lines),
    from = parts.findIndex(([line]) => numberOf(line) === number),
    after = parts.findIndex(([line], i) => i > from && /^##?\s/.test(line));
  return from < 0 ? null : parts.slice(from, after < 0 ? undefined : after).flat();
}

/** The cells of a table row. `\|` and a bar in code are no border. */
export const cellsOf = (line) => (line.trim().match(/(?:\\.|`[^`]*`|[^|])+/g) ?? []).map((cell) => cell.trim());

/** Gives the page. Picture paths start at one of the folders. */
export function pageOf(markdown, ...folders) {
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
    says = SAYS[Object.keys(SAYS).find((who) => fields.includes(who))] ?? {}; // another language keeps its signs
  /** A line in its tag, with the words of its sign first. */
  function lined(name, text, part, more = '') {
    const [, sign, rest] = SIGN.exec(text) ?? [],
      label = says[part]?.[sign];
    if (!label) return tag(name, text, inline(text) + more);
    if (!part && name === 'li') return tag(name, rest, inline(rest) + more).replace('<li', `<li class="${KIND[sign]}"`); // its list has the label
    const own = rest.split('**').length % 2 ? rest : rest.replace('**', ''), // the sign stood inside bold words
      said = own.startsWith(label) ? own.slice(label.length).trim() : own,
      all = label + ' ' + said;
    return tag(name, all, `<strong>${label}</strong> ${inline(said, false, goesRight(all))}${more}`).replace(
      /^<\w+/,
      `$& class="${KIND[sign]}"`,
    );
  }
  const own = markdown.replace(/^```change\n[^]*?^```$/gm, ''), // the code of the project says nothing about the language of the page
    arabic = isArabic(own),
    colored = (kind) => (kind ? ` class="${kind}"` : '');
  /** The words that the form fixes in English, in Arabic on an Arabic page. Code, addresses and file names stay. */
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
  function row(line, name, kind) {
    return `<tr${colored(kind)}>${cellsOf(line)
      .map((cell) => tag(name, cell, inline(cell.replaceAll('\\|', '|'), true)))
      .join('')}</tr>`;
  }

  /** `part`: the number of the part that these lines stand in. `inside`: they belong to a point of a list. */
  function blocks(lines, part = 0, inside = false) {
    const take = (fits) => {
      const end = lines.findIndex((line) => !fits(line));
      return lines.splice(0, end < 0 ? lines.length : end);
    };
    const wrong = (text) => (part === 2 && /^\W{0,3}✘/u.test(text) ? 'bad' : '');
    let html = '';
    while (lines.length) {
      const line = lines.shift(),
        [, marks, title] = /^(#{1,6})\s+(.*)$/.exec(line) ?? [],
        [, space, number, text] = LIST.exec(!part && /^[✔✘]/u.test(line) ? '- ' + line : line) ?? [],
        [, side] = /^\s*```.*\b(before|after|change)\s*$/.exec(line) ?? [];
      if (marks) html += tag('h' + marks.length, title, inline(title));
      else if (/^\s*```/.test(line)) {
        const code = take((l) => !/^\s*```/.test(l));
        lines.shift();
        const label = side && (says[part]?.[side] ?? side);
        html +=
          side === 'change'
            ? changed(code)
            : side
              ? `<div class="code ${side === 'before' ? 'bad' : 'good'}">${tag('p', label, `<strong>${label}</strong>`)}${code.map(withWhy).join('')}</div>`
              : `<pre dir="ltr">${words(code.join('\n'))}</pre>`;
      } else if (line.includes('|') && /^[\s:|]*-[\s:|-]*$/.test(lines[0])) {
        const [, ...rows] = take((l) => l.includes('|')),
          head = cellsOf(line).some(Boolean) ? row(line, 'th') : '',
          kind = (i) => (part === 1 ? { [rows.length - 2]: 'bad', [rows.length - 1]: 'good' }[i] : ''); // what they see before and after
        html += `<table>${head}${rows.map((l, i) => row(l, 'td', kind(i))).join('')}</table>`;
      } else if (text) {
        const below = blocks(
            take((l) => !l.trim() || l.search(/\S/) > space.length),
            part,
            true,
          ),
          item = lined('li', text, part === 2 ? -1 : part, below).replace('<li', `<li${colored(wrong(text))}`),
          kind = part || inside ? '' : /^<li class="(yes|no)"/.exec(item)?.[1], // what is closed and what is left: a list of its own, with its name
          list = `<ul class="${kind}"><strong>${says[0]?.[kind === 'yes' ? '✔' : '✘']}</strong>`;
        if (kind && html.endsWith('</ul>') && html.lastIndexOf('<ul') === html.lastIndexOf(list)) html = html.slice(0, -5) + item + '</ul>';
        else html += number ? `<ol start="${number}">${item}</ol>` : `${kind ? list : '<ul>'}${item}</ul>`;
      } else if (inside && /^\s*`.*:\d+(?:-\d+)?`\s*$/.test(line)) html += `<p class="where" dir="ltr">${inline(line.trim())}</p>`;
      else if (/[^\s-]/.test(line)) {
        const kind = wrong(line) || (part === 1 && !NO_LINK.test(line) ? 'lead' : ''); // `lead`: the problem in plain words
        html += kind ? lined('p', line, part).replace(/^<p( class="no")?/, `<p class="${kind}"`) : lined('p', line, part);
      }
    }
    return html.replace(/<\/(ol|ul)><\1( start="\d+")?>/g, ''); // each item made a list of its own
  }
  /** A line of code, and below it what it does, in the direction of the page: two directions in one line are hard to read. */
  function withWhy(line) {
    const { code, why } = explained(line, arabic);
    return `<code dir="ltr">${words(code) || ' '}</code>${why ? tag('p', why, inline(why)) : ''}`;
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
  /** One file of the branch, folded: what it did and does now, then its old and new lines as git gave them, each with its number. */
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
  /** `front-end: only the page of loans`: each side as a colored word, then what is said about it. Another word, such as mobile, stays as it is. */
  function sidesOf(text) {
    const [, names, more = ''] = /^([^:]*):?\s*(.*)$/.exec(text),
      known = Object.keys(SIDES).filter((side) => SIDES[side].test(names)),
      shown = known.length ? known.map((side) => [side, says.sides?.[side] ?? side]) : [['', names.trim()]];
    return tag('p', text, shown.map(([side, name]) => `<b class="side ${side}">${words(name)}</b>`).join('') + ' ' + inline(more));
  }
  /** The order: the title with the ticket and the side that changes, the task, "What was done" when there is one, the rest of the plan.
   *  Folded: 5 and later, all without a number after the plan began, and the small parts of "What was done". */
  function whole(lines) {
    const parts = partsOf(lines),
      first = parts.findIndex(([line]) => numberOf(line) === 1);
    if (first < 0) return blocks(lines);
    const end = parts.findIndex(([line], i) => i > first && /^##?\s/.test(line)),
      task = parts.splice(first, (end < 0 ? parts.length : end) - first),
      done = new Set(parts.slice(1, first)),
      link = task[0].findIndex((line) => ONLY_LINK.test(line)),
      sides = task[0].filter((line) => SIDE_ROW.test(line)).map((line) => sidesOf(cellsOf(line)[1] ?? ''));
    if (first && link > 0) parts[0].splice(1, 0, ...task[0].splice(link, 1));
    task[0] = task[0].filter((line) => !SIDE_ROW.test(line));
    parts.splice(Math.min(first, 1), 0, ...task);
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
      if (!open && size > 1 && (done.has(own) ? size === 3 : size === 2 && (number > 4 || !number))) {
        const heading = own[0].replace(/^#+\s+/, '');
        html += `<details><summary>${tag('h' + size, heading, inline(heading))}</summary>`;
        open = size;
        own.shift();
      }
      const body = blocks(own, part);
      html += part === 4 ? `<section class="ask">${body}</section>` : body;
      if (own === parts[0]) html += sides.join('');
    }
    return html + (open ? '</details>' : '');
  }
  const title = markdown.split('\n')[0].replace(/^#+ /, ''),
    lines = markdown.split(/\r?\n/);
  return `<!DOCTYPE html>\n${tag('html', own, `${HEAD}\n<title>${esc(title)}</title>\n${whole(arabic ? inArabic(lines) : lines)}\n`)}`;
}
