#!/usr/bin/env node
// review.mjs: keeps the plan and its page, writes the brief of each reviewer, keeps the open notes, and is the one gate at the end.
const USAGE = `ticket <file with the ticket and the developer's words, else its form is printed> | uses <name> ... | design <the downloaded design> | plan <file, else the form is printed> | brief [--small|--again|--pr <number> [<file with the ticket>]] | add <one|two|again> [<file>, else standard input] | show
tech [<file with a technical plan>, else its form is printed] | read|judge [<file with the answers of that helper>, else standard input] | done <file with "What was done"> | done --pr <number> <file with the comments of colleagues, each with your verdict>
answer <n> fixed | answer <n> refused "<file>:<line> <why>" | answer <n> same <m> --pr <number> | accept <n|Q1|check|read|one|base> "<words the developer typed>" | walk [<file> they have seen]`;
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { changedSince, isCode, isTest, planFor, PROSE, sameKind } from './check.mjs';
import { isPicture, readPlan, readReview, ticketOf, withWords } from './form.mjs';
import { cellsOf, isArabic, pageOf } from './html.mjs';
import * as lib from './lib.mjs';
import { claim } from './room.mjs';
import { stamp, timePart } from './time.mjs';

const { dirty, git, readJson, stateDir, tryGit } = lib;
const args = process.argv.slice(2),
  began = Date.now(),
  top = lib.topOf(process.cwd()),
  me = `node "${lib.ROOT}/scripts/review.mjs"`;
const say = (text) => console.log(text),
  fail = (text) => {
    say('review: ' + text);
    process.exit(2);
  };
const at = args.indexOf('--pr'),
  pr = at < 0 ? '' : (args.splice(at, 2)[1] ?? '?'),
  prFlag = pr && ' --pr ' + pr;
if (pr && !/^\d+$/.test(pr)) fail('give the number: --pr <number>');
const file = pr ? path.join(stateDir(top), `review-pr-${pr}.json`) : lib.reviewFile(top),
  folder = file.replace(/\.json$/, '').replace(/\\/g, '/');
const place = (kind, who) => `${folder}/${kind}-${who}.md`,
  planFile = folder + '/plan.md',
  planPage = folder + '/plan.html',
  ticketFile = folder + '/ticket.md',
  designFile = folder + '/design.json',
  gateFile = lib.gateFile(top),
  /** A name to press, never an address in the middle of a text. */
  firstLine = (name, page) => `Its first line, exactly so: **[${name}](${pathToFileURL(page)})**`,
  planPlaces = `${planFile}\nIts page: ${pathToFileURL(planPage)}`;
// Two reviewers may hand in at the same moment: one waits for the other.
fs.mkdirSync(path.dirname(file), { recursive: true });
for (const end = Date.now() + 60_000; !claim(file + '.lock'); await lib.sleep(50))
  if (Date.now() > end) fail('another review command is still at work. Try again');
let review = readJson(file);
const save = () => lib.writeJson(file, review);
const textOf = (from) => lib.textOf(from).trim();
/** The text of a file that the session wrote. It lies outside the project: rule 4. */
const given = (from) => {
  const text = textOf(from);
  if (!text) fail('give a file with text in it');
  const inside = path.relative(top, path.resolve(from));
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) fail(`${from} lies in the project. Write it into a folder outside`);
  return text;
};
const keep = (text, to) => {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(to, text + '\n');
};
/** The page of a text in our folder. Gives its link. */
const writePage = (name, text, how = {}) => {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(`${folder}/${name}.md`, text + '\n');
  fs.writeFileSync(`${folder}/${name}.html`, pageOf(text, { isTech: name === 'tech', ticket: ticketOf(textOf(ticketFile)), ...how }));
  return pathToFileURL(`${folder}/${name}.html`).href;
};
const promptOf = (name) => textOf(`${lib.ROOT}/agents/reviewer-${name}.md`).replace(/^---[^]*?\n---\s+/, '');
const LOCAL = /(?:localhost|127\.0\.0\.1):\d|\/\/(?:localhost|127\.0\.0\.1)/;
/** The lines that git gives, with every file name as it is. */
const list = (args) => lib.linesOf(top, args);

function diffText(from, to) {
  const files = git(top, ['diff', '--name-only', '-z', from, to]).split('\0'),
    quiet = files.filter((f) => MADE.test(f)).map((f) => ':(exclude,literal)' + f);
  const names = git(top, ['diff', '--stat=160', from, to]).trim(),
    body = git(top, ['diff', '-U5', '-M', from, to, '--', '.', ...quiet]);
  if (!names) fail('nothing is committed yet that could be read; commit the product code first');
  return (
    `## The change: \`git diff ${from.slice(0, 12)} ${to.slice(0, 12)}\`\n\n${names}\n\n` +
    (body.length < 200_000
      ? '````diff\n' + body + '\n````'
      : 'It is too long to print here. Read it file by file with the command above and ` -- <file>`.')
  );
}
const helper = (who, prompt) =>
  `Start the helper sanad:reviewer-${prompt} in the background with this message: "Read the brief ${place('brief', who)} and report."\n  It hands in its report itself. Then run: ${me} show${prFlag}\n  Its answer is the report instead? Save it, word for word, in a file and run: ${me} add ${who} <that file>${prFlag}`;
/** So nobody writes a note about it. */
const LATER = `## The tests come in a later commit

They are written while you read. That they are not here yet is no note. Is there one already? Read it.

`;
/** How a reviewer hands in its report. */
const handIn = (who) => `## Hand in your report

Run this in the project folder, with your whole report in the middle:

\`\`\`
${me} add ${who}${prFlag} <<'SANAD_REPORT'
<your report>
SANAD_REPORT
\`\`\`

It refuses something: correct the report and hand in all of it again. Then answer with one line, \`Handed in\`.
The command cannot run here? Answer with the whole report.

`;

const GUIDE =
    /(?:^|\/)(?:(?:AGENTS|CLAUDE|CONTRIBUTING|README|TESTING|DESIGN|STYLE\w*|CONVENTIONS)\.\w+|\.cursorrules)$|^\.(?:claude|cursor|github)\/(?:rules|(?:copilot-)?instructions)/i,
  SHARED =
    /(?:conftest|[Ff]ixtures?|[Hh]elpers?|[Ff]actor(?:y|ies)|[Bb]uilders?|[Ss]etup|[Uu]tils?|[Mm]ocks?|[Ss]hared|[Cc]ommon|Base|\bbase)(?:\/[^/]+)?\.\w+$/,
  MADE = /-lock\.(?:json|yaml)$|\.lockb?$|\.Designer\.cs$|ModelSnapshot\.cs$|\.min\.js$|\.snap$/,
  /** Translations: texts, as a README is. A code file there is one only when it has the name of a language. */
  TEXTS =
    /\.(?:po|pot|resx|strings|arb|xlf|xliff)$|(?:^|\/)(?:locales?|i18n|lang|languages|translations?)\/(?:.*\.(?:json|ya?ml|properties)|(?:.*\/)?[a-z]{2}(?:[-_][a-z]{2,4})?\.[jt]s)$/i;

/**
 * Which files belong to the tests, as the project itself shows it: a folder does when most of its code files are tests, whatever its name.
 * It does not when a big part of it has few tests: that is the product, with a bigger folder of tests beside it.
 */
function testSide(all) {
  const folders = new Map(),
    up = path.posix.dirname;
  for (const f of all.filter(isCode))
    for (let dir = up(f); dir !== '.'; dir = up(dir)) {
      const count = folders.get(dir) ?? { files: 0, tests: 0, product: 0 };
      count.files++;
      if (isTest(f)) count.tests++;
      folders.set(dir, count);
    }
  for (const [dir, { files, tests }] of folders) if (tests * 2 < files && up(dir) !== '.') folders.get(up(dir)).product += files;
  const ofTests = (dir) => {
    const { files, tests, product } = folders.get(dir) ?? {};
    return (tests * 2 > files && product * 3 <= tests) || (up(dir) !== '.' && ofTests(up(dir)));
  };
  const known = new Map();
  return (f) => {
    if (!known.has(f)) known.set(f, isTest(f) || (f.includes('/') && ofTests(up(f))));
    return known.get(f);
  };
}

/**
 * How this project does it, only names: its guides, and for each new or much changed file
 * - the two nearest files of its kind;
 * - the nearest example of every file name that comes back in three or more folders of its tree: a pattern of this project;
 * - the helper files above it, up to the top folder, and the nearest four from a helper folder on the way.
 * Ten names at most: the two like it, then the nearest.
 */
