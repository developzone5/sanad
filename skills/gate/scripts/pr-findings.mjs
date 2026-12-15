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
// sibling's diff text. Every close run first deletes the finding's old closed-by mark.
//
// 2026-12-15 (owner, 1.6.0 item 8): "A finding that both reviewers confirmed is never lowered by the main session. A
// confirmed bug cannot become a question. Only a separate checking session can dismiss a finding, with file and line."
//   add ... --by <reviewer>:<severity>[,<reviewer>:<severity>]   the reviewers whose reports hold the finding, each with the
//       severity it gave. When two different reviewers gave it P0, P1 or P2, the finding is confirmed: --severity may not
//       be lower than the less severe of their two (P0 above P1 above P2 above release), so a confirmed bug is never
//       recorded as a release question. Refused, nothing recorded.
//   dismiss --file <findings.json> --id F<n> --session <the checking session> --at <file:line> --why "<why>"
//       the one way a finding leaves the verdict. The session is a checking session: never empty, never the main session,
//       never one of the reviewers that reported it. The report prints it as dismissed, with the session, the place and why.
//   verdict --file <findings.json>   prints the verdict the findings give (verdictOf): DO NOT MERGE while a P0 or P1 is open
//       (not dismissed, not closed by another PR of the series), NOT COMPLETE while one of them is still code only, else MERGE.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closes } from './series.mjs';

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

/** --by "claude:P1,codex:P0" → [{ by: 'claude', severity: 'P1' }, …]; throws on anything not plain. */
export function parseBy(text) {
  const out = [];
  for (const part of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([A-Za-z0-9_.-]+)\s*:\s*(P[012])$/i.exec(part);
    if (!m) throw new Error(`REFUSED: --by takes <reviewer>:<severity> pairs such as claude:P1,codex:P1, not "${part}"\nNothing recorded.`);
    out.push({ by: m[1], severity: m[2].toUpperCase() });
  }
  if (!out.length) throw new Error('REFUSED: --by names no reviewer\nNothing recorded.');
  return out;
}

/** The lowest severity a finding may be recorded at: the less severe of two different reviewers' severities; '' if not confirmed. */
export function floorOf(by = []) {
  const best = new Map();
  for (const r of by) {
    const k = r.by.toLowerCase();
    if (!best.has(k) || rankOf(r.severity) < rankOf(best.get(k))) best.set(k, r.severity);
  }
  if (best.size < 2) return '';
  const sorted = [...best.values()].sort((a, b) => rankOf(a) - rankOf(b));
  return sorted[1];
}
export const USAGE = 'Usage: pr-findings.mjs add --file <findings.json> --severity P0|P1|P2 --where <file:line> --text "<the finding>" --verified session|test|repro|code-only [--session <its own checking session>] [--how "<test file or repro steps and result>"]\n       pr-findings.mjs add --file <findings.json> --severity release --where <file:line> --text "<the question>" --fact "<the fact that would make it P1>" --searched "<the files and folders searched>"\n       pr-findings.mjs skip --file <findings.json> --step "<the step that did not run>" --why "<why>"\n       pr-findings.mjs close --file <findings.json> --id F<n> --repo <repo> --pr <this PR\'s address> --by <m> [--combined <tree> --result gone|still --how "<what the recheck read>"]\n       pr-findings.mjs dismiss --file <findings.json> --id F<n> --session <the checking session> --at <file:line> --why "<why>"\n       pr-findings.mjs verdict --file <findings.json>\n       pr-findings.mjs report --file <findings.json>\n       (add takes --by <reviewer>:<severity>[,<reviewer>:<severity>]: the reviewers that reported the finding)';

function read(file) {
  if (!fs.existsSync(file)) return { findings: [], skipped: [] };
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { findings: Array.isArray(data.findings) ? data.findings : [], skipped: Array.isArray(data.skipped) ? data.skipped : [] };
}
function save(file, data) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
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

