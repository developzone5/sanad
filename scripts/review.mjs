#!/usr/bin/env node
// review.mjs: keeps the plan and its page, writes the brief of each reviewer, keeps the open notes, and is the one gate at the end.
const USAGE = `plan <file> [<file with the ticket and the developer's words>] | brief [--small|--again|--pr <number> [<file with the ticket>]] | add <one|two|again> [<file>, else standard input] | show
done <file with "What was done"> | done --pr <number> <file with the comments of colleagues, each with your verdict>
answer <n> fixed | answer <n> refused "<file>:<line> <why>" | accept <n|check|read|one|base> "<words the developer typed>"`;
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { changedSince, isCode, isTest, PROSE, sameKind } from './check.mjs';
import { cellsOf, pageOf } from './html.mjs';
import * as lib from './lib.mjs';
import { claim } from './room.mjs';

const { dirty, git, readJson, stateDir, tryGit } = lib;
const args = process.argv.slice(2),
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
  gateFile = lib.gateFile(top),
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
const writePage = (name, text, ...pictures) => {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(`${folder}/${name}.md`, text + '\n');
  fs.writeFileSync(`${folder}/${name}.html`, pageOf(text, ...pictures));
  return pathToFileURL(`${folder}/${name}.html`).href;
};
const promptOf = (name) => textOf(`${lib.ROOT}/agents/reviewer-${name}.md`).replace(/^---[^]*?\n---\s+/, '');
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
  MADE = /-lock\.(?:json|yaml)$|\.lockb?$|\.Designer\.cs$|ModelSnapshot\.cs$|\.min\.js$|\.snap$/;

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

/** What is newer on these branches. Git joins it with the change in its own store, so no folder changes. */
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

/** The lines of a report, without the marks of a list or of code around them. */
const linesOf = (text) => text.split(/\r?\n/).map((l) => l.replace(/^[\s>*`-]+|[\s*`]+$/g, ''));
const WHOLE = 'The whole report is needed again, with these lines';
const has = (lines, name) => lines.some((l) => new RegExp(`^${name}\\W*\\|`, 'i').test(l));
/** What decides something, as the reviewers named it. */
const checksOf = () => [
  ...new Set(review.reads.flatMap((r) => linesOf(textOf(place('report', r.who)))).filter((l) => /^Check\W*\|/i.test(l))),
];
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
    outside = fresh(/^(?:Outside|Ask)\W*\|/i); // both only go to the developer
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
  for (const n of asked) {
    const [, verdict, , why] = verdicts.get(n.id);
    if (/closed/i.test(verdict)) n.closed = true;
    else Object.assign(n, { late: true, reply: why || 'still open', answer: '' });
  }
  const last = Math.max(0, ...review.notes.map((n) => n.id)),
    now = Date.now();
  review.notes.push(...found.map((text, i) => ({ id: last + 1 + i, text, late: who === 'again', at: now })));
  review.outside.push(...outside);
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
  if (!pr) say(textOf(planFile) ? 'The plan of this branch: ' + planPlaces : 'No plan is kept for this branch yet.');
  const checks = !review || review.reads.some((r) => r.who === 'again') ? [] : checksOf();
  if (checks.length) say('What decides, and who still gets past it:\n- ' + checks.join('\n- '));
  for (const n of open)
    say(`${n.id}. ${n.text}${n.answer ? '\n   answered: ' + n.answer : ''}${n.reply ? '\n   the reviewer keeps it open: ' + n.reply : ''}`);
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
  if (args.includes('--again')) {
    if (!review?.reads.length || review.waiting.length) fail('the first read is not finished yet');
    if (review.reads.some((r) => r.who === 'again'))
      fail('there is no third round. Fix a late Blocker or Bug with its test, answer it and run check');
    const silent = review.notes.filter((n) => !n.answer && !lib.isSmall(n)),
      notes = review.notes.filter((n) => n.answer),
      first = review.reads[0].commit;
    if (silent.length) fail(`answer first: note ${silent.map((n) => n.id).join(', ')}`);
    const base = shared.sha,
      tests = changedSince(top, base).filter((f) => isTest(f) && fs.existsSync(path.join(top, f))),
      answered = notes.map((n) => `${n.id}. ${n.text}\n   Answer: ${n.answer}`).join('\n');
    const how =
      '## This is the second and last read\n\n' +
      (notes.length ? `The notes to answer:\n\n${answered}\n\n` : '') +
      (tests.length ? `All tests of this branch: \`git diff ${base.slice(0, 12)} ${commit.slice(0, 12)} -- ${tests.join(' ')}\`\n\n` : '');
    const change = first === commit ? 'Nothing changed since the first read.' : diffText(first, commit);
    return hand([['again', 'one']], task + change, commit, how + about);
  }
  if (!plan) fail(`keep the plan first: ${me} plan <file> <file with the ticket and the developer's words>`);
  if (review?.reads.length) fail(`${lib.branchOf(top)} was read already; the next read is: ${me} brief --again`);
  review = fresh;
  const change = task + diffText(shared.sha, commit);
  if (!args.includes('--small')) return hand(both, change, commit, about);
  const migration = changedSince(top, shared.sha).find((f) => /\.sql$|(^|\/)migrations?\//i.test(f));
  if (migration) fail(`a migration is no Small task (${migration}). Run it without --small`);
  review.alone = true;
  const jobs = 'Your report: the `Read` line, then the `Check` lines, then the faults of both jobs.',
    also = `${about}## You are the only reviewer, so you do this job too\n\n${jobs}\n\n${promptOf('two')}\n\n`;
  hand(both.slice(0, 1), change, commit, also);
}