function likeThese(from, to) {
  const way = (a, b) => path.posix.relative(path.posix.dirname(a), path.posix.dirname(b)),
    far = (a, b) => way(a, b).match(/[^/]+/g)?.length ?? 0,
    lastWord = (f) => /[A-Z]?[a-z\d]*$/.exec(f.replace(/\.\w+$/, ''))[0];
  const changed = list(['diff', '--no-renames', '--numstat', from, to]).map((line) => line.split('\t')),
    sized = list(['ls-tree', '-r', '-l', from]).map((line) => /(\S+)\t(.*)$/.exec(line)),
    all = sized.filter(([, size]) => size !== '0').map(([, , f]) => f), // an empty file shows nothing
    guides = all.filter((g) => GUIDE.test(g) && (g[0] === '.' || changed.some(([, , f]) => !way(g, f).startsWith('..')))),
    groups = new Map();
  const nameOf = (f) => path.posix.basename(f),
    amongTests = testSide(all),
    byHand = all.filter((f) => !PROSE.test(f) && !MADE.test(f)),
    isHelper = (f) => !isTest(f) && SHARED.test(amongTests(f) ? f : nameOf(f)), // in the tests a folder of helpers counts too
    treeOf = (f) => [amongTests(f), f.split('/')[0]].join(), // its top folder, and the tests in it apart
    comesBack = [...Map.groupBy(byHand, (f) => [treeOf(f), nameOf(f)].join()).values()].filter((those) => those.length > 2),
    isPattern = new Set(comesBack.flat());
  for (const [added, , f] of changed) {
    if (PROSE.test(f) || MADE.test(f) || !(added > (all.includes(f) ? 39 : 0))) continue;
    const sameEnd = (o) => path.extname(o) === path.extname(f),
      others = byHand.filter((o) => o !== f && (sameEnd(o) || sameKind(o, f))),
      kind = (o) => [isTest(o), amongTests(o), isHelper(o), isPattern.has(o)].join(),
      cost = (o) => far(o, f) - (lastWord(o) === lastWord(f) ? 3 : 0) + (sameEnd(o) ? 0 : 5),
      nearest = (some) => {
        const costs = new Map(some.map((o) => [o, cost(o)]));
        return some.sort((a, b) => costs.get(a) - costs.get(b));
      };
    const like = others.filter((o) => kind(o) === kind(f)),
      examples = comesBack
        .filter(([one]) => treeOf(one) === treeOf(f))
        .flatMap((those) => nearest(those.filter((o) => o !== f)).slice(0, 1)),
      helpers = others.filter((o) => isHelper(o) && !isPattern.has(o) && (amongTests(f) || !amongTests(o))),
      above = helpers.filter((o) => !way(o, f).startsWith('..')),
      beside = nearest(helpers.filter((o) => /^\.\.(?!\/\.\.)/.test(way(o, f)))).slice(0, 4),
      shared = nearest([...new Set([...examples, ...above, ...beside])]),
      names = [...new Set([...nearest(like).slice(0, 2), ...shared])].slice(0, 10).join(', ');
    if (names) groups.set(names, [...(groups.get(names) ?? []), f]);
  }
  const lines = [...groups].map(([names, those]) => `- ${those.join(', ')}: like ${names}`);
  return `## How this project does it: \`git show ${from.slice(0, 12)}:<file>\`\n\n- Guides: ${guides.join(', ') || 'none'}\n${lines.join('\n')}\n\n`;
}

/** What is newer on these branches. No folder changes. */
function movedOn(commit, names) {
  let lines = '';
  for (const name of new Set(names.map((n) => 'origin/' + n))) {
    const ahead = git(top, ['rev-list', '--count', `${commit}..${name}`]).trim();
    if (ahead === '0') continue;
    const joined = spawnSync('git', ['merge-tree', '--write-tree', commit, name], { cwd: top, encoding: 'utf8' }),
      both = joined.stdout.split('\n')[0] || name; // git before 2.38 cannot join
    say(`${name} is ${ahead} commit(s) ahead.`);
    lines += `- \`${name}\` is ${ahead} commit(s) ahead. What is newer: \`git diff ${commit}...${name}\`. The two together: \`git show ${both}:<file>\` and \`git grep <text> ${both}\`\n`;
  }
  return lines && `## The shared branch moved on\n\n${lines}\n`;
}

/** A commit together with a newer base, so that what others changed there is no change of this branch. */
function withBase(commit, base) {
  const joined = spawnSync('git', ['merge-tree', '--write-tree', commit, base], { cwd: top, encoding: 'utf8' });
  return joined.status === 0 ? joined.stdout.trim() : commit;
}
/** Writes one brief for each reviewer and says how to start them. */
function hand(readers, text, commit, also = '') {
  fs.mkdirSync(folder, { recursive: true });
  // A new first read: what an earlier one left goes. The kept plan stays.
  const old = review.reads.length ? [] : ['one', 'two', 'again'].flatMap((who) => [place('brief', who), place('report', who)]);
  for (const name of [...old, folder + '/page.md', folder + '/page.html']) fs.rmSync(name, { force: true });
  Object.assign(review, { waiting: [], asked: { commit, tree: lib.treeOf(top, commit) } });
  for (const [who, prompt] of readers) {
    fs.writeFileSync(place('brief', who), `# Brief\n\nCommit ${commit}\n\n${handIn(who)}${also}${text}\n`);
    review.waiting.push('reviewer ' + who);
    say(helper(who, prompt));
  }
  save();
}

/** The lines of a report, without marks around them. */
const linesOf = (text) => text.split(/\r?\n/).map((l) => l.replace(/^[\s>*`-]+|[\s*`]+$/g, ''));
const WHOLE = 'The whole report is needed again, with these lines';
const has = (lines, name) => lines.some((l) => new RegExp(`^${name}\\W*\\|`, 'i').test(l));
/** What the reviewers named with this word: `Check`, what decides something, or `Choice`, a technical decision. */
const named = (word) => [
  ...new Set((review?.reads ?? []).flatMap((r) => linesOf(textOf(place('report', r.who))).filter((l) => has([l], word)))),
];
/** The heading of the technical decisions, in the plan and in "What was done". */
const DECISIONS = /^###.*(?:technical decision|القرارات التقنية).*\n([^]*?)(?=^#|$(?![^]))/im,
  NO_DECISION = /^\W*(?:no decision|لا قرار):.*\p{L}{2}/imu,
  DECISION_FORM =
    '### Technical decisions (القرارات التقنية), | what we use | instead of | why it is better here | the rule for any project |, or No decision: <why>';
/** The rows of the decisions in this text. Undefined: it says nothing about them. */
function decisionsIn(text) {
  const [, own = ''] = DECISIONS.exec(text) ?? [],
    rows = own.split('\n').filter((line) => cellsOf(line).length > 3 && isFull(cellsOf(line)));
  return rows.length > 1 || NO_DECISION.test(text) ? rows : undefined; // the first one names the columns
}
/**
 * Takes in a report: new notes, and in the second read a verdict on each earlier one. Of a later part only the new lines count.
 * Without a file it comes from the reviewer itself, on standard input.
 */