/** The report lines: each finding with its value, then every step that did not run. */
export function report(data) {
  const questions = data.findings.filter((f) => f.severity === RELEASE);
  const judged = judge(data.findings.filter((f) => f.severity !== RELEASE));
  const lines = [`PR FINDINGS: ${judged.length}`];
  for (const f of judged) {
    lines.push(`${f.id} · severity ${f.severity} · ${f.where} · verified: ${VERIFIED[f.shown]}${f.shown === 'session' ? ` (${f.session})` : ''}${f.how ? ` — ${f.how}` : ''}`);
    lines.push(`   ${f.text}`);
    if (f.closedBy) lines.push(`   closed by PR #${f.closedBy.pr}; merge together or in order — not "do not merge" by itself`);
    if (f.by && f.by.length) lines.push(`   reported by ${f.by.map((r) => `${r.by} (severity ${r.severity})`).join(', ')}${floorOf(f.by) ? `; confirmed by two reviewers, never recorded below severity ${floorOf(f.by)}` : ''}`);
    if (f.dismissed) lines.push(`   dismissed by the checking session "${f.dismissed.session}" at ${f.dismissed.at} — ${f.dismissed.why}`);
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
export function verdictOf(data) {
  const questions = data.findings.filter((f) => f.severity === RELEASE);
  const judged = judge(data.findings.filter((f) => f.severity !== RELEASE));
  const open = judged.filter((f) => OWN_SESSION.includes(f.severity) && !f.dismissed && !f.closedBy);
  const codeOnly = open.filter((f) => f.shown === 'code-only');
  const verdict = codeOnly.length ? 'NOT COMPLETE' : open.length ? 'DO NOT MERGE' : 'MERGE';
  return { verdict, blockers: open, codeOnly, closed: judged.filter((f) => f.closedBy), dismissed: judged.filter((f) => f.dismissed), questions };
}
export const readFindings = (file) => read(file);

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`REFUSED: ${a} needs a value`);
      o[a.slice(2)] = v;
      i++;
    } else o._.push(a);
  }
  return o;
}

