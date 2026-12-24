#!/usr/bin/env node
// pr-findings.mjs — records the findings of a PR review, each with its severity and how it was verified, and prints the
// report. Nothing else.
//
// 2026-12-08 (owner, last fix part 2, C11): part 1 adds D2 to the review text: in a PR review each P0 and P1 gets its own
// checking session; each finding records how it was verified (separate session, failing test, repro steps run, or code
// only); a P0 or P1 with no verification is "code only"; the report names every step that did not run, and why. One
// review of brightorg/Campus PR #184 rated two P1 with no checking session; another used one session for all 8 notes; the
// verdict flipped between runs until every step ran. This command makes the record follow D2:
//   - a finding is refused without one of the four values (session, test, repro, code-only);
//   - a P0 or P1 with no checking session of its own (none named, or the same session named for another P0 or P1) is
//     reported as "code only", whatever value was typed;
//   - the report prints the value beside each finding, and the steps that did not run.
// In the other tools "P1" means place 1 (places.mjs, siblings.mjs). Here a severity is only given as --severity and always
// printed as "severity P1", never a bare P1, so the two cannot be mixed up.
//
// 2026-12-09 (owner; two reviews of brightorg/Campus PR #245 gave MERGE and DO NOT MERGE): a finding whose harm depends on a
// fact the reviewer cannot check from the repo, CI or the PR (how production is deployed, whether a file is used outside
// the repo) is not P0 or P1. It is its own value, `--severity release`: a question under "Before production release",
// with the fact that would make it P1 (--fact) and the places searched for the answer (--searched; "I cannot know" with
// no place named is refused). It never changes the verdict; the report prints the section and its count. A finding proven
// inside the repo (a failing test, repro steps run, a separate checking session) keeps its severity, so a release
// question that names such a proof is refused. Which rule wins: full-pr-review.md "Release questions".
//
// Usage:
//   pr-findings.mjs add --file <findings.json> --severity P0|P1|P2 --where <file:line> --text "<the finding>"
//                       --verified session|test|repro|code-only [--session <its own checking session>]
//                       [--how "<the test file, or the repro steps run and their result>"]
//   pr-findings.mjs add --file <findings.json> --severity release --where <file:line> --text "<the question>"
//                       --fact "<the fact that would make it P1>" --searched "<the files and folders searched for it>"
//   pr-findings.mjs skip --file <findings.json> --step "<the step that did not run>" --why "<why>"
//   pr-findings.mjs report --file <findings.json>
//
// 2026-12-15 (owner, 1.5.0 item 49): "A finding that the block assigns to another PR of the series is checked against that
// PR's real diff: when the diff removes or fixes it, the finding is reported as "closed by PR #x; merge together or in
// order" and does not make the verdict "do not merge" by itself. When that PR does not exist yet or its diff does not close
// the finding, the finding stays a blocker, with one line saying so. The reviewer never takes the block's word without the
// diff."
//   pr-findings.mjs close --file <findings.json> --id F<n> --repo <repo> --pr <this PR's address> --by <m>
//                         [--combined <tree> --result gone|still --how "<what the recheck read>"]
//   runs series.mjs closes for the finding's own place. CLOSED BY: the finding is saved as closed by PR #m and the report
//   prints "closed by PR #m; merge together or in order" and the merge-order line. Anything else: nothing is saved, the
//   finding stays a blocker and the line says why (exit 1).
// 2026-12-16 (Codex review PR 113, family 27; owner update): CLOSED BY comes only from the reviewer's own recheck of the
// finding on the combined code of this PR and the open sibling PR (--combined, --result gone, --how), never from the
// sibling's diff text. Every close run first deletes the finding's old closed-by mark. Round 2: the verdict counts only on
// the combined tree this finding's own first close run named, and the report shows the merge order of now.
//
// 2026-12-15 (owner, 1.6.0 item 8): "A finding that both reviewers confirmed is never lowered by the main session. A
// confirmed bug cannot become a question. Only a separate checking session can dismiss a finding, with file and line."
//   add ... --by <reviewer>:<severity>[,<reviewer>:<severity>]   the reviewers whose reports hold the finding, each with the
//       severity it gave. 2026-12-16 (Codex review PR 114, family 47): --severity may not be lower than the most severe any
//       of them gave (P0 above P1 above P2 above release), and a saved finding counts at that severity whatever is saved;
//       a flag given twice is refused; a P0 to P2 finding that names no reviewer gives NOT COMPLETE, never MERGE.
//   dismiss --file <findings.json> --id F<n> --repo <the review worktree> --session <the check stage> --at <file:line> --why "<why>"
//       the one way a finding leaves the verdict. 2026-12-16 (family 48): once only; the session is a check stage that
//       finished on the record's commit (review-reply.mjs stage start|end --kind check), never a reviewer that reported it;
//       the file and line exist in that commit. The report prints it as dismissed, with the session, the place and why.
//   verdict --file <findings.json>   prints the verdict the findings give (verdictOf): DO NOT MERGE while a P0 or P1 is open
//       (not dismissed, not closed by another PR of the series), NOT COMPLETE while one of them is still code only, else MERGE.
//       2026-12-16 (families 46, 49): MERGE only on the record the review plan opened for its commit (a missing file or a
//       file no plan opened is NOT COMPLETE), and with a sibling PR's closure only as "MERGE only with PR #x" and its
//       MERGE ORDER line.
//   2026-12-16 (Codex review PR 114, round 3, families 46 to 49, 53): --by names every reviewer stage of the review, each
//       once, with its severity or "none", and at least one with a severity; a dismissal counts only on the record's own
//       commit, by a finished check stage of that name, one finding per check; a closure counts only when its recheck read
//       this PR at the reviewed commit; verdict also reads the stage record (reviewers, tests, a proof stage per confirmed
//       finding) and a findings file that is not well formed gives NOT COMPLETE; every write runs under <file>.lock.
//   Round 4 (verified Codex findings 2, 4 to 6): --by names each reviewer stage by one entry of its own, at add and at
//       verdict time; the same finding added again adds a reviewer that reported later; a dismissal is saved with its check
//       stage's id; a check that is another finding's checking session never dismisses; verdict reads the review twice.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { closes } from './series.mjs';
import { unfinished, stagesOpen, testRuns } from './review-reply.mjs';
import { PLAN_FILE } from './review-level.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `pr-findings.mjs — records the findings of a PR review, each with its severity and how it was verified, and prints the report.
Usage: node pr-findings.mjs add --file <findings.json> --severity P0|P1|P2 --where <file:line> --text "<the finding>" --verified session|test|repro|code-only
            [--session <its own checking session>] [--how "<test file or repro steps and result>"] --by <reviewer>:<severity>[,<reviewer>:<severity>]
       node pr-findings.mjs add --file <findings.json> --severity release --where <file:line> --text "<the question>" --fact "<the fact that would make it P1>" --searched "<the files and folders searched>"
       node pr-findings.mjs skip --file <findings.json> --step "<the step that did not run>" --why "<why>"
       node pr-findings.mjs close --file <findings.json> --id F<n> --repo <repo> --pr <this PR's address> --by <m> [--combined <tree> --result gone|still --how "<what the recheck read>"]
       node pr-findings.mjs dismiss --file <findings.json> --id F<n> --repo <the review worktree> --session <the check stage> --at <file:line> --why "<why>"
       node pr-findings.mjs verdict --file <findings.json>
       node pr-findings.mjs report --file <findings.json>
