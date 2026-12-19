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
const W = '(?:\\s+[^\\s]+)';
// "not ready", "isn't quite ready", "until it is ready", "will be ready", "ready: no": no claim.
const NOT_READY = new RegExp(`(?:\\b(?:not|never|cannot|nor)\\b|n['’]t\\b)${W}{0,3}\\s+ready\\b|\\bnot[- ]ready\\b|\\bready\\s*:?\\s*no\\b`, 'i');
const NOT_YET = new RegExp(`\\b(?:until|once|when|before|if|unless|whether|will|would|to)\\b${W}{0,4}\\s+(?:be\\s+)?ready\\b`, 'i');
const AR_NOT = /(?:غير|ليس|ليست|ليسا|لم|لن|مو|مش|ما)(?:\s+\S+){0,2}\s+(?:ال)?جاهز|(?:لم|لن)\s+(?:يجهز|تجهز|يصبح|تصبح)/;
const AR_YET = /(?:عندما|حين|حينما|قبل|إذا|اذا|إن|لو|حتى|سيكون|ستكون|يكون|تكون)(?:\s+\S+){0,3}\s+(?:ال)?جاهز/;
const CLAIMS = [
  /\bready\b/i,
  /\byou (?:can|may) (?:now )?(?:try|test)\b|\btry it (?:now|yourself|out)\b/i,
  /\b(?:change|task|work|feature|fix|ticket|job)\s+(?:is|are)\s+(?:now\s+|all\s+|fully\s+)?(?:done|complete|completed|finished)\b/i,
];
const AR_CLAIMS = [/جاهز/, /يمكنك(?:\s+الآن)?\s+(?:تجربة|تجريب|اختبار)|جر[ّ]?ب(?:ه|ها)?\s+(?:الآن|بنفسك)/];

/** True when a sentence of the text plainly says not ready. */
const saysNotReady = (text) => sentences(text).some((s) => NOT_READY.test(s) || AR_NOT.test(s));
/** True when a sentence of the text claims the change is ready, or hands it over to be tried. */
function claimsReady(text) {
  return sentences(text).some((s) => {
    if (CLAIMS[0].test(s) ? !NOT_READY.test(s) && !NOT_YET.test(s) : CLAIMS.slice(1).some((re) => re.test(s)) && !/\bnot\b|n['’]t\b/i.test(s)) return true;
    return AR_CLAIMS[0].test(s) ? !AR_NOT.test(s) && !AR_YET.test(s) : AR_CLAIMS[1].test(s);
  });
}

// Arabic digits count as the plain ones.
const digits = (s) => String(s).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
/** True when the text shows this very list: its id, and one line for each point number, in any language. */
function showsList(text, record) {
  if (!record || !record.id || !Array.isArray(record.points) || !record.points.length) return false;
  const t = digits(text);
  if (!t.includes(`list ${record.id}`)) return false;
  const seen = new Set([...t.matchAll(/^[\s>*_-]*(\d{1,3})[.):\-–]/gm)].map((m) => Number(m[1])));
  return record.points.every((_, i) => seen.has(i + 1));
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
/** The saved check of a notes folder, or null when there is none that can be read. */
function readCheck(notesDir) {
  const r = notesDir ? readJson(path.join(notesDir, READY_FILE)) : null;
  return r && r.version === VERSION && typeof r.tree === 'string' && r.tree && Array.isArray(r.points) && Number.isFinite(Date.parse(r.at)) ? r : null;
}

// The notes folder of the task in this work tree: the pointer notes-dir.mjs writes (taskDirOf), read the same way.
function taskNotes(top) {
  let t = top;
  try { t = fs.realpathSync.native(top); } catch { /* as given */ }
  t = path.resolve(t).replace(/\\/g, '/').toLowerCase();
  const state = process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
  const j = readJson(path.join(state, 'sanad-task', crypto.createHash('sha1').update(t).digest('hex').slice(0, 16) + '.json'));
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
  try { tree = git(top, ['rev-parse', 'HEAD^{tree}']); dirty = git(top, ['status', '--porcelain', '--untracked-files=no']); } catch { return stale('git could not be read'); }
  if (record.tree !== tree) return stale('the code changed since the last ready check');
  if (dirty) return stale('there are changes that are not committed');
  const at = Date.parse(record.at);
  const breaker = readJson(path.join(notes, 'promise-breaker-receipt.json'));
  if (breaker && Date.parse(breaker.at) > at) return stale('the promise check ran again since the last ready check');
  const pins = readJson(path.join(notes, 'review-pin.json'));
  if (pins && Array.isArray(pins.pins) && pins.pins.some((p) => p && Date.parse(p.at) > at)) return stale('a review started since the last ready check');
  return { state: record.ok === true ? 'ready' : 'open', record, notes };
}

module.exports = { READY_FILE, VERSION, claimsReady, saysNotReady, showsList, digits, readCheck, taskNotes, checkNow };