/** Does this reason name a line of a file that is there: in the code that was read, or the kept plan or ticket? */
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
  lib.writeJson(record, { ...readJson(record), [id]: { what: point.what, words: words.trim() } });
  say('Noted for exactly this code. The guard looks for these words in what the developer typed.');
}

const isFull = (cells) => cells.length > 0 && cells.every((cell) => /[\p{L}\p{N}]/u.test(cell));
/** The examples that begin a line or a table row. With `told`: only where something is said about it, and no cell is empty. */
const examples = (text, told) =>
  text.split('\n').flatMap((line) => {
    const [begin = ''] = /^[\s|>*+#`-]*(?:E\d{1,2}(?!\w|\.\d)[\s,،*`]*)+/.exec(line) ?? [];
    return told && !isFull(cellsOf(line.slice(begin.length))) ? [] : (begin.match(/E\d+/g) ?? []);
  });

function plan(from, ticket) {
  const text = given(from),
    old = textOf(planFile) && !readJson(gateFile), // it was kept before there was a gate, so it goes on without one
    /** The table of a split: each row begins with the number of its part. */
    parts = Math.max(0, ...[...text.matchAll(/^\s*\|[\s*`]*Part (\d+)[\s*`]*\|/gm)].map((m) => Number(m[1]))),
    absent = [...'1234567'].filter((n) => !new RegExp(`^(?:#+\\s*|\\*\\*)+${n}[.)]`, 'm').test(text)),
    faults = [
      /(?:localhost|127\.0\.0\.1):\d|\/\/(?:localhost|127\.0\.0\.1)/.test(text) && 'it holds a local address. Take it out',
      !old && !examples(text).includes('E1') && 'its examples have no number. Begin each row of their table with E1, E2 and so on',
      !old && absent.length && `its parts are headings with a number, 1 to 7. Missing: ${absent.join(', ')}`,
    ].filter(Boolean);
  if (faults.length) fail('the plan is not kept:\n- ' + faults.join('\n- '));
  if (ticket) keep(given(ticket), ticketFile);
  if (!old) lib.writeJson(gateFile, { done: false, pictures: path.dirname(path.resolve(from)), parts });
  writePage('plan', text, path.dirname(from));
  say('Kept: ' + planPlaces);
}

/** The one gate at the end: the part "What was done" is whole, or all that is missing is named at once. */
function done(from) {
  if (pr) return answerPage(from);
  const part = given(from),
    gate = readJson(gateFile) ?? {},
    kept = gate.plan ?? textOf(planFile), // the plan as it was written
    tree = lib.treeOf(top),
    accepted = readJson(lib.acceptFile(top, tree)) ?? {},
    opened = readJson(lib.openedFile(top)),
    { links = [], accounts = [] } = opened?.tree === tree ? opened : {};
  if (!kept) fail('no plan is kept for this branch');
  const all = lib.openPoints(top),
    points = all.filter((p) => !/^(?:done|one)$/.test(p.id) && accepted[p.id]?.what !== p.what), // the commits become one after this
    read = all.some((p) => p.id === 'read') || review.alone || review.reads.some((r) => r.who === 'again'),
    rows = part.split('\n').map(cellsOf).filter(isFull),
    solved = rows.filter((c) => c.length > 4 && /^[\d\s,،]+$/.test(c[0]) && /[A-Za-z_]\d*:\d/.test(c.join())),
    numbers = solved.flatMap((c) => c[0].match(/\d+/g)),
    tried = examples(part, true),
    others = links.reduce((text, link) => text.replaceAll(new URL(link).origin, ''), part),
    /** What of a list the part does not hold, and the form it wants. */
    lacks = (list, holds, form) => [list.filter((it) => !holds(String(it))).join(', ')].filter(Boolean).map((these) => these + form);
  const missing = [
    ...points.map((p) => `${p.what}. Do: ${p.how}`),
    ...(read ? [] : [`the second read. Do: ${me} brief --again`]),
    ...lacks([...new Set(examples(kept))], (e) => tried.includes(e), ': | E1 | what was seen, or "not tried" and why |'),
    ...lacks(
      (review?.notes ?? []).map((n) => n.id),
      (id) => numbers.includes(id),
      ': the notes, | 1 | the fault | why it is one | how it was solved | <file>:<line> |, or | 2, 3 | for small ones',
    ),
    ...lacks(
      others.match(/https?:\/\/(?:localhost|127\.0\.0\.1)[^\s|)]*/g) ?? [],
      () => false,
      ' goes out: Sanad did not open it on this code',
    ),
    ...lacks(links, (link) => part.includes(link), ': the link to try it'),
    ...lacks(accounts, (name) => part.toLowerCase().includes(name.toLowerCase()), ': the account, with its login and password'),
  ];
  if (links.length && !rows.some((c) => /^\d+$/.test(c[0]) && /^[34]$/.test(c.length)))
    missing.push('the steps: | 1 | what to click | what to see |');
  if (!links.length && !/^\W*No link:.*\p{L}{2}/imu.test(part))
    missing.push(`the link. Do: node "${lib.ROOT}/scripts/remote.mjs" app wait. There can be none: write the line No link: <why>`);
  if (missing.length) fail('the hand-over is not complete. Missing:\n- ' + missing.join('\n- '));
  const [, title, rest] = /^(#.*\n)?([^]*)$/.exec(kept);
  writePage('plan', `${title ?? ''}\n${part}\n\n${rest}`.trim(), path.dirname(from), gate.pictures ?? folder);
  lib.writeJson(gateFile, { ...gate, done: true, plan: kept });
  say(`The hand-over is complete. The app: ${links.join(' , ') || 'no link'}`);
  show();
}

/** The page of a pull request: all that was found, so what the short answer leaves out does not disappear. */
function answerPage(from) {
  if (review?.waiting.length !== 0) fail('both reports come first');
  const small = review.notes.filter((n) => lib.isSmall(n) && !n.answer).length,
    table = (name, head, lines) =>
      `## ${name}\n\n${lines.length ? [head, head.replace(/[^|]+/g, '---'), ...lines].map((line) => `| ${line} |`).join('\n') : 'None.'}`;
  const text = [
    `# Pull request ${pr}: ${review.title}`,
    table(
      'Notes',
      'Number | Verdict | Grade | Where | Input | Wrong result',
      review.notes.map((n) => `${n.id} | ${n.answer || 'stands'} | ${n.text}`),
    ),
    table('Questions, and what is older or outside the ticket', 'Kind | Where | What | Result', review.outside),
    '## Comments of colleagues\n\n' + given(from),
    table('What decides', 'Kind | What | Where | Who still gets past it', checksOf()),
  ];
  say(`${small} small note(s) stand. All is on the page: ${writePage('page', text.join('\n\n'), path.dirname(from))}`);
}

const commands = { plan, brief, add, answer, accept, show, done },
  [command, ...rest] = args;
try {
  if (!Object.hasOwn(commands, command)) fail('\n' + USAGE);
  commands[command](...rest);
} catch (e) {
  fail(e.message);
}