Example: node {script} skip --file /work/notes/pr-77/findings-1a2b3c4.json --step "services" --why "the project's tests need no database"`);

// 2026-12-16 (Codex review PR 114, family 46): the review record. review-level.mjs plan --notes opens it for the full
// commit id it reviews: <notes>/review-stages.json { at, stages } and <notes>/findings-<at>.json. Only that pair counts.
// Round 3 (Codex check f114find): the standalone verdict reads the plan and the stage record too (review-reply.mjs
// unfinished), so MERGE needs every planned stage finished, as the bot's reply does; every write takes the record's lock
// (<findings>.lock) and reads the record again inside it, so no writer saves over another's finding or dismissal; a record
// that is not well formed gives NOT COMPLETE and is never written over.
export const STAGES_FILE = 'review-stages.json';
/** Round 3 (family 46): the one key of a stage or reviewer name: NFKC, no invisible format characters, spaces collapsed,
 *  lower case ("claude", "Claude " and "claude​" are one reviewer). */
export const nameKey = (name) => String(name ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
/** The words of a name's key, for "the stage named for F1" and "the reviewer claude in the stage claude review". */
export const nameWords = (name) => nameKey(name).split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** The stage record in <notes>: { at, stages, raw }; at is '' when no plan opened one there. */
export function readRecord(notes) {
  let d = null;
  try { d = JSON.parse(fs.readFileSync(path.join(notes, STAGES_FILE), 'utf8')); } catch { /* no record */ }
  return { at: d && HASH.test(String(d.at)) ? d.at : '', stages: d && Array.isArray(d.stages) ? d.stages.filter((s) => s && typeof s === 'object') : [], raw: d || {} };
}
/** The commit a findings file is the record of, or '' (a file no plan opened, or one of another commit). */
export function recordCommit(file) {
  const { at } = readRecord(path.dirname(path.resolve(file)));
  return at && path.basename(file) === `findings-${at}.json` && fs.existsSync(file) ? at : '';
}
/** Round 4 (verified Codex finding 2): the texts of the plan, the stage record and the findings file, as one string. A
 *  reader takes it before and after its own reads: two that differ mean a writer changed the review between. Each file's
 *  id and time are in it too: every writer saves a new file (temp, then rename), so a change made and undone shows. */
export const reviewTexts = (file, notes = path.dirname(path.resolve(file))) => JSON.stringify([path.join(notes, PLAN_FILE), path.join(notes, STAGES_FILE), path.resolve(file)]
  .map((f) => { try { const s = fs.statSync(f, { bigint: true }); return [String(s.ino), String(s.mtimeNs), fs.readFileSync(f, 'utf8')]; } catch { return null; } }));

export const SEVERITIES = ['P0', 'P1', 'P2'];
// A question to answer before production: its own value, never P0, P1 or P2.
export const RELEASE = 'release';
// The places searched: at least one file or folder named: a folder with its slash (docs/, .github/workflows/), a file with
// its extension (DEPLOY.md, docker-compose.yml) or a deploy file with none (Dockerfile). Review by Codex (2026-12-09):
// "N/A" names nothing (a slash between single letters), and "e.g." is no file.
const NAMES_A_PLACE = /(?:^|[\s,;:("'`])(?:[\w.-]*[A-Za-z0-9_-]{2,}[\\/]|[\w.-]*[A-Za-z0-9_-]\.[A-Za-z][A-Za-z0-9]{1,7}\b|(?:Dockerfile|Containerfile|Makefile|Procfile|Jenkinsfile)\b)/;
export const VERIFIED = {
  session: 'separate session',
  test: 'failing test',
  repro: 'repro steps run',
  'code-only': 'code only',
};
// A finding of these severities needs a checking session of its own (D2).
const OWN_SESSION = ['P0', 'P1'];
// 1.6.0 item 8: the order of severities, most severe first; a release question is below P2.
export const RANK = ['P0', 'P1', 'P2', RELEASE];
const rankOf = (s) => RANK.indexOf(String(s).toUpperCase() === 'RELEASE' ? RELEASE : String(s).toUpperCase());
// Names that are never a separate checking session.
const NOT_A_CHECKER = /^(?:main|main[\s_-]*session|this[\s_-]*session|me|self|author|reporter|reviewer)$/i;

/** --by "claude:P1,codex:P0" → [{ by: 'claude', severity: 'P1' }, …]; throws on anything not plain. Round 3 (family 47):
 *  `none` says a reviewer of this review did not report the finding (add names every reviewer of the review). */
export function parseBy(text) {
  const out = [];
  for (const part of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([^:]+?)\s*:\s*(P[012]|none)$/i.exec(part);
    if (!m || !nameKey(m[1])) throw new Error(`REFUSED: --by takes <reviewer>:<severity> pairs such as claude:P1,codex:P1, not "${part}"\nNothing recorded.`);
    if (out.some((r) => nameKey(r.by) === nameKey(m[1]))) throw new Error(`REFUSED: --by names the reviewer ${m[1].trim()} twice\nNothing recorded.`);
    out.push({ by: m[1].trim(), severity: m[2].toLowerCase() === 'none' ? 'none' : m[2].toUpperCase() });
  }
  if (!out.length) throw new Error('REFUSED: --by names no reviewer\nNothing recorded.');
  if (!out.some((r) => SEVERITIES.includes(r.severity))) throw new Error('REFUSED: --by names no reviewer that reported it: at least one gives its severity\nNothing recorded.');
  return out;
}

/** Round 4 (verified Codex finding 4): the --by entries against the record's reviewer stages, one to one (an entry names a
 *  stage by its whole name or one word of it). { missing: the stages no entry names, twice: an entry naming two stages, or a
 *  stage named by two entries, unknown: the entries that name no reviewer stage }.
 *  2026-12-17 (owner, item 3 after 1.6.0: PR 114's "known, safe side", 114-7): an entry that names no reviewer stage of
 *  a record that holds reviewer stages is refused at add and leaves the verdict not sure; before, it could only raise a
 *  severity. */
