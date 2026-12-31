// time.mjs: when each tool of Sanad worked for a branch, and the small table that `review done` makes of it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attempt, checkFile, linesOf, parse, branchOf, openPoints, readJson, reviewFile, textOf, topOf, treeOf } from './lib.mjs';

const fileOf = (cwd) => reviewFile(cwd).replace(/\.json$/, '-time.jsonl');
/** Writes one line about what a tool did. It never stops the work. */
export const stamp = (cwd, entry) =>
  attempt(() => {
    fs.mkdirSync(path.dirname(fileOf(cwd)), { recursive: true });
    fs.appendFileSync(fileOf(cwd), JSON.stringify(entry) + '\n');
  });
/** The work of a tool, with a stamp from its beginning to its end. On the second PC nothing is kept: the first one waits for it and counts. */
/** Is the review over, and nothing left before the push but the hand-over and one commit? */
const isRead = (top) => {
  const { alone, reads = [] } = readJson(reviewFile(top)) ?? {};
  return (alone || reads.some((r) => r.who === 'again')) && openPoints(top).every((p) => /^(?:done|one)$/.test(p.id));
};
export const timed = (tool, work) => async (args) => {
  const from = Date.now(),
    what = args.filter((a) => /^(?:--?\w+|app|wait|fill|run|start)$/.test(a)).join(' '),
    top = attempt(() => topOf(process.cwd()), '');
  let code = 2;
  try {
    return (code = await work(args));
  } finally {
    const why = tool === 'check' && !args.length && code ? attempt(() => readJson(checkFile(top, treeOf(top)))?.why, '') : '';
    if (tool === 'check' && !args.length && !code && !process.env.SANAD_THERE && attempt(() => isRead(top)))
      console.log('Only the hand-over is left: do it now, and wait for nobody. An example that nobody tried yet is named there.');
    // The app itself runs as long as the task does, so its time says nothing.
    if (top && !process.env.SANAD_THERE && what !== 'app') stamp(top, { tool, what, from, to: Date.now(), code, why });
  }
};

/** What a person typed in this session, without what they pasted: { at, text }. `pasted`: the first line of a paste. `from`: when Claude had stopped and waited for it. */
export function typedIn(transcript) {
  const out = [];
  let last = NaN;
  for (const line of textOf(transcript).split('\n')) {
    const e = parse(line);
    if (!e) continue;
    const before = last,
      at = Date.parse(e.timestamp);
    if (at) last = at;
    const waited = e.type === 'attachment' && e.attachment?.type === 'queued_command' ? e.attachment : null; // typed while Claude worked: its time is when it was typed, not when Claude got it
    if (
      waited
        ? waited.origin?.kind !== 'human'
        : e.type !== 'user' || e.isMeta || e.isSidechain || e.isCompactSummary || e.toolUseResult || (e.origin && e.origin.kind !== 'human')
    )
      continue;
    const content = waited ? waited.prompt : e.message?.content;
    const texts = Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text) : [content ?? ''],
      all = texts.join('\n'),
      pasted = /<pasted_content\b[^>]*>\s*([^\n<]*)/.exec(all)?.[1] ?? '',
      text = all.replace(/<(system-reminder|pasted_content|task-notification|agent-message)\b[^]*?(?:<\/\1>|$)/g, ' ');
    out.push({ at, text, pasted, from: waited ? at : before || at });
  }
  return out;
}
/** The log of the session that runs this tool. It is only read. */
function ownTranscript() {
  const all = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'),
    name = process.env.CLAUDE_CODE_SESSION_ID + '.jsonl';
  return attempt(() => fs.readdirSync(all), [])
    .map((folder) => path.join(all, folder, name))
    .find((file) => fs.existsSync(file));
}

