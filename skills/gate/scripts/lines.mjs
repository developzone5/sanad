#!/usr/bin/env node
// lines.mjs — the task's lines file (loop.md Step 1.2), written from the ticket text as it is.
//
// 2026-11-13: the lines file was typed by hand at the start of every task (copy each ticket line, number it
// T1..Tn), and a task with no ticket also had to be told to the commit check by hand. This copies the
// ticket text, line by line, without changing a word:
//   - every non-empty line becomes `T<n>. <the line>`; a line that is only a heading mark (`#`, `##`) or a
//     list bullet keeps its words, without the mark
//   - the ticket text itself is copied next to it as ticket.md (review-brief.mjs --ticket reads it)
//   --no-ticket: the user said the task has no ticket. The text is then the user's own words, and the commit
//   check stops asking for a ticket ID on this branch: `git config branch.<branch>.sanadNoTicket true` in
//   --repo (check-commits.mjs reads it). Said once by the user, never asked again.
//
// 2026-11-19: a ticket line the user dropped was taken out by hand, every later line got a new number, and each
// check line and test quote that named a number was typed again.
//   --drop T3 --words "<the user's words>" --out <notes>/lines.md (or --notes <dir>)
//       Rewrites that one line in place as `T3. [dropped by the user: "<words>"] <the line>`. No line gets a new
//       number. Refused: no words, a line that is dropped already, the last line that is left.
//       2026-12-12 (owner, PR 2 item 5): "Accept the owner's short reply": one word ("go", "ok", "تم") is enough, when it
//       is the owner's whole newest message in the session (review F8; --transcript <log>, else --repo or the task's repo).
//       2026-12-16 (Codex review PR 113, family 28, G5): such a reply counts only as his plain YES to Sanad's own saved
//       yes/no question ("Drop T2?", notes.mjs ask-yn); a "no" or a reply to no saved question drops nothing.
//   --drop T2 --go "<the owner's go, quoted>" --out <notes>/lines.md
//       2026-11-25 (owner, test 4: a line of background had no check line and failed two checks): a sentence that is only
//       background is shown in the plan as `T2: background, no check`, and the owner's go on that plan is the words that
//       drop it: `[dropped by the user: "background, no check; the owner's go on the plan: <go>"]`. No extra question.
//       2026-12-16 (family 28): the go counts only as his yes to the question saved for the plan (ask-yn --for plan).
//       2026-12-20 (owner, 1.6.4): "Yes to all", with or without a change, is such a go for a line plan.md names.
//   --seed-check <notes>/check.md [--out <notes>/lines.md | --notes <dir>]   (or: --seed-check --notes <dir>)
//       Writes a first check file, one `- [T<n>] <the line>` per ticket line that is not dropped. Each one is then
//       rewritten as the result the change must prove. A check file that exists is never overwritten.
//
// Usage: node lines.mjs --from <ticket text file> --out <notes>/lines.md [--no-ticket --repo <path>]
//        node lines.mjs --no-ticket --repo <path>   (marks the branch only; the lines file stays as it is)
//        node lines.mjs --drop T<n> --words "<the user's words>" --out <notes>/lines.md
//        node lines.mjs --seed-check <notes>/check.md [--out <notes>/lines.md]
// Exit 0: written. 2: usage error (no such file, no line in it, --no-ticket outside a branch, a refused drop).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain, runMain } from './is-main.mjs';
import { readLines, backgroundOf, droppedOf, bindSetAside, splitOfLines, checksByLine, splitOf, normalize } from './check-ticket-lines.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `lines.mjs — the task's lines file, written from the ticket text as it is (T1..Tn), and its check file's first form.
Usage: node lines.mjs --from <ticket text file> --out <notes>/lines.md [--no-ticket --repo <path>]
       node lines.mjs --no-ticket --repo <path>   (marks the branch only; the lines file stays as it is)
       node lines.mjs --drop T<n> --words "<the user's words>" --out <notes>/lines.md
       node lines.mjs --drop T<n> --go "<the owner's go, quoted>" --out <notes>/lines.md
       node lines.mjs --seed-check <notes>/check.md [--out <notes>/lines.md]