export function byStages(by = [], stages = []) {
  const list = [...new Map(stages.filter((s) => s.kind === 'reviewer').map((s) => [nameKey(s.name), String(s.name).trim()])).values()];
  const hits = (r) => list.filter((name) => names(r.by, name));
  const twice = by.filter((r) => hits(r).length > 1).map((r) => `${r.by} names more than one reviewer stage (${hits(r).join(', ')})`);
  const count = (name) => by.filter((r) => hits(r).includes(name)).length;
  twice.push(...list.filter((name) => count(name) > 1).map((name) => `the reviewer stage ${name} is named by more than one entry`));
  // A record with no reviewer stage yet (a finding added before its reviewer's stage was recorded) names none: as before.
  return { missing: list.filter((name) => !count(name)), twice, unknown: list.length ? by.filter((r) => !hits(r).length).map((r) => r.by) : [] };
}

/** Family 47: the lowest severity a finding may be recorded at: the most severe any reviewer gave; '' with no reviewer. */
export function floorOf(by = []) {
  return by.map((r) => r.severity).filter((s) => SEVERITIES.includes(s)).sort((a, b) => rankOf(a) - rankOf(b))[0] || '';
}
const sevOf = (f) => { const top = floorOf(Array.isArray(f.by) ? f.by.filter(Boolean) : []); return top && (rankOf(f.severity) < 0 || rankOf(top) < rankOf(f.severity)) ? top : f.severity; };
export const USAGE = 'Usage: pr-findings.mjs add --file <findings.json> --severity P0|P1|P2 --where <file:line> --text "<the finding>" --verified session|test|repro|code-only [--session <its own checking session>] [--how "<test file or repro steps and result>"]\n       pr-findings.mjs add --file <findings.json> --severity release --where <file:line> --text "<the question>" --fact "<the fact that would make it P1>" --searched "<the files and folders searched>"\n       pr-findings.mjs skip --file <findings.json> --step "<the step that did not run>" --why "<why>"\n       pr-findings.mjs close --file <findings.json> --id F<n> --repo <repo> --pr <this PR\'s address> --by <m> [--combined <tree> --result gone|still --how "<what the recheck read>"]\n       pr-findings.mjs dismiss --file <findings.json> --id F<n> --repo <the review worktree> --session <the check stage> --at <file:line> --why "<why>"\n       pr-findings.mjs verdict --file <findings.json>\n       pr-findings.mjs report --file <findings.json>\n       (add takes --by <reviewer>:<severity>[,<reviewer>:<severity>]: the reviewers that reported the finding)';

// Round 3 (Codex check f114find, families 46 and 47): a saved severity is read in any case (p1 is P1); anything else is
// no severity.
const sevName = (s) => { const t = String(s ?? '').trim(); return /^P[012]$/i.test(t) ? t.toUpperCase() : t.toLowerCase() === RELEASE ? RELEASE : ''; };
const byName = (s) => (String(s ?? '').trim().toLowerCase() === 'none' ? 'none' : SEVERITIES.includes(sevName(s)) ? sevName(s) : '');
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
/** Why a saved findings record is not well formed, or '' (round 3, family 46: `{}` or findings kept as an object read as a
 *  clean review). */
function malformedWhy(d) {
  if (!isObject(d)) return 'it is no object';
  if (!Array.isArray(d.findings)) return 'its findings are no list';
  if (d.skipped !== undefined && !Array.isArray(d.skipped)) return 'its skipped steps are no list';
  for (const [i, f] of d.findings.entries()) {
    const at = `finding ${i + 1}`;
    if (!isObject(f)) return `${at} is no object`;
    const sev = sevName(f.severity);
    if (!sev) return `${at} has no severity P0, P1, P2 or release`;
    if (typeof f.where !== 'string' || typeof f.text !== 'string') return `${at} has no place or text`;
    if (sev !== RELEASE && !Object.hasOwn(VERIFIED, f.verified)) return `${at} does not say how it was verified`;
    if (f.by !== undefined && (!Array.isArray(f.by) || f.by.some((r) => !isObject(r) || !nameKey(r.by) || !byName(r.severity)))) return `${at} has a reviewer list that is not plain`;
    for (const k of ['closedBy', 'dismissed']) if (f[k] !== undefined && !isObject(f[k])) return `${at} has a ${k} mark that is no object`;
  }
  for (const [i, s] of (d.skipped || []).entries()) if (!isObject(s) || typeof s.step !== 'string' || typeof s.why !== 'string') return `skipped step ${i + 1} is not plain`;
  return '';
}
function read(file) {
  if (!fs.existsSync(file)) return { findings: [], skipped: [] };
  let d;
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { findings: [], skipped: [], malformed: 'it is not JSON' }; }
  const bad = malformedWhy(d);
  if (bad) return { findings: [], skipped: [], malformed: bad };
  const findings = d.findings.map((f) => {
    const g = { ...f, severity: sevName(f.severity), ...(f.by ? { by: f.by.map((r) => ({ ...r, by: String(r.by).trim(), severity: byName(r.severity) })) } : {}) };
    return { ...g, severity: sevOf(g) };
  });
  return { findings, skipped: d.skipped || [] };
}
function save(file, data) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ findings: data.findings, skipped: data.skipped }, null, 2) + '\n');
  fs.renameSync(temp, file);
}
/** Round 3 (family 48): one writer at a time. Every command that writes runs inside this lock and reads the record again
 *  inside it, so two dismissals, or a dismissal and an add, never save over each other. */
