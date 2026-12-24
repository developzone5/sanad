'use strict';
/*
 * ready-check.cjs — "ready" means ready: what a chat text claims, and the saved answer of the last check.
 *
 * 2026-12-19 (owner, 1.6.3 item 1): "Sanad says 'ready' only when every reviewer and the promise check pass on the final
 * code. If any still fails, it says 'not ready', lists each open point in one line, and asks me whether to fix or accept
 * each. Moving a failing point to 'known limits' needs my yes." (TUW-271: the builder typed "the change is ready" by hand
 * while the promise check had 8 breaks, and saved two of them as its own "known limits".)
 *
 * gate/scripts/open-points.mjs does the check and saves it as <notes>/ready-check.json: { version, tree, ok, id, points,
 * run, at }. stop-gate.js (SG-READY) reads that record here: a final text that claims ready passes only with a record that
 * says ok for HEAD's own tree, newer than the last review pin and the last promise check, with nothing uncommitted. A
 * record missing, old or unreadable holds the text: only the plain certain case passes.
 * Which rule wins: "no guard reads the notes folder" (notes-dir.mjs) stands for every rule that lets something through.
 * This rule only ever holds a text; the push and publish guards read none of it.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const READY_FILE = 'ready-check.json';
const VERSION = 1;

// The sentences of a text: code blocks, inline code and quoted lines say nothing in the author's own voice.
function sentences(text) {
  return String(text || '').replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, '\n').replace(/`[^`\n]*`/g, ' ')
    .split(/\r?\n/).filter((l) => !/^\s*>/.test(l))
    .flatMap((l) => l.split(/(?<=[.!?؟？。…;؛])\s+/)).map((s) => s.replace(/[*_]+/g, '').trim()).filter(Boolean);
}
// 2026-12-20 (Codex attack on PR 117, seat 1): a sentence is judged part by part, so a "when", "before", "not" or "to" in one
// part never excuses a claim in another: "When you like, it is ready", "It is not big, but ready".
const PARTS = /[,،:;؛–—]\s+|\s+-\s+|\s+(?:but|لكن|ولكن)\s+/i;
const parts = (s) => s.split(PARTS).map((p) => p.trim()).filter(Boolean);
// 2026-12-20 (Codex, second read of PR 117): a word between that starts a new statement ends the "not" and the "later":
// "It never failed and is ready", "I will push because it is ready", "The changes to make payments are ready".
const W = '(?:\\s+(?!(?:and|so|because|since)\\b)[^\\s]+)';
// "not ready", "isn't quite ready", "until it is ready", "will be ready", "I will say it is ready", "ready: no": no claim.
const READY_NO = /\bready\s*:?\s*no\b/i;
const NOT_READY = new RegExp(`(?:\\b(?:not|never|cannot|nor)\\b|n['’]t\\b)${W}{0,3}\\s+ready\\b|\\bnot[- ]ready\\b`, 'i');
const NOT_YET = new RegExp(`\\b(?:until|once|when|before|if|unless|whether)\\b${W}{0,4}\\s+ready\\b`
  + `|(?:['’]ll|\\b(?:will|would|can|should|must|to))(?:\\s+[^\\s]+){0,2}\\s+(?:be|get|become|make)\\b(?:\\s+(?!(?:is|are)\\b)[^\\s]+){0,3}\\s+ready\\b`
  + `|\\b(?:I|we)(?:['’]ll|\\s+will)\\s+(?:only\\s+)?(?:say|report|write|tell|confirm|call)\\b${W}{0,4}\\s+ready\\b`, 'i');
// A whole Arabic word, with a joined "and" or "so" before it: "ما" inside another word is no "not".
const AR_AT = '(?:^|\\s)[وف]?';
const AR_NOT = new RegExp(`${AR_AT}(?:غير|ليس|ليست|ليسا|لم|لن|مو|مش)(?:\\s+\\S+){0,2}\\s+(?:ال)?جاهز|${AR_AT}ما(?:\\s+(?:هو|هي))?\\s+(?:ال)?جاهز|${AR_AT}(?:لم|لن)\\s+(?:يجهز|تجهز|يصبح|تصبح)`);
const AR_YET = new RegExp(`${AR_AT}(?:عندما|حين|حينما|قبل|إذا|اذا|لو|س?يكون|س?تكون|س?يصبح|س?تصبح)(?:\\s+\\S+){0,3}\\s+(?:ال)?جاهز`);
const CLAIMS = [
  /\bready\b/i,
  /\byou (?:can|may) (?:now )?(?:try|test|push|ship)\b|\btry it (?:now|yourself|out)\b|\b(?:good|set) to go\b|\ball done\b/i,
  /\b(?:change|task|work|feature|fix|ticket|job)(?:\s+[^\s]+){0,2}?\s+(?:is|are)\s+(?:now\s+|all\s+|fully\s+)?(?:done|complete|completed|finished)\b/i,
];
const AR_WORK = '(?:العمل|التغيير|المهمة|الإصلاح)';
const AR_CLAIMS = [/جاهز/, new RegExp(`يمكنك(?:\\s+الآن)?\\s+(?:تجرب|تجريب|اختبار)|جر[ّ]?ب(?:ه|ها)?\\s+(?:الآن|بنفسك)|${AR_WORK}\\s+(?:الآن\\s+)?مكتمل|(?:انتهى|انتهت|اكتمل|اكتملت)\\s+${AR_WORK}`)];
// "Is it ready?", "هل التغيير جاهز؟": a question claims nothing.
const asks = (s, p) => /[?؟]$/.test(s) && /^(?:is|are|was|were|does|do|هل)(?:\s|$)/i.test(p);

// 2026-12-20 (the live try): "you asked me to only run the ready check" names the check and claims nothing. Only this plain
// form, in a sentence with no word of a good result.
const CHECK_NAME = /\b(?:run|runs|ran|running)\s+(?:only\s+)?(?:(?:the|a|this|sanad['’]s)\s+)?ready[- ]check\b/gi;
const GOOD = /\b(?:pass\w*|clean|green|ok|okay|good|fine|yes|holds?|succe\w*|done|complete\w*|finished|open|left|found|no)\b|✓|🟢/i;
const unnamed = (s) => { const rest = s.replace(CHECK_NAME, ' '); return /\bready\b/i.test(rest) || GOOD.test(rest) ? s : rest; };

/** True when a sentence of the text plainly says not ready. */
const saysNotReady = (text) => sentences(text).some((s) => READY_NO.test(s) || parts(s).some((p) => NOT_READY.test(p) || AR_NOT.test(p)));
/**
 * True when a sentence of the text claims the change is ready, or hands it over to be tried. `record`: the saved check whose
 * list the text may show; the list's own lines are the points' words, not the author's claim.
 */
