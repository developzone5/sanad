// form.mjs: a plan in its form (plan.md) and the ticket in numbered lines. `readPlan` gives the parts for the page, and names each line
// that is not in its form, with the form it wants. The numbers and signs say what a line is, so it holds in every language.
import { cellsOf, explained, isArabic } from './html.mjs';

/** A line that begins with these words and a colon. Group 1: what it says. */
const says = (words) => new RegExp(`^[\\s*_>-]*(?:${words})\\s*:[\\s*_]*(.*)$`, 'iu');
const WORDS = {
  noLink: says('No link|بلا رابط'),
  same: says('Same cause[^:|]*|نفس السبب[^:|]*'),
  nothing: says('Nothing|لا شيء'),
  noValue: says('No value|لا قيمة'),
  why: says('Why|لماذا|ليش'),
  noDecision: says('No decision|لا قرار'),
  cost: says('Cost|التكلفة'),
  rule: says('(?:The )?rule|القاعدة'),
  check: says('Check|تأكد'),
  cause: says('Cause|السبب'),
  solution: says('Solution|الحل'),
  silent: says('Silent|Contradicts|سكتت|تتعارض'),
};
const SIDE = /^(?:Side|الجهة)$/i,
  MINE = /^#{1,3}\s*(?:The developer's (?:own )?words|كلام المطور)/im,
  FILES = /^[\s*_]*(?:Attachments|المرفقات)[\s*_]*:[\s*_]*(.*)$/im,
  NONE = /^(?:none|no|لا يوجد)\W*$/iu,
  PICTURE = /\.(?:png|jpe?g|gif|webp|svg)$/i,
  /** A section with one of these names asks for something, so no line of it is only told. */
  ASKS = /expect|require|functional|accept|criteria|design|^steps?$|المتوقع|المطلوب|الشروط|المعايير|معايير|التصميم/i,
  /** Work that is put off. The app itself may be about tickets, so only these words. */
  LATER = /\b(?:its|their) own ticket\b|\ba separate ticket\b|تذكرة (?:مستقلة|منفصلة|لوحدها|لحالها)|مهمة (?:مستقلة|منفصلة|لوحدها)/i;