function locked(file, fn) {
  const lock = `${path.resolve(file)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (const until = Date.now() + 120000; ;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST' || Date.now() > until) throw new Error(`REFUSED: the findings record is busy (${lock}); nothing recorded. Remove that file only when no findings command runs.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

/** Each finding with the value the report prints: a P0 or P1 without a checking session of its own is code only. */
export function judge(findings) {
  // Review by Codex (2026-12-08): a session that also checked a P2 is not the P1's own either; every finding counts.
  const uses = new Map(), all = new Map();
  // A finding typed code-only was checked by no session, even when one is named: it is not counted as that session's.
  for (const f of findings) {
    if (!f.session || f.verified === 'code-only') continue;
    all.set(f.session, (all.get(f.session) || 0) + 1);
    if (OWN_SESSION.includes(f.severity)) uses.set(f.session, (uses.get(f.session) || 0) + 1);
  }
  return findings.map((f, i) => {
    const id = `F${i + 1}`;
    if (!OWN_SESSION.includes(f.severity)) return { ...f, id, shown: f.verified, why: '' };
    // Part 1's end list (2026-12-08): a code-only P1 that names a session printed an empty reason.
    if (f.verified === 'code-only') return { ...f, id, shown: 'code-only', why: 'no checking session ran (typed: code only)' };
    if (!f.session) return { ...f, id, shown: 'code-only', why: f.verified === 'code-only' ? 'no checking session ran' : `no checking session of its own was named (typed: ${VERIFIED[f.verified]})` };
    if (uses.get(f.session) > 1) return { ...f, id, shown: 'code-only', why: `the session "${f.session}" also checked another P0 or P1 finding; each needs its own` };
    if (all.get(f.session) > 1) return { ...f, id, shown: 'code-only', why: `the session "${f.session}" also checked a P2 finding; each P0 or P1 needs a session of its own` };
    return { ...f, id, shown: f.verified, why: '' };
  });
}

// 2026-12-16 (Codex review PR 113, family 27, round 2): a saved closed-by mark is shown only after GitHub is asked again,
// now, through series.mjs closes with the saved recheck: the sibling still open, and the combined code of now the very tree
// the reviewer rechecked. Anything else (a mark without that record, GitHub not answering, the sibling closed or merged, a
// head that moved) shows no closure: the finding stays a blocker, with that line. { ok: true } or { ok: false, line }.
// Round 2 recheck: { ok: true, order } carries the MERGE ORDER line GitHub gives now; the saved one is never shown.
// Round 3 (Codex check f114find, families 49 and 53): the only merge-order line that counts is series.mjs's own, of this PR
// and the closing PR, each once; anything else (another PR, a line break, a path) is no merge order.
const ORDER_LINE = /^MERGE ORDER: merge them together, or in order: PR #(\d+) \(PR \d+ of \d+\), then PR #(\d+)(?: \(PR \d+ of \d+\))?$/;
const prOf = (url) => Number((/\/pull\/(\d+)$/.exec(String(url || '')) || [])[1] || 0);
/** `at`: the commit the findings record reviews ('' for a file no plan opened): the recheck must have read that commit. */
function stillClosed(f, at = '') {
  const c = f.closedBy;
  if (!c.repo || !c.thisPr || !c.combined || !c.how) return { ok: false, line: 'the saved mark holds no recheck to ask GitHub about again' };
  try {
    const r = closes({ repo: c.repo, pr: c.thisPr, by: c.pr, where: f.where, combined: c.combined, result: 'gone', how: c.how });
    if (!r.closed) return { ok: false, line: r.line };
    // Round 3 (family 49): a recheck of another commit of this PR never closes the reviewed commit's finding.
    if (at && (!r.heads || r.heads.pr !== at)) return { ok: false, line: `the recheck read PR #${prOf(c.thisPr)} at ${String(r.heads && r.heads.pr || 'an unknown head').slice(0, 12)}, not the reviewed commit ${at.slice(0, 12)}` };
    const order = r.lines.find((l) => l.startsWith('MERGE ORDER:')) || '';
    const m = ORDER_LINE.exec(order);
    const both = m ? [Number(m[1]), Number(m[2])].sort((a, b) => a - b).join() : '';
    if (!m || both !== [prOf(c.thisPr), Number(c.pr)].sort((a, b) => a - b).join() || m[1] === m[2]) return { ok: false, line: 'GitHub gave no merge order of this PR and the closing PR' };
    return { ok: true, order };
  } catch (e) { return { ok: false, line: `the closure could not be checked again (${String(e && e.message || e).split(/\r?\n/)[0]})` }; }
}

// 2026-12-16 (round 2, families 27 and 49): the report and the verdict read a closed-by mark the same way: GitHub is asked
// again now; a mark that still holds keeps the MERGE ORDER line of now, any other loses its mark and says why.
// Round 3 (Codex check f114find, family 48): a saved dismissal counts only when the record of now holds its check stage,
// finished, on the record's commit, and that check dismissed no other finding; any other loses its mark and says why.
// Round 4 (verified Codex findings 5 and 6): the dismissal is tied to its check stage's id (a later stage of the same name,
// after a new plan of the same commit, never brings it back); a check that is another finding's checking session (it
// confirmed that one), or whose name bears a reviewer that reported the finding, never dismisses it.
/** Whether a reviewer or stage name `who` names the stage `name`: its whole name, or its words in a row inside it ("claude"
 *  and "claude review" in "claude review second look"). */
const names = (who, name) => {
  const w = nameWords(who), n = nameWords(name);
  return nameKey(who) === nameKey(name) || (w.length > 0 && n.some((_, i) => w.every((x, j) => n[i + j] === x)));
};
/** Why the dismissal of the judged finding `g` does not count now, or ''. `all`: every judged finding of the record. */
function notCounted(g, all, record) {
  const d = g.dismissed;
  const stage = record.stages.find((s) => d.stage && s.id === d.stage && s.kind === 'check' && s.end && s.status === 'done');
  // 2026-12-22 (owner, 1.6.5 item S): "only the newest run counts": a check that ran again, whatever that run gave, decides
  // by its newest run; the finding is then dismissed again by that run, or stays open.
  const later = stage && record.stages.slice(record.stages.indexOf(stage) + 1).some((s) => s.kind === 'check' && nameKey(s.name) === nameKey(stage.name));
  const confirmed = stage && all.find((f) => f !== g && f.session && nameKey(f.session) === nameKey(stage.name));
  return !record.at || d.commit !== record.at ? 'it was not made on this record\'s commit'
    : !stage ? 'no finished check stage of that name in this record (its own stage, by id)'
      : later ? 'that check ran again after it; its newest run decides'
      : all.some((f) => f !== g && f.dismissed && f.dismissed.stage === d.stage) ? 'that check dismissed more than one finding; each needs a check of its own'
        : confirmed ? `that check is the checking session of ${confirmed.id}`
          : (g.by || []).some((r) => names(r.by, stage.name)) ? 'that check bears the name of a reviewer that reported it' : '';
}
function judgedNow(findings, record = { at: '', stages: [] }) {
  const all = judge(findings);
  return all.map((f) => {
    let g = f;
    if (g.dismissed) {
      const why = notCounted(g, all, record);
      if (why) { const { dismissed, ...rest } = g; g = { ...rest, notDismissed: `dismissal by "${dismissed.session}" does not count now: ${why}` }; }
    }
    if (!g.closedBy) return g;
    const now = stillClosed(g, record.at);
    if (now.ok) return { ...g, closedBy: { ...g.closedBy, order: now.order } };
    const { closedBy, ...rest } = g;
    return { ...rest, notClosed: `not closed by PR #${closedBy.pr} now — ${now.line}` };
  });
}

/** The report lines: each finding with its value, then every step that did not run. `record`: the stage record the
 *  findings are read with (readFindings gives it). */
export function report(data, record = data.record) {
  if (data.malformed) return `PR FINDINGS: the findings record is not well formed (${data.malformed}); no verdict comes from it`;
  const questions = data.findings.filter((f) => f.severity === RELEASE);
  const judged = judgedNow(data.findings.filter((f) => f.severity !== RELEASE), record);
  const lines = [`PR FINDINGS: ${judged.length}`];
  for (const f of judged) {
    lines.push(`${f.id} · severity ${f.severity} · ${f.where} · verified: ${VERIFIED[f.shown]}${f.shown === 'session' ? ` (${f.session})` : ''}${f.how ? ` — ${f.how}` : ''}`);
    lines.push(`   ${f.text}`);
    if (f.closedBy) lines.push(`   closed by PR #${f.closedBy.pr}; merge together or in order — not "do not merge" by itself`);
    if (f.notClosed) lines.push(`   ${f.notClosed}`);
    if (f.by && f.by.length) {
      const gave = f.by.filter((r) => r.severity !== 'none'), none = f.by.filter((r) => r.severity === 'none');
      lines.push(`   reported by ${gave.map((r) => `${r.by} (severity ${r.severity})`).join(', ')}${none.length ? `; ${none.map((r) => r.by).join(', ')} did not report it` : ''}${floorOf(f.by) ? `; never recorded below severity ${floorOf(f.by)}` : ''}`);
    }
    if (f.dismissed) lines.push(`   dismissed by the checking session "${f.dismissed.session}" at ${f.dismissed.at} — ${f.dismissed.why}`);
    if (f.notDismissed) lines.push(`   ${f.notDismissed}`);
  }
  // 2026-12-15 (owner, 1.5.0 item 49): the findings a later PR of the series closes, checked against its real diff.
  const closed = judged.filter((f) => f.closedBy);
  if (closed.length) {
    lines.push(`CLOSED BY ANOTHER PR OF THE SERIES: ${closed.length} (${closed.map((f) => `${f.id} by PR #${f.closedBy.pr}`).join(', ')}); none makes the verdict "do not merge" by itself`);
    for (const order of [...new Set(closed.map((f) => f.closedBy.order).filter(Boolean))]) lines.push(order);
  }
  const notRun = [
    ...judged.filter((f) => OWN_SESSION.includes(f.severity) && f.shown === 'code-only' && !f.dismissed).map((f) => `the checking session of ${f.id} (severity ${f.severity}): ${f.why}`),
    ...data.skipped.map((s) => `${s.step}: ${s.why}`),
  ];
  lines.push(`STEPS NOT RUN: ${notRun.length ? notRun.length : 'none'}`);
  for (const s of notRun) lines.push(`   - ${s}`);
  // 2026-12-09: the questions to answer before production; they never change the verdict.
  lines.push(`BEFORE PRODUCTION RELEASE: ${questions.length ? `${questions.length} question(s) to answer; none changes the verdict` : 'none'}`);
  questions.forEach((q, i) => {
    lines.push(`R${i + 1} · release question · ${q.where}`);
    lines.push(`   ${q.text}`);
    lines.push(`   severity P1 if: ${q.fact}`);
    lines.push(`   searched: ${q.searched}`);
  });
  return lines.join('\n');
}

/**
 * 1.6.0 items 8 and 9: the verdict the findings give. A P0 or P1 counts until a checking session dismissed it or another PR
 * of the series closes it (its real diff). { verdict: 'MERGE'|'DO NOT MERGE'|'NOT COMPLETE', blockers, codeOnly, closed,
 * dismissed, questions }: blockers are the open P0 and P1 findings, in order; codeOnly those of them still code only
 * (full-pr-review.md, After the reports, item 5: the review is not complete while one is open).
 */
export function verdictOf(data, record = data.record) {
  // Round 3 (family 46): a record that is not well formed is no clean review.
  if (data.malformed) return { verdict: 'NOT COMPLETE', blockers: [], codeOnly: [], unsure: ['the findings record is not well formed'], closed: [], withPrs: '', orders: [], dismissed: [], questions: [], real: [], malformed: data.malformed };
  const questions = data.findings.filter((f) => f.severity === RELEASE);
  const judged = judgedNow(data.findings.filter((f) => f.severity !== RELEASE), record);
  // 2026-12-16 (Codex review PR 114, family 49): a closed-by mark counts only with its MERGE ORDER line, which every
  // verdict then names (withPrs, orders); round 2: the line GitHub gives now (judgedNow), never the saved one.
  // Family 47: a finding that names no reviewer leaves the verdict not sure.
  const isClosed = (f) => Boolean(f.closedBy) && ORDER_LINE.test(String(f.closedBy.order || ''));
  const open = judged.filter((f) => OWN_SESSION.includes(f.severity) && !f.dismissed && !isClosed(f));
  const codeOnly = open.filter((f) => f.shown === 'code-only');
  const unsure = judged.filter((f) => !(Array.isArray(f.by) && f.by.some((r) => SEVERITIES.includes(r.severity)))).map((f) => `${f.id} names no reviewer that reported it (--by)`);
  // Round 4 (verified Codex finding 4): at verdict time too, each reviewer stage of the record by one --by entry of its own
  // (a reviewer that reported after the finding was added may have given it a higher severity).
  for (const f of record && record.at ? judged.filter((g) => Array.isArray(g.by)) : []) {
    const { missing, twice, unknown } = byStages(f.by, record.stages);
    if (missing.length) unsure.push(`${f.id} --by misses the reviewer stage "${missing[0]}" (add it again with that reviewer's severity or none)`);
    if (twice.length) unsure.push(`${f.id} --by: ${twice[0]}`);
    if (unknown.length) unsure.push(`${f.id} --by names "${unknown[0]}", no reviewer stage of this review`);
  }
  // Round 3 (family 46): a step recorded as not run (a test group skipped because its database failed) leaves the review
  // not sure: MERGE needs every step's proof.
  if (data.skipped.length) unsure.push('a step of the review did not run');
  const verdict = codeOnly.length ? 'NOT COMPLETE' : open.length ? 'DO NOT MERGE' : unsure.length ? 'NOT COMPLETE' : 'MERGE';
  const closed = judged.filter(isClosed);
  const withPrs = [...new Set(closed.map((f) => `#${f.closedBy.pr}`))].join(', ');
  // Round 3 (family 46): the confirmed findings (verified by a session, a test or repro steps; not dismissed): each needs
  // its own failing proof test, a finished proof stage named for it (review-reply.mjs unfinished).
  const real = judged.filter((f) => !f.dismissed && f.shown !== 'code-only');
  return { verdict, blockers: open, codeOnly, unsure, closed, withPrs, orders: [...new Set(closed.map((f) => f.closedBy.order))], dismissed: judged.filter((f) => f.dismissed), questions, real };
}
/** The findings file's data, with the stage record of its folder (`record`) and the commit it is the record of (`at`). */
export const readFindings = (file) => ({ ...read(file), record: readRecord(path.dirname(path.resolve(file))), at: recordCommit(file) });

// 2026-12-16 (Codex recheck PR 113, family 27, round 2): an option left without its value is recorded in `missing`, not
// thrown here, so `close` refuses it only after removing the finding's old closed-by mark; every other command refuses it
// at once.
// 2026-12-17 (owner, item 3 after 1.6.0: PR 114's "known, safe side", 114-9): each flag given is kept in `seen` as well,
// so a flag whose name sets no own value (`--__proto__`) given twice is refused like any other.
function args(argv) {
  const o = { _: [], missing: [] };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) { o.missing.push(a); continue; }
      // 2026-12-16 (Codex review PR 114, family 47): a second value never replaces the first (a second --by hid a reviewer).
      // Round 4 (merge of PR 113's close order): the first value stays and the refusal is kept in `twice`, so `close` can
      // remove the old closed-by mark before it refuses, as it does for `missing` and a bare word.
      if (seen.has(a) || Object.hasOwn(o, a.slice(2))) o.twice ||= `REFUSED: ${a} is given twice; give each flag once (--by takes every reviewer in one list: claude:P1,codex:P1)`;
      else { seen.add(a); o[a.slice(2)] = v; }
      i++;
    } else o._.push(a);
  }
  return o;
}

