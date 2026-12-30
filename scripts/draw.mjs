// draw.mjs: draws the parts of a plan that form.mjs read. Everything stands in the page at once; plan.js only opens and closes it.
import { cellsOf, colored, esc, tag, words } from './html.mjs';

/** The words that the page itself says: [English, Arabic]. */
const SAY = {
  today: ['Today', 'اليوم'],
  after: ['After the solution', 'بعد الحل'],
  story: ['The problem', 'المشكلة'],
  ticket: ['The ticket', 'التذكرة'],
  gaps: ['Not in it', 'ما لم تذكره'],
  way: ['The code', 'الكود'],
  lesson: ['The decision', 'القرار التقني'],
  answer: ['Your answer', 'ردك'],
  done: ['What was done', 'ما تم'],
  every: ['Every line of the ticket, and what covers it', 'كل سطر في التذكرة، وهل الحل يغطيه'],
  covered: ['covered', 'مغطى'],
  asks: ['with a question for you', 'فيه سؤال لك'],
  closed: ['not opened', 'لم يُفتح'],
  info: ['asks for nothing', 'لا يطلب شيئًا'],
  exists: ['There today', 'موجود اليوم'],
  opened: ['Opened', 'فتحته'],
  told: ['Its words are above or below', 'مذكور بالكلام في التذكرة'],
  step: ['Step', 'الخطوة'],
  question: ['Question', 'السؤال'],
  sheet: ['Table of the ticket', 'جدول من التذكرة'],
  part: ['Part', 'الجزء'],
  missing: ['The ticket does not say it, and we must cover it', 'لم تذكره التذكرة، ولازم نغطيه'],
  none: ['No such case', 'لا توجد حالة كهذه'],
  from: [
    'Cases from the code and the data that no line of the ticket answers.',
    'حالات طلعت من الكود والبيانات، ولا يجيب عنها أي سطر في التذكرة.',
  ],
  same: ['The same cause in another place', 'نفس السبب في مكان ثاني'],
  values: ['Who writes each value, and who shows it', 'من يكتب كل قيمة، ومن يعرضها'],
  value: ['The value', 'القيمة'],
  writes: ['Who writes it, and when', 'من يكتبها، ومتى'],
  shows: ['Who shows it', 'من يعرضها'],
  stops: ['The request passes $ stops. At which one is the fault?', 'الطلب يمر على $ محطات. في أي واحدة الخطأ؟'],
  guess: [
    'Press the stop that you expect. A word with dots below it explains itself.',
    'اضغط المحطة التي تتوقعها. وأي كلمة تحتها نقاط في الكود، اضغطها تنشرح.',
  ],
  wait: ['The code of the stop appears here.', 'كود المحطة يظهر هنا.'],
  right: ['The fault is not here.', 'الخطأ ليس هنا.'],
  fault: ['Here is the fault.', 'هنا الخطأ.'],
  solve: ['The solution, step by step', 'الحل خطوة خطوة'],
  out: ['This goes out', 'هذا انحذف'],
  instead: ['And this comes in its place', 'وهذا بداله'],
  wrongNow: ['The code now', 'الكود الآن'],
  better: ['What should stand there', 'الصحيح'],
  code: ['The code', 'الكود'],
  fresh: ['New code', 'كود جديد، لم يكن موجودًا'],
  final: ['Show only the final code', 'أظهر الكود النهائي فقط'],
  gone: ['Show what goes out', 'أظهر ما انحذف'],
  next: ['Next', 'التالي'],
  reaches: ['What reaches each person after this step?', 'ماذا يصل كل واحد بعد هذه الخطوة؟'],
  wrong: ['The problem', 'المشكلة'],
  ours: ['The solution', 'الحل'],
  smaller: ['Smaller decisions', 'قرارات أصغر'],
  use: ['We use', 'نستخدم'],
  not: ['Instead of', 'بدل'],
  because: ['Why', 'ليش'],
  any: ['In any project', 'في أي مشروع'],
  sure: ['Check yourself', 'تأكد أنك فهمت'],
  yes: ['Right.', 'صح.'],
  no: ['No.', 'لا.'],
  open: ['Only what the ticket does not answer', 'فقط ما لا تجيب عنه التذكرة'],
  nothing: ['The ticket and the project answer everything. Nothing to decide.', 'التذكرة والمشروع يجيبان عن كل شيء. لا يوجد سؤال لك.'],
  quote: ['From the ticket', 'من التذكرة'],
  now: ['In the project today', 'في المشروع اليوم'],
  mine: ['My advice', 'رأيي'],
  reply: ['Your reply to Sanad', 'ردك لسند'],
  writesItself: ['It is written by itself with each answer.', 'يُكتب وحده بالإنجليزي مع كل جواب.'],
  copy: ['Copy it', 'انسخ الرد'],
  copied: ['Copied. Paste it to Sanad', 'انتسخ، الصقه لسند'],
  marked: ['Marked. Press Ctrl+C', 'حددته لك، اضغط Ctrl+C'],
  left: ['Answers left', 'باقي من الأجوبة'],
  verdict: ['The verdict', 'الحكم'],
  merge: ['It can be merged', 'ادمج'],
  wait: ['Do not merge yet', 'لا تدمج الآن'],
  points: ['What was said before', 'التعليقات السابقة'],
  faults: ['The faults', 'الأخطاء'],
  others: ['The rest', 'الباقي'],
  small: ['Small notes. They stop nothing', 'ملاحظات صغيرة لا توقف الدمج'],
  outside: ['Questions, and what is older than this change', 'أسئلة، وأشياء أقدم من هذا التغيير'],
  decides: ['For a reviewer: what decides, and who gets past it', 'للمراجع: ما الذي يقرر، ومن يتجاوزه'],
  post: ['The comment to post', 'التعليق الجاهز للنسخ'],
  pasted: ['Copied. Paste it on GitHub', 'انتسخ، الصقه في قيت هب'],
};
const SIGN = { '-': ['old', '✕'], '+': ['new', '✓'], '': ['', ''] };