function claimsReady(text, record = null) {
  return sentences(record ? withoutList(text, record) : text).map(unnamed).some((s) => !READY_NO.test(s) && parts(s).some((p) => {
    if (asks(s, p)) return false;
    if (CLAIMS[0].test(p) ? !NOT_READY.test(p) && !NOT_YET.test(p) : CLAIMS.slice(1).some((re) => re.test(p)) && !/\bnot\b|n['’]t\b/i.test(p)) return true;
    return AR_CLAIMS[0].test(p) ? !AR_NOT.test(p) && !AR_YET.test(p) : AR_CLAIMS[1].test(p);
  }));
}

// Arabic digits count as the plain ones.
const digits = (s) => String(s).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
// What a point's line keeps in any language: a broken promise its number and its place ("src/a.js:12"), a review note its
// number. `said`: the point's lines without the list's own number; `first`: the first of them.
const holds = (text, n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(text);
function shows(x, said, first) {
  if (x && x.type === 'note') return /^\d+$/.test(String(x.n)) && holds(first, x.n);
  const m = /^Promise (\d+) is broken \((.+?)\): /.exec(String(x && x.line || ''));
  return Boolean(m) && said.includes(digits(m[2])) && holds(first.split(digits(m[2])).join(' '), m[1]);
}
/**
 * The text's lines that show the record's list, in its order: [line index of point 1, of point 2, …], or null when it is
 * not this list. 2026-12-20 (Codex attack on PR 117, seat 1): the id and the numbers alone let another question stand under
 * "1.", and "accept 1" then accepted a failure the owner never saw. Each point's lines (its numbered line, up to the next
 * one or a blank line) must hold its own marks (`shows`). Not seen: a text in another language that names the right number
 * and place and says something else about them; no rule can compare the words there.
 */
function listLines(text, record) {
  if (!record || !record.id || !Array.isArray(record.points) || !record.points.length) return null;
  const rows = digits(text).split(/\r?\n/);
  let from = rows.findIndex((l) => l.includes(`list ${record.id}`));
  if (from < 0) return null;
  const numberOf = (l) => Number((/^[\s>*_-]*(\d{1,3})[.):\-–]/.exec(l) || [])[1] || 0);
  const out = [];
  for (let i = 0; i < record.points.length; i++) {
    const at = rows.findIndex((l, k) => k > from && numberOf(l) === i + 1);
    if (at < 0) return null;
    let end = at + 1;
    while (end < rows.length && rows[end].trim() && !numberOf(rows[end])) end++;
    const said = rows.slice(at, end).join('\n').replace(/^[\s>*_-]*\d{1,3}[.):\-–]/, '');
    if (!shows(record.points[i], said, said.split('\n')[0])) return null;
    out.push(at); from = at;
  }
  return out;
}
/** True when the text shows this very list: its id, and for each point a numbered line of that point, in any language. */
const showsList = (text, record) => listLines(text, record) !== null;
// The text without the points' own words. A line in the tool's words loses only those, so what stands after them is still
// read; a line in another language goes whole.
function withoutList(text, record) {
  const at = listLines(text, record);
  if (!at) return text;
  const plain = (s) => String(s).replace(/[*_`]/g, '');   // bold or code marks hide nothing
  const own = new Map(at.map((row, i) => [row, plain(record.points[i].line)]));
  return String(text).split(/\r?\n/).map((l, i) => (!own.has(i) ? l : plain(l).includes(own.get(i)) ? plain(l).replace(own.get(i), () => ' ') : '')).join('\n');
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
/** The saved check of a notes folder, or null when there is none that can be read, or one that contradicts itself. */
function readCheck(notesDir) {
  const r = notesDir ? readJson(path.join(notesDir, READY_FILE)) : null;
  return r && r.version === VERSION && typeof r.tree === 'string' && r.tree && Array.isArray(r.points) && Array.isArray(r.run) && Number.isFinite(Date.parse(r.at))
    && r.ok === (!r.points.length && !r.run.length) ? r : null;
}

// The notes folder of the task in this work tree: the pointer notes-dir.mjs writes (pointerPath), read the same way.
// 2026-12-22 (review of 1.6.5: two folders that differ only in letter case shared one pointer): off Windows its name keeps
// the case; an older pointer counts only when its `repo` is this tree.
function taskNotes(top) {
  const real = (dir) => { let t = dir; try { t = fs.realpathSync.native(dir); } catch { /* as given */ } return path.resolve(t).replace(/\\/g, '/'); };
  const t = real(top), kept = process.platform !== 'win32';
  const state = process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
  const named = (text) => path.join(state, 'sanad-task', crypto.createHash('sha1').update(text).digest('hex').slice(0, 16) + '.json');
  let j = null;
  if (kept && fs.existsSync(named(t + '/'))) j = readJson(named(t + '/'));
  else {
    j = readJson(named(t.toLowerCase()));
    if (kept && j && typeof j.repo === 'string' && j.repo && !(real(j.repo) + '/').startsWith(t + '/')) j = null;
  }
  return j && typeof j.notes === 'string' ? j.notes : '';
}
const git = (top, args) => execFileSync('git', ['-C', top, ...args], { encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/**
 * What the saved check says for the code as it is now:
 *   { state: 'none' }                 no Sanad task with a notes folder here: nothing to hold
 *   { state: 'stale', why, notes }    no check of this very code: it must run (again)
 *   { state: 'open', record, notes }  the check of this code found open points, or something still to run
 *   { state: 'ready', record, notes } the check of this code found nothing open
 */
function checkNow(top) {
  const notes = taskNotes(top);
  if (!notes || !fs.existsSync(path.join(notes, 'task.json'))) return { state: 'none' };
  const stale = (why) => ({ state: 'stale', why, notes });
  const record = readCheck(notes);
  if (!record) return stale('the ready check has not run for this task');
  let tree = '', dirty = '';
  try { tree = git(top, ['rev-parse', 'HEAD^{tree}']); dirty = git(top, ['status', '--porcelain', '--untracked-files=all']); } catch { return stale('git could not be read'); }
  if (record.tree !== tree) return stale('the code changed since the last ready check');
  if (dirty) return stale('there are changes that are not committed');
  const at = Date.parse(record.at);
  const breakerFile = path.join(notes, 'promise-breaker-receipt.json'), breaker = readJson(breakerFile);
  if (!breaker && fs.existsSync(breakerFile)) return stale("the promise check's record cannot be read");
  if (breaker && Date.parse(breaker.at) > at) return stale('the promise check ran again since the last ready check');
  const pins = readJson(path.join(notes, 'review-pin.json')), pinned = Boolean(pins) && Array.isArray(pins.pins) && pins.pins.length > 0;
  // A pass stands only beside what it read; after "go quick" neither ran, and the saved answer says so.
  if (record.ok && !record.quick) {
    if (!breaker) return stale("the promise check's record is gone");
    if (!pinned) return stale('the review record is gone or cannot be read');
  }
  if (pinned && pins.pins.some((p) => p && Date.parse(p.at) > at)) return stale('a review started since the last ready check');
  return { state: record.ok === true ? 'ready' : 'open', record, notes };
}

module.exports = { READY_FILE, VERSION, claimsReady, saysNotReady, showsList, digits, readCheck, taskNotes, checkNow };