export function main(argv) {
  const o = args(argv);
  const cmd = o._[0];
  if (o.missing.length && cmd !== 'close') throw new Error(`REFUSED: ${o.missing[0]} needs a value`);
  if (!['add', 'skip', 'report', 'close', 'dismiss', 'verdict'].includes(cmd) || !o.file) throw new Error(USAGE);
  // Round 4 (Codex review PR 113): `close` refuses a bare word or a flag given twice only after removing the old
  // closed-by mark, as `missing`; every other command refuses them at once.
  if (o.twice && cmd !== 'close') throw new Error(`${o.twice}\nNothing recorded.`);
  if (o._.length > 1 && cmd !== 'close') throw new Error(`REFUSED: a bare word (${o._[1]}) is not read: give the severity as --severity P0|P1|P2\n${USAGE}`);
  if (cmd === 'report') return report(readFindings(o.file));
  if (cmd === 'verdict') return verdictLines(o.file);
  // Round 3 (family 48): every write under the record's lock, on the record as it is inside the lock.
  return locked(o.file, () => write(cmd, o));
}

/**
 * The standalone verdict. 2026-12-16 (Codex review PR 114, families 46, 49): no MERGE without the plan's record of a
 * commit; a sibling's closure is named with its merge order. Round 3 (Codex check f114find): and none before every stage
 * the plan names finished on that record, as the bot's reply reads it (review-reply.mjs unfinished).
 */