/** What both pages draw with. `plain` writes a sentence, `roles` says who is who, `means` explains the names in the code. */
function kit(arabic, plain, roles = [], means = undefined, isReview = false) {
  const say = (name) => SAY[name][arabic ? 1 : 0],
    /** A sentence. Behind the first mention of a person stands who that is: Sara (reader). */
    inline = (text) =>
      plain(
        roles.reduce((words, { name, role }) => {
          const mention = new RegExp(`(?<![\\p{L}\`])[وفلبك]{0,2}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})(?!\\s*\\()`, 'u');
          return words.replace(mention, `$& (${role})`);
        }, text),
      ),
    p = (text, kind = '') => tag('p', text, inline(text)).replace('<p', kind ? `<p class="${kind}"` : '<p'),
    place = ({ away = '', name, from }) => `<code>${words(away + name + (from ? ':' + from : ''))}</code>`,
    signOf = (cell) => /^([✘✔]?)\uFE0F?\s*(.*)$/u.exec(cell.trim()).slice(1);

  /** Rows of code: the sign, the lines, what they do. */
  function rows(block, isWay) {
    const lines = block.rows.flatMap((row) => row.code),
      space = Math.min(...lines.filter((it) => /[\p{L}\p{N}]/u.test(it)).map((it) => it.search(/\S/))),
      code = colored(
        lines.map((it) => (it.search(/\S/) < space ? it.trim() : it.slice(space))),
        means,
      ),
      told = [];
    let i = 0,
      before;
    for (const { sign, code: own, why } of block.rows) {
      const [kind, mark] = SIGN[sign],
        shown = code.slice(i, (i += own.length)).join('\n'),
        isFault = /^(?:The fault|الخطأ)\s*:/i.test(why);
      if (kind && sign !== before && !isWay)
        told.push(
          `<h4 class="${kind}">${say(isReview ? { old: 'wrongNow', new: 'better' }[kind] : kind === 'old' ? 'out' : before === '-' ? 'instead' : 'fresh')}</h4>`,
        );
      before = sign;
      told.push(
        `<div class="row ${isWay ? (isFault ? 'hot' : '') : kind}">${isWay ? '' : `<b${kind && ' class="sign"'}>${mark}</b>`}<code dir="ltr">${shown}</code>${why && tag('p', why, inline(why))}</div>`,
      );
    }
    return told.join('');
  }
  const win = (name, block, isWay) =>
    `<div class="win"><header><b>${inline(name)}</b>${block.name ? place(block) : ''}</header>${rows(block, isWay)}</div>`;

  /** One line: its sign, the translation, opposite it the words as they were, and at the end what covers it. */
  const MARK = { none: '✕', some: arabic ? '؟' : '?', info: '·', all: '✓' },
    item = (kind, title, end, ...more) =>
      `<div class="item ${kind}${more.some((it) => it.includes('class="en"')) ? ' both' : ''}"><b class="sign">${MARK[kind]}</b><div>${tag('b', title, inline(title))}${more.join('')}</div>${end}</div>`,
    page = (drawn, title) => {
      const names = Object.keys(drawn).filter((name) => drawn[name]);
      return `<nav><ol>${names.map((name) => `<li><a href="#${name}">${say(name)}</a></li>`).join('')}</ol></nav>\n<main>${names.map((name, i) => `<section id="${name}">${i ? '' : title}${drawn[name]}</section>`).join('\n')}</main>`;
    };
  return { say, inline, p, place, signOf, win, rows, item, page };
}