function add(who, from) {
  const name = 'reviewer ' + who,
    text = from ? given(from) : textOf(0),
    lines = linesOf(text),
    later = !review?.waiting.includes(name),
    begun = review?.waiting.concat(review.reads.map((r) => r.who)).some((w) => /again/.test(w));
  if (later && (begun || !review?.reads.some((r) => r.who === who)))
    fail(`no report of ${name} is awaited${begun ? ': the second read has begun' : ''}`);
  if (!text) fail('no report came on standard input');
  if (!later) keep(text, place('report', who));
  const plain = (l) => l.toLowerCase().replace(/\s+/g, ' '),
    known = new Set(later ? [...review.notes.map((n) => n.text), ...review.outside].map(plain) : []),
    fresh = (type) => lines.filter((l) => type.test(l) && !known.has(plain(l)));
  const found = fresh(/^(?:Blocker|Bug|Small)\W*\|/i),
    outside = fresh(/^(?:Outside|Ask)\W*\|/i), // both only go to the developer
    against = fresh(/^Against\W*\|\s*Q\d/i).map((l) => /(Q\d+)[\s|]*(.*)$/i.exec(l));
  const said = lines.map((l) => /^(Closed|Open)\W+(\d+)\b\W*(.*)$/i.exec(l)).filter(Boolean),
    verdicts = new Map(said.map((m) => [Number(m[2]), m]));
  const asked = who === 'again' ? review.notes.filter((n) => !n.closed && n.answer) : [],
    silent = asked.filter((n) => !verdicts.has(n.id));
  if (silent.length)
    fail(`the report says nothing about note ${silent.map((n) => n.id).join(', ')} (\`Closed <n>\` or \`Open <n> | <why>\`). ${WHOLE}`);
  const other = later ? /^(?:No faults\b|\w+\W*\|)/i : /^No faults\b/i;
  if (![...found, ...outside, ...asked].length && !lines.some((l) => other.test(l)))
    fail(`the answer of ${name} is no report: it has neither a fault line nor "No faults"`);
  if (!later && (who === 'two' || (who === 'one' && review.alone)) && !has(lines, 'Check'))
    fail(`${name} names nothing that decides (\`Check | <what is decided> | ...\`). ${WHOLE}`);
  const unread = !later && who !== 'two' && !has(lines, 'Read') && `${name} names no file it opened (\`Read | <files>\`). `;
  if (unread && !from) fail(unread + WHOLE);
  for (const [word, what] of [
    ['Choice', 'technical decision (`Choice | <file>:<line> | ...`'],
    ['Same', 'place where the project shows or computes the same already (`Same | <what> | <file>:<line> | ...`'],
    ['Value', 'value that the change decides by (`Value | <name> | <who writes it, and when> | <who shows it>`'],
    ...(!pr && readPlan(textOf(planFile)).questions.length
      ? [['Against', 'answer of the developer that the code speaks against (`Against | Q1 | <what> | <who loses what>`']]
      : []),
  ])
    if (!later && who === 'one' && !from && !has(lines, word)) fail(`${name} names no ${what}, or \`${word} | none\`). ${WHOLE}`);
  for (const n of asked) {
    const [, verdict, , why] = verdicts.get(n.id);
    if (/closed/i.test(verdict)) n.closed = true;
    else Object.assign(n, { late: true, reply: why || 'still open', answer: '' });
  }
  const last = Math.max(0, ...review.notes.map((n) => n.id)),
    now = Date.now();
  review.notes.push(...found.map((text, i) => ({ id: last + 1 + i, text, late: who === 'again', at: now })));
  review.outside.push(...outside);
  review.against = [...(review.against ?? []), ...against.map(([, ask, text]) => ({ ask, text, at: now }))];
  review.waiting = review.waiting.filter((w) => w !== name);
  if (later) fs.appendFileSync(place('report', who), text + '\n');
  else review.reads.push({ who, ...review.asked, at: now });
  save();
  say(
    `${name}: ${found.length} new note(s)${asked.length ? `, ${asked.filter((n) => n.closed).length} of ${asked.length} earlier notes closed` : ''}.`,
  );
  if (!from) return say('Kept. Answer with one line.');
  if (unread) say(unread + 'Ask it.');
  show();
}

function show() {
  const open = (review?.notes ?? []).filter((n) => !n.closed),
    [questions, outside] = [true, false].map((ask) => (review?.outside ?? []).filter((l) => /^Ask/i.test(l) === ask));
  const { gaps, planned, done } = readJson(gateFile) ?? {},
    waits = !pr && !review && planned && !done;
  if (waits && !gaps) return say(`The plan is not read yet. Now, ${READERS(readJson(gateFile))}`);
  if (waits && gaps.length)
    return say(`Not all is right yet. Correct each in its place in the plan, and keep it again:\n- ${gaps.join('\n- ')}`);
  if (!pr) say(textOf(planFile) ? 'The plan of this branch: ' + planPlaces : 'No plan is kept for this branch yet.');
  if (waits) return say(give());
  const checks = !review || review.reads.some((r) => r.who === 'again') ? [] : named('Check');
  if (checks.length) say('What decides, and who still gets past it:\n- ' + checks.join('\n- '));
  for (const n of open)
    say(`${n.id}. ${n.text}${n.answer ? '\n   answered: ' + n.answer : ''}${n.reply ? '\n   the reviewer keeps it open: ' + n.reply : ''}`);
  for (const { ask, text, words } of review?.against ?? [])
    if (!words)
      say(
        `Against the answer to ${ask}: ${text}. Tell the developer now, before you go on. Their words go in with: ${me} accept ${ask} "<their words>"`,
      );
  if (outside.length) say('Older than this change or outside the ticket. Do not fix it, tell the developer:\n- ' + outside.join('\n- '));
  if (questions.length) say('Questions for the developer. They stop nothing:\n- ' + questions.join('\n- '));
  if (pr) return;
  const points = lib.openPoints(top);
  say(
    points.length
      ? 'Before the push:\n' + points.map((p) => `- [${p.id}] ${/^\d/.test(p.id) ? 'note ' + p.id : p.what}. Do: ${p.how}`).join('\n')
      : 'Nothing stops the push: the check passed and the review is done. ' + lib.unreadChange(top),
  );
}

/** Nobody reads code that does not build: a minute here, or a read and a check for nothing. */
function mustBuild(base) {
  const tree = lib.treeOf(top),
    builds = () => planFor(top, changedSince(top, base)).lanes.some((lane) => lane.some((job) => /^(?:build|types)$/.test(job.kind)));
  if (fs.existsSync(lib.warmFile(top, tree)) || readJson(lib.checkFile(top, tree)) || !lib.attempt(builds, false)) return;
  fail(
    `first the build and the types of this commit: node "${lib.ROOT}/scripts/check.mjs" --warm. Red: fix it and commit, then this again`,
  );
}

