#!/usr/bin/env node
// pr-findings.mjs — records the findings of a PR review, each with its severity and how it was verified, and prints the
// report. Nothing else.
//
// 2026-12-08 (owner, last fix part 2, C11): part 1 adds D2 to the review text: in a PR review each P0 and P1 gets its own
// checking session; each finding records how it was verified (separate session, failing test, repro steps run, or code
// only); a P0 or P1 with no verification is "code only"; the report names every step that did not run, and why. One
// review of safcsp/Schools PR #784 rated two P1 with no checking session; another used one session for all 8 notes; the
// verdict flipped between runs until every step ran. This command makes the record follow D2:
//   - a finding is refused without one of the four values (session, test, repro, code-only);
//   - a P0 or P1 with no checking session of its own (none named, or the same session named for another P0 or P1) is
//     reported as "code only", whatever value was typed;
//   - the report prints the value beside each finding, and the steps that did not run.
// In the other tools "P1" means place 1 (places.mjs, siblings.mjs). Here a severity is only given as --severity and always
// printed as "severity P1", never a bare P1, so the two cannot be mixed up.
//
// Usage:
//   pr-findings.mjs add --file <findings.json> --severity P0|P1|P2 --where <file:line> --text "<the finding>"
//                       --verified session|test|repro|code-only [--session <its own checking session>]
//                       [--how "<the test file, or the repro steps run and their result>"]
//   pr-findings.mjs skip --file <findings.json> --step "<the step that did not run>" --why "<why>"
//   pr-findings.mjs report --file <findings.json>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEVERITIES = ['P0', 'P1', 'P2'];
export const VERIFIED = {
  session: 'separate session',
  test: 'failing test',
  repro: 'repro steps run',
  'code-only': 'code only',
};
// A finding of these severities needs a checking session of its own (D2).
const OWN_SESSION = ['P0', 'P1'];
export const USAGE = 'Usage: pr-findings.mjs add --file <findings.json> --severity P0|P1|P2 --where <file:line> --text "<the finding>" --verified session|test|repro|code-only [--session <its own checking session>] [--how "<test file or repro steps and result>"]\n       pr-findings.mjs skip --file <findings.json> --step "<the step that did not run>" --why "<why>"\n       pr-findings.mjs report --file <findings.json>';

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
  const judged = judge(data.findings);
  const lines = [`PR FINDINGS: ${judged.length}`];
  for (const f of judged) {
    lines.push(`${f.id} · severity ${f.severity} · ${f.where} · verified: ${VERIFIED[f.shown]}${f.shown === 'session' ? ` (${f.session})` : ''}${f.how ? ` — ${f.how}` : ''}`);
    lines.push(`   ${f.text}`);
  }
  const notRun = [
    ...judged.filter((f) => OWN_SESSION.includes(f.severity) && f.shown === 'code-only').map((f) => `the checking session of ${f.id} (severity ${f.severity}): ${f.why}`),
    ...data.skipped.map((s) => `${s.step}: ${s.why}`),
  ];
  lines.push(`STEPS NOT RUN: ${notRun.length ? notRun.length : 'none'}`);
  for (const s of notRun) lines.push(`   - ${s}`);
  return lines.join('\n');
}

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
  if (!['add', 'skip', 'report'].includes(cmd) || !o.file) throw new Error(USAGE);
  if (o._.length > 1) throw new Error(`REFUSED: a bare word (${o._[1]}) is not read: give the severity as --severity P0|P1|P2\n${USAGE}`);
  const data = read(o.file);
  if (cmd === 'add') {
    const severity = String(o.severity || '').toUpperCase();
    if (!SEVERITIES.includes(severity)) throw new Error(`REFUSED: --severity must be P0, P1 or P2 (the finding's severity, not a place number)\n${USAGE}`);
    if (!o.verified || !Object.hasOwn(VERIFIED, o.verified)) throw new Error(`REFUSED: a severity ${severity} finding needs how it was verified: --verified session|test|repro|code-only\nNothing recorded.`);
    if (!o.where || !o.text) throw new Error(`REFUSED: --where <file:line> and --text "<the finding>" are needed\nNothing recorded.`);
    if (o.verified === 'session' && !o.session) throw new Error('REFUSED: --verified session needs --session <the name of its own checking session>\nNothing recorded.');
    if ((o.verified === 'test' || o.verified === 'repro') && !o.how) throw new Error(`REFUSED: --verified ${o.verified} needs --how "<${o.verified === 'test' ? 'the test file and its failing line' : 'the steps run and their result'}>"\nNothing recorded.`);
    data.findings.push({ severity, where: o.where, text: o.text, verified: o.verified, ...(o.session ? { session: o.session } : {}), ...(o.how ? { how: o.how } : {}) });
    save(o.file, data);
    const me = judge(data.findings).at(-1);
    return `RECORDED: ${me.id} · severity ${severity} · verified: ${VERIFIED[me.shown]}${me.why ? ` — ${me.why}` : ''}`;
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
  try { process.stdout.write(main(process.argv.slice(2)) + '\n'); } catch (e) { process.stderr.write(String(e.message) + '\n'); process.exitCode = 2; }
}