function verdictLines(file) {
  // Round 4 (verified Codex finding 2): the findings, the stage record and the plan read between two readings of all three,
  // as the reply reads them; any change between: not sure (one re-read, no wait).
  const before = reviewTexts(file);
  const data = readFindings(file);
  let plan = null;
  try { plan = JSON.parse(fs.readFileSync(path.join(path.dirname(path.resolve(file)), PLAN_FILE), 'utf8')); } catch { /* no plan: not finished */ }
  const busy = reviewTexts(file) !== before;
  const v = verdictOf(data);
  const notSure = [...v.unsure];
  if (!data.at) notSure.unshift('the findings record was not opened by the review plan for a commit');
  else {
    const gap = unfinished({ plan, record: data.record, findings: data, findingsAt: data.at, busy, runs: testRuns(path.dirname(path.resolve(file)), data.at) });
    if (gap && !notSure.some((u) => gap.endsWith(u))) notSure.unshift(gap);
  }
  // 2026-12-22 (second read of 1.6.5, a verdict while a check still ran): a dismissed P1 whose check ran again and had not
  // ended gave DO NOT MERGE. A stage that is not finished gives no verdict of any kind; the open blockers are still listed.
  const waits = data.at && !data.malformed ? stagesOpen(data.record.stages) : '';
  const verdict = waits || (v.verdict === 'MERGE' && notSure.length) ? 'NOT COMPLETE' : v.verdict;
  const listed = waits ? v.blockers.map((f) => `OPEN BLOCKER: ${f.id} · severity ${f.severity} · ${f.where} — ${f.text}`) : [];
  return [`VERDICT FROM FINDINGS: ${verdict}${verdict === 'MERGE' && v.withPrs ? ` only with PR ${v.withPrs}` : ''} — ${v.blockers.length} open blocker(s)${v.codeOnly.length ? `, ${v.codeOnly.length} still code only` : ''}, ${v.closed.length} closed by another PR of the series, ${v.dismissed.length} dismissed by a checking session, ${v.questions.length} release question(s)${notSure.length ? `; not sure: ${notSure.join('; ')}` : ''}`, ...listed, ...v.orders].join('\n');
}