function brief(ticketOfPr) {
  const both = ['one', 'two'].map((who) => [who, who]),
    fresh = { at: Date.now(), reads: [], notes: [], outside: [], waiting: [] },
    commit = git(top, ['rev-parse', 'HEAD']).trim(),
    withTicket = (text) => `## The ticket and the developer's own words\n\n${text}\n\n`;
  if (pr) {
    const view = ['pr', 'view', pr, '--json', 'title,body,baseRefName,headRefOid'],
      seen = spawnSync('gh', view, { cwd: top, encoding: 'utf8', windowsHide: true }),
      wrong = String(seen.stderr || seen.error).trim();
    if (seen.status !== 0) fail('gh cannot read this pull request: ' + wrong.split('\n')[0]);
    const { title, body, baseRefName: base, headRefOid: head } = JSON.parse(seen.stdout);
    git(top, ['fetch', '-q', 'origin']);
    git(top, ['fetch', '-q', 'origin', base, `pull/${pr}/head`]);
    review = { ...fresh, title };
    if (ticketOfPr) keep(given(ticketOfPr), ticketFile);
    else fs.rmSync(ticketFile, { force: true }); // the one of an earlier read
    const from = git(top, ['merge-base', 'origin/' + base, head]).trim(),
      change = diffText(from, head),
      elsewhere = `This folder stands on another commit. Read a file with \`git show ${head}:<file>\`, and search with \`git grep <text> ${head}\`.\n\n`,
      none = '## No ticket\n\nNone was found, so nothing is approved.\n\n',
      about = ticketOfPr ? withTicket(textOf(ticketFile)) : none,
      // On top of another pull request it goes into the shared branch later.
      shared = /^(?:staging|develop|dev|main|master)$/.test(base) ? base : lib.attempt(() => lib.baseOf(top, head).name, base),
      also = (commit === head ? '' : elsewhere) + movedOn(head, [base, shared]) + likeThese(from, head);
    return hand(
      both,
      `${about}## Pull request ${pr}: ${title}\n\nIts text is a claim, not an approval.\n\n${body}\n\n${change}`,
      head,
      also,
    );
  }
  const shared = lib.baseOf(top);
  const loose = dirty(top).map((l) => l.slice(3)),
    plan = textOf(planFile),
    ticket = textOf(ticketFile),
    task = `${ticket && withTicket(ticket)}## The plan\n\n${plan}\n\n`;
  tryGit(top, ['fetch', '-q', 'origin', shared.name]);
  const about = movedOn(commit, [shared.name]) + likeThese(shared.sha, commit);
  if (loose.length) say('Not committed, so nobody reads it: ' + loose.slice(0, 5).join(', '));
  mustBuild(shared.sha);
  if (args.includes('--again')) {
    if (!review?.reads.length || review.waiting.length) fail('the first read is not finished yet');
    // After a push, such as for a comment of a colleague, one read of what is new.
    const { there } = lib.onOrigin(top),
      isRead = review.reads.some((r) => r.who === 'again'),
      isAfterPush = isRead && there && there !== commit && review.pushed !== there;
    if (isRead && !isAfterPush) fail('there is no third round. Fix a late Blocker or Bug with its test, answer it and run check');
    if (isAfterPush) review.pushed = there;
    const silent = review.notes.filter((n) => !n.answer && !lib.isSmall(n)),
      notes = review.notes.filter((n) => n.answer),
      first = isAfterPush ? withBase(there, shared.sha) : review.reads[0].commit;
    if (silent.length) fail(`answer first: note ${silent.map((n) => n.id).join(', ')}`);
    const base = shared.sha,
      tests = changedSince(top, base).filter((f) => isTest(f) && fs.existsSync(path.join(top, f))),
      answered = notes.map((n) => `${n.id}. ${n.text}\n   Answer: ${n.answer}`).join('\n');
    const how =
      `## This is the second and last read${isAfterPush ? '. The rest is on GitHub and was read: only this change is new' : ''}\n\n` +
      (notes.length ? `The notes to answer:\n\n${answered}\n\n` : '') +
      (tests.length ? `All tests of this branch: \`git diff ${base.slice(0, 12)} ${commit.slice(0, 12)} -- ${tests.join(' ')}\`\n\n` : '');
    const change = first === commit ? 'Nothing changed since the first read.' : diffText(first, commit);
    return hand([['again', 'one']], task + change, commit, how + about);
  }
  if (!plan) fail(`keep the plan first: ${me} ticket <file>, then ${me} plan <file>`);
  const { grown, notes = [], outside = [], against = [] } = review ?? {};
  if (review?.reads.length && !grown) fail(`${lib.branchOf(top)} was read already; the next read is: ${me} brief --again`);
  review = grown ? { ...fresh, notes, outside, against } : fresh;
  const change = `${task}${grown ? 'The task grew. What was there before is read already: read only what is new, and how the two work together.\n\n' : ''}${diffText(grown ?? shared.sha, commit)}`;
  if (!args.includes('--small')) return hand(both, change, commit, LATER + about);
  const migration = changedSince(top, shared.sha).find((f) => /\.sql$|(^|\/)migrations?\//i.test(f));
  if (migration) fail(`a migration is no Small task (${migration}). Run it without --small`);
  review.alone = true;
  const jobs = 'Your report: the `Read` line, then the `Check` lines, then the faults of both jobs.',
    also = `${LATER}${about}## You are the only reviewer, so you do this job too\n\n${jobs}\n\n${promptOf('two')}\n\n`;
  hand(both.slice(0, 1), change, commit, also);
}

/** Does this reason name a line of a file that is there? */
function hasProof(why) {
  const files = [...list(pr ? ['ls-tree', '-r', '--name-only', review.asked.commit] : ['ls-files']), 'plan.md', 'ticket.md'];
  return [...why.matchAll(/:\d/g)].some(({ index }) => {
    const before = why.slice(0, index).replaceAll('\\', '/');
    return files.some((f) => before.endsWith(f) && !/[\w-]$/.test(before.slice(0, -f.length)));
  });
}
function answer(id, verdict, words = '') {
  const note = review?.notes.find((n) => n.id === Number(id)),
    why = words.trim().replace(/\s+/g, ' ');
  if (note && pr && verdict === 'same') {
    const first = review.notes.find((n) => n.id === Number(why));
    if (!first || first === note || first.answer) fail(`answer ${id} same <m>: the number of the note that stays and tells the same fault`);
    if (lib.isSmall(first) && !lib.isSmall(note)) fail(`the heavier one stays: answer ${first.id} same ${id}`);
    if (review.notes.some((n) => n.answer === 'same as ' + id))
      fail(`other notes are the same as ${id}, so it stays: answer ${first.id} same ${id}`);
    note.answer = 'same as ' + first.id;
    save();
    return say(`note ${id}: ${note.answer}. The page tells the fault once.`);
  }
  if (!note || !['fixed', 'refused'].includes(verdict))
    fail('answer <n> fixed, or answer <n> refused "<file>:<line> <why>", with the number of a note');
  if (verdict === 'refused' && !hasProof(why))
    fail(
      'the proof is missing: name the line that shows the note is wrong, as <file>:<line>. The file is one of the project, with its whole path from the top folder, or plan.md or ticket.md. No such line? Then the note stands',
    );
  note.answer = verdict === 'fixed' ? 'fixed' : 'refused: ' + why;
  save();
  say(`note ${id}: ${note.answer}. ${pr || note.late ? 'Nobody reads this one again.' : 'The second read decides.'}`);
}
function accept(id, words) {
  const point = lib.openPoints(top).find((p) => p.id === id),
    record = lib.acceptFile(top, lib.treeOf(top));
  if (!point || !words?.trim()) fail('give the name of an open point (see show) and the words the developer typed');
  const against = review?.against?.find((it) => it.ask === id);
  if (against) {
    against.words = words.trim();
    save();
  } else lib.writeJson(record, { ...readJson(record), [id]: { what: point.what, words: words.trim() } });
  say('Noted for exactly this code. The guard looks for these words in what the developer typed.');
}

const isFull = (cells) => cells.length > 0 && cells.every((cell) => /[\p{L}\p{N}]/u.test(cell));
/** The examples that begin a line or a table row. */
const examples = (text) =>
  text.split('\n').flatMap((line) => /^[\s|>*+#`-]*(?:E\d{1,2}(?!\w|\.\d)[\s,،*`]*)+/.exec(line)?.[0].match(/E\d+/g) ?? []);

/** What code says when there is nothing. */
const NOTHING = /\b(?:null|undefined|None|nil|NaN)\b|\{\s*\}|\[\s*\]/g;
/** The examples whose result only a programmer reads, such as `200, null`. */
const unreadable = (text) =>
  text.split('\n').flatMap((line) => {
    const numbers = examples(line),
      result = numbers.length ? (cellsOf(line).at(-1) ?? '') : '',
      rest = result.replace(NOTHING, '');
    return rest !== result && !/\p{L}{2}/u.test(rest.replace(/\b(?:and|or|OK)\b/gi, '')) ? numbers : [];
  });
const READABLE = ': the result says only what the code answers. Tell in words what somebody sees: "the form stays empty (200, null)"';

/** What the shared branch holds, for the checks of a plan. */
/** `commit`: what counts is there, such as the head of a pull request. Else the shared branch, with the files of this one. */
function repoOf(commit) {
  const sha = commit ?? lib.baseOf(top).sha,
    all = list(['ls-tree', '-r', '--name-only', sha]),
    ofTests = testSide(all),
    known = new Map(),
    bare = (text) => text.replace(/\s+/g, ''),
    /** The lines of each file whose path ends so. A file that only this branch has counts too. */
    of = (name) => {
      const mine = () => lib.attempt(() => [fs.readFileSync(path.join(top, name), 'utf8')], []),
        those = all.filter((f) => ('/' + f).endsWith('/' + name)).map((f) => git(top, ['show', `${sha}:${f}`]));
      if (!known.has(name))
        known.set(
          name,
          (those.length || commit ? those : mine()).map((text) => text.split(/\r?\n/)),
        );
      return known.get(name);
    },
    isProduct = (f) => !PROSE.test(f) && !MADE.test(f) && !TEXTS.test(f) && !ofTests(f) && !/migrations?\//i.test(f);
  return {
    length: (name) => Math.max(0, ...of(name).map((lines) => lines.length)),
    /** The lines of this block that the file does not have there, but for the new ones. */
    invented({ name, from, rows }) {
      const texts = of(name).map((lines) => bare(lines.slice(Math.max(0, from - 5)).join('\n')));
      return rows.filter(
        ({ sign, code }) =>
          sign !== '+' && !code.every((line) => texts.some((text) => line.split(/\.{3}|…/).every((it) => text.includes(bare(it))))),
      );
    },
    /** Where the product has a function with this name already, `<file>:<line>`, or ''. */
    defines(name) {
      const declares = new RegExp(
        `\\b(?:function|def|func|fn|fun|static|public|private|protected|internal|async|const|export)\\b[^=;(]*\\b${name}\\s*(?:<[^>]*>)?\\s*[(=]`,
      );
      const found = tryGit(top, ['grep', '-I', '-n', '-w', '-F', '-e', name, sha])
          .split(/\r?\n/)
          .filter((it) => isProduct(it.split(':')[1] ?? '')),
        isCommon = new Set(found.map((it) => it.split(':')[1])).size > 40, // a word of the language or its library, such as Select
        line = !isCommon && found.find((it) => declares.test(it));
      return line ? line.split(':').slice(1, 3).join(':') : '';
    },
    /** The code that begins at this place, up to its end. */
    bodyOf(place) {
      const [name, line] = place.split(':'),
        lines = (of(name)[0] ?? []).slice(line - 1, Number(line) + 39),
        depth = lines[0]?.search(/\S/),
        end = lines.findIndex((it, i) => i && it.trim() && it.search(/\S/) <= depth && !/^\s*[{)]/.test(it));
      return lines.slice(0, end < 0 ? lines.length : end + (/^\s*[}\])]/.test(lines[end]) ? 1 : 0)).join('\n');
    },
    /** The product files that write a value with this name, and the pages that show it. */
    uses(name, withLines) {
      const word = /[\w$]+$/.exec(name)?.[0];
      if (!word) return {};
      const writes = new RegExp(`\\b${word}\\s*=(?![=>])|(?<![=!<>])=\\s*${word}\\.\\w|\\.${word}\\s*,|,\\s*${word}\\.\\w`),
        // `Name = row.Name,` only hands it on.
        handsOn = new RegExp(`^\\s*${word}\\s*[=:]\\s*[\\w.!?()]*\\.${word}\\s*,?\\s*$`),
        found = tryGit(top, ['grep', '-I', '-n', '-i', '-w', '-F', '-e', word, sha])
          .split(/\r?\n/)
          .map((line) => /^[^:]*:([^:]+):(\d+):(.*)$/.exec(line))
          .filter((it) => it && isProduct(it[1])),
        files = (fits) => [...new Set(found.filter(([, f, , line]) => fits(f, line)).map(([, f, n]) => (withLines ? `${f}:${n}` : f)))];
      return { write: files((_, line) => writes.test(line) && !handsOn.test(line)), show: files((f) => PAGE.test(f)) };
    },
  };
}
/** A file that puts something before the eyes of a user. */
const PAGE = /\.(?:tsx|jsx|vue|svelte|razor|cshtml|aspx|ascx|html|erb|twig|blade\.php)$/i;

