// html.mjs: makes one page of a Markdown text. It escapes all it shows and loads nothing: the pictures stand inside the page.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, textOf } from './lib.mjs';

const HEAD = `<meta charset="utf-8">\n<style>\n${textOf(ROOT + '/page.css')}</style>`;
const LIST = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const INLINE = /`([^`]+)`|!\[([^\]]*)\]\(((?:[^()]|\([^()]*\))+)\)|\*\*(.+?)\*\*|\[([^\]]+)\]\((https:\/\/[^\s()]+)\)|[^`!*[]+|./g;
/** The path of a file: its folder and its name, maybe with a line. */
const PATH = /^((?:[^\s/:]+\/)+)([^\s/]+\.\w+(?::[\d-]+)?)$/;
/** Arabic words in a row with the numbers between them, or all that stands in brackets without a Latin letter. */
const ARABIC = /(?<=\()[^()A-Za-z]*\p{scx=Arabic}[^()A-Za-z]*(?=\))|\p{scx=Arabic}+(?:[\s\d.,:/-]+\p{scx=Arabic}+)*/gu;

const esc = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Each run of Arabic stands alone, so it does not turn the words and numbers around it. */
const words = (text) => esc(text).replace(ARABIC, '<bdi>$&</bdi>');
/** A text goes the way most of its words do, else as the page does. Code and brackets, the place of a translation, do not count. */
function tag(name, text, inner) {
  const own = text.replace(/`[^`]*`|\([^()]*\)/g, ''),
    count = (word) => own.match(word)?.length ?? 0,
    more = count(/\p{scx=Arabic}+/gu) - count(/[a-z]+/gi);
  return `<${name}${more ? ` dir="${more > 0 ? 'rtl' : 'ltr'}"` : ''}>${inner}</${name}>`;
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
  const inline = (text, narrow = false) =>
    text.replace(INLINE, (all, code, name, file, bold, link, address) => {
      if (file) return picture(name, file);
      if (link) return `<a href="${esc(address)}">${words(link)}</a>`;
      if (bold) return `<strong>${inline(bold, narrow)}</strong>`;
      const [, folder, own] = (narrow && code?.length > 24 && PATH.exec(code)) || [];
      if (own) return `<code>${words(own)}</code><br><small dir="ltr">${words(folder)}</small>`;
      return code ? `<code>${words(code)}</code>` : words(all);
    });
  function row(line, name) {
    return `<tr>${cellsOf(line)
      .map((cell) => tag(name, cell, inline(cell.replaceAll('\\|', '|'), true)))
      .join('')}</tr>`;
  }

  function blocks(lines) {
    const take = (fits) => {
      const end = lines.findIndex((line) => !fits(line));
      return lines.splice(0, end < 0 ? lines.length : end);
    };
    let html = '';
    while (lines.length) {
      const line = lines.shift(),
        [, marks, title] = /^(#{1,6})\s+(.*)$/.exec(line) ?? [],
        [, space, number, text] = LIST.exec(line) ?? [];
      if (marks) html += tag('h' + marks.length, title, inline(title));
      else if (/^\s*```/.test(line)) {
        html += `<pre dir="ltr">${words(take((l) => !/^\s*```/.test(l)).join('\n'))}</pre>`;
        lines.shift();
      } else if (line.includes('|') && /^[\s:|]*-[\s:|-]*$/.test(lines[0])) {
        const [, ...rows] = take((l) => l.includes('|'));
        html += `<table>${row(line, 'th')}${rows.map((l) => row(l, 'td')).join('')}</table>`;
      } else if (text) {
        const item = tag('li', text, inline(text) + blocks(take((l) => !l.trim() || l.search(/\S/) > space.length)));
        html += number ? `<ol start="${number}">${item}</ol>` : `<ul>${item}</ul>`;
      } else if (/[^\s-]/.test(line)) html += tag('p', line, inline(line));
    }
    return html.replace(/<\/(ol|ul)><\1( start="\d+")?>/g, ''); // each item made a list of its own
  }
  const title = markdown.split('\n')[0].replace(/^#+ /, '');
  return `<!DOCTYPE html>\n${tag('html', markdown, `${HEAD}\n<title>${esc(title)}</title>\n${blocks(markdown.split(/\r?\n/))}\n`)}`;
}