/** The commands that write: add, close, dismiss and skip, each inside the record's lock. */
function write(cmd, o) {
  const data = readFindings(o.file);
  if (data.malformed) throw new Error(`REFUSED: ${o.file} is not well formed (${data.malformed}); nothing is written over it\nNothing recorded.`);
  const bare = o._.length > 1 ? `REFUSED: a bare word (${o._[1]}) is not read` : '';
  if (cmd === 'add') {
    const raw = String(o.severity || '');
    // 1.6.0 item 8, family 47: a finding is recorded at no lower severity than any reviewer gave it.
    const by = o.by !== undefined ? parseBy(o.by) : [];
    const floor = floorOf(by);
    if (floor && rankOf(raw) > rankOf(floor)) {
      throw new Error(`REFUSED: a reviewer gave this finding severity ${floor} (${by.filter((r) => r.severity !== 'none').map((r) => `${r.by} ${r.severity}`).join(', ')}): the main session never records it below severity ${floor}${raw.toLowerCase() === RELEASE ? ', and a confirmed bug is never a release question' : ''}. Only a separate checking session can dismiss it: pr-findings.mjs dismiss --id F<n> --session <its name> --at <file:line> --why "<why>"\nNothing recorded.`);
    }
    if (raw.toLowerCase() === RELEASE) {
      if (!o.where || !o.text) throw new Error(`REFUSED: --where <file:line> and --text "<the question>" are needed\nNothing recorded.`);
      // Review by Codex (2026-12-09): a proof given by --how or --session is a proof too: the finding keeps its severity.
      const proof = o.verified && o.verified !== 'code-only' ? `--verified ${o.verified}` : o.how ? '--how' : o.session ? '--session' : '';
      if (proof) throw new Error(`REFUSED: a finding proven inside the repo (${proof}) keeps its severity: record it as P0, P1 or P2, not as a release question\nNothing recorded.`);
      const fact = String(o.fact || '').trim(), searched = String(o.searched || '').trim();
      if (!fact) throw new Error('REFUSED: a release question needs --fact "<the fact that would make it P1>"\nNothing recorded.');
      if (!searched || !NAMES_A_PLACE.test(searched)) throw new Error('REFUSED: a release question needs --searched "<the files and folders searched for the answer: deploy files, CI config, docs>"; "I cannot know" with no place named is not accepted\nName each file with its extension (DEPLOY.md) and each folder with its slash (docs/).\nNothing recorded.');
      data.findings.push({ severity: RELEASE, where: o.where, text: o.text, fact, searched });
      save(o.file, data);
      return `RECORDED: R${data.findings.filter((f) => f.severity === RELEASE).length} · release question · severity P1 if: ${fact}`;
    }
    const severity = raw.toUpperCase();
    if (!SEVERITIES.includes(severity)) throw new Error(`REFUSED: --severity must be P0, P1, P2 or release (the finding's severity, not a place number)\n${USAGE}`);
    if (!o.verified || !Object.hasOwn(VERIFIED, o.verified)) throw new Error(`REFUSED: a severity ${severity} finding needs how it was verified: --verified session|test|repro|code-only\nNothing recorded.`);
    if (!o.where || !o.text) throw new Error(`REFUSED: --where <file:line> and --text "<the finding>" are needed\nNothing recorded.`);
    if (o.verified === 'session' && !o.session) throw new Error('REFUSED: --verified session needs --session <the name of its own checking session>\nNothing recorded.');
    if ((o.verified === 'test' || o.verified === 'repro') && !o.how) throw new Error(`REFUSED: --verified ${o.verified} needs --how "<${o.verified === 'test' ? 'the test file and its failing line' : 'the steps run and their result'}>"\nNothing recorded.`);
    // Round 3 (Codex check f114find, family 47): --by names every reviewer stage of this review's record, each with the
    // severity it gave or `none`, so the strongest reviewer is never left out unsaid. A reviewer is named by its stage's
    // name or by a word of it (claude for "claude review"). Round 4 (verified Codex finding 4): one entry per stage, one to
    // one; the same finding (same --where and --text) added again adds the reviewers it did not name yet (a reviewer that
    // reported later), never changes a saved reviewer's severity, and raises the finding to the most severe.
    const plain = data.findings.filter((f) => f.severity !== RELEASE);
    const same = by.length ? plain.find((f) => f.where === o.where && f.text === o.text && Array.isArray(f.by)) : undefined;
    const fid = same ? `F${plain.indexOf(same) + 1}` : '';
    // Codex check of round 4: the re-add keeps the saved verification (a session typed there and dropped was free for
    // another finding); a reviewer's saved severity is raised (none to P1), never lowered.
    if (same && (o.verified !== same.verified || (o.session || '') !== (same.session || '') || (o.how || '') !== (same.how || ''))) {
      throw new Error(`REFUSED: ${fid} is already recorded verified ${same.verified}${same.session ? ` by "${same.session}"` : ''}; adding a reviewer to it keeps that verification: give the same --verified, --session and --how\nNothing recorded.`);
    }
    const rk = (s) => (s === 'none' ? RANK.length : rankOf(s));
    const saved = (r) => same.by.find((s) => nameKey(s.by) === nameKey(r.by));
    for (const r of same ? by : []) {
      if (saved(r) && rk(r.severity) > rk(saved(r).severity)) throw new Error(`REFUSED: ${saved(r).by} is already recorded for ${fid} with severity ${saved(r).severity}; a saved reviewer's severity is never lowered\nNothing recorded.`);
    }
    const added = same ? by.filter((r) => !saved(r) || rk(r.severity) < rk(saved(r).severity)) : by;
    const all = same ? [...same.by.map((s) => added.find((r) => nameKey(r.by) === nameKey(s.by)) || s), ...added.filter((r) => !saved(r))] : by;
    if (all.length && data.at) {
      const { missing, twice, unknown } = byStages(all, data.record.stages);
      if (twice.length) throw new Error(`REFUSED: --by ${twice[0]}; give each reviewer stage one entry of its own, by its name\nNothing recorded.`);
      if (unknown.length) throw new Error(`REFUSED: --by names "${unknown[0]}", which is no reviewer stage of this review; name each reviewer stage by its name or a word of it\nNothing recorded.`);
      if (missing.length) throw new Error(`REFUSED: --by names every reviewer of this review, with its severity or none: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing (--by ${missing.map((m) => `${m}:<severity>|none`).join(',')})\nNothing recorded.`);
    }
    if (same) {
      same.by = all;
      if (rankOf(severity) < rankOf(same.severity)) same.severity = severity;
      // Codex check of round 4: a reviewer's severity given after a dismissal is news the check did not see: it checks again.
      const undo = Boolean(same.dismissed) && added.some((r) => SEVERITIES.includes(r.severity));
      if (undo) delete same.dismissed;
      save(o.file, data);
      return `RECORDED: ${fid} · reviewers added: ${added.map((r) => `${r.by} (severity ${r.severity})`).join(', ') || 'none'} · severity ${sevOf(same)}${undo ? '; its dismissal is removed: a check decides again' : ''}`;
    }
    data.findings.push({ severity, where: o.where, text: o.text, verified: o.verified, ...(o.session ? { session: o.session } : {}), ...(o.how ? { how: o.how } : {}), ...(by.length ? { by } : {}) });
    save(o.file, data);
    const me = judge(data.findings.filter((f) => f.severity !== RELEASE)).at(-1);
    return `RECORDED: ${me.id} · severity ${severity} · verified: ${VERIFIED[me.shown]}${me.why ? ` — ${me.why}` : ''}`;
  }
  if (cmd === 'close') {
    if (!o.id) throw new Error('REFUSED: close needs --id F<n> --repo <repo> --pr <this PR\'s address> --by <the PR of the series that may close it>\nNothing recorded.');
    const findings = data.findings.filter((f) => f.severity !== RELEASE);
    const n = /^F(\d+)$/i.exec(String(o.id));
    const me = n ? findings[Number(n[1]) - 1] : undefined;
    if (!me) throw new Error(`REFUSED: no finding ${o.id} in ${o.file}\nNothing recorded.`);
    // 2026-12-16 (Codex review PR 113, family 27): every close run first deletes the old closed-by mark, so a run that does
    // not close (or is refused) never leaves an earlier "closed by" standing. Only this run's own CLOSED BY saves a new one.
    // Round 2: before any other check, so a run refused for a missing argument removes it too.
    const had = Object.hasOwn(me, 'closedBy');
    delete me.closedBy;
    if (had) save(o.file, data);
    const gone = had ? `${o.id.toUpperCase()}'s earlier closed-by mark is removed.` : 'Nothing recorded.';
    if (o.missing.length) throw new Error(`REFUSED: ${o.missing[0]} needs a value\n${gone}`);
    if (bare) throw new Error(`${bare}\n${gone}`);
    if (o.twice) throw new Error(`${o.twice}\n${gone}`);
    if (!o.repo || !o.pr || !o.by) throw new Error(`REFUSED: close needs --id F<n> --repo <repo> --pr <this PR's address> --by <the PR of the series that may close it>\n${gone}`);
    let r;
    try { r = closes({ repo: o.repo, pr: o.pr, by: o.by, where: me.where, combined: o.combined || '', result: o.result || '', how: o.how || '' }); }
    catch (e) { throw new Error(`REFUSED: ${e.message}\n${gone}`); }
    // Round 2 recheck: a run with no verdict starts this finding's own recheck and saves the combined tree it names
    // (`asked`); a verdict closes only on that tree, so a verdict typed for another finding's recheck closes nothing.
    if (!r.closed && r.combined && !o.result) { me.asked = r.combined; save(o.file, data); }
    if (r.closed && me.asked !== r.combined) r = { closed: false, line: `BLOCKER STAYS: ${me.where} — no recheck of this finding was started on git tree ${r.combined}: run this close without --combined and --result first, recheck the finding on that tree, then give its verdict` };
    // Round 3 (Codex check f114find, family 49): the recheck read this PR's head of now; it closes a finding of the record
    // only when that head is the commit the record reviews (a PR that moved on is reviewed again first).
    if (r.closed && data.at && (!r.heads || r.heads.pr !== data.at)) r = { closed: false, line: `BLOCKER STAYS: ${me.where} — the recheck read this PR at ${String(r.heads && r.heads.pr || 'an unknown head').slice(0, 12)}, not the reviewed commit ${data.at.slice(0, 12)}: review that commit with the plan again, then recheck` };
    if (!r.closed) return `${r.line}\n${o.id.toUpperCase()} stays a blocker; ${had ? 'its earlier closed-by mark is removed' : 'nothing recorded'}.`;
    // Round 2: the mark keeps what the report needs to ask GitHub again (repo, this PR's address, the combined tree).
    me.closedBy = { pr: Number(String(o.by).replace(/^#/, '')), order: r.lines.find((l) => l.startsWith('MERGE ORDER:')) || '', combined: r.combined, how: String(o.how || '').trim(), repo: path.resolve(o.repo), thisPr: String(o.pr) };
    save(o.file, data);
    return [...r.lines, `RECORDED: ${o.id.toUpperCase()} closed by PR #${me.closedBy.pr}`].join('\n');
  }
  if (cmd === 'dismiss') {
    const findings = data.findings.filter((f) => f.severity !== RELEASE);
    const n = /^F(\d+)$/i.exec(String(o.id || ''));
    const me = n ? findings[Number(n[1]) - 1] : undefined;
    if (!me) throw new Error(`REFUSED: no finding ${o.id || '(none given)'} in ${o.file}\nNothing recorded.`);
    // 2026-12-16 (Codex review PR 114, family 48): once; by a check stage that finished on the record's commit; at a file
    // and line that exist in that commit. Anything else is not sure: refused, nothing recorded.
    // Round 4 (verified Codex finding 6): "once" is a dismissal that still counts in the record of now (notCounted).
    const all = judge(findings), mine = all[findings.indexOf(me)];
    if (me.dismissed && !notCounted(mine, all, data.record)) throw new Error(`REFUSED: ${o.id.toUpperCase()} was already dismissed by "${me.dismissed.session}" at ${me.dismissed.at}; a finding is dismissed once\nNothing recorded.`);
    const commit = data.at;
    if (!commit) throw new Error(`REFUSED: ${o.file} is not a review record the plan opened for a commit (review-level.mjs plan --notes); nothing there can be dismissed\nNothing recorded.`);
    const session = String(o.session || '').trim();
    if (!session || NOT_A_CHECKER.test(session)) throw new Error('REFUSED: only a separate checking session can dismiss a finding: --session names that session, never the main session\nNothing recorded.');
    // Round 4 (finding 5): a reviewer is matched by add's own word match ("claude" in "claude review"): its own name at
    // once, a word of it once the check stage is found.
    const reported = (exact) => (me.by || []).some((r) => (exact ? nameKey(r.by) === nameKey(session) : names(r.by, session)));
    const self = () => new Error(`REFUSED: "${session}" reported this finding; a reviewer never dismisses its own finding. A separate checking session does.\nNothing recorded.`);
    if (reported(true)) throw self();
    // Round 4 (finding 6): the check stage of that name by its id, saved and checked, never its name. 1.6.5 item S: its newest
    // run, which must have ended done: an older done run would be recorded here and never count (notCounted).
    const stage = data.record.stages.filter((s) => s.kind === 'check' && nameKey(s.name) === nameKey(session)).at(-1);
    if (!stage || !stage.end || stage.status !== 'done' || !stage.id) throw new Error(`REFUSED: "${session}" is no finished check stage of this review's commit (review-reply.mjs stage start|end --kind check); only a check that ran dismisses a finding\nNothing recorded.`);
    if (reported(false)) throw self();
    // Round 3 (Codex check f114find, family 48): each finding needs a check of its own; one check dismisses one finding.
    const other = all.find((f) => f !== mine && f.dismissed && f.dismissed.stage === stage.id);
    if (other) throw new Error(`REFUSED: the checking session "${session}" already dismissed ${other.id}; each finding needs a check of its own\nNothing recorded.`);
    // Round 4 (finding 5): the check that confirmed another finding (its --session) never dismisses this one.
    const confirmed = all.find((f) => f !== mine && f.session && nameKey(f.session) === nameKey(session));
    if (confirmed) throw new Error(`REFUSED: "${session}" is the checking session of ${confirmed.id}; it never dismisses another finding. Each finding needs a check of its own.\nNothing recorded.`);
    const at = /^(.+):(\d+)(?:-(\d+))?$/.exec(String(o.at || '').trim());
    const from = at ? Number(at[2]) : 0, to = at ? Number(at[3] || at[2]) : 0;
    let count = -1;
    try { const t = execFileSync('git', ['-C', path.resolve(o.repo), 'cat-file', 'blob', `${commit}:${at[1]}`], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); count = t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0; } catch { /* not sure */ }
    if (from < 1 || to < from || to > count) throw new Error(`REFUSED: a dismissal names a file and line that exist in the reviewed commit ${commit.slice(0, 12)}: --repo <the review worktree> --at <file:line>\nNothing recorded.`);
    if (!String(o.why || '').trim()) throw new Error('REFUSED: --why "<what the checking session found at that line>" is needed\nNothing recorded.');
    me.dismissed = { session, stage: stage.id, at: String(o.at).trim(), why: String(o.why).trim(), commit };
    save(o.file, data);
    return `RECORDED: ${o.id.toUpperCase()} dismissed by the checking session "${session}" at ${me.dismissed.at}`;
  }
  if (!o.step || !o.why) throw new Error('REFUSED: --step "<the step that did not run>" and --why "<why>" are both needed\nNothing recorded.');
  data.skipped.push({ step: o.step, why: o.why });
  save(o.file, data);
  return `RECORDED: step not run — ${o.step}: ${o.why}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const out = main(process.argv.slice(2)); process.stdout.write(out + '\n'); if (out.startsWith('BLOCKER STAYS:')) process.exitCode = 1; } catch (e) { process.stderr.write(String(e.message) + '\n'); process.exitCode = 2; }
}