/** Before the plan is written: what each name of the code that the change decides by brings along, and the row of the plan for it. */
function uses(...names) {
  if (!names.length) fail('uses <name> ...: the rules, fields and columns that the change will read or write');
  const repo = repoOf(),
    some = (all = []) => all.slice(0, 15).join(', ') + (all.length > 15 ? `, and ${all.length - 15} more` : '');
  for (const name of names) {
    const place = repo.defines(name),
      { write, show } = repo.uses(name, true),
      first = (all) => `\`${all?.[0] ?? '<file>:<line>'}\``;
    say(`## ${name}${place ? `, at ${place}\n${repo.bodyOf(place)}` : ''}`);
    say(`Written: ${some(write) || 'nowhere'}\nShown: ${some(show) || 'on no page'}`);
    say(`The row: | \`${name}\` | <who writes it, and when>: ${first(write)} | <who shows it>: ${first(show)} |\n`);
  }
  say('What a rule above reads is such a name too: ask for those now, in one call.');
}

/** The windows of the design, so that none is forgotten: from the file of a canvas, a folder, or a text with one title in a line. */
async function design(from, ...words) {
  const at = from && path.resolve(from);
  if (!at || !fs.existsSync(at))
    fail(`design <the downloaded design: its canvas file or its folder, or a text with the title of one window in a line> ["<word>" ...]`);
  const found = [],
    see = (it, key) => {
      if (!it || typeof it !== 'object') return;
      const title = [it.title, it.name, it.label].find((text) => typeof text === 'string' && text.trim()),
        sized = [it.w ?? it.width, it.h ?? it.height].every((n) => typeof n === 'number');
      if (title && sized) {
        const file = [it.src, it.file, it.path, it.href, key].find((f) => /\.\w+$/.test(f ?? ''));
        found.push({
          title: title.trim(),
          file,
          width: Math.ceil(it.w ?? it.width),
          height: Math.ceil(it.h ?? it.height),
          at: [it.y ?? 0, it.x ?? 0],
        });
      }
      for (const [name, more] of Object.entries(it)) see(more, name);
    },
    open = (file) => {
      const text = textOf(file),
        data = lib.attempt(() => JSON.parse(text));
      if (data) see(data, '');
      else if (/\.(?:txt|md)$/i.test(file)) found.push(...text.split(/\r?\n/).flatMap((l) => (l.trim() ? { title: l.trim() } : [])));
    },
    files = fs.statSync(at).isDirectory() ? fs.readdirSync(at, { recursive: true }).map((f) => path.join(at, String(f))) : [at];
  files.filter((f) => files.length === 1 || /\.json$/i.test(f)).forEach(open);
  if (!found.length)
    for (const f of files.filter((it) => /\.(?:html|png|jpe?g|webp|svg)$/i.test(it)))
      found.push({ title: /<title>([^<]+)/i.exec(/html$/i.test(f) ? textOf(f) : '')?.[1].trim() ?? path.basename(f), file: f });
  const all = [...new Map(found.map((it) => [it.title.toLowerCase(), it])).values()].filter((it) => !/\bcopy(?: \d+)?$/i.test(it.title)),
    key = /\b[A-Z][A-Z\d]+-\d+\b/.exec(textOf(ticketFile))?.[0],
    wanted = words.length ? words : [key].filter(Boolean),
    mine = all.filter((it) => wanted.some((word) => it.title.toLowerCase().includes(word.toLowerCase()))),
    others = all.filter((it) => !mine.includes(it)).map((it) => it.title);
  if (!all.length)
    fail('no window with a title is in it. Write the title of each window you see into a text file, one in a line, and give that');
  if (!mine.length && others.length > 8)
    fail(
      `no window names ${wanted.join(', ') || 'the ticket'}. Which belong to it? design <file> "<word of their title>" ... There are:\n- ${others.join('\n- ')}`,
    );
  // The order of the designer: the number in a title, else the place on the board.
  const place = ({ title, at: [y, x] = [0, 0] }) => [Number(/^\W*(\d+)\b/.exec(title)?.[1] ?? 1e9), y, x],
    windows = (mine.length ? mine : all).sort((a, b) => place(a).reduce((order, n, i) => order || n - place(b)[i], 0));
  lib.writeJson(designFile, { windows: windows.map((it) => it.title) });
  say(`The design has ${windows.length} window(s) for this ticket. The plan shows each one, and at the end the app beside it:`);
  if (mine.length && others.length) say(`Not in the list, look whether one belongs to it: ${others.slice(0, 40).join(' | ')}`);
  const home = files.length > 1 ? at : path.dirname(at),
    near = fs.readdirSync(home, { recursive: true }).map((f) => path.join(home, String(f)));
  const { shoot, close } = await import('./browser.mjs');
  fs.mkdirSync(folder, { recursive: true });
  for (const [i, { title, file, width, height }] of windows.entries()) {
    const own = file && near.find((f) => path.basename(f) === path.basename(file)),
      line = (picture) => say(`D${i + 1} ${title}\n   ![D${i + 1} <name>](${picture}) | Step <n> | <what it cannot show>`);
    if (own && isPicture(own)) line(own);
    else if (own)
      line(
        await shoot('', `${folder}/D${i + 1}.png`, { design: own, width, height }).catch((e) => `no picture: ${e.message.split('\n')[0]}`),
      );
    else say(`D${i + 1} ${title}\n   Download ${file ?? 'its picture'} into ${home}, then run this again`);
  }
  await close();
  say('Look at each picture. One is empty or not cut to its window? README.md shows shoot');
}
/** An address where a design lies. */
const DESIGN = /https?:\/\/\S*(?:figma\.com|claude\.ai\/\S*(?:artifact|design)|sketch\.com|zeplin\.io|xd\.adobe|penpot|framer\.com)/i;

/** Keeps the ticket, and gives each of its lines a number: the plan answers each one. */
function ticket(from) {
  if (!from)
    return say(
      `The file, word for word, nothing left out:\n# <title>\n<the ticket as it stands there, with its headings as ## and its tables>\n\nAttachments: <name>, <name> (or none)\n\n## The developer's words\n<what they typed about it>`,
    );
  const text = given(from),
    { units, hasFiles } = ticketOf(text);
  if (!hasFiles) fail('the line `Attachments: <name>, <name>` is missing below the ticket. It has none? Attachments: none');
  if (!units.length) fail('the ticket has no line. No ticket? Then what the developer asked for, word for word');
  keep(text, ticketFile);
  say(`Kept: ${ticketFile}\nEach line has a number. Part 2 of the plan has a row for each, with its translation`);
  let section;
  for (const unit of units) {
    if (unit.section !== section) say(`### ${(section = unit.section) || '(no heading)'}`);
    const todo = unit.file
      ? ` [${isPicture(unit.text) ? 'picture: download it and LOOK at it' : 'file: open it'}]`
      : unit.link
        ? ' [link: open it]'
        : '';
    say(`T${unit.id} ${unit.text.split('\n')[0].slice(0, 110)}${unit.text.includes('\n') ? ' ...' : ''}${todo}`);
  }
  if (units.some((unit) => unit.file || unit.link))
    say(
      'A picture or a file cannot be opened? Ask the developer for it now, before the plan. What it shows is never guessed. A recording whose content the ticket tells in words: Told in T4-T6.',
    );
}