const LETTERS = /\p{L}{2}/u,
  bare = (text) =>
    text
      .replace(/^[\s*_]*(?:[-*+]|\d+[.)])\s+/, '')
      .replace(/https?:\/\/\S+|[*_`>#\\]/g, (it) => (it[1] ? it : '')) // an address keeps each of its signs
      .trim(),
  short = (text) => (text.trim().length > 90 ? text.trim().slice(0, 90) + '...' : text.trim());

/**
 * The ticket, each line with a number: T1, T2. A table counts as one, and so does each file at its end.
 * `said`: the developer's own words, which stand below it.
 */
export function ticketOf(text) {
  const cut = MINE.exec(text)?.index ?? text.length,
    lines = text.slice(0, cut).split(/\r?\n/),
    units = [];
  let section = '',
    table = false,
    code = false;
  const add = (more) => units.push({ id: units.length + 1, section, ...more });
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      code = !code;
      if (code) add({ text: '' });
      continue;
    }
    if (code) {
      units.at(-1).text += line + '\n';
      continue;
    }
    const isRow = /^\s*\|/.test(line),
      heading = /^#+\s+(.*)$/.exec(line)?.[1],
      files = FILES.exec(line)?.[1];
    if (isRow && table) units.at(-1).text += '\n' + line.trim();
    else if (heading) section = line.startsWith('# ') && !units.length && !section ? '' : bare(heading);
    else if (files !== undefined) {
      section = '';
      if (!NONE.test(files)) for (const file of files.split(/[,،]/)) if (bare(file)) add({ text: file.trim(), file: true });
    } else if (LETTERS.test(line) || /\d/.test(line)) add({ text: isRow ? line.trim() : bare(line), link: /https?:\/\/\S+/.test(line) });
    table = isRow;
  }
  return { units, said: text.slice(cut), hasFiles: FILES.test(text.slice(0, cut)) };
}
/** Is this file a picture? */
export const isPicture = (name) => PICTURE.test(name.trim());

/** `T1`, `T3-T5`, `T1, T4`: the numbers. Undefined: the cell begins with none. */
function numbersIn(cell) {
  const [all] = /^T\d+(?:\s*(?:[-–,،]\s*T?\d+))*(?![\w-])/.exec(cell) ?? [];
  return all
    ?.split(/[,،]/)
    .map((it) => it.match(/\d+/g).map(Number))
    .flatMap(([from, to = from]) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i));
}
const PLACE = /`([^`\n]+: )?([^`:\n]+\.\w+)(?::(\d+)(?:-\d+)?)?`/;
const placesIn = (text) =>
  [...text.matchAll(new RegExp(PLACE, 'g'))].map(([, away, name, line]) => ({ away, name, line: Number(line ?? 0) }));
/** What covers a line of the ticket or a case. */
function coverOf(cell) {
  const all = (word) => [...cell.matchAll(new RegExp(`(?:${word})\\s*(\\d+)`, 'giu'))].map((m) => Number(m[1])),
    after = (word) => new RegExp(`^(?:${word})\\s*:?\\s*(.*)$`, 'iu').exec(cell)?.[1];
  return {
    text: cell,
    steps: all('\\bStep|الخطوة'),
    asks: all('\\bQ'),
    parts: all('\\bPart|الجزء'),
    today: /^(?:Today|اليوم)/i.test(cell) ? placesIn(cell) : undefined,
    info: after('Info|معلومة'),
    opened: after('Opened|فتحتها|فتحته'),
    told: numbersIn(after('Told in|(?:مذكور|مكتوب) في') ?? ''),
    without: after('Without it|بدونها|بدونه')?.replace(/^["«“]|["»”]\s*$/g, ''),
  };
}

/** `![D1 <name>](<file>) | Step 2 | <what it cannot show>`. D1: the first window of the design. */
function pictureOf(line) {
  const [, id, name, file, rest] = /!\[(?:D(\d+)\b[\s:.]*)?([^\]]*)\]\(((?:[^()]|\([^()]*\))+)\)\s*\|?\s*(.*)$/.exec(line) ?? [];
  if (!file) return undefined;
  const cells = rest.split('|').map((it) => it.trim()),
    cover = coverOf(cells[0]),
    isCover = cover.today || cover.steps.length + cover.asks.length + cover.parts.length;
  return { id: Number(id ?? 0), name, file, cover, isCover: Boolean(isCover), note: cells.slice(isCover ? 1 : 0).join(' ') };
}

/** Lines of code, each with its sign. Lines without an explanation belong to the next one that has it. */
export function rowsOf(code, arabic) {
  const rows = [];
  let open = false;
  for (const { n, text } of code) {
    const [, sign = '', rest] = /^([+-](?![+-]))?(.*)$/.exec(text);
    if (!/[^\s.…]/.test(rest) || !rest.trim()) {
      if (rest.trim()) rows.push({ n, sign: '', code: [rest], why: '', cut: true });
      open = false;
      continue; // `...` stands for a piece left out
    }
    if (rows.length && /^[\s)}\];,]*$/.test(rest)) {
      rows.at(-1).code.push(rest); // a closing bracket belongs to what stands above it
      continue;
    }
    const { code, why } = explained(sign ? ' ' + rest : rest, arabic),
      last = open && rows.at(-1).sign === sign ? rows.at(-1) : undefined;
    if (last) Object.assign(last, { why }).code.push(code);
    else rows.push({ n, sign, code: [code], why });
    open = !why;
  }
  return rows;
}

const FORM = {
  people: '| Sara (reader) | who she is here | ✘ what reaches her today | ✔ what reaches her after |, the one who acts first',
  outside:
    '### Outside the ticket (خارج التذكرة), | Watch (انتبه) or Idea (اقتراح) | what you saw | what happens when it is left | your advice | the English words that add it to this task |, and when the developer added it | Step 5 |',
  ticket:
    '| T3 | what this one line says, translated | Step 1 |, a row for each line. Or Today `<file>:<line>`, Q1, Info, Opened: <what it shows>. A fourth cell: what it includes',
  window:
    '![D1 <its name in the language of the page>](<its picture, cut to the window>) | Step 2 | <only what the picture cannot show>, below the heading of the section that names the design',
  case: '| E3 | the case | what we do | `<file>:<line>` | Step 2 |',
  value: '| `Name` | who writes it, and when: `<file>:<line>` | who shows it: `<file>:<line>` |, or No value: <why>',
  stop: '2. **The service** what happens there to that person, then `<file>:<line>` and a code block; ✘ after the number at the one with the fault',
  step: '### 1. <what changes>, a line Why: <why>, `<file>:<line>`, a code block with - and + lines, then | Sara | ✔ what reaches her after it |',
  way: '✘ **<the way not taken>** 31: <what it costs>, then its code; ✔ **<our way>** 1: <what it costs>, then its code',
  small: '| <what about> | <what we use> | <instead of> | <why> | <the rule for any project> |',
  check: 'Check: <a question>, then 2 or 3 lines - ✔ <answer> | <why>, with ✔ at one and ✘ at the others',
  ask: '### Q1 <question>, > <the words of the ticket>, Silent: <what it does not say, who loses what>, § `<file>:<line>` how the project does it today, - ★ <choice> | <who gets or loses what> | <reply in English>, - <choice> | ... | ...',
};

/**
 * The numbered parts of a text as items, and what each form needs to judge them. `coded`: the parts whose code is explained line by line.
 * `check` judges what holds for all of the text and gives the faults.
 */
function opened(text, coded, repo, where = 'the shared branch') {
  const lines = text.split(/\r?\n/),
    arabic = isArabic(text),
    faults = [],
    prose = [],
    blocks = [],
    bad = (n, what, form) => faults.push(`line ${n + 1}, "${short(lines[n])}": ${what}${form ? '. The form: ' + form : ''}`),
    lacks = (part, what, form) => faults.push(`part ${part} lacks ${what}${form ? '. The form: ' + form : ''}`);
  /** Words for the developer: they are in the language of the page, short, and hold no name from the code. */
  const tell = (n, words) => (prose.push([n, words]), words);

  // The lines of each part, as items: heading, row, code with its place, picture, text.
  const parts = Array.from({ length: 9 }, () => []);
  let part = 0,
    place;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n],
      number = Number(/^##?\s+\**(\d+)[.)]/.exec(line)?.[1] ?? 0);
    if (/^##?\s/.test(line)) {
      part = number < 9 ? number : 0;
      if (part) parts[part].name = line.replace(/^#+\s+\**\d+[.)]\s*/, '');
      continue;
    }
    const add = (item) => parts[part].push({ n, ...item });
    if (/^\s*```/.test(line)) {
      const code = [];
      while (++n < lines.length && !/^\s*```/.test(lines[n])) code.push({ n, text: lines[n] });
      const space = Math.min(...code.filter((it) => it.text.trim()).map((it) => it.text.search(/\S/)));
      const block = { code: code.map((it) => ({ n: it.n, text: it.text.slice(space) })), ...place };
      block.rows = rowsOf(block.code, arabic);
      add({ block });
      if (coded.includes(part)) blocks.push(block);
      place = undefined;
      continue;
    }
    if (!line.trim()) continue;
    const alone = new RegExp(`^\\s*${PLACE.source}[^\\p{L}]*(?:new|جديد)?\\s*$`, 'iu').exec(line);
    place = alone ? { away: alone[1], name: alone[2], from: Number(alone[3] ?? 0) } : undefined;
    if (alone && part !== 7) continue;
    const isRow = /^\s*\|/.test(line),
      isRule = (it = '') => /^\s*\|[\s:|-]*-[\s:|-]*$/.test(it);
    if (isRow && (isRule(line) || isRule(lines[n + 1]) || !/[\p{L}\p{N}]/u.test(line))) continue; // the head of a table
    if (isRow) add({ cells: cellsOf(line).map((cell) => cell.replaceAll('\\|', '|')) });
    else if (/^###\s/.test(line)) add({ head: line.slice(4).trim() });
    else add({ text: line.trim(), picture: pictureOf(line) });
  }
  const named = (item, word) => WORDS[word].exec(item.text ?? '')?.[1],
    first = (i, word) => parts[i].map((it) => named(it, word)).find((it) => it && LETTERS.test(it));
  /** Cuts a part at its headings: [heading, its items]. What stands above the first one has no heading. */
  const cut = (items) => {
    const out = [[{ head: '' }, []]];
    for (const it of items) it.head === undefined ? out.at(-1)[1].push(it) : out.push([it, []]);
    return out;
  };
  const isThere = (n, { away, name, line }) =>
    away || !repo || repo.length(name) >= Math.max(1, line) || bad(n, `${where} has no \`${name}${line ? ':' + line : ''}\``);
  const check = () => {
    for (const { rows, name } of blocks) {
      const hasChange = rows.some((row) => row.sign), // beside a change, what stays needs no explanation
        silent = rows.filter((row) => !row.why && !row.cut && (row.sign || !hasChange));
      for (const row of silent)
        bad(
          row.n,
          `this code of ${name ?? 'the decision'} ends without its explanation in the language of the page`,
          '<code> // <what it does for the person of the example>, at the last of the lines that belong together, for - lines and for + lines',
        );
    }
    if (repo)
      for (const block of blocks)
        if (block.name && !block.away)
          for (const it of repo.invented(block))
            bad(it.n, `${where} does not have this code in ${block.name}:${block.from}, copy it as it is`);
    const code = new Set(blocks.flatMap(({ rows }) => rows.flatMap((row) => row.code.join(' ').match(/[a-z_]\w{2,}/gi) ?? [])));
    prose.push(...blocks.flatMap(({ rows }) => rows.filter((row) => row.why).map((row) => [row.n, row.why])));
    for (const [n, words] of prose) {
      const own = words.replace(/«[^»]*»|`[^`]*`|\]\([^)]*\)|https?:\/\/\S+/g, ''),
        names = arabic ? [...new Set(own.match(/[a-z_]\w{2,}/gi))].filter((it) => code.has(it)) : [],
        long = own.split(/[.!?؟؛;:]\s|[،,]\s+(?=و?لكن)/u).find((it) => it.trim().split(/\s+/).length > 28);
      if (names.length) bad(n, `a name of the code stands in a sentence: ${names.join(', ')}. Say what happens, as a person sees it`);
      if (arabic && LETTERS.test(own) && !/\p{scx=Arabic}/u.test(own)) bad(n, `"${short(own)}" is not in the language of the page`);
      if (long) bad(n, `a sentence has ${long.trim().split(/\s+/).length} words. One idea in a sentence, 28 at most`);
      if (LATER.test(own))
        bad(
          n,
          'what the ticket or the same cause needs is built here. It is never put off to another ticket, and that is no question either',
        );
    }
    return [...new Set(faults)];
  };
  return { arabic, faults, prose, blocks, bad, lacks, tell, parts, named, first, cut, isThere, check };
}

/**
 * Reads a plan. `ticket` comes from ticketOf, and `repo` says what the shared branch holds: without them only the form is read.
 * `windows`: the titles of the windows that the design has.
 * Gives the parts, and in `faults` each line that is not so.
 */
export function readPlan(text, { ticket, repo, windows = [] } = {}) {
  const { arabic, faults, blocks, bad, lacks, tell, parts, named, first, cut, isThere, check } = opened(text, [4, 5, 6], repo);
  for (const i of [1, 2, 3, 4, 5, 6, 8]) if (!parts[i].length) faults.push(`it has no part ${i}: a heading ## ${i}. with its lines`);

  // 1. The story.
  const story = { people: [], lead: [] };
  for (const it of parts[1]) {
    if (it.cells && SIDE.test(it.cells[0].replace(/[*:\s]/g, ''))) story.side = it.cells[1];
    else if (it.cells?.length === 4 && it.cells.every((cell) => LETTERS.test(cell))) {
      const [name, about, now, after] = it.cells.map((cell) => cell.replace(/\*\*/g, ''));
      it.cells.slice(1).forEach((cell) => tell(it.n, cell));
      const [, own, role] = /^(.*?)\s*\(([^()]{2,24})\)$/.exec(name) ?? [];
      if (!role) bad(it.n, 'the short role of this person is missing: the page puts it behind the name', FORM.people);
      story.people.push({ name: own ?? name, role, about, now, after });
    } else if (it.cells) bad(it.n, 'it is no row of a person', FORM.people);
    else if (/\]\(https?:\/\/|^https?:\/\//.test(it.text)) story.link = it.text;
    else if (named(it, 'noLink')) story.noLink = named(it, 'noLink');
    else if (named(it, 'same')) story.same = tell(it.n, named(it, 'same'));
    else if (LETTERS.test(it.text)) story.lead.push(tell(it.n, it.text));
  }
  if (parts[1].length) {
    if (!story.link && !story.noLink) lacks(1, 'the link of the ticket', '[<name>](<address>), or No link: <why> (بلا رابط)');
    if (!story.side) lacks(1, 'the side that changes', '| Side | <back-end: what. front-end: what> | (الجهة)');
    if (!story.same)
      lacks(
        1,
        'the same cause',
        'Same cause elsewhere: <each place, in this task>, or none and what was searched (نفس السبب في مكان ثاني)',
      );
    const count = story.lead.join(' ').match(/\p{L}[\p{L}\p{M}'’-]*/gu)?.length ?? 0;
    if (count < 4) lacks(1, 'the problem in one to three plain sentences: who, and what goes wrong for them');
    if (count > 60) lacks(1, `a short problem: it has ${count} words, 60 are enough`);
    if (!story.people.some((it) => it.now.startsWith('✘')) || !story.people.some((it) => it.after.startsWith('✔')))
      lacks(1, 'the people, with ✘ at what is wrong today and ✔ at what is right after it', FORM.people);
  }

  // 5 and 7 come first: the ticket and the cases point to their numbers.
  const steps = cut(parts[5])
    .slice(1)
    .map(([{ n, head }, items]) => {
      const [, number, name = head] = /^(\d+)[.)]\s*(.*)$/.exec(head) ?? [],
        own = items.filter((it) => it.block).map((it) => it.block),
        after = items.filter((it) => it.cells?.length === 2 && !/^`/.test(it.cells[0])),
        why = items.map((it) => named(it, 'why')).find(Boolean),
        words = items.filter((it) => it.cells?.length === 2 && /^`/.test(it.cells[0]));
      if (words.length) return { words };
      tell(n, name);
      if (why) tell(n, why);
      if (!number || !why || !own.length)
        bad(n, `the step lacks ${!number ? 'its number' : !why ? 'the line Why (لماذا)' : 'its code'}`, FORM.step);
      for (const block of own) {
        if (!block.name) bad(block.code[0]?.n ?? n, 'above this code the file is missing', '`<file>:<line>`, or `<new file>` new (جديد)');
        else if (!block.rows.some((row) => row.sign)) bad(block.code[0]?.n ?? n, 'this code changes nothing', FORM.step);
      }
      const people = story.people.map((it) => it.name);
      for (const it of after) {
        it.cells[0] = it.cells[0].replace(/\*\*|\s*\([^()]*\)$/g, '');
        if (!people.includes(it.cells[0])) bad(it.n, `part 1 has nobody of this name: ${people.join(', ')}`);
        tell(it.n, it.cells[1]);
      }
      if (!after.length)
        bad(
          n,
          'it does not say what reaches each person after it',
          '| <name from part 1> | ✔ what is new · what was there · ✘ what is gone |',
        );
      const pictures = items.filter((it) => it.picture).map((it) => it.picture);
      return { n, number: Number(number), name, why, blocks: own, after: after.map((it) => it.cells), pictures };
    });
  const words = new Map(
    steps
      .flatMap((it) => it.words ?? [])
      .map(({ n, cells: [name, means] }) => {
        if (!blocks.some((it) => it.code.some((line) => line.text.includes(name.replace(/`/g, '')))))
          bad(n, 'no code of the page has this word');
        return [name.replace(/[`()]/g, ''), tell(n, means)];
      }),
  );
  const way = steps.filter((it) => it.number);
  if (parts[5].length && !words.size)
    lacks(5, 'the words of the code that a newcomer does not know', '### Words of the code (كلمات الكود), | `Name` | what it means |');
  const OUTSIDE = /^(?:Outside the ticket|خارج التذكرة)/i,
    [outside = []] = cut(parts[7])
      .slice(1)
      .filter(([{ head }]) => OUTSIDE.test(head))
      .map(([, items]) =>
        items
          .filter((it) => it.cells)
          .map((it) => {
            const [kind, what = '', left = '', advice = '', reply = '', by = ''] = it.cells;
            if (![what, left, advice, reply].every((cell) => LETTERS.test(cell)) || /\p{scx=Arabic}/u.test(reply))
              bad(it.n, 'a note outside the ticket lacks a cell, or its reply is not in English', FORM.outside);
            return {
              isCare: /^\W*(?:Watch|انتبه)/i.test(kind),
              what: tell(it.n, what),
              left: tell(it.n, left),
              advice: tell(it.n, advice),
              reply,
              n: it.n,
              steps: by ? coverOf(by).steps : [],
            };
          }),
      );
  const questions = cut(parts[7])
    .slice(1)
    .filter(([{ head }]) => !OUTSIDE.test(head))
    .map(([{ n, head }, items]) => {
      const [, id, ask = head] = /^Q(\d+)[\s:.·-]*(.*)$/.exec(head) ?? [],
        quote = items.find((it) => it.text?.startsWith('>'))?.text.replace(/^>\s*/, ''),
        gap = items.find((it) => it.text && WORDS.silent.test(it.text))?.text.replace(/\*\*/g, ''),
        at = items.find((it) => it.text?.startsWith('§')),
        picks = items
          .filter((it) => /^[-*]\s/.test(it.text ?? '') && it.text.includes('|'))
          .map((it) => {
            const [word, what = '', reply = ''] = cellsOf(it.text.replace(/^[-*]\s+(?:\*\*)?(?:★\uFE0F?\s*)?/, '')).map((c) =>
              c.replace(/\*\*/g, ''),
            );
            if (!LETTERS.test(what) || !LETTERS.test(reply)) bad(it.n, 'the choice lacks who gets or loses what, or its reply', FORM.ask);
            if (/\p{scx=Arabic}/u.test(reply)) bad(it.n, 'the reply is not in English: the developer sends it into the terminal', FORM.ask);
            return { best: /^\W*★/.test(it.text), word: tell(it.n, word), what: tell(it.n, what), reply };
          }),
        table = items.filter((it) => it.cells);
      const gone = [
        [id, 'its number'],
        [quote, 'the words of the ticket it is about'],
        [gap, 'what the ticket does not say, or where it says two things (سكتت، تتعارض)'],
        [at, 'how the project does the same today'],
        [picks.length > 1 && picks.filter((it) => it.best).length === 1, 'two choices or more, ★ at one of them'],
      ].filter(([it]) => !it);
      if (gone.length) bad(n, 'the question lacks ' + gone.map(([, what]) => what).join('; '), FORM.ask);
      const flat = (words) =>
        bare(words)
          .replace(/[\s"'«»“”’]+/g, ' ')
          .trim();
      if (quote && ticket && !flat(ticket.units.map((it) => it.text).join(' ') + ' ' + ticket.said).includes(flat(quote)))
        bad(n, 'the ticket does not have the words behind >. Copy them as they are');
      if (at && !placesIn(at.text).length && !/\p{L}{2}.*\p{L}{2}/u.test(at.text))
        bad(at.n, 'name the place, or what you searched and did not find');
      if (at) placesIn(at.text).forEach((it) => isThere(at.n, it));
      tell(n, ask);
      if (gap) tell(n, gap);
      return { n, id: Number(id), ask, quote, gap, at: at?.text.replace(/^§\s*/, ''), picks, table };
    });
  const covered = new Set(),
    asked = new Set();
  /** Is what this line says true? */
  function proven(n, cover, form) {
    const none =
      !['steps', 'asks', 'parts'].some((it) => cover[it].length) &&
      !['today', 'info', 'opened', 'told', 'without'].some((it) => cover[it] !== undefined);
    if (none) return bad(n, 'nothing says what covers it', form);
    for (const it of cover.steps) (covered.add(it), way.some((step) => step.number === it) || bad(n, `part 5 has no step ${it}`));
    for (const it of cover.asks) (asked.add(it), questions.some((q) => q.id === it) || bad(n, `part 7 has no question Q${it}`));
    if (cover.today && !cover.today.length) bad(n, 'where is it today?', 'Today `<file>:<line>` (اليوم)');
    cover.today?.forEach((it) => isThere(n, it));
  }

  // 2. The ticket, line by line.
  const sections = [],
    seen = new Set();
  for (const [{ n, head }, items] of cut(parts[2])) {
    if (!items.length && !head) continue;
    const [own = '', name = own] = cellsOf(head), // the lines above the first heading of the ticket stand above the first one here
      rows = [],
      pictures = items.filter((it) => it.picture).map((it) => it.picture);
    for (const it of items.filter((it) => it.cells)) {
      const [cell, plain = '', by = '', also] = it.cells,
        numbers = numbersIn(cell),
        cover = coverOf(by),
        units = (numbers ?? []).map((id) => ticket?.units[id - 1]).filter(Boolean);
      if (!numbers && !pictures.length) bad(it.n, 'the number of the line of the ticket is missing', FORM.ticket);
      if (numbers?.length > 1) bad(it.n, 'each line of the ticket has a row and a translation of its own', FORM.ticket);
      if (!LETTERS.test(plain)) bad(it.n, 'the line in plain words is missing', FORM.ticket);
      proven(it.n, cover, FORM.ticket);
      if (ticket && numbers && units.length < numbers.length) bad(it.n, `the ticket ends at T${ticket.units.length}`);
      numbers?.forEach((id) => seen.add(id));
      if (cover.info !== undefined && units.some((unit) => ASKS.test(unit.section)))
        bad(
          it.n,
          `"${units.find((unit) => ASKS.test(unit.section)).section}" asks for something, so a step, a place of today or a question covers it, never Info`,
        );
      for (const unit of units.filter((unit) => unit.file || unit.link)) {
        const said = cover.without !== undefined && ticket.said.includes(cover.without) && LETTERS.test(cover.without);
        if (!LETTERS.test(cover.opened ?? '') && !said && (unit.file || !cover.told?.length))
          bad(
            it.n,
            `T${unit.id} is a ${unit.file ? 'file' : 'link'}: open it and look. It cannot be opened? Ask the developer for it now, before the plan`,
            'Opened: <what it shows> (فتحته), or Without it: "<the words the developer typed>" (بدونه)' +
              (unit.file ? '' : ', or for a link: Told in T4-T6 (مذكور في), when lines of the ticket tell what it shows'),
          );
        if (
          cover.opened &&
          unit.file &&
          isPicture(unit.text) &&
          !(pictures.length && items.some((row) => row.cells && !numbersIn(row.cells[0])))
        )
          bad(
            it.n,
            'the page does not show this picture, or has no row for each thing in it',
            '![<name>](<file>) below the heading, and | <what stands there> | in plain words | Step 5 |',
          );
      }
      rows.push({
        numbers: numbers ?? [],
        own: numbers ? units.map((unit) => unit.text) : [cell],
        plain: tell(it.n, plain),
        cover,
        also: also && tell(it.n, also),
      });
    }
    if (head && !rows.length) bad(n, 'this section has no row', FORM.ticket);
    if (rows.length || pictures.length) sections.push({ own, name, pictures, rows });
  }
  const shown = parts[2].filter((it) => it.picture?.id);
  for (const { n, picture } of shown) {
    if (!picture.isCover) bad(n, 'nothing says what builds this window', FORM.window);
    else proven(n, picture.cover, FORM.window);
    if (!LETTERS.test(picture.name)) bad(n, 'the window has no name', FORM.window);
    tell(n, picture.name);
    tell(n, picture.note);
  }
  const unseen = windows.map((title, i) => `D${i + 1} "${title}"`).filter((_, i) => !shown.some((it) => it.picture.id === i + 1));
  if (unseen.length)
    lacks(2, `a picture of ${unseen.join(', ')}. The design has ${windows.length} windows, and each one is built`, FORM.window);
  if (ticket && parts[2].length) {
    const left = ticket.units.filter((unit) => !seen.has(unit.id));
    if (left.length)
      faults.push(`part 2 has no row for ${left.map((unit) => `T${unit.id} "${short(unit.text)}"`).join(', ')}. The form: ${FORM.ticket}`);
    const names = new Set(ticket.units.map((unit) => unit.section).filter(Boolean)),
      gone = [...names].filter((name) => !sections.some((it) => bare(it.own) === name));
    if (gone.length)
      lacks(2, `the sections of the ticket ${gone.join(', ')}`, '### <its name as it stands there> | <in the language of the page>');
  }

  // 3. What the ticket does not say, and who writes and shows each value.
  const cases = [],
    values = [],
    wide = [],
    nothing = first(3, 'nothing'),
    noValue = first(3, 'noValue');
  for (const it of parts[3].filter((it) => it.cells)) {
    const c = it.cells;
    if (/^E\d+$/.test(c[0])) {
      if (c.length < 5 || !c.slice(1).every((cell) => /[\p{L}\p{N}]/u.test(cell))) bad(it.n, 'the case is not whole', FORM.case);
      else {
        const cover = coverOf(c[4]);
        proven(it.n, cover, FORM.case);
        if (!placesIn(c[3]).length) bad(it.n, 'the place that shows this case is missing', FORM.case);
        placesIn(c[3]).forEach((at) => isThere(it.n, at));
        cases.push({ id: c[0], what: tell(it.n, c[1]), how: tell(it.n, c[2]), at: c[3], cover });
      }
    } else if (/^`/.test(c[0])) {
      if (c.length !== 3 || !c.slice(1).every((cell) => LETTERS.test(cell)))
        bad(it.n, 'the value lacks who writes it or who shows it', FORM.value);
      else {
        c.slice(1).forEach((cell) => placesIn(cell).forEach((at) => isThere(it.n, at)));
        values.push(c);
        const whole = parts[3].map((row) => row.cells?.join(' ') ?? row.text ?? '').join(' ');
        for (const [, name] of c[0].matchAll(/`([^`]+)`/g))
          for (const [kind, files] of Object.entries(repo?.uses(name.trim()) ?? {})) {
            const left = files.filter((f) => !whole.includes(f.split('/').at(-1)));
            if (files.length > 40) continue; // a word of the language or of the framework
            if (left.length && files.length > 12)
              wide.push(
                `${files.length} files ${kind} \`${name}\`, too many to ask for each. Look yourself whether one is missing that matters, such as ${left.slice(0, 8).join(', ')}`,
              );
            else if (left.length)
              bad(
                it.n,
                `these files ${kind} \`${name}\` too, and part 3 does not say so: ${left.join(', ')}. Name each in the row, with when it does. The word means something else there? One line below the table: Another thing (شيء ثاني): <the files, and what it is there>`,
              );
          }
      }
    } else bad(it.n, 'it is neither a case nor a value', `${FORM.case}; ${FORM.value}`);
  }
  if (parts[3].length) {
    if (!cases.length && !nothing)
      lacks(3, 'the cases that the ticket does not name', `${FORM.case}, or Nothing: <what you looked at> (لا شيء)`);
    if (!values.length && !noValue) lacks(3, 'who writes and who shows each value that decides', FORM.value + ' (لا قيمة)');
  }

  // 4. The way of the request.
  const stops = [];
  for (const it of parts[4]) {
    const [, number, wrong, name, what] = /^(\d+)[.)]\s+(✘\uFE0F?\s*)?\*\*(.+?)\*\*\s*(.*)$/u.exec(it.text ?? '') ?? [];
    if (number) {
      if (!LETTERS.test(what)) bad(it.n, 'the stop does not say what happens there', FORM.stop);
      stops.push({ n: it.n, bad: Boolean(wrong), name: tell(it.n, name), what: tell(it.n, what), blocks: [] });
    } else if (/^\d+[.)]\s/.test(it.text ?? '')) bad(it.n, 'the stop has no name', FORM.stop);
    else if (it.block && stops.length) stops.at(-1).blocks.push(it.block);
    else if (it.text && stops.length) stops.at(-1).what += ' ' + tell(it.n, it.text);
  }
  if (parts[4].length) {
    if (stops.length < 2 || stops.length > 7) lacks(4, `2 to 7 numbered stops, it has ${stops.length}`, FORM.stop);
    else if (stops.filter((it) => it.bad).length !== 1)
      lacks(4, `✘ at exactly one stop, it has ${stops.filter((it) => it.bad).length}`, FORM.stop);
    for (const it of stops.slice(0, -1))
      if (!it.blocks.some((block) => block.name)) bad(it.n, 'the stop lacks its code with the file above it', FORM.stop);
  }

  // A rule of the project that a step starts to use brings its own conditions along.
  if (repo) {
    const told = parts[3].map((it) => it.cells?.join(' ') ?? it.text ?? '').join(' '),
      calls = (sign) => (step) =>
        step.blocks.flatMap(({ rows }) =>
          rows
            .filter((row) => (sign === '+') === (row.sign === '+'))
            .flatMap((row) => row.code.join(' ').match(/[\w$]+(?=(?:<[\w, ]+>)?\()/g) ?? []),
        ),
      old = new Set([
        ...way.flatMap(calls('-')),
        ...stops.flatMap(({ blocks }) => blocks.flatMap(({ code }) => code.flatMap((line) => line.text.match(/[\w$]+(?=\()/g) ?? []))),
      ]);
    for (const step of way)
      for (const name of new Set(calls('+')(step))) {
        const at = !old.has(name) && !told.includes(name) && repo.defines(name);
        if (at)
          bad(
            step.n,
            `this step starts to use \`${name}\`, a rule that the project has already at \`${at}\`, and part 3 does not say what it brings along. \`review uses ${name}\` prints its conditions, and who writes and shows them`,
            `a row in part 3: | \`${name}\` | each condition in it, and who writes what it reads, and when: \`${at}\` | what this place shows from now on, also for what is over or old: \`<file>:<line>\` |`,
          );
      }
  }

  // 6. The technical decision: both ways in code, with what each costs.
  const decisions = [],
    noDecision = first(6, 'noDecision');
  for (const [{ n, head }, items] of cut(parts[6]).slice(1)) {
    const rows = items.filter((it) => it.cells?.length > 3),
      small = rows.map((it) => it.cells);
    if (small.length) {
      for (const { n, cells } of rows)
        if (cells.length !== 5 || !cells.every((cell) => LETTERS.test(cell)))
          bad(n, 'a smaller decision has five cells, each with its words', FORM.small);
      decisions.push({ name: head, small });
      continue;
    }
    const ways = [],
      answers = [],
      get = (word) => items.map((it) => named(it, word)).find(Boolean),
      lead = [];
    for (const it of items) {
      const [, sign, name, count, cost] = /^([✘✔])\uFE0F?\s*\*\*(.+?)\*\*\s*(\d+)?\s*:?\s*(.*)$/u.exec(it.text ?? '') ?? [],
        [, mark, answer] = /^[-*]\s+([✘✔])\uFE0F?\s*(.*)$/u.exec(it.text ?? '') ?? [];
      if (name)
        ways.push({ good: sign === '✔', name: tell(it.n, name), count: count && Number(count), cost: tell(it.n, cost), blocks: [] });
      else if (mark) answers.push({ good: mark === '✔', words: cellsOf(answer).map((cell) => tell(it.n, cell)) });
      else if (it.block) ways.at(-1)?.blocks.push(it.block);
      else if (it.text && !['cost', 'rule', 'check'].some((word) => WORDS[word].test(it.text))) lead.push(tell(it.n, it.text));
    }
    const pair = [false, true].map((good) => ways.find((it) => it.good === good)),
      gone = [
        [pair.every((it) => it?.blocks.length && it.cost), 'the code of both ways and what each costs', FORM.way],
        [get('cost'), 'what is counted', 'Cost: <how many times do we ask the database?> (التكلفة)'],
        [get('rule'), 'the rule', 'Rule: <when this happens, do that> (القاعدة)'],
        [
          get('check') && answers.length > 1 && answers.filter((it) => it.good).length === 1 && answers.every((it) => it.words.length > 1),
          'the question to check yourself',
          FORM.check + ' (تأكد)',
        ],
      ].filter(([it]) => !it);
    for (const [, what, form] of gone) bad(n, 'the decision lacks ' + what, form);
    ['cost', 'rule', 'check'].forEach((word) => get(word) && tell(n, get(word)));
    decisions.push({ name: tell(n, head), lead, pair, cost: get('cost'), rule: get('rule'), check: get('check'), answers });
  }
  if (parts[6].length && !decisions.some((it) => it.pair) && !noDecision)
    lacks(6, 'a decision', `### <the decision>, ${FORM.way}, or No decision: <why> (لا قرار)`);

  // What holds for all of it.
  for (const it of way)
    if (!covered.has(it.number) && !outside.some((note) => note.steps.includes(it.number)))
      bad(it.n, 'no line of the ticket and no case of part 3 asks for this step. Name it there, or take it out');
  for (const { n, steps } of outside) for (const it of steps) way.some((step) => step.number === it) || bad(n, `part 5 has no step ${it}`);
  for (const it of questions) if (!asked.has(it.id)) bad(it.n, `no line of part 2 or 3 points to Q${it.id}`);
  check();
  return {
    faults: [...new Set(faults)],
    arabic,
    names: parts.map((it) => it.name),
    story,
    sections,
    cases,
    nothing,
    values,
    wide,
    noValue,
    stops,
    steps: way,
    words,
    decisions,
    noDecision,
    questions,
    outside,
  };
}
/** The plan with the words of the ticket beside their numbers, for who reads only the text. */
export const withWords = (text, { units }) =>
  text.replace(/^(\s*\|\s*)(T\d[^|]*?)(\s*\|)/gm, (all, before, cell, after) => {
    const numbers = numbersIn(cell),
      own = numbers?.map((id) => units[id - 1]?.text.replace(/\s*\n\s*/g, ' / ').replaceAll('|', '\\|') ?? '').join(' / ');
    return own ? `${before}${/^T[\dT\s,،–-]*\d/.exec(cell)[0]} ${own}${after}` : all;
  });

/** Words without marks and without the space between them, to look for a quote. */
const flat = (words) =>
  words
    .replace(/[\s"'`*_>#\\«»“”’-]+/g, ' ')
    .trim()
    .toLowerCase();
const REVIEW = {
  comment:
    '| C1 | "<words of it, copied>" | <translation> | ✔ <how it is solved now>, or ✘ <what is left>, or Info | `<file>:<line>` |, a row for each thing it asks',
  fault:
    '### 3. <who is harmed, and how>, then 2 to 5 rows | <when> | <who does what, with real words or numbers> | <what somebody sees then> |, the last cell with ✘ where it goes wrong and with ✔ in the row of how it should be, Cause: <one sentence> (السبب), Solution: <one sentence> (الحل), `<file>:<line>`, a code block with the wrong line (-) and the right one (+), each explained, then > <the comment to post, in English>',
  small: '| 5 | <translation: what goes wrong for whom> |',
};
/** Reads the text for the page of a review. `large`: the numbers of the notes that stop the merge; `rest`: those of all others. */
export function readReview(text, { comments, large, rest, repo }) {
  const { arabic, bad, lacks, tell, parts, named, cut, isThere, check, faults } = opened(text, [3], repo, 'the pull request'),
    english = (item) => {
      const quote = item?.text?.replace(/^>\s*/, '');
      if (quote && /\p{scx=Arabic}/u.test(quote)) bad(item.n, 'the comment is not in English');
      return quote;
    };
  const said = parts[1].filter((it) => it.text && !it.text.startsWith('>')).map((it) => tell(it.n, it.text)),
    opening = english(parts[1].find((it) => it.text?.startsWith('>')));
  if (!said.length) lacks(1, 'why it can be merged, or who is harmed when it is merged now');
  if (!opening) lacks(1, 'the first line of the comment on the pull request', '> <in English>');
  const points = [];
  for (const { n, cells } of parts[2].filter((it) => it.cells)) {
    const [id, quote = '', plain = '', verdict = '', place = ''] = cells,
      own = comments[/^C(\d+)$/.exec(id)?.[1] - 1],
      [, sign, how] = /^([✔✘])\uFE0F?\s*(.*)$/u.exec(verdict) ?? [],
      info = /^(?:Info|معلومة)/i.test(verdict);
    if (!own) bad(n, `there is no comment of this number: C1 to C${comments.length}`, REVIEW.comment);
    else if (!flat(quote) || !flat(own.body).includes(flat(quote)))
      bad(n, `${id} does not have these words, copy them as they are`, REVIEW.comment);
    if (!LETTERS.test(plain) || (!info && !LETTERS.test(how ?? ''))) bad(n, 'the translation or the verdict is missing', REVIEW.comment);
    if (!info && !placesIn(place).length) bad(n, 'the place that shows it is missing', REVIEW.comment);
    placesIn(place).forEach((at) => isThere(n, at));
    points.push({
      id,
      who: own?.who,
      quote: quote.replace(/^["“]|["”]$/g, ''),
      plain: tell(n, plain),
      sign,
      how: how && tell(n, how),
      info,
      place,
    });
  }
  const left = comments.filter((_, i) => !points.some((it) => it.id === 'C' + (i + 1)));
  if (left.length) lacks(2, left.map((it) => `C${comments.indexOf(it) + 1} of ${it.who}`).join(', '), REVIEW.comment);
  const found = cut(parts[3])
    .slice(1)
    .map(([{ n, head }, items]) => {
      const [, id, name = head] = /^(\d+)[.)]\s*(.*)$/.exec(head) ?? [],
        own = items.filter((it) => it.block).map((it) => it.block),
        moments = items.filter((it) => it.cells),
        shows = (sign) => moments.some(({ cells }) => cells[2]?.startsWith(sign)),
        [cause, solution] = ['cause', 'solution'].map((word) => {
          const it = items.find((one) => one.text && named(one, word));
          return it && tell(it.n, named(it, word));
        }),
        quote = english(items.find((it) => it.text?.startsWith('>')));
      for (const it of moments) it.cells.slice(0, 3).forEach((cell) => tell(it.n, cell));
      for (const it of items)
        if (it.text && !it.text.startsWith('>') && !named(it, 'cause') && !named(it, 'solution'))
          bad(it.n, 'the rows, the cause and the solution tell the fault, and no other sentence', REVIEW.fault);
      const gone = [
        [large.includes(Number(id)), `the number of a note that stands: ${large.join(', ')}`],
        [
          moments.length > 1 &&
            moments.length < 6 &&
            moments.every(({ cells }) => cells.length === 3 && cells.every((it) => /[\p{L}\p{N}]/u.test(it))),
          'the example: 2 to 5 rows of three cells',
        ],
        [shows('✘') && shows('✔'), 'a row with ✘, what they see now, and one with ✔, what they should see'],
        [
          moments.some(({ cells }) => /[\d«"“]/.test(cells.slice(1).join(' '))),
          'real words or numbers in the example: the question «5 + 2», never "the old text"',
        ],
        [cause && solution, 'its cause and its solution, one sentence each'],
        [
          own.length && own.every((block) => block.name) && own.some((block) => block.rows.some((row) => row.sign === '+')),
          'the wrong code and the right one, with the file above it',
        ],
        [quote, 'the comment to post'],
      ].filter(([it]) => !it);
      if (gone.length) bad(n, 'the fault lacks ' + gone.map(([, it]) => it).join('; '), REVIEW.fault);
      return { id: Number(id), name: tell(n, name), moments: moments.map((it) => it.cells), cause, solution, blocks: own, quote };
    });
  const open = large.filter((id) => !found.some((it) => it.id === id));
  if (open.length) lacks(3, 'note ' + open.join(', '), REVIEW.fault);
  const small = new Map(
    [...parts[4], ...parts[5]]
      .filter((it) => it.cells)
      .map(({ n, cells: [id, plain = ''] }) => [id, LETTERS.test(plain) ? tell(n, plain) : '']),
  );
  const silent = rest.filter((id) => !small.get(id));
  if (silent.length) lacks('4 or 5', silent.join(', '), REVIEW.small);
  check();
  return { faults: [...new Set(faults)], arabic, said, opening, points, found, small };
}