const WORDS = {
  en: [
    'Time',
    'What',
    'How long',
    'The plan',
    'The build',
    'The reviews',
    'The checks',
    'The try-out',
    'Waiting for you',
    'From the first step until now',
    'They overlap, so the sum is more than the whole.',
    'Failed, and ran again',
    'When',
    'Why',
  ],
  ar: [
    'الوقت',
    'ماذا',
    'كم',
    'الخطة',
    'البناء',
    'المراجعة',
    'الفحوص',
    'تجربة التطبيق',
    'انتظارك',
    'من أول خطوة حتى الآن',
    'بعضها يعمل معًا، فمجموعها أكبر من الكل.',
    'فشل ثم أُعيد',
    'متى',
    'السبب',
  ],
};
const lasted = (ms) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
/** The part about the time, folded on the page. In Arabic for an Arabic page. '' when nothing was kept. */
export function timePart(cwd, isArabic) {
  const all = textOf(fileOf(cwd)).split('\n').map(parse).filter(Boolean),
    now = Date.now();
  if (!all.length) return '';
  const [title, what, long, plan, build, reviews, checks, tries, waiting, whole, overlap, failed, when, why] =
      WORDS[isArabic ? 'ar' : 'en'],
    of = (test) => all.filter(test),
    sum = (some) => some.reduce((ms, { from, to }) => ms + to - from, 0),
    review = (command) => of((s) => s.tool === 'review' && s.what === command && !s.code), // what it refused did not count
    planned = Math.max(0, ...['read', 'judge'].map((who) => review(who)[0]?.to ?? 0)) || review('plan')[0]?.to, // both come before the developer
    briefs = review('brief'),
    begins = attempt(() => linesOf(cwd, ['log', '-g', '--date=unix', '--format=%gd', 'refs/heads/' + branchOf(cwd)]).at(-1), '') ?? '',
    began = Math.min(Number(/\{(\d+)\}/.exec(begins)?.[1] ?? Infinity) * 1000, all[0].from),
    waits = typedIn(ownTranscript())
      .filter((t) => t.from >= began)
      .map((t) => ({ from: t.from, to: t.at })),
    // Each read lasts from its brief to the last report before the next one.
    reads = briefs.map(({ from }, i) => ({
      from,
      to: Math.max(
        from,
        ...review('add')
          .filter((s) => s.to > from && s.to < (briefs[i + 1]?.from ?? now))
          .map((s) => s.to),
      ),
    })),
    go = waits.find((w) => w.to >= planned)?.to ?? planned;
  const count = (some) => (some.length ? `${lasted(sum(some))} (${some.length}×)` : ''),
    tested = of((s) => /^(?:check|prove)$/.test(s.tool)),
    tried = of((s) => s.tool === 'remote'),
    rows = [
      [plan, planned && lasted(planned - began - sum(waits.filter((w) => w.to <= planned)))],
      [
        build,
        briefs.length && go && lasted(Math.max(0, briefs[0].from - go - sum(waits.filter((w) => w.from >= go && w.to <= briefs[0].from)))),
      ],
      [reviews, reads.length && lasted(sum(reads))],
      [checks, count(tested)],
      [tries, count(tried)],
      [waiting, waits.length && lasted(sum(waits))],
      [whole, lasted(now - began)],
    ].filter(([, value]) => value);
  const red = [...tested, ...tried].filter((s) => s.code).sort((a, b) => a.from - b.from),
    line = (cells) => `| ${cells.map((cell) => String(cell).replaceAll('|', '/')).join(' | ')} |`,
    table = (head, lines) => [line(head), line(head.map(() => '---')), ...lines.map(line)].join('\n'),
    clock = (at) => new Date(at).toTimeString().slice(0, 5);
  const again = red.map((s) => [clock(s.from), `\`${`${s.tool} ${s.what}`.trim()}\``, lasted(s.to - s.from), s.why || `exit ${s.code}`]);
  return `### ${title}\n\n${table([what, long], rows)}\n\n${overlap}\n${again.length ? `\n${failed}:\n\n${table([when, what, long, why], again)}\n` : ''}`;
}