const HELPERS = { read: 'reader', judge: 'judge' },
  startOf = (what) =>
    `Start the helper sanad:${HELPERS[what]} in the background with this message: "Read ${planFile}${what === 'judge' ? ` and ${ticketFile}` : ' and nothing else'}. Hand in with: ${me} ${what}"`,
  /** Which of the two who read the plan first have not handed in. */
  unheard = (gate) => Object.keys(HELPERS).filter((what) => !gate?.heard?.[what]),
  READERS = (gate) => `in one message: ${unheard(gate).map(startOf).join('; ')}. When both are back run: ${me} show`,
  /** Who saw the fault in the app understands the plan. So that comes first. */
  give = () => {
    const { tree, links } = readJson(lib.openedFile(top)) ?? {},
      seen = tree === lib.treeOf(top) && links?.join(' ');
    return `Now end your turn. ${firstLine('The Plan', planPage)}. Then: ${seen ? `**See it first**: ${seen}, the login, the clicks, the fault they see there` : '**See it first**, as soon as the runner opened the page of the fault'}; then the short version, your questions. No commit passes before they answer`;
  };
function plan(from) {
  if (!from) return say(textOf(lib.ROOT + '/plan.md'));
  if (!textOf(ticketFile)) fail(`the ticket comes first: ${me} ticket <file>. It gives each line its number`);
  const dir = path.dirname(path.resolve(from)),
    // The helpers look at the pictures too, from another folder.
    text = given(from).replace(
      /(!\[[^\]]*\]\()((?!https?:)[^()]+(?:\([^()]*\)[^()]*)*)\)/g,
      (_, name, file) => `${name}${path.resolve(dir, file)})`,
    ),
    gone = [...text.matchAll(/!\[[^\]]*\]\(((?!https?:)[^()]+(?:\([^()]*\)[^()]*)*)\)/g)].map((m) => m[1]).filter((f) => !fs.existsSync(f)),
    told = ticketOf(textOf(ticketFile)),
    { gaps, heard, planned } = readJson(gateFile) ?? {},
    windows = readJson(designFile)?.windows,
    read = readPlan(text, { ticket: told, repo: repoOf(), windows }),
    noDesign = read.sections.some((it) => it.rows.some((row) => row.cover.without !== undefined && DESIGN.test(row.own.join()))),
    /** The questions that the ticket or the project answers already, as the judge found. */
    answered = (gaps ?? []).flatMap((gap) => /^Q\d+\s*\|\s*answered\s*\|\s*([^|]*?)\s*\|/i.exec(gap)?.[1] ?? []),
    /** The table of a split: each row begins with the number of its part. */
    parts = Math.max(0, ...[...text.matchAll(/^\s*\|[\s*`]*Part (\d+)[\s*`]*\|/gm)].map((m) => Number(m[1]))),
    faults = [
      LOCAL.test(text) && 'it holds a local address. Take it out',
      !windows &&
        !noDesign &&
        told.units.some((unit) => DESIGN.test(unit.text)) &&
        `the ticket names a design. First list its windows, so that none is forgotten: ${me} design <the downloaded design>`,
      !examples(text).includes('E1') && 'part 8 has no examples: | E1 | who did what, with real values | what must appear |',
      unreadable(text).length && unreadable(text).join(', ') + READABLE,
      ...answered
        .filter((ask) => read.questions.some((q) => ask && (q.ask.includes(ask) || ask.includes(q.ask))))
        .map((ask) => 'the ticket or the project answers this question already, take it out: ' + ask),
      gaps?.length && withWords(text, told) === textOf(planFile) && 'nothing changed, and there is still open: ' + gaps.join('; '),
      gone.length && 'these pictures are not there: ' + gone.join(', '),
      ...read.faults,
    ].filter(Boolean);
  if (faults.length) fail('the plan is not kept:\n- ' + faults.join('\n- '));
  // The task grew after its last read: what is new gets two reads of its own, and the notes stay.
  const last = review?.reads.at(-1),
    rows = (of) =>
      of
        .split('\n')
        .filter((line) => examples(line).length)
        .join('\n');
  if (
    last &&
    (last.who === 'again' || review.alone) &&
    !review.waiting.length &&
    rows(text) !== rows(readJson(gateFile)?.plan ?? textOf(planFile))
  ) {
    Object.assign(review, { grown: last.commit });
    save();
    say(`The examples are new, so the new code is read too. Commit it, then run: ${me} brief, with --small for one reviewer`);
  }
  // One reader reads it once. Then the guard waits for the developer. A plan they changed needs neither.
  lib.writeJson(gateFile, {
    done: false,
    pictures: dir,
    parts,
    planned: gaps && !gaps.length ? planned : Date.now(),
    heard: gaps && heard,
    gaps: gaps && [],
  });
  for (const it of read.wide) say(it);
  writePage('plan', withWords(text, told), { folders: [dir] });
  // What the plan has and its page lost is a fault of this tool, and the developer would never know.
  const there = textOf(planPage).split('<img ').length - 1,
    wanted = [...text.matchAll(/^!\[[^\]]*\]\((?!https?:)/gm)].length;
  if (there < wanted) say(`Tell the developer: the page shows ${there} of ${wanted} pictures. That is a fault of Sanad`);
  say(
    gaps
      ? `Kept: ${planPlaces}${gaps.length ? '\n' + give() : ''}`
      : `Kept: ${planFile}\nThe developer hears nothing of it yet, no question either: first, ${READERS()}`,
  );
}
/** The technical plan: on it both sides agree before they build. */
function tech(from) {
  if (!from) return say(textOf(lib.ROOT + '/tech.md'));
  const text = given(from),
    sides = text.split(/^(?=## )/m).filter((part) => /^## .*(?:front|back|فرونت|باك) ?-?(?:end|اند)/i.test(part)),
    tracked = list(['ls-files']),
    isThere = (f) => tracked.some((it) => it === f || it.endsWith('/' + f)),
    faults = LOCAL.test(text) ? ['it holds a local address. Take it out'] : [];
  if (!sides.length) faults.push('it has no side: ## back-end or ## front-end (## باك اند، ## فرونت اند)');
  if (sides.length > 1 && !/^`(?:GET|POST|PUT|PATCH|DELETE|WS) \S+`\s*$/m.test(text))
    faults.push('two sides, and no request between them: a line `GET /path`, below it the table of what goes and what comes');
  for (const part of sides) {
    const name = part.split('\n')[0].slice(3),
      rows = part
        .split('\n')
        .filter((line) => /^\s*\|/.test(line) && !/^[\s:|-]*$/.test(line))
        .map(cellsOf),
      files = rows.filter((c) => c.length === 2),
      chosen = rows.filter((c) => c.length === 4).slice(1),
      lost = files.flatMap((c) => (/new|جديد/i.test(c[1]) ? [] : [c[0].replace(/`/g, '')])).filter((f) => !isThere(f)),
      bad = chosen.find((c) => !isFull(c) || c.some((cell, i) => cell.length > (i < 3 ? 40 : 90)));
    if (!chosen.length || bad)
      faults.push(
        `${name}: its decisions, | <what about> | <what we use> | <instead of> | <why> |, 40 letters in a cell, 90 in the last${bad ? '. Not so: ' + bad.join(' | ').slice(0, 90) : ''}`,
      );
    if (!files.length) faults.push(`${name}: its files, | \`<file>\` | <what changes in it> |`);
    if (lost.length) faults.push(`${name}: the project has no ${lost.join(', ')}. A new file says so: new (جديد)`);
  }
  if (faults.length) fail('the technical plan is not kept:\n- ' + faults.join('\n- '));
  say(`Kept: ${writePage('tech', text)}`);
}
/** Takes in the answers of the reader, who knows only the page, or of the judge, who holds it against the ticket and the code. */
function hear(what, from) {
  const lines = linesOf(from ? given(from) : textOf(0)),
    { cases, questions } = readPlan(textOf(planFile)),
    wanted =
      what === 'read'
        ? ['1', '2', '3', '4', '5', '6']
        : ['Lines', 'Values', ...questions.map((q) => 'Q' + q.id), ...cases.map((it) => it.id)],
    silent = wanted.filter((it) => !lines.some((l) => new RegExp(`^${it}\\s*\\|.*\\p{L}{2}`, 'iu').test(l)));
  if (silent.length)
    fail(
      `${silent.join(', ')} has no answer: ${silent[0]} | ${what === 'read' ? '<the answer, or missing: what the page does not say>' : 'fine | <what you looked at>, or what is wrong, as your page says'}`,
    );
  const gate = readJson(gateFile),
    heard = {
      ...gate?.heard,
      [what]: lines
        .filter((l) => /^\w+\s*\|\s*(?:missing|answered)\b|^word\s*\|/i.test(l))
        // The question itself goes with it, so that it cannot come back.
        .map((l) =>
          l.replace(/^Q(\d+)\s*\|\s*answered\s*\|/i, (_, id) => `Q${id} | answered | ${questions.find((q) => q.id === Number(id))?.ask} |`),
        ),
    };
  lib.writeJson(gateFile, {
    ...gate,
    heard,
    ...(!unheard({ heard }).length && { gaps: Object.values(heard).flat(), planned: Date.now() }),
  });
  say('Kept. Answer with one line.');
}
const read = (from) => hear('read', from),
  judge = (from) => hear('judge', from);

/** What the branch changed: its product files with their lines, and those that need only a name. */
function codeOfBranch() {
  const from = git(top, ['merge-base', 'origin/' + lib.intoOf(top), 'HEAD']).trim(),
    diff = (...how) => git(top, ['diff', '-M', ...how, from, 'HEAD']),
    names = diff('--name-only', '-z').split('\0').filter(Boolean),
    // A line of code has a sign before it, so only git itself begins a line with these words.
    own = diff('-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short').split(/^(?=diff --git )/m),
    ofTests = testSide(list(['ls-files'])),
    lines = new Map(
      names.map((f, i) => [
        f,
        (own[i] ?? '')
          .replace(/^[^]*?(?=^@@ |$(?![^]))/m, '')
          .replace(/^\\ .*\n/gm, '')
          .trimEnd(),
      ]),
    ),
    isName = (f) => PROSE.test(f) || MADE.test(f) || TEXTS.test(f);
  return { product: new Map([...lines].filter(([f]) => !isName(f) && !ofTests(f))), others: names.filter((f) => isName(f) && !ofTests(f)) };
}
/** The file that a row of "The code from start to end" speaks about. */
const fileOf = (line, product) => {
  const [name = '', ...told] = cellsOf(line),
    f = name.replace(/[`*]/g, '');
  return product.has(f) && told.length > 1 && told.slice(0, 2).every((it) => isFull([it])) ? f : '';
};
/** Puts the real change below the row of each file, and the other names after the last one. */
function withCode(part, { product, others }) {
  const lines = part.split(/\r?\n/),
    files = lines.map((line) => fileOf(line, product)),
    isRow = (line = '') => /^\s*\|/.test(line),
    isRule = (line = '') => isRow(line) && /^[\s:|]*-[\s:|-]*$/.test(line),
    last = files.findLastIndex(Boolean),
    unnamed = others.filter((f) => !part.includes(f)).map((f) => `\`${f}\``),
    out = [];
  for (const [i, line] of lines.entries()) {
    const isHead = (isRule(lines[i + 1]) && files[i + 2]) || (isRule(line) && files[i + 1]); // the head of a table that is no table any more
    if (files[i]) out.push('', '```change', line.trim(), ...product.get(files[i]).split('\n'), '```', '');
    else if (!isHead) out.push(...(files[i - 1] && isRow(line) && !isRule(lines[i + 1]) ? ['| | |', '|---|---|'] : []), line);
    if (i === last && unnamed.length) out.push(unnamed.join(', '), '');
  }
  return out.join('\n');
}
/** `![D1](<picture of the app>) | same`, or `D1 | not compared: <why>`: what the part says about each window of the design. */
const builtIn = (part) =>
  new Map(
    part.split(/\r?\n/).flatMap((line) => {
      const [, id, file, note = ''] =
        /^[\s|>*-]*(?:!\[)?D(\d+)\b(?:[^\]|]*\]\(((?:[^()]|\([^()]*\))+)\))?\s*\|\s*(.*?)[\s|]*$/.exec(line) ?? [];
      return id && /\p{L}{2}/u.test(note) ? [[Number(id), { line, file, note }]] : [];
    }),
  );
/** Puts the window of the design beside the one of the app. `dir`: where the part lies. */
function withPairs(part, kept, dir) {
  const { sections } = readPlan(kept.slice(kept.search(/^## \**1\b/m))),
    wanted = new Map(sections.flatMap((it) => it.pictures).map((it) => [it.id, it]));
  for (const [id, { line, file, note }] of builtIn(part)) {
    const { name = 'D' + id, file: from = '' } = wanted.get(id) ?? {};
    part = part.replace(line, () => ['', '```pair', name, from, file ? path.resolve(dir, file) : '', note, '```', ''].join('\n'));
  }
  return part;
}
/** Does a line begin with this sign and say something? */
const hasList = (part, sign) => new RegExp(`^[-*+ \\t]*${sign}.*\\p{L}{2}`, 'mu').test(part);

/** The one gate at the end: it names at once all that "What was done" lacks. */
function done(from) {
  if (pr) return answerPage(from);
  const part = given(from),
    gate = readJson(gateFile) ?? {},
    kept = gate.plan ?? textOf(planFile), // the plan as it was written
    tree = lib.treeOf(top),
    accepted = readJson(lib.acceptFile(top, tree)) ?? {},
    opened = readJson(lib.openedFile(top)),
    { links = [], accounts = [], pages = [] } = opened?.tree === tree ? opened : {};
  if (!kept) fail('no plan is kept for this branch');
  const all = lib.openPoints(top),
    points = all.filter((p) => !/^(?:done|one)$/.test(p.id) && !p.words && accepted[p.id]?.what !== p.what), // the commits become one after this
    read = all.some((p) => p.id === 'read') || review.alone || review.reads.some((r) => r.who === 'again'),
    rows = part.split('\n').map(cellsOf).filter(isFull),
    solved = rows.filter((c) => c.length > 4 && /^[\d\s,،]+$/.test(c[0]) && /[A-Za-z_]\d*:\d/.test(c.join())),
    numbers = solved.flatMap((c) => c[0].match(/\d+/g)),
    tried = part.split('\n').flatMap((line) => (/^[✔✘].*\p{L}{2}/u.test(cellsOf(line)[1] ?? '') ? examples(line) : [])),
    // Only the exact addresses that Sanad opened itself.
    ours = [...links, ...pages.map((page) => page.door)],
    others = (part.match(/https?:\/\/(?:localhost|127\.0\.0\.1)[^\s|)>`،]*/g) ?? [])
      .map((it) => it.replace(/[.,;:*]+$/, ''))
      .filter((it) => !ours.includes(it)),
    steps = rows.filter((c) => /^\d+$/.test(c[0]) && c.length === 4),
    code = codeOfBranch(),
    decisions = decisionsIn(part),
    choices = [...new Set(named('Choice').flatMap((l) => /([\w.-]+\.\w+):\d/.exec(l)?.[1] ?? []))],
    explainedFiles = part.split('\n').map((line) => fileOf(line, code.product)),
    /** What of a list the part does not hold, and the form it wants. */
    lacks = (list, holds, form) => [list.filter((it) => !holds(String(it))).join(', ')].filter(Boolean).map((these) => these + form);
  const windows = readJson(designFile)?.windows ?? [],
    built = builtIn(part),
    isShown = ({ file, note } = {}) =>
      file ? fs.existsSync(path.resolve(path.dirname(from), file)) : /^(?:not compared|لم تُ?قارن)\s*:/i.test(note);
  const missing = [
    ...points.map((p) => `${p.what}. Do: ${p.how}`),
    ...(read ? [] : [`the second read. Do: ${me} brief --again`]),
    ...lacks(
      [...new Set(examples(kept))].sort((a, b) => a.slice(1) - b.slice(1)),
      (e) => tried.includes(e),
      ': | E1 | ✔ what was seen |, or ✘ what went wrong, or why nobody tried it',
    ),
    ...lacks(unreadable(part), () => false, READABLE),
    ...lacks(
      windows.map((_, i) => i + 1),
      (id) => isShown(built.get(Number(id))),
      ': the window of the design with this number beside the one of the app, a line ![D1](<picture of the app>) | same, or what differs and why; or D1 | not compared: <why>',
    ),
    ...lacks(
      (review?.notes ?? []).map((n) => n.id),
      (id) => numbers.includes(id),
      ': the notes, | 1 | the fault | why it is one | how it was solved | <file>:<line> |, or | 2, 3 | for small ones',
    ),
    ...lacks(
      [...code.product.keys()],
      (f) => explainedFiles.includes(f),
      ': the code from start to end, | <file> | what it did before | what it does now |',
    ),
    ...(decisions ? [] : [`the decisions as they are in the code now: ${DECISION_FORM}, with <file>:<line> as the last cell`]),
    ...lacks(choices, (f) => decisions?.some((row) => row.includes(f)), ': the decision that a reviewer named there, as a row'),
    ...(hasList(part, '✔') ? [] : ['the list "Closed": a line that begins with ✔ for each thing that the ticket asked and is done']),
    ...(hasList(part, '✘')
      ? []
      : ['the list "Left": a line that begins with ✘ for each thing that is not done, and why, or that nothing is left']),
    ...(/^\s*```.*\bchange\s*$/m.test(part) ? ['a code block named change goes out: the change comes from git'] : []),
    ...lacks(others, () => false, ' goes out: Sanad did not open exactly this address on this code'),
    ...lacks(links, (link) => part.includes(link), ': the link to try it'),
    ...lacks(accounts, (name) => part.toLowerCase().includes(name.toLowerCase()), ': the account, with its login and password'),
  ];
  const idle = accounts.filter((name) => !steps.some((c) => c[1].toLowerCase().includes(name.toLowerCase())));
  if (links.length && (!steps.length || idle.length))
    missing.push(`the steps${idle.length ? ' of ' + idle.join(', ') : ''}: | 1 | <account>: what to do | before our change | now |`);
  if (steps.length > 3 * Math.max(1, accounts.length))
    missing.push(`${steps.length} steps are too many: three at most for an account, those that worked in Sanad's own browser`);
  if (!links.length && !/^\W*No link:.*\p{L}{2}/imu.test(part))
    missing.push(
      `the link. Do: node "${lib.ROOT}/scripts/remote.mjs" app wait <role> <path> "<words that only this page shows>". There can be none: write the line No link: <why>`,
    );
  if (missing.length) fail('the hand-over is not complete. Missing:\n- ' + missing.join('\n- '));
  const [, title, rest] = /^(# .*\n)?([^]*)$/.exec(kept);
  const time = timePart(top, isArabic(kept)),
    planned = rest;
  writePage('plan', `${title ?? ''}\n${withCode(withPairs(part, kept, path.dirname(from)), code)}\n\n${time}\n${planned}`.trim(), {
    folders: [path.dirname(from), gate.pictures ?? folder],
  });
  const back = planFor(top, [...code.product.keys()], { parts: null }).server; // in the order of the request
  lib.writeJson(gateFile, { ...gate, done: true, plan: kept, at: Date.now(), walk: explainedFiles.filter((f) => back.includes(f)) });
  say('The hand-over is complete.');
  show();
  const tries = pages.map(
    ({ role, link, door }) =>
      `- ${role || 'without a sign-in'}: ${link}${door ? ` (sign in at ${door})` : ''}, with the login and the password`,
  );
  say(
    `End your turn now. The push waits until the developer has answered. Your last message, with nothing after it:
- ${firstLine('The Result', planPage)}
- the problem in one everyday sentence
- for each main example one line, who did what, and a table: the place, before (what was wrong, in brackets), now
${tries.join('\n') || '- no link, and why'}
- the steps of each account, three at most, each with what you should see; then what is left, a line each
- its last line: Tell me when you have tried it, then we walk through the code.`,
  );
}

/** After the try, the developer sees each back-end file and why it is so, until they say push. */
function walk(...seen) {
  const gate = readJson(gateFile),
    left = gate?.walk?.filter((f) => !seen.includes(f)) ?? [];
  if (!gate?.done) fail('the hand-over comes first');
  lib.writeJson(gateFile, { ...gate, walk: left, at: Date.now() });
  say(
    left.length
      ? `Next: ${left[0]}. They wrote push? Then push`
      : 'All back-end files are seen. Offer the pages, or ask for the word push.',
  );
}

/** What people wrote on the pull request, as GitHub has it. */
function commentsOf() {
  const asked = (...args) => {
      const seen = spawnSync('gh', args, { cwd: top, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
      if (seen.status !== 0)
        fail(
          'gh cannot read the comments: ' +
            String(seen.stderr || seen.error)
              .trim()
              .split('\n')[0],
        );
      return seen.stdout;
    },
    { url, comments, reviews } = JSON.parse(asked('pr', 'view', pr, '--json', 'url,comments,reviews')),
    lines = asked(
      'api',
      `repos/{owner}/{repo}/pulls/${pr}/comments`,
      '--paginate',
      '--jq',
      '.[] | {who: .user.login, path, line, body} | @json',
    );
  const all = [
    ...[...comments, ...reviews].map(({ author, body }) => ({ who: author?.login ?? '?', body })),
    ...lines
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map(({ path, line, ...it }) => ({ ...it, at: `${path}:${line ?? ''}` })),
  ];
  return { url, comments: all.filter((it) => /\p{L}/u.test(it.body ?? '')) };
}
/** Of a pull request: page and verdict. Without a file it prints the form, with all that the file has to answer. */
function answerPage(from) {
  if (review?.waiting.length !== 0) fail('both reports come first');
  const stands = review.notes.filter((n) => !n.answer),
    large = stands.filter((n) => !lib.isSmall(n)),
    small = review.notes.filter((n) => !large.includes(n) && !/^same/.test(n.answer)).map((n) => ({ ...n, id: String(n.id) })),
    outside = review.outside.map((text, i) => ({ id: 'O' + (i + 1), text }));
  if (!from) {
    Object.assign(review, commentsOf());
    save();
    const part = (name, lines) => `\n${name}\n${lines.join('\n') || 'None: leave this part empty.'}`;
    return say(
      [
        textOf(lib.ROOT + '/review.md').trim(),
        part(
          '=== Comments',
          review.comments.map((it, i) => `C${i + 1} ${it.who}${it.at ? ' at ' + it.at : ''}:\n${it.body}\n`),
        ),
        part(
          '=== Notes for part 3, each with its own heading',
          large.map((n) => `${n.id}. ${n.text}`),
        ),
        part(
          '=== Notes for part 4',
          small.map((n) => `${n.id} | ${n.text}${n.answer ? ' | ' + n.answer : ''}`),
        ),
        part(
          '=== For part 5',
          outside.map((it) => `${it.id} | ${it.text}`),
        ),
      ].join('\n'),
    );
  }
  if (!review.comments) fail(`first ${me} done --pr ${pr}: it prints the form, with the comments and the notes in it`);
  const text = given(from),
    read = readReview(text, {
      comments: review.comments,
      large: large.map((n) => n.id),
      rest: [...small, ...outside].map((it) => it.id),
      repo: repoOf(review.asked.commit),
    });
  if (read.faults.length) fail('the page is not made:\n- ' + read.faults.join('\n- '));
  // A fault that a colleague named and that is still open stops it too, but for a small one.
  const open = read.points.filter((it) => it.sign === '✘' && !/^(?:small|صغير)/i.test(it.how)).map((it) => it.id),
    merge = !large.length && !open.length,
    checks = named('Check').map((l) => `| ${l.replace(/^Check\W*\|/i, '')} |`);
  say(merge ? 'Merge' : 'Do not merge yet: ' + [...large.map((n) => 'note ' + n.id), ...open].join(', '));
  const shown = {
    ...read,
    merge,
    small: small.map((n) => ({ ...n, says: read.small.get(n.id) })),
    outside: outside.map((it) => ({ ...it, says: read.small.get(it.id) })),
    checks: checks.length && ['| What | Where | Who still gets past it |', '|---|---|---|', ...checks].join('\n'),
    name: `#${pr} ${review.title}`,
    url: review.url,
  };
  say(
    `${stands.length - large.length} small note(s) stand. The page: ${writePage('page', text, { review: shown })}\nThe last line of your answer, exactly so: **[The Review](${pathToFileURL(folder + '/page.html')})**`,
  );
}

if (!pr && process.env.SANAD_THERE === undefined)
  process.on('exit', (code) => stamp(top, { tool: 'review', what: args[0] ?? '', from: began, to: Date.now(), code }));
const commands = { ticket, uses, design, plan, tech, read, judge, brief, add, answer, accept, show, done, walk },
  [command, ...rest] = args;
try {
  if (args.some((it) => /^(?:--help|-h)$/.test(it))) {
    say(USAGE);
    process.exit(0);
  }
  if (!Object.hasOwn(commands, command)) fail('\n' + USAGE);
  await commands[command](...rest);
} catch (e) {
  fail(e.message);
}
