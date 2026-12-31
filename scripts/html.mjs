// html.mjs: makes one page of a Markdown text. It escapes all it shows and loads nothing: the pictures stand inside the page.
// A text with numbered parts is a plan: form.mjs reads it and draw.mjs draws it. A block named `change` shows one file from git.
import fs from 'node:fs';
import path from 'node:path';
import { drawPlan, drawReview } from './draw.mjs';
import { readPlan } from './form.mjs';
import { ROOT, textOf } from './lib.mjs';

const headOf = (more) =>
  `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<style>\n${(textOf(ROOT + '/page.css') + textOf(`${ROOT}/${more}`)).replace(/{font:(\w+)}/g, (_, name) => fs.readFileSync(`${ROOT}/font/${name}.woff2`, 'base64'))}</style>`;
const LIST = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const INLINE = /`([^`]+)`|!\[([^\]]*)\]\(((?:[^()]|\([^()]*\))+)\)|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)|[^`!*[]+|./g;
/** The path of a file: its folder and its name, maybe with a line. */
const PATH = /^((?:[^\s/:]+\/)+)([^\s/]+\.\w+(?::[\d-]+)?)$/;
/** Arabic words in a row with the numbers between them, or all that stands in brackets without a Latin letter. */
const ARABIC = /(?<=\()[^()A-Za-z]*\p{scx=Arabic}[^()A-Za-z]*(?=\))|\p{scx=Arabic}+(?:[\s\d.,:/-]+\p{scx=Arabic}+)*/gu;
/** Latin words in a row with all between them, such as `Release 5 (beta)`, and a number with a sign. */
const LATIN =
  /(?:(?<=^|[\s(«"'])[.@#$~/\\-]+)?(?:\d[\d.,]*)?[A-Za-z](?:[^\p{scx=Arabic}()]|\([^\p{scx=Arabic}()]*\))*|(?<![\d.,])[+−-]?\d+(?:[-–+/]\d+)+%?|(?<![\d.,])[+−-]\d[\d.,]*%?|\d[\d.,]*%/gu;

/** The words for the signs of "What was done": [English, Arabic]. */
const SAYS = {
  '✔': ['Closed', 'ما أُغلق'],
  '✘': ['Left', 'ما بقي'],
  was: ['Before', 'قبل'],
  now: ['Now', 'الآن'],
  front: ['Front-end', 'فرونت اند'],
  back: ['Back-end', 'باك اند'],
  skip: ['You can skip this.', 'تقدر تتخطاها.'],
  passed: ['Passed:', 'نجحت:'],
  wanted: ['Wanted, from the design', 'المطلوب، من التصميم'],
  built: ['Built, from the app', 'اللي انبنى، من التطبيق'],
  same: ['The same', 'مطابقة'],
};
/** How a text names each side. */
const SIDES = { front: /front|فرونت/i, back: /back|باك/i };
/** `front-end: the page. back-end: the rule`: a piece for each, [its names, what is said]. */
const NEXT_SIDE = /(?<=:.*[.;؛،·]\s*)(?=(?:و\s?|and )?(?:the )?(?:(?:front|back)[- ]?end|(?:ال)?(?:فرونت|باك)[- ]?اند)\s*:)/i;
const sidesIn = (text) => text.split(NEXT_SIDE).map((piece) => /^([^:]*):?\s*(.*)$/.exec(piece).slice(1));
const GOOD = { '✔': 'good', '✘': 'bad' };
const SIGN = /^[\s*_]*([✘✔])\uFE0F?[\s*_:]*(.*)$/u;
/** The line of a task without a ticket. */
const NO_LINK = /^(\W*)(?:No link|بلا رابط):/i;
/** A line that is only a link or an address. */
const ONLY_LINK = /^\s*(?:\[[^\]]+\]\([^\s()]+\)|https?:\/\/\S+)[\s.]*$/;

export const esc = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/**
 * The words that go the other way than their line stand alone, so they turn nothing around them. `right`: the line goes from right to left.
 * Its Latin words stand alone then, never its Arabic ones: between a Latin word and a number they would let both change places.
 */
export function words(text, right = false) {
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
/** Lines of code in colors, one for each pair of brackets. A name in `means` explains itself when it is pressed. */
export function colored(lines, means = new Map()) {
  let deep = 0;
  return lines.map((line) =>
    line.replace(TOKEN, (all, text, number, word, call, open, close) => {
      if (close) deep = Math.max(0, deep - 1);
      if (means.has(all))
        return `<button type="button" class="word" data-means="${esc(means.get(all).replace(/[*`]/g, ''))}">${words(all)}</button>`;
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
export function tag(name, text, inner) {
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
function partsOf(lines) {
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
function partOf(lines, number) {
  const parts = partsOf(lines),
    from = parts.findIndex(([line]) => numberOf(line) === number),
    after = parts.findIndex(([line], i) => i > from && /^##?\s/.test(line));
  return from < 0 ? null : parts.slice(from, after < 0 ? undefined : after).flat();
}

/** The cells of a table row. `\|` and a bar in code are no border. */
export const cellsOf = (line) => (line.trim().match(/(?:\\.|`[^`]*`|[^|])+/g) ?? []).map((cell) => cell.trim());

/** Gives the page. `isTech`: a technical plan. Picture paths start at one of the folders. `ticket`: its lines, for a plan. `review`: what readReview gave. */
export function pageOf(markdown, { isTech, folders = [], ticket, review } = {}) {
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
  /** A line in its tag. In a list of what is closed or left, the list has the word of the sign. */
  function lined(name, text) {
    const [, sign, rest] = (name === 'li' && SIGN.exec(text)) || [];
    return sign
      ? tag(name, rest, inline(rest)).replace('<li', `<li class="${sign === '✔' ? 'yes' : 'no'}"`)
      : tag(name, text, inline(text));
  }
  const own = markdown.replace(/^```(?:change|pair)\n[^]*?^```$/gm, ''), // the code of the project says nothing about the language of the page
    arabic = isArabic(own),
    says = (name) => SAYS[name][arabic ? 1 : 0],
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
    if (part < 8 || !/^E\d+$/.test(first)) return `<tr>${[first, ...more].map((it) => cell(it)).join('')}</tr>`;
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
    let html = '';
    while (lines.length) {
      const line = lines.shift(),
        [, marks, title] = /^(#{1,6})\s+(.*)$/.exec(line) ?? [],
        [, space, number, text] = LIST.exec(/^[✔✘]/u.test(line) ? '- ' + line : line) ?? [];
      const side = isTech && marks === '##' && Object.keys(SIDES).find((it) => SIDES[it].test(title));
      if (side) html += `<h2><span class="side ${side}">${words(title, goesRight(title))}</span></h2>`;
      else if (marks) html += tag('h' + marks.length, title, inline(title));
      else if (/^\s*```/.test(line)) {
        const code = take((l) => !/^\s*```/.test(l));
        lines.shift();
        if (/\bchange\s*$/.test(line)) html += changed(code);
        else if (/\bpair\s*$/.test(line)) html += pair(code);
        else html += `<pre dir="ltr">${words(code.join('\n'))}</pre>`;
      } else if ((line.includes('|') && /^[\s:|]*-[\s:|-]*$/.test(lines[0])) || /^\s*\|.*\|\s*$/.test(line)) {
        const hasHead = /^[\s:|]*-[\s:|-]*$/.test(lines[0] ?? ''),
          rows = take((l) => l.includes('|')).slice(hasHead ? 1 : 0),
          head = hasHead && cellsOf(line).some(Boolean) ? row(line, 'th', part) : '';
        if (!hasHead) rows.unshift(line);
        if (rows.length) html += `<table>${head}${rows.map((l) => row(l, 'td', part)).join('')}</table>`;
      } else if (text) {
        const below = blocks(
            take((l) => !l.trim() || l.search(/\S/) > space.length),
            part,
            true,
          ),
          item = lined('li', text).replace(/<\/li>$/, () => below + '</li>'),
          kind = part || inside ? '' : /^<li class="(yes|no)"/.exec(item)?.[1], // what is closed and what is left: a list of its own, with its name
          list = `<ul class="${kind}"><strong>${kind && says(kind === 'yes' ? '✔' : '✘')}</strong>`;
        if (kind && html.endsWith('</ul>') && html.lastIndexOf('<ul') === html.lastIndexOf(list)) html = html.slice(0, -5) + item + '</ul>';
        else html += number ? `<ol start="${number}">${item}</ol>` : `${kind ? list : '<ul>'}${item}</ul>`;
      } else if (/[^\s-]/.test(line)) html += lined('p', line);
    }
    return html.replace(/<\/(ol|ul)><\1( start="\d+")?>/g, ''); // each item made a list of its own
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
  /** One window: as the design has it, and as the app shows it now. */
  function pair([name, wanted, built, note]) {
    const isSame = /^(?:same|مطابقة?|نفسه)[.\s]*$/i.test(note),
      side = (kind, file) => `<figure><i class="from ${kind}">${says(kind)}</i>${picture(name, file)}</figure>`;
    return `<div class="pair"><h3>${inline(name)}<em${isSame ? '' : ' class="differs"'}>${isSame ? '✓ ' + says('same') : inline(note)}</em></h3>${built ? `<div class="shots">${side('wanted', wanted)}${side('built', built)}</div>` : ''}</div>`;
  }
  /** One file of the branch, folded: what it did and does now, then its old and new lines from git, with numbers. */
  function changed([row, ...lines]) {
    const [name, was, now] = cellsOf(row),
      [, folder, own] = /^(.*\/)?(.*)$/.exec(name.replace(/`/g, '')),
      told = (kind, text) => tag('span', text, `<strong>${says(kind)}</strong> ${inline(text)}`).replace('<span', `<span class="${kind}"`),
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
      shown = known.length ? known.map((side) => [side, says(side)]) : [['', names.trim()]];
    return tag('p', names + more, shown.map(([side, name]) => `<b class="side ${side}">${words(name)}</b>`).join('') + ' ' + inline(more));
  }
  /** Each part folded when its heading is a small one, so that the text above it stays short. */
  function folded(lines, part = 0) {
    return partsOf(lines)
      .map((own) => {
        const [, marks, heading] = /^(#+)\s+(.*)$/.exec(own[0]) ?? [];
        if (marks !== '###') return blocks(own, part);
        const body = blocks(own.slice(1), part);
        if (!body) return ''; // its rows went to the examples
        const isOpen = /technical decision|القرارات التقنية/i.test(heading) ? ' open' : '';
        return `<details${isOpen}><summary>${tag('h3', heading, inline(heading))}</summary>${body}</details>`;
      })
      .join('');
  }
  /** What Sanad checks: the last part of a plan. It opens when something was not tried or failed. */
  function checksOf(lines) {
    const html = blocks(lines.slice(1), 8),
      heading = lines[0].replace(/^#+\s+(?:\d+[.)]\s*)?/, ''),
      sizes = [...html.matchAll(/<h3[^>]*>(.*?)<\/h3><table>(.*?)<\/table>/g)].map(
        ([, name, rows]) => `${name}: ${rows.split(/<tr[^>]*><td/).length - 1}`,
      ),
      passed = [...seen.values()].filter(([sign]) => sign === '✔').length,
      sum = seen.size ? `${says('passed')} ${passed}/${seen.size}` : `${sizes.slice(0, 3).join(' · ')}. ${says('skip')}`;
    return `<div class="text"><details class="check"${passed < seen.size ? ' open' : ''}><summary>${tag('h2', heading, inline(heading))}<span>${sum}</span></summary>${html}</details></div>`;
  }
  /** A plan: "What was done" when there is one, between its title and its parts. */
  function drawn(lines) {
    const from = lines.findIndex((line) => numberOf(line) === 1),
      heading = lines[0].startsWith('# ') ? lines[0].slice(2) : '',
      plan = readPlan(lines.slice(from).join('\n')),
      done = lines.slice(heading ? 1 : 0, from).filter((line) => {
        const [first = '', text = '', ...more] = cellsOf(line),
          [, sign, what] = /^([✔✘])\uFE0F?\s*(.*)$/u.exec(text) ?? [];
        if (!sign || more.length || !/^E\d/.test(first)) return true;
        for (const e of first.match(/E\d+/g)) seen.set(e, [sign, what]);
      });
    for (const { rows } of plan.sections)
      for (const row of rows) if (row.numbers.length) row.own = row.numbers.map((id) => ticket?.units[id - 1]?.text ?? '').filter(Boolean);
    const { link, noLink, side = '' } = plan.story;
    return drawPlan(plan, {
      inline,
      picture,
      seen,
      title: heading && tag('h1', heading, inline(heading)),
      link: `${sidesIn(side).map(sidesOf).join('')}${link ? lined('p', link) : lined('p', `${arabic ? 'بلا رابط' : 'No link'}: ${noLink ?? ''}`)}`,
      done: done.some((line) => line.trim()) && from > 1 ? `<div class="text">${folded(done)}</div>` : '',
      checks: checksOf(partOf(lines, 8) ?? ['']),
    });
  }
  const reviewed = () =>
    drawReview(review, {
      ...review,
      inline,
      title: tag('h1', title, inline(title)),
      link: p(`[${review.name}](${review.url})`),
      checks: review.checks && `<div class="text">${blocks(review.checks.split('\n'))}</div>`,
    });
  const p = (text) => lined('p', text),
    isPlan = !isTech && !review && partOf(markdown.split(/\r?\n/), 1),
    title = markdown.split('\n')[0].replace(/^#+ /, ''),
    lines = markdown.split(/\r?\n/);
  return `<!DOCTYPE html>\n${tag('html', own, `${headOf(isTech ? 'tech.css' : isPlan || review ? 'plan.css' : '')}\n<title>${esc(title.replaceAll('`', ''))}</title>\n${textOf(ROOT + '/look.html')}${isPlan || review ? `${review ? reviewed() : drawn(lines)}\n<script>\n${textOf(ROOT + '/plan.js')}</script>` : `<div class="text">${blocks(arabic ? inArabic(lines) : lines)}</div>`}\n`)}`;
}