export function main(argv) {
  const o = args(argv);
  const cmd = o._[0];
  if (!['add', 'skip', 'report', 'close', 'dismiss', 'verdict'].includes(cmd) || !o.file) throw new Error(USAGE);
  if (o._.length > 1) throw new Error(`REFUSED: a bare word (${o._[1]}) is not read: give the severity as --severity P0|P1|P2\n${USAGE}`);
  const data = read(o.file);
  if (cmd === 'add') {
    const raw = String(o.severity || '');
    // 1.6.0 item 8: a finding two reviewers reported is recorded at no lower severity than both gave it.
    const by = o.by !== undefined ? parseBy(o.by) : [];
    const floor = floorOf(by);
    if (floor && rankOf(raw) > rankOf(floor)) {
      throw new Error(`REFUSED: two reviewers confirmed this finding (${by.map((r) => `${r.by} ${r.severity}`).join(', ')}): the main session never records it below severity ${floor}${raw.toLowerCase() === RELEASE ? ', and a confirmed bug is never a release question' : ''}. Only a separate checking session can dismiss it: pr-findings.mjs dismiss --id F<n> --session <its name> --at <file:line> --why "<why>"\nNothing recorded.`);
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
    data.findings.push({ severity, where: o.where, text: o.text, verified: o.verified, ...(o.session ? { session: o.session } : {}), ...(o.how ? { how: o.how } : {}), ...(by.length ? { by } : {}) });
    save(o.file, data);
    const me = judge(data.findings.filter((f) => f.severity !== RELEASE)).at(-1);
    return `RECORDED: ${me.id} · severity ${severity} · verified: ${VERIFIED[me.shown]}${me.why ? ` — ${me.why}` : ''}`;
  }
  if (cmd === 'close') {
    if (!o.id || !o.repo || !o.pr || !o.by) throw new Error('REFUSED: close needs --id F<n> --repo <repo> --pr <this PR\'s address> --by <the PR of the series that may close it>\nNothing recorded.');
    const findings = data.findings.filter((f) => f.severity !== RELEASE);
    const n = /^F(\d+)$/i.exec(String(o.id));
    const me = n ? findings[Number(n[1]) - 1] : undefined;
    if (!me) throw new Error(`REFUSED: no finding ${o.id} in ${o.file}\nNothing recorded.`);
    // 2026-12-16 (Codex review PR 113, family 27): every close run first deletes the old closed-by mark, so a run that does
    // not close (or is refused) never leaves an earlier "closed by" standing. Only this run's own CLOSED BY saves a new one.
    const had = Object.hasOwn(me, 'closedBy');
    delete me.closedBy;
    if (had) save(o.file, data);
    const gone = had ? `${o.id.toUpperCase()}'s earlier closed-by mark is removed.` : 'Nothing recorded.';
    let r;
    try { r = closes({ repo: o.repo, pr: o.pr, by: o.by, where: me.where, combined: o.combined || '', result: o.result || '', how: o.how || '' }); }
    catch (e) { throw new Error(`REFUSED: ${e.message}\n${gone}`); }
    if (!r.closed) return `${r.line}\n${o.id.toUpperCase()} stays a blocker; ${had ? 'its earlier closed-by mark is removed' : 'nothing recorded'}.`;
    me.closedBy = { pr: Number(String(o.by).replace(/^#/, '')), order: r.lines.find((l) => l.startsWith('MERGE ORDER:')) || '', combined: r.combined, how: String(o.how || '').trim() };
    save(o.file, data);
    return [...r.lines, `RECORDED: ${o.id.toUpperCase()} closed by PR #${me.closedBy.pr}`].join('\n');
  }
  if (cmd === 'dismiss') {
    const findings = data.findings.filter((f) => f.severity !== RELEASE);
    const n = /^F(\d+)$/i.exec(String(o.id || ''));
    const me = n ? findings[Number(n[1]) - 1] : undefined;
    if (!me) throw new Error(`REFUSED: no finding ${o.id || '(none given)'} in ${o.file}\nNothing recorded.`);
    const session = String(o.session || '').trim();
    if (!session || NOT_A_CHECKER.test(session)) throw new Error('REFUSED: only a separate checking session can dismiss a finding: --session names that session, never the main session\nNothing recorded.');
    if ((me.by || []).some((r) => r.by.toLowerCase() === session.toLowerCase())) throw new Error(`REFUSED: "${session}" reported this finding; a reviewer never dismisses its own finding. A separate checking session does.\nNothing recorded.`);
    if (!/^\S+:\d+(?:-\d+)?$/.test(String(o.at || '').trim())) throw new Error('REFUSED: a dismissal names the file and line that show the finding is not real: --at <file:line>\nNothing recorded.');
    if (!String(o.why || '').trim()) throw new Error('REFUSED: --why "<what the checking session found at that line>" is needed\nNothing recorded.');
    me.dismissed = { session, at: String(o.at).trim(), why: String(o.why).trim() };
    save(o.file, data);
    return `RECORDED: ${o.id.toUpperCase()} dismissed by the checking session "${session}" at ${me.dismissed.at}`;
  }
  if (cmd === 'verdict') {
    const v = verdictOf(data);
    return `VERDICT FROM FINDINGS: ${v.verdict} — ${v.blockers.length} open blocker(s)${v.codeOnly.length ? `, ${v.codeOnly.length} still code only` : ''}, ${v.closed.length} closed by another PR of the series, ${v.dismissed.length} dismissed by a checking session, ${v.questions.length} release question(s)`;
  }
  if (cmd === 'skip') {
    if (!o.step || !o.why) throw new Error('REFUSED: --step "<the step that did not run>" and --why "<why>" are both needed\nNothing recorded.');
    data.skipped.push({ step: o.step, why: o.why });
    save(o.file, data);
    return `RECORDED: step not run — ${o.step}: ${o.why}`;
  }
  return report(data);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const out = main(process.argv.slice(2)); process.stdout.write(out + '\n'); if (out.startsWith('BLOCKER STAYS:')) process.exitCode = 1; } catch (e) { process.stderr.write(String(e.message) + '\n'); process.exitCode = 2; }
}