Exit 0: written. 2: usage error (no such file, no line in it, --no-ticket outside a branch, a refused drop).
Example: node {script} --from /work/notes/shop-142/ticket.txt --out /work/notes/shop-142/lines.md`);

// 2026-12-16 (Codex review PR 113, family 23, F30): the lines of a lines file as droppedOf judges them. With `notes` (the
// notes folder) a `[set aside: PR k of N]` mark counts only when the saved split binds it (check-ticket-lines.mjs
// bindSetAside: readSplit maps that line to PR k, k is not the current PR, N is the split's PR count); any other mark is a
// live line. A bad split.json throws (readSplit), never read as "no split". No `notes`: the marks as written, as before.
const judgedLines = (text, notes) => (notes === undefined ? readLines(text) : bindSetAside(readLines(text), splitOfLines(path.join(notes, 'lines.md'))));
import { ticketIdsIn } from './check-commits.mjs';

// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const word = (p) => { const v = String(p).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };

// The ticket's lines, in order: one per sentence, a heading or bullet mark taken off, the words untouched.
// 2026-11-25 (owner, run 3): a ticket sentence wrapped over four lines became T2 to T4, each cut mid-sentence. A line
// break inside a paragraph is no longer a new line: the paragraph is read as sentences. A heading, a bullet or a numbered
// item, a blank line, a table row and a fenced code line still end a line; a sentence ends at . ! ? … or ؟ (closing quotes
// and brackets kept with it) before a space and a capital letter, a digit, an opening quote or a letter with no case
// (Arabic). After a short abbreviation (e.g., i.e., etc., vs., Dr.) or a one-letter initial it does not end. A one-letter
// word is an initial only at the start, after a capitalized word or after another initial ("John F. Kennedy", "J. R.");
// after a small word ("group A. Show") it ends the sentence.
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|Mr|Mrs|Ms|Dr|St|No)\.$/i;
function endsWithInitial(head) {
  if (!/(?:^|[\s(])[A-Za-z]\.$/.test(head)) return false;
  const before = head.replace(/[A-Za-z]\.$/, '').trimEnd().split(/[\s(]+/).pop() || '';
  return !before || /^\p{Lu}/u.test(before) || /^[A-Za-z]\.$/.test(before);
}
export function sentencesOf(paragraph) {
  const text = String(paragraph).replace(/\s+/g, ' ').trim();
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/[.!?…؟]+["'”’»)\]]*(?= (?=[\p{Lu}\p{Lo}\p{N}"'“‘«(\[]))/gu)) {
    const end = m.index + m[0].length;
    // A numbered item's own number (`1. Press Next`) is no sentence.
    if (ABBREVIATION.test(text.slice(from, m.index + 1)) || endsWithInitial(text.slice(from, m.index + 1)) || /^\d+\.$/.test(text.slice(from, m.index + 1).trim())) continue;
    // Inside an open double quote (a quoted message of two sentences) the sentence goes on.
    if ((text.slice(from, end).match(/["“”]/g) || []).length % 2) continue;
    out.push(text.slice(from, end).trim());
    from = end;
  }
  out.push(text.slice(from).trim());
  return out.filter(Boolean);
}
export function ticketLines(text) {
  return ticketParts(text).map((p) => p.text);
}

// 2026-12-20 (owner, 1.6.4 item 5): "Short ticket list. Headings, story, problem and background lines are left out on their
// own, with no yes needed. The plan shows only lines that need work." Each line of the ticket with its kind: '' (a line
// that may need work), or one of check-ticket-lines.mjs LEFT_OUT_KINDS:
//   heading     a heading line (# … / h2. … / a bold line alone / a section name alone such as "Background:"), the ticket's
//               title, or a heading by its shape (1.6.5, the rule is above ALLOWS);
//   story       a user story ("As a <role>, I want …", "بصفتي …"), or any line under a Story heading;
//   problem     a line under a Problem heading, or one that starts "Problem:";
//   background  a line under a Background, Context, Motivation or Why heading, or one that starts with such a label.
// A heading of any other name (Requirements, Acceptance criteria, Expected, …) ends such a section; its lines may need work.
// lines.mjs writes the marks into lines.md (renderLines); the words of every line stay as the ticket has them.
// 2026-12-20 (Codex attack on PR 118): real requirements were left out. Only the plain certain case is left out now: prose
// under one of these headings. A list item, a table row, a code line, a line that says what must be so (REQUIRES), and all
// under a line that ends with ":" ("Acceptance criteria:") stay. Description, Overview and Summary are not on the owner's
// list, and often hold the requirements: their lines stay.
const SECTION_NAMES = [
  ['story', /^(?:(?:the\s+)?(?:user\s+)?stor(?:y|ies)|قصة(?:\s+المستخدم)?|القصة)$/i],
  ['problem', /^(?:(?:the\s+)?problem(?:\s+statement)?|المشكلة|مشكلة)$/i],
  ['background', /^(?:background|context|motivation|why|the\s+why|الخلفية|خلفية|السياق|الدافع)$/i],
];
// A section name with no mark of a heading that holds requirements ("Acceptance criteria" alone on its line).
const LIVE_NAMES = /^(?:acceptance\s+criteria|(?:functional\s+)?requirements?|expected(?:\s+(?:results?|behaviou?r))?|scope|tasks?|to\s*do|definition\s+of\s+done|معايير\s+القبول|المتطلبات|المطلوب|المتوقع|النتيجة\s+المتوقعة)$/i;
const LIVE_LABEL = /(?<![\p{L}\p{N}])(?:acceptance\s+criteria|(?:functional\s+)?requirements?|expected(?:\s+(?:results?|behaviou?r))?|definition\s+of\s+done|معايير\s+القبول|المتطلبات|المطلوب|المتوقع|النتيجة\s+المتوقعة)\s*[*_]*\s*[:：]/iu;
const REQUIRES =/\b(?:must|shall|should|needs?\s+to|has\s+to|have\s+to|required?)\b|(?<!\p{L})(?:يجب|ينبغي|لازم|يلزم|المطلوب)(?!\p{L})/iu;
const plainHead = (l) => l.replace(/^(?:#{1,6}\s+|h[1-6]\.\s+)/i, '').replace(/^\*\*(.+)\*\*$/, '$1').replace(/^__(.+)__$/, '$1').replace(/\s*[:：]\s*$/, '').trim();
const sectionOf = (head) => (SECTION_NAMES.find(([, re]) => re.test(head)) || [''])[0];
const STORY_LINE = /^(?:as\s+an?\s+.+?,?\s+i\s+(?:want|need|would\s+like|wish)\b|بصفتي(?!\p{L}).*(?<!\p{L})(?:أريد|اريد|أود|أرغب|أحتاج)(?!\p{L}))/iu;
const LABEL_LINE = /^(?:\*\*)?([^:*]{2,30}?)(?:\*\*)?\s*[:：]\s*\S/;
// 2026-12-22 (owner, 1.6.5): "Read headings by shape, not only by name: the first line when it starts with the ticket's own ID
// is the title; a short line alone … directly followed by a list or a paragraph is a heading, in English and Arabic. Keep
// every protection there is now". A heading left out is a line nobody proves, so only the certain shape counts; every other
// line stays a ticket line:
//   title    the first line: a ticket ID (ticketIdsIn), then nothing, a separator, or a word that does not start small
//            ("LRK-825 hides the menu" is a sentence); not indented; no end mark; a blank line, a list or a named heading under
//            it. It stays when the ticket holds no other line to prove than the steps that lead to the fault.
//   heading  at most 40 characters, not indented, a blank line or nothing before it, a list item or a full sentence right
//            under it (a row of short lines with no stops is a list with no marks), and words that name a part of a ticket.
//            English: every word starts with a capital ("Main Idea"), as "Main idea" may be a sentence cut short.
// ALLOWS: a word that says what may, or may not, be so; it keeps a title and a heading.
// 2026-12-22 (second read of 1.6.5): "`Encrypt Backups` followed directly by `- Retain copies for 30 days.` loses the
// encryption requirement." A list of the words that may be an act can never be whole, in English or Arabic ("التشفير الكامل").
// Now the words must show that the line names a part of a ticket: PART_EN or PART_AR, with a plain word of kind or of who
// before it (in Arabic after it), and one more such name after "and" or one word after "of". Any other short line stays.
const ALLOWS = /\b(?:can|cannot|could|may|might|will|would|ought|only|not|non|no|none|nor|never|without|except|unless|always|\w+n['’]t)\b|(?<!\p{L})[وف]?(?:يجب|ينبغي|يلزم|لازم|يمكن\p{L}*|يستطيع\p{L}*|يسمح|يمنع|ال(?:ا|مطلوب|لازم)|(?:ال)?(?:ممنوع|مسموح|واجب|ضروري|إلزامي|الزامي|إجباري|اجباري|اختياري)ة?|لا|لن|لم|ليس|ليست|غير|فقط|حصرا|دون|بدون|عدم|إلا|أبدا|دائما)(?!\p{L})/iu;
const KIND_EN = '(?:(?:main|key|core|general|overall|additional|other|technical|functional|business|current|proposed|desired|suggested) )?';
const TOPIC_EN = '(?:ideas?|goals?|objectives?|aims?|purposes?|flows?|journeys?|story|stories|scenarios?|steps?|rules?|requirements?|assumptions?|constraints?|risks?'
  + '|(?:user|reader|customer|student|teacher|admin|member|visitor) (?:goals?|flows?|journeys?|story|stories|scenarios?|requirements?))';
const PART_EN = `${KIND_EN}(?:${TOPIC_EN}|notes?|details?|examples?|questions?|references?|overview|summary|description|introduction|background|context|motivation|approach|solution|proposal|scope|problems?|issues?)`;
// "of" only after a topic: "Summary of Fees" may be a part of the page.
const NAMES_PART_EN = new RegExp(`^(?:the )?(?:${PART_EN}(?: (?:and|&) ${PART_EN})?|${KIND_EN}${TOPIC_EN} of (?:the )?[a-z]+)$`, 'i');
const PART_AR = '(?:الفكرة|الأفكار|الهدف|الأهداف|الاهداف|الغرض|الخطوات|القواعد|القصة|السيناريو|السيناريوهات|الملاحظات|التفاصيل|الأمثلة|الامثلة|الأسئلة|الاسئلة|الملخص|الوصف|المقدمة|النطاق|الحل|المخاطر|الافتراضات)'
  + '(?: (?:الرئيسية|الرئيسي|الأساسية|الأساسي|الاساسية|الاساسي|العامة|العام|الإضافية|الاضافية|الفنية|التقنية|الحالية|الحالي|المقترحة|المقترح))?';
const NAMES_PART_AR = new RegExp(`^${PART_AR}(?: و(?:${PART_AR}|النتائج))?$`);
const LIST_ITEM = /^(?:[-*•+]|\d+[.)])\s+/;
const ENDS_SENTENCE = /[.!?…؟]["'”’»)\]]*$/;
const TITLE_LINE = /^\[?([A-Z][A-Z0-9]+-\d+)\]?(?:$|\s*[-–—:|]\s*\S|\s+(?![\p{Ll}\s]))/u;
const STEPS_NAME = /^(?:(?:the\s+)?steps|(?:steps|how)\s+to\s+reproduce|(?:ال)?خطوات)$/i;
// Arabic vowel signs and the stretch letter are no part of the word that is looked for.
const bare = (l) => l.replace(/[\p{M}ـ]/gu, '');
const says = (l) => REQUIRES.test(bare(l)) || ALLOWS.test(bare(l));
/** A heading by its mark or its name: a # line, a Jira h2. line, a bold line alone, or a section name alone ("Background:"). */
function headingLine(l) {
  const name = plainHead(l);
  return /^(?:#{1,6}\s+|h[1-6]\.\s+)/i.test(l) || (/^(?:\*\*[^*]+\*\*|__[^_]+__)\s*[:：]?$/.test(l) && !/[.!?؟]$/.test(name)) || Boolean((sectionOf(name) || LIVE_NAMES.test(name)) && /^[^.!?؟]{1,40}[:：]?$/.test(l));
}
/** Whether a line may be a heading by its form: short, and every word with a capital (Arabic: with the article). */
function headingForm(l) {
  const words = l.split(/\s+/);
  return [...l].length <= 40 && (words.every((w) => /^و?ال[ء-غف-ي]{2,}$/.test(w))
    || (/^[A-Z]/.test(l) && words.every((w) => /^(?:[A-Z][a-z]*|[A-Z]+|and|of|the|&)$/.test(w))));
}
// 2026-12-22 (third read of 1.6.5): "LIB-12: Encrypt Backups", then `User Feedback` over a user story, left only
// `User Feedback` to prove: a heading of a name nobody listed stays a line, and it was taken for the proof that the ticket
// has another requirement than its title. A line that may be a heading is no such proof, whatever stands under it.
/** Whether a line may be a heading or a label, so that it shows no requirement: short, no end mark, no word that says what must or may be so. */
const mayBeHeading = (l) => [...l].length <= 40 && !ENDS_SENTENCE.test(l) && !says(l) && !LIVE_LABEL.test(l);
/** Whether such a line names a part of a ticket: only then is it left out. */
function namesPart(l) {
  const name = l.replace(/\s+/g, ' ');
  return !says(l) && (NAMES_PART_AR.test(name) || NAMES_PART_EN.test(name));
}
export function ticketParts(text) {
  const out = [];
  // `fence`: inside a code block, where every line may need work and none is a heading (second read of PR 118).
  let para = [], section = '', item = false, fence = false;
  // `title`: the ticket's title, left out while `proves` finds a line that is certain to be one to prove: no step to the
  // fault (`steps`: the list under a Steps line), and no line that may be a heading (mayBeHeading), unless it is a bullet or
  // stands under a heading that holds requirements (`wanted`). `lead`: a line that ends with ":" was read and no marked or
  // named heading since, so a short line may be one of the things it leads into ("The form has these fields:").
  let title = null, proves = false, steps = false, lead = false, wanted = false;
  const push = (t, kind, step = false, bullet = false) => { out.push({ text: t, kind }); if (!kind && !step && (bullet || wanted || !mayBeHeading(t))) proves = true; };
  // Third read of PR 118: a list item stays, also in a user story's words ("+ As an admin, I want to export invoices."
  // under Acceptance criteria), and so does a sentence labelled "Expected:" inside a background paragraph.
  const kindOf = (t) => {
    if (fence || REQUIRES.test(t) || item) return '';
    const label = LABEL_LINE.exec(t);
    // Last read: a label anywhere in the sentence, bold too ("The old screen is slow. **Expected:** Hide Delete." is one
    // sentence, as no space and capital follow the stop).
    if ((label && LIVE_NAMES.test(label[1].trim())) || LIVE_LABEL.test(t)) return '';
    if (STORY_LINE.test(t)) return 'story';
    if (section) return section;
    return label ? sectionOf(label[1].trim()) : '';
  };
  const flush = () => { if (para.length) for (const s of sentencesOf(para.join(' '))) push(s, kindOf(s), steps && (item || STEPS_NAME.test(plainHead(s))), item && !/^\d+[.)]\s/.test(s)); para = []; item = false; };
  const raws = String(text).replace(/^\uFEFF/, '').split(/\r?\n/), rows = raws.map((raw) => raw.trim());
  const size = (l) => [...l].length;
  // Whether row i is the ticket's title, or a heading by its shape (the rule is above ALLOWS). The next row never belongs to
  // the same sentence: a line cut in the middle keeps its rest.
  const isTitle = (i) => {
    const l = rows[i], next = rows[i + 1], id = TITLE_LINE.exec(l);
    // 2026-12-22 (second read of 1.6.5): four spaces and `LIB-12: false` is a code line, and it was left out as the title.
    if (/^\s/.test(raws[i])) return false;
    if (!id || !ticketIdsIn(id[1]).length || says(l) || LIVE_LABEL.test(l) || ENDS_SENTENCE.test(l) || sentencesOf(l).length !== 1) return false;
    return !next || LIST_ITEM.test(next) || headingLine(next);
  };
  const hasHeadingShape = (i) => {
    const next = rows[i + 1];
    if (lead || !next || (i > 0 && rows[i - 1]) || /^\s/.test(raws[i]) || !headingForm(rows[i])) return false;
    if (LIST_ITEM.test(next)) return true;
    if (headingLine(next) || /^(?:\p{Ll}|\||```|~~~)/u.test(next)) return false;
    let end = i + 1;
    while (rows[end + 1]) end++;
    return ENDS_SENTENCE.test(next) || (size(next) >= 50 && ENDS_SENTENCE.test(rows[end]));
  };
  // The wrap width: the longest line of prose (not a heading, a table row or a code fence).
  const width = Math.max(0, ...rows.filter((l) => l && !/^(?:#{1,6}\s|\||```|~~~)/.test(l)).map(size));
  let last = '';
  for (const [i, l] of rows.entries()) {
    if (!l) { flush(); continue; }
    const name = plainHead(l);
    if (!fence && headingLine(l)) {
      // 2026-12-22 (second read of 1.6.5, the same fault as the title's): a line indented by four spaces or a tab is code
      // ("    # 5 rows per page"). It ends the section above it, but it is never left out and starts no left-out section.
      const code = /^(?: {4}| {0,3}\t)/.test(raws[i]);
      flush(); section = code ? '' : sectionOf(name); steps = STEPS_NAME.test(name); lead = false; wanted = false;
      push(l.replace(/^#{1,6}\s+/, '').trim(), code || (REQUIRES.test(name) && !LIVE_NAMES.test(name)) ? '' : 'heading');
      wanted = !code && LIVE_NAMES.test(name);
      continue;
    }
    if (!out.length && !para.length && isTitle(i)) { push(sentencesOf(l)[0], 'heading'); title = out[0]; continue; }
    // Such a line ends the section above it, as any heading of another name does. It is left out only when it names a part.
    if (!fence && hasHeadingShape(i)) {
      flush(); section = ''; wanted = false;
      if (namesPart(l)) { steps = STEPS_NAME.test(name); push(l.replace(/\s+/g, ' '), 'heading'); continue; }
    }
    // Third read: a fence closes only with the same sign, at least as long, and nothing after it ("```js" inside "````" is text).
    const mark = /^(`{3,}|~{3,})(.*)$/.exec(l);
    if (l[0] === '|' || mark) {
      flush();
      if (mark && !fence) fence = mark[1];
      else if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = false;
      push(l, '');
      continue;
    }
    // "Expected: hide the button" under a Background heading: its label names a section that holds requirements.
    const label = LABEL_LINE.exec(l), live = Boolean(label && LIVE_NAMES.test(label[1].trim()));
    // A line with no stop goes on the one before it when it starts with a small letter, or when the line before was
    // wrapped: at least 50 characters and at least 80% of the wrap width. Arabic has no small letters, so the length
    // is its sign. A short title ("Fix the title") still stands alone.
    const wrapped = size(last) >= 50 && size(last) >= 0.8 * width;
    if (LIST_ITEM.test(l)) { flush(); para.push(l.replace(/^[-*•+]\s+/, '').trim()); item = true; }
    else if (para.length && !live && (/^\p{Ll}/u.test(l) || wrapped)) para.push(l);
    // A line that ends with ":" leads into what follows it: the section above it is over.
    else { flush(); if (live || /[:：]$/.test(l)) section = ''; steps = STEPS_NAME.test(name); para.push(l); }
    if (/[:：]$/.test(l) && !STEPS_NAME.test(name)) lead = true;
    last = l;
    // Review (2026-11-25): a line that ends with . ! ? … or ؟ (closing quotes and brackets after it) ends its sentence,
    // whatever word stands before it ("Part A.", "etc."): only a line broken mid-sentence joins the next one.
    if (ENDS_SENTENCE.test(l)) flush();
  }
  flush();
  if (title && !proves) title.kind = '';
  // The same with no title: beside a line that only may be a heading, or steps, a user story is what the ticket asks for.
  else if (!proves && out.some((p) => !p.kind)) for (const p of out) if (p.kind === 'story') p.kind = '';
  return out.filter((p) => p.text);
}

/** The kinds of the lines to mark: every left-out kind as it is, or none when it would leave no line that may need work. */
export function leftOutKinds(parts) {
  return parts.some((p) => !p.kind) ? parts.map((p) => p.kind) : parts.map(() => '');
}

export function renderLines(lines, { noTicket = false, date = new Date(), kinds = [] } = {}) {
  const day = date.toISOString().slice(0, 10);
  const head = noTicket ? `# Lines (no ticket: the user's own words, ${day})` : `# Lines (the ticket, verbatim, ${day})`;
  // 1.6.4 item 5: a heading, story, problem or background line is marked in place, its number and words kept.
  // A ticket line that itself starts with one of Sanad's marks gets a \ before it: the ticket's text never leaves out a line.
  const own = (l) => String(l).replace(/^(?=\[(?:left out on its own|dropped by the user|set aside)\s*:)/i, '\\');
  return [head, '', ...lines.map((l, i) => `T${i + 1}. ${kinds[i] ? `[left out on its own: ${kinds[i]}] ` : ''}${own(l)}`), ''].join('\n');
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// Marks the current branch of `repo` as a task without a ticket; returns the branch name.
export function markNoTicket(repo) {
  let branch = '';
  try { branch = git(repo, ['symbolic-ref', '--short', '-q', 'HEAD']); } catch { /* detached */ }
  if (!branch) throw new Error(`--no-ticket needs a branch checked out in ${repo} (HEAD is detached)`);
  git(repo, ['config', `branch.${branch}.sanadNoTicket`, 'true']);
  return branch;
}

// The lines file with line T<n> marked as dropped by the user, in place: { text, n, words }. Every other byte of
// the file stays, so T4 is still T4. Throws with the reason when the drop is refused.
export function dropLine(text, which, words, notes) {
  const m = /^T(\d+)$/i.exec(String(which || '').trim());
  if (!m) throw new Error('--drop needs one line number, e.g. --drop T3');
  const n = Number(m[1]);
  // The user's words on one line; `"]` would end the mark early, so it gets a space.
  const said = String(words === undefined || words === true ? '' : words).replace(/\s+/g, ' ').replace(/"\]/g, '" ]').trim();
  // A next option read as the words (`--words --out x`) is no words.
  if (!said || said.startsWith('--')) throw new Error(`--drop needs --words "<the user's words>": only the user drops a ticket line`);
  const rows = String(text).split('\n');
  // The file's lines that count, in the order readLines numbers them.
  const at = rows.map((row, i) => ({ row: row.replace(/\r$/, ''), i })).filter(({ row }) => row.trim() && !row.trim().startsWith('#'));
  const all = judgedLines(text, notes);
  if (at.length !== all.length) throw new Error('the lines file cannot be read line by line: write it again with --from');
  if (n < 1 || n > at.length) throw new Error(`T${n} is not in the lines file (it has T1..T${at.length})`);
  const target = at[n - 1];
  const numbered = new RegExp(`^(\\s*T${n}[.:]\\s+)(.*)$`, 'i').exec(target.row);
  if (!numbered) throw new Error(`line ${n} of the lines file does not start with "T${n}.": the file is not numbered in order, write it again with --from`);
  if (droppedOf(all[n - 1])) throw new Error(`T${n} is dropped already`);
  if (all.filter((l) => !droppedOf(l)).length === 1) throw new Error(`T${n} is the last ticket line left: a task with no line has nothing to prove`);
  rows[target.i] = `${numbered[1]}[dropped by the user: "${said}"] ${numbered[2].trim()}` + (rows[target.i].endsWith('\r') ? '\r' : '');
  return { text: rows.join('\n'), n, words: said };
}

// A first check file: one line per ticket line that is not dropped, each naming its own T number.
export function seedCheck(linesText, { date = new Date(), notes } = {}) {
  const live = judgedLines(linesText, notes).map((l, i) => ({ n: i + 1, l })).filter(({ l }) => !droppedOf(l));
  const lines = live.map(({ n, l }) => `- [T${n}] ${l.replace(/^T\d+:\s*/i, '')}`);
  return { count: lines.length, numbers: live.map((x) => x.n), text: [`# Check lines (seeded from the ticket lines, ${date.toISOString().slice(0, 10)}): rewrite each as the result the change must prove`, '', ...lines, ''].join('\n') };
}

// The owner's go on the plan (--go). 2026-12-13 (owner, PR 110 go words): "accept only a short fixed list of clear
// approvals as the owner's whole message, in English and Arabic. Any other wording is 'not sure': ask once more." The
// free-sentence reader (no words, unsure words, objections, questions; Codex re-checks F5, N11, F8, F2, F11) is gone:
// each round found a sentence it read the wrong way. The whole quoted go, trimmed, with case and end marks (. ! ،)
// ignored, must equal one entry. The dropped line's number plays no part. Anything else is "not sure", never a no.
export const GO_APPROVALS = Object.freeze(['yes', 'go', 'go ahead', 'approve', 'approved', 'ok', 'okay', 'نعم', 'موافق', 'تم', 'تمام', 'اعتمد']);
// 2026-12-22 (owner, 1.6.5 item R): his usual Arabic yes words, the same list as notes.mjs YES_ARABIC (why it stands apart is
// written there; a test keeps the two equal).
export const GO_ARABIC = Object.freeze(['اوك', 'أوك', 'اوكي', 'ايه', 'إيه', 'ايوا', 'أيوه', 'يس', 'نعم ابدا', 'نعم كمل', 'تمام ابدا', 'موافق ابدا']);
/** True only when the owner's whole quoted go is one entry of GO_APPROVALS or GO_ARABIC (case, spaces and end marks . ! ، aside). */
export function goApproves(go) {
  const said = String(go ?? '').replace(/\s+/g, ' ').trim().replace(/[\s.!،]+$/u, '').toLowerCase();
  return GO_APPROVALS.includes(said) || GO_ARABIC.includes(said);
}
// 2026-12-13 (Codex re-check r2, PR 110 F2): an unquoted `--go اعتمد مع إبقاء T2` handed the check its first word only, and
// T2 was dropped. With --drop, every argument is an option or the one value after it; any other word is part of the
// owner's message. The value options of --drop, and the words of no option (the strays) in argv.
const DROP_VALUES = ['--drop', '--go', '--words', '--out', '--lines', '--notes', '--repo', '--transcript'];
function straysOf(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (DROP_VALUES.includes(a)) { if (argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith('--')) i++; continue; }
    if (!a.startsWith('--')) out.push(a);
  }
  return out;
}

// 2026-12-20 (owner): whether a "Yes to all", or a yes with a change, also drops line `which` (T<n>): the plan beside the lines
// file names it as "background, no check", and the change is not about a ticket line: it names no T number, no word for the
// ticket's lines, and no word of four letters or more that the line itself holds ("keep the old menu").
const ABOUT_LINES = /\bT\d+\b|\b(?:background|lines?|ticket|sentences?|keep|kept|leave|left|drop(?:ped|s)?)\b|خلفية|سطر|أسطر|سطور|تذكرة|اترك|أبق|ابق/iu;
/** True when a change typed with a yes may be about line n of the lines file `text` (so that yes drops nothing). */
function changeAboutLine(change, text, n) {
  if (ABOUT_LINES.test(change)) return true;
  const words = (s) => String(s).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [];
  const own = new Set(words(readLines(text)[n - 1]));
  return words(change).some((w) => own.has(w));
}
async function yesDrops(go, which, text, folder) {
  const { leadingYes } = await import('./notes.mjs');
  const lead = leadingYes(go), n = Number((/^T(\d+)$/i.exec(String(which || '').trim()) || [])[1]);
  if (!lead || !n || changeAboutLine(lead.change, text, n)) return false;
  // Third read of PR 118: only a line the plan itself says the yes leaves out, as plan-stop.mjs ticketCover reads it: named in
  // plan.md as background AND with no check line of its own in check.md (a line with its own check is shown as work).
  let plan = null;
  try { plan = fs.readFileSync(path.join(folder, 'plan.md'), 'utf8'); } catch { return false; }
  return backgroundOf(plan).has(n) && ownCheck(text, n, folder) === false;
}
// Whether line n of the lines file `text` has a check line of its own in check.md beside it (one that says more than the
// ticket's words, as plan-stop.mjs ticketCover reads it): such a line is shown in the plan as work. null: check.md or the
// split cannot be read. Last read of PR 118: a plain "yes" go dropped such a line too.
function ownCheck(text, n, folder) {
  let check = '';
  try { check = fs.readFileSync(path.join(folder, 'check.md'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return null; }
  let by;
  try { by = checksByLine(check, splitOf(folder)); } catch { return null; }
  const line = String(readLines(text)[n - 1] || '').replace(/^T\d+\s*[:.]\s*/i, '').replace(/\s+/g, ' ').trim();
  const said = [line, line.replace(/^(?:\[[^\]]+\]\s*)+/, '')].map(normalize);
  return (by.get(n) || []).some((how) => !said.includes(normalize(how)));
}

async function main(argv) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const from = opt('--from'), out = opt('--out'), noTicket = argv.includes('--no-ticket'), repo = opt('--repo');
  const notes = opt('--notes');
  if (argv.includes('--drop') || argv.includes('--seed-check')) {
    if (from) throw new Error('--drop and --seed-check change an existing notes folder: no --from');
    if (argv.includes('--drop') && argv.includes('--seed-check')) throw new Error('give --drop or --seed-check, not both');
    // --seed-check <file>, or --seed-check alone with --notes <dir> (or --out <lines.md>): check.md of that folder.
    const named = argv.includes('--seed-check') && opt('--seed-check') && !opt('--seed-check').startsWith('--') ? opt('--seed-check') : '';
    const file = out || opt('--lines') || (notes ? path.join(notes, 'lines.md') : named ? path.join(path.dirname(path.resolve(named)), 'lines.md') : '');
    if (!file) throw new Error('give the lines file: --out <notes>/lines.md or --notes <dir>');
    if (!fs.existsSync(file)) throw new Error('no such lines file: ' + file);
    const text = fs.readFileSync(file, 'utf8');
    const seed = argv.includes('--seed-check') ? named || path.join(notes || path.dirname(path.resolve(file)), 'check.md') : '';
    if (seed) {
      const made = seedCheck(text, { notes: path.dirname(path.resolve(file)) });
      if (!made.count) throw new Error(`${file} has no ticket line left to check`);
      // Written only when it does not exist: a check file the author has worked on is never replaced.
      try { fs.writeFileSync(path.resolve(seed), made.text, { flag: 'wx' }); }
      catch (error) { if (error.code === 'EEXIST') throw new Error(`${seed} exists: it is not overwritten`); throw error; }
      process.stdout.write(`CHECK LINES: ${made.count} seeded (${made.numbers.map((n) => 'T' + n).join(', ')}) — ${path.resolve(seed)}; rewrite each as the result the change must prove\n`);
      return;
    }
    const go = argv.includes('--go') ? String(opt('--go') ?? '').replace(/\s+/g, ' ').trim() : null;
    if (go !== null && argv.includes('--words')) throw new Error('give --words or --go, not both');
    if (go !== null && (!go || go.startsWith('--'))) throw new Error("--go needs the owner's go on the plan, quoted");
    // 2026-12-13 (Codex re-check r2, PR 110 F2): a word outside the quotes is part of the owner's message. With --go it
    // makes the go "not sure" (ask once more); with --words the owner's words are one quoted argument. Nothing is dropped.
    const strays = straysOf(argv);
    if (strays.length && go !== null) throw new Error(`--go "${go}" with the words ${strays.map((s) => `"${s}"`).join(' ')} outside the quotes: not sure — ask the owner once more, with a plain yes (${GO_APPROVALS.join(', ')}). Only one of these as the owner's whole message, quoted as one --go, closes a background sentence; nothing was dropped`);
    if (strays.length) throw new Error(`the words ${strays.map((s) => `"${s}"`).join(' ')} belong to no option: give the owner's words as one quoted --words "<the owner's words>"; nothing was dropped`);
    // Review (2026-11-25): `--go "No."` closed a ticket line. 2026-12-13 (owner, PR 110 go words): only a plain approval
    // from GO_APPROVALS, as the whole go, closes it; any other wording is "not sure" (not a no): nothing is written.
    // 2026-12-20 (owner, from the live try of 1.6.4): "when the plan says "your yes leaves them out", a "Yes to all" reply,
    // with or without a change, also drops those lines." Which rule wins: this one over "only a plain approval" above, for a
    // line plan.md names as background; a change that may be about the line itself is "not sure", as before (yesDrops).
    if (go !== null && !goApproves(go) && !(await yesDrops(go, opt('--drop'), text, path.dirname(path.resolve(file))))) throw new Error(`--go "${go}": not sure — ask the owner once more, with a plain yes (${GO_APPROVALS.join(', ')}). Only one of these as his whole message closes a background sentence; nothing was dropped`);
    // Review F8 (2026-12-12), 2026-12-16 (Codex review PR 113, family 28): --words of any length count only as the owner's
    // exact plain yes to Sanad's question saved for THIS line (ask-yn --for "drop-line T<n>"), the --go to the one saved for
    // the plan (--for plan), in the session of --transcript, --repo or the notes folder's task; the line is checked first.
    if (go !== null) {
      const n = Number((/^T(\d+)$/i.exec(String(opt('--drop') || '').trim()) || [])[1]), own = n ? ownCheck(text, n, path.dirname(path.resolve(file))) : false;
      if (own !== false) throw new Error(`--go "${go}" does not leave out T${n}: ${own ? 'it has a check line of its own in check.md, so the plan shows it as work' : 'check.md or the split beside it cannot be read'}; nothing was dropped`);
    }
    const dropped = dropLine(text, opt('--drop'), go !== null ? `background, no check; the owner's go on the plan: ${go}` : opt('--words'), path.dirname(path.resolve(file)));
    const reply = go !== null ? go : typeof opt('--words') === 'string' && !opt('--words').startsWith('--') ? opt('--words') : null;
    if (reply !== null) {
      const { shortWordsRefusal, leadingYes } = await import('./notes.mjs');
      // Third read of PR 118: "Yes, keep T2." to "Drop T2?" dropped T2. A yes whose change may be about this line drops nothing.
      const lead = go === null ? leadingYes(reply) : null;
      if (lead && lead.change && changeAboutLine(lead.change, text, dropped.n)) throw new Error(`--drop not written: "${String(reply).replace(/\s+/g, ' ').trim()}" is a yes with a change that may be about T${dropped.n} itself: not sure — ask the owner once more, with a question he can answer with one plain yes`);
      const why = shortWordsRefusal(reply, { typed: true, saidAfter: go !== null, for: go !== null ? 'plan' : `drop-line T${dropped.n}`, transcript: opt('--transcript'), repo: repo ? path.resolve(repo) : undefined, notes: notes ? path.resolve(notes) : path.dirname(path.resolve(file)) });
      if (why) throw new Error(`--drop not written: ${why}`);
    }
    fs.writeFileSync(file, dropped.text);
    process.stdout.write(`LINES: T${dropped.n} dropped by the user: "${dropped.words}" — ${path.resolve(file)}; no line has a new number\n`);
    return;
  }
  // 2026-11-29 (owner, task 4 item 2): a task with no ticket ID is marked at the start, even after the lines file was
  // written: `--no-ticket --repo <path>` alone marks the branch and changes no file (test 5: the commit check failed later).
  if (noTicket && !from && !out) {
    if (!repo) throw new Error('--no-ticket needs --repo <path> (the branch is marked there)');
    process.stdout.write(`NO TICKET: branch ${markNoTicket(path.resolve(repo))} — the commit check asks for no ticket ID\n`);
    return;
  }
  if (!from || !out) throw new Error('give --from <ticket text file> and --out <notes>/lines.md');
  if (noTicket && !repo) throw new Error('--no-ticket needs --repo <path> (the branch is marked there)');
  if (!fs.existsSync(from)) throw new Error('no such file: ' + from);
  const text = fs.readFileSync(from, 'utf8');
  const parts = ticketParts(text), lines = parts.map((p) => p.text);
  if (!lines.length) throw new Error(`${from} has no line of text`);
  const dir = path.dirname(path.resolve(out));
  fs.mkdirSync(dir, { recursive: true });
  // 2026-12-20 (owner, 1.6.4 item 5): headings, story, problem and background lines are left out on their own, marked in
  // place; the owner is asked nothing about them. A ticket of such lines only keeps every line (nothing would be left).
  const kinds = leftOutKinds(parts);
  fs.writeFileSync(path.resolve(out), renderLines(lines, { noTicket, kinds }));
  const ticket = path.join(dir, 'ticket.md');
  if (path.resolve(from) !== path.resolve(ticket)) fs.writeFileSync(ticket, text);
  const branch = noTicket ? markNoTicket(path.resolve(repo)) : '';
  process.stdout.write(`LINES: ${lines.length} line(s) T1..T${lines.length} — ${path.resolve(out)}; ticket text in ${ticket}\n`);
  const left = kinds.map((k, i) => (k ? `T${i + 1} (${k})` : '')).filter(Boolean);
  if (left.length) process.stdout.write(`LEFT OUT ON THEIR OWN: ${left.join(', ')} — headings, story, problem and background ask no test and no check line, and the plan does not show them; the full list stays in plan-full.md\n`);
  process.stdout.write(`BACKGROUND: a sentence with nothing to prove goes in the plan as "T<n>: background, no check"; after the owner's go on that plan: node ${word(path.resolve(process.argv[1] || 'lines.mjs'))} --drop T<n> --go "<the owner's go, quoted>" --out ${word(out)}\n`);
  // No ticket ID in the text and no --no-ticket: tell the author how to mark a task that has no ticket.
  // 2026-12-11 (owner, PR 1 item 8): "a ticket ID in the commit subject only when the task started from a ticket". A text
  // with no ID asks for no ID (check-commits.mjs ticketRule), so the mark is needed only when the repository says
  // `git config sanad.ticketRequired true`.
  if (!noTicket && !ticketIdsIn(text).length && /^true$/i.test(ticketSetting(repo))) {
    const me = word(path.resolve(process.argv[1] || 'lines.mjs'));
    process.stdout.write(`NO TICKET ID: the text holds no ticket ID — if this task has no ticket, mark it now, before the first commit (git config sanad.ticketRequired is true, so the commit check asks for an ID otherwise): node ${me} --no-ticket --repo ${repo ? word(repo) : '<the repository>'}
`);
  }
  if (branch) process.stdout.write(`NO TICKET: branch ${branch} — the commit check asks for no ticket ID\n`);
}

/** `git config sanad.ticketRequired` in the repository (or the user's global setting when no repository is named); '' when unset. */
function ticketSetting(repo) {
  try {
    return execFileSync('git', ['config', '--get', 'sanad.ticketRequired'], {
      cwd: repo && fs.existsSync(repo) ? repo : process.cwd(), encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return ''; }
}

if (isMain(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), (error) => {
    process.stderr.write('LINES: ' + error.message + '\nUsage: node lines.mjs --from <ticket text file> --out <notes>/lines.md [--no-ticket --repo <path>]\n' +
      '       node lines.mjs --drop T<n> --words "<the user\'s words>" --out <notes>/lines.md\n' +
      '       node lines.mjs --drop T<n> --go "<the owner\'s go on the plan, quoted>" --out <notes>/lines.md\n' +
      '       node lines.mjs --seed-check <notes>/check.md [--out <notes>/lines.md]\n');
    process.exitCode = 2;
  });
}