/**
 * The sections of the plan, by name. `at.inline` writes a sentence, `at.picture` a picture, `at.units` are the lines of the ticket,
 * and `at.checks` is part 8 as it is.
 */
export function drawPlan(plan, at) {
  const { picture } = at,
    { say, inline, p, signOf, win, rows, item, page } = kit(
      plan.arabic,
      at.inline,
      plan.story.people.filter((it) => it.role),
      plan.words,
    );

  /** What stands at the end of a line: the step, the question, or where it is today. */
  function coverOf(cover) {
    const to = (kind, all) => all.map((n) => `<button type="button" class="to" data-${kind}="${n}">${say(kind)} ${n}</button>`).join('');
    const today = cover.today?.map(({ name, line }) => `<code>${words(name + (line ? ':' + line : ''))}</code>`).join('');
    return `<div class="by">${to('step', cover.steps)}${to('question', cover.asks)}${cover.parts.map((n) => `<b>${say('part')} ${n}</b>`).join('')}${today ? `<span class="today">${say('exists')}${today}</span>` : ''}${cover.told ? `<span class="today">${say('told')}</span>` : ''}</div>`;
  }
  const kindOf = ({ asks, without, info }) => (without !== undefined ? 'none' : asks.length ? 'some' : info !== undefined ? 'info' : 'all');
  const line = (kind, title, cover, ...more) => item(kind, title, coverOf(cover), ...more);

  function story() {
    const [actor, ...others] = plan.story.people,
      person = ({ name, role, about }, cell, isActor) => {
        const [sign, text] = signOf(cell);
        return `<div class="who ${isActor ? 'actor ' : ''}${{ '✘': 'wrong', '✔': 'hears' }[sign] ?? (isActor ? '' : 'rest')}"><b>${words([...name][0] ?? '')}</b><div><strong>${words(name)}${role ? ` <small>(${words(role)})</small>` : ''}</strong><span>${at.inline(about)}</span><em>${at.inline(text)}</em></div></div>`;
      },
      scene = (time, isAfter) => {
        const ys = others.map((_, i) => ((i + 0.5) / others.length) * 100),
          lines = others.map((it, i) => {
            const [sign] = signOf(it[time]);
            return `<path class="${{ '✘': 'bad', '✔': 'good' }[sign] ?? ''}" d="M100 50C50 50 50 ${ys[i]} 0 ${ys[i]}"/>`;
          });
        return `<div class="scene${others.length ? '' : ' alone'}" data-when="${isAfter ? 1 : 0}">${person(actor, actor[time], others.length > 0)}${others.length ? `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines.join('')}</svg><div class="others">${others.map((it) => person(it, it[time])).join('')}</div>` : ''}</div>`;
      };
    return `${plan.story.lead.map((it) => p(it, 'big')).join('')}${at.link}<div class="tabs"><button type="button" aria-pressed="true">${say('today')}</button><button type="button" aria-pressed="false">${say('after')}</button></div>${scene('now')}${scene('after', true)}`;
  }

  function ticket() {
    const all = plan.sections.flatMap((it) => it.rows).map((row) => kindOf(row.cover)),
      count = (kind, word) =>
        all.includes(kind) ? `<span class="${kind}">${all.filter((it) => it === kind).length} ${say(word)}</span>` : '',
      drawn = plan.sections.map(({ own, name, pictures, rows }) => {
        const head = name && `<h3>${inline(name)}${own !== name ? `<span class="en">${words(own)}</span>` : ''}</h3>`,
          body = rows.map(({ own, plain, cover, also }) => {
            const more = [cover.opened, cover.without && '«' + cover.without + '»', cover.info, also].filter(Boolean);
            return line(
              kindOf(cover),
              plain,
              cover,
              `${more.map((it) => p(it, 'how')).join('')}</div><div class="en" dir="auto">${own.map(inTicket).join('')}`,
            );
          }),
          shown = pictures.map(([alt, file]) => `<div class="pic">${picture(alt, file)}</div>`).join('');
        return rows.every((row) => kindOf(row.cover) === 'info')
          ? `<details class="part"><summary>${head}<span>${say('info')}</span></summary>${body.join('')}</details>`
          : `<div class="part">${head}${shown}${body.join('')}</div>`;
      });
    return `<h2>${say('every')}</h2><div class="count">${count('all', 'covered')}${count('some', 'asks')}${count('none', 'closed')}${count('info', 'info')}</div>${drawn.join('')}`;
  }
  /** Words of the ticket: a table keeps its form. */
  function inTicket(text) {
    if (!text.startsWith('|')) return at.inline(text).replaceAll('\n', '<br>');
    const lines = text.split('\n').filter((it) => !/^[\s|:-]*$/.test(it));
    const table = `<table>${lines
      .map(
        (it) =>
          `<tr>${cellsOf(it)
            .map((cell) => `<td dir="auto">${at.inline(cell)}</td>`)
            .join('')}</tr>`,
      )
      .join('')}</table>`;
    return lines.length < 4 ? table : `<details><summary>${say('sheet')} (${lines.length - 1})</summary>${table}</details>`;
  }

  function gaps() {
    const cases = plan.cases.map(({ id, what, how, at: from, cover }) => {
        const [sign, seen] = at.seen.get(id) ?? [];
        return line(
          kindOf(cover),
          what,
          cover,
          p(how, 'how'),
          `<span class="seen">${inline(from)}</span>`,
          seen ? p(`${sign} ${seen}`, 'tried') : '',
        );
      }),
      values = plan.values.map((cells) => `<tr>${cells.map((cell) => tag('td', cell, inline(cell))).join('')}</tr>`).join('');
    return `<h2>${say('missing')}</h2>${plan.cases.length ? p(say('from'), 'big') : p(`${say('none')}: ${plan.nothing ?? ''}`, 'big')}<div class="part">${cases.join('')}</div>
<div class="also"><strong>${say('same')}</strong> ${inline(plan.story.same ?? '')}</div>${values ? `<details class="values"><summary>${say('values')}</summary><table><tr><th>${say('value')}</th><th>${say('writes')}</th><th>${say('shows')}</th></tr>${values}</table></details>` : ''}`;
  }

  function way() {
    const steps = plan.steps.map(({ number, name, why, blocks, after, pictures }, i) => {
        const chips = (cell) =>
            cell.split('·').map((it) => {
              const [sign, text] = signOf(it);
              return `<span class="chip ${{ '✘': 'gone', '✔': 'in' }[sign] ?? ''}">${inline(text)}</span>`;
            }),
          people = after.map(([who, cell]) => `<div><b>${inline(who)}</b><br>${chips(cell).join('')}</div>`),
          next = plan.steps[i + 1];
        return `<div class="step" data-step="${number}">${p(why, 'why')}${blocks.map((block) => win(name, block)).join('')}<div class="bar"><button type="button" class="final" data-other="${say('gone')}">${say('final')}</button>${next ? `<button type="button" class="next" data-step="${next.number}">${say('next')}: ${inline(next.name)}</button>` : ''}</div><div class="now"><h3>${say('reaches')}</h3>${people.join('')}</div>${pictures.map(([alt, file]) => `<div class="pic">${picture(alt, file)}</div>`).join('')}</div>`;
      }),
      solution = `<h3>${say('solve')}</h3><div class="steps">${plan.steps.map((it) => `<button type="button" data-step="${it.number}">${it.number}. ${inline(it.name)}</button>`).join('')}</div>${steps.join('')}`;
    const buttons = plan.stops.map(
        ({ bad, name, blocks }, i) =>
          `<button type="button" data-stop="${i}"${bad ? ' class="fault"' : ''} aria-pressed="false"><b>${inline(name)}</b>${blocks[0]?.name ? `<code>${words(blocks[0].name.split('/').at(-1))}</code>` : ''}</button>`,
      ),
      drawn = plan.stops.map(
        ({ bad, name, what, blocks }, i) =>
          `<div class="stop" data-stop="${i}"><h3>${say(bad ? 'fault' : 'right')} ${inline(what)}</h3>${blocks.map((block) => win(name, block, true)).join('')}${bad ? solution : ''}</div>`,
      );
    return `<h2>${say('stops').replace('$', plan.stops.length)}</h2>${p(say('guess'), 'big')}<div class="metro" style="--stops:${plan.stops.length}">${buttons.join('')}</div><div class="at" aria-live="polite"><p class="wait">${say('wait')}</p>${drawn.join('')}</div>`;
  }

  function lesson() {
    const small = ({ name, small }) =>
      `<h3>${inline(name || say('smaller'))}</h3><table><tr>${['use', 'not', 'because', 'any'].map((it) => `<th>${say(it)}</th>`).join('')}</tr>${small.map((cells) => `<tr>${cells.map((cell) => tag('td', cell, inline(cell))).join('')}</tr>`).join('')}</table>`;
    const whole = ({ name, lead, pair, cost, rule, check, answers }) =>
      `<h2>${inline(name)}</h2>${lead.map((it) => p(it, 'big')).join('')}<div class="race">${pair
        .map((way) => {
          const { good, name, count, cost: told, blocks } = way,
            dots = count > 1 || pair.some((it) => it.count > 1) ? '<i></i>'.repeat(Math.min(count, 200)) : '';
          return `<div class="win ${good ? 'good' : 'bad'}"><header><b>${good ? '✓ ' + say('ours') : '✕ ' + say('wrong')}: ${inline(name)}</b></header>${blocks.map((block) => rows(block, !good)).join('')}<div class="cost"><b>${inline(cost)}</b>${count ? `<strong>${count}</strong><div class="dots" aria-hidden="true">${dots}</div>` : ''}${p(told)}</div></div>`;
        })
        .join(
          '',
        )}</div>${p(`${say('any')}: ${rule}`, 'rule')}<div class="quiz"><h3>${say('sure')}: ${inline(check)}</h3><div class="choice">${answers.map(({ good, words: [word, why] }) => `<button type="button" class="${good ? 'ok' : 'no'}" aria-pressed="false" data-say="${esc(`${say(good ? 'yes' : 'no')} ${why.replace(/[*`]/g, '')}`)}"><b>${inline(word)}</b></button>`).join('')}</div><p class="said" aria-live="polite"></p></div>`;
    return plan.decisions.length
      ? plan.decisions.map((it) => (it.small ? small(it) : whole(it))).join('')
      : `<h2>${say('lesson')}</h2>${p(plan.noDecision ?? '', 'big')}`;
  }

  function answer() {
    const sectionOf = (quote) => plan.sections.find((it) => it.rows.some((row) => row.own.some((own) => own.includes(quote.slice(0, 60)))));
    const drawn = plan.questions.map(({ id, ask, quote, gap, at: today, picks, table }) => {
      const from = sectionOf(quote);
      return `<div class="q" id="q${id}" data-id="${id}"><blockquote><cite>${say('quote')}${from ? `: ${inline(from.name)} <span class="en">${words(from.own)}</span>` : ''}</cite><span class="en" dir="auto">${at.inline(quote)}</span>${tag('p', gap, inline(gap))}<p class="said-at"><b>${say('now')}</b> ${inline(today)}</p></blockquote><h3>${id}. ${inline(ask)}</h3>${table.length ? `<table>${table.map(({ cells }) => `<tr>${cells.map((cell) => tag('td', cell, inline(cell))).join('')}</tr>`).join('')}</table>` : ''}<div class="choice">${picks.map(({ best, word, what, reply }) => `<button type="button" aria-pressed="false" data-reply="${esc(reply)}"><b>${inline(word)}${best ? `<small>${say('mine')}</small>` : ''}</b><span>${inline(what)}</span></button>`).join('')}</div></div>`;
    });
    return `<h2>${plan.questions.length ? say('open') : say('nothing')}</h2>${drawn.join('')}<div class="send"><h3>${say('reply')}</h3>${plan.questions.length ? p(say('writesItself')) : ''}<pre dir="ltr">go</pre><button type="button" class="go" data-left="${say('left')}" data-copied="${say('copied')}" data-marked="${say('marked')}">${say('copy')}</button></div>${at.checks}`;
  }
  return page({ story: story(), done: at.done, ticket: ticket(), gaps: gaps(), way: way(), lesson: lesson(), answer: answer() }, at.title);
}

/** The page of a review: the verdict, what colleagues said, each fault with its solution, and the comment to post. */
export function drawReview(review, at) {
  const { say, inline, p, win, item, page } = kit(review.arabic, at.inline, [], undefined, true),
    words = (text) => `</div><div class="en" dir="auto">${at.inline(text)}`,
    end = (text = '') => `<div class="by"><span class="today">${at.inline(text)}</span></div>`,
    fold = (name, some) =>
      some.length
        ? `<details class="part"><summary><h3>${say(name)}</h3><span>${some.length}</span></summary>${some.join('')}</details>`
        : '',
    // `Small | <place> | <what somebody does> | <what goes wrong>`: the place stands at the end, and nobody reads the grade.
    rest = (some) =>
      some.map(({ says, text, answer }) => {
        const [, place = '', ...told] = cellsOf(text);
        return item('info', says, end(place && `\`${place}\``), answer ? p(answer, 'how') : '', words(told.join(': ')));
      }),
    points = review.points.map((it) =>
      item(
        it.info ? 'info' : it.sign === '✔' ? 'all' : 'none',
        it.plain,
        end(it.place),
        it.how ? p(it.how, 'how') : '',
        words(`${it.quote} (${it.who})`),
      ),
    ),
    found = review.found.map(
      ({ id, name, what, blocks, quote }, i) =>
        `<div class="fault" id="n${id}"><h3>${i + 1}. ${inline(name)}</h3>${what.map((it) => p(it)).join('')}${blocks.map((block) => win(say('code'), block)).join('')}<blockquote><cite>${say('post')}</cite><span class="en" dir="auto">${at.inline(quote)}</span></blockquote></div>`,
    ),
    comment = [
      review.opening,
      ...review.found.map((it, i) => `${i + 1}. ${it.blocks[0] ? `\`${it.blocks[0].name}:${it.blocks[0].from}\` ` : ''}${it.quote}`),
    ].join('\n\n');
  return page(
    {
      verdict: `<p class="verdict ${at.merge ? 'good' : 'bad'}">${say(at.merge ? 'merge' : 'wait')}</p>${review.said.map((it) => p(it, 'big')).join('')}${at.link}`,
      points: points.length && `<h2>${say('points')}</h2>${points.join('')}`,
      faults: found.length && `<h2>${say('faults')}</h2>${found.join('')}`,
      others: `<h2>${say('others')}</h2>${fold('small', rest(at.small))}${fold('outside', rest(at.outside))}${at.checks ? `<details class="part"><summary><h3>${say('decides')}</h3></summary><div class="en" dir="ltr">${at.checks}</div></details>` : ''}`,
      post: `<h2>${say('post')}</h2><div class="send"><pre dir="ltr">${esc(comment)}</pre><button type="button" class="go" data-copied="${say('pasted')}" data-marked="${say('marked')}">${say('copy')}</button></div>`,
    },
    at.title,
  );
}
