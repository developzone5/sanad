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
  covered: ['The solution covers $ of # lines of the ticket', 'الحل يغطي $ من # سطرًا في التذكرة'],
  asks: ['with a question for you', 'فيه سؤال لك'],
  closed: ['not opened', 'لم يُفتح'],
  info: ['asks for nothing', 'لا يطلب شيئًا'],
  exists: ['There today', 'موجود اليوم'],
  opened: ['Opened', 'فتحته'],
  told: ['Its words are above or below', 'مذكور بالكلام في التذكرة'],
  step: ['Step', 'الخطوة'],
  question: ['Question', 'السؤال'],
  byDesign: ['From the design', 'من التصميم'],
  byApp: ['From the app today', 'من التطبيق اليوم'],
  byTicket: ['From the ticket', 'من التذكرة'],
  buildsIt: ['Built in step', 'تنبني في الخطوة'],
  sheet: ['Table of the ticket', 'جدول من التذكرة'],
  part: ['Part', 'الجزء'],
  missing: ['The ticket does not say it, and we must cover it', 'لم تذكره التذكرة، ولازم نغطيه'],
  none: ['No such case', 'لا توجد حالة كهذه'],
  from: [
    'Cases from the code and the data that no line of the ticket answers.',
    'حالات طلعت من الكود والبيانات، ولا يجيب عنها أي سطر في التذكرة.',
  ],
  same: ['The same cause in another place', 'نفس السبب في مكان ثاني'],
  stops: ['The request passes $ stops. The fault is at the red one', 'الطلب يمر على $ محطات، والخطأ في المحطة الحمراء'],
  guess: [
    'Its code and the solution stand below. Press another stop to see its code, or a word with dots to have it explained.',
    'تحتها كودها والحل. اضغط أي محطة ثانية لتشوف كودها، أو أي كلمة تحتها نقاط لتنشرح.',
  ],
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
  outsideOf: ['Outside the ticket', 'خارج التذكرة'],
  notDone: ['Sanad does none of it, unless you add it here.', 'سند لا ينفذ شيئًا منها، إلا إذا أضفتها أنت من هنا.'],
  care: ['Watch out', 'انتبه'],
  idea: ['Idea', 'اقتراح'],
  leave: ['If we leave it', 'لو تركناها'],
  add: ['Add it to the task', 'أضفها للمهمة'],
  added: ['Added. Press to take it out', 'أُضيفت، اضغط للتراجع'],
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
  copyLink: ['Copy the link', 'نسخ الرابط'],
  taken: ['Copied', 'انتسخ'],
  open_: ['Open', 'افتح'],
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
  when: ['When', 'متى'],
  happens: ['What happens', 'ماذا يحصل'],
  sees: ['What they see', 'ماذا يظهر'],
  cause: ['Why it happens', 'السبب'],
  solved: ['The solution', 'الحل'],
  ready: ['The comment to post', 'التعليق الجاهز للنسخ'],
  copyOne: ['Copy the comment', 'انسخ التعليق'],
  post: ['All comments in one', 'كل التعليقات في نص واحد'],
  copyAll: ['Copy all comments', 'انسخ كل التعليقات'],
  pasted: ['Copied. Paste it on GitHub', 'انتسخ، الصقه في قيت هب'],
};
/** Where one thing ends and the next begins: a sentence, the words for one step, a list behind a colon, `the first ...`. */
const SENTENCE = /(?<=[.؟?!؛;])\s+(?=[\p{L}«"`(])/u,
  LISTED = /^([^:]{2,60}):\s*((?:[^،,]{1,40}[،,]\s*){2,}[^،,]{1,60})$/,
  NTH =
    /^(?:the )?(?:first|second|third|fourth|fifth|sixth|(?:ال)?(?:أولى|أول|ثانية|ثاني|ثالثة|ثالث|رابعة|رابع|خامسة|خامس|سادسة|سادس))\s*[:،,]?\s+(?=\S+\s)/iu;
const SIGN = { '-': ['old', '✕'], '+': ['new', '✓'], '': ['', ''] };

/** What both pages draw with. `plain` writes a sentence, `roles` says who is who, `means` explains the names in the code. */
function kit(arabic, plain, roles = [], means = undefined, isReview = false) {
  const say = (name) => SAY[name][arabic ? 1 : 0],
    met = new Set(),
    /** What comes now is read by itself, so each person is introduced again. */
    anew = () => (met.clear(), ''),
    /** A sentence. Behind the first mention of a person stands who that is: Sara (reader). */
    inline = (text) =>
      plain(
        roles.reduce((words, { name, role }) => {
          const mention = new RegExp(
            `(?<![\\p{L}\`])[وفلبك]{0,2}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[\\u064B-\\u0652]+ا?|ا[\\u064B-\\u0652]+)?(?![\\p{L}\\p{M}])(?!\\s*\\()`,
            'u',
          );
          return met.has(name) ? words : words.replace(mention, (all) => (met.add(name), `${all} (${role})`));
        }, text),
      ),
    p = (text, kind = '') => tag('p', text, inline(text)).replace('<p', kind ? `<p class="${kind}"` : '<p'),
    li = (text) => tag('li', text, inline(text)),
    /** A text as the eye reads it: a line for each sentence, numbers where the order counts. */
    laid = (text) => {
      let html = '',
        open = '';
      const into = (kind) => {
        if (open !== kind) html += (open && `</${open.slice(0, 2)}>`) + (kind && `<${kind.slice(0, 2)} class="${kind.slice(3)}">`);
        open = kind;
      };
      const all = text.trim().split(SENTENCE).filter(Boolean),
        nth = all.filter((it) => NTH.test(it)).length > 1;
      for (const one of all) {
        const [, name, items] = LISTED.exec(one.replace(/[.؛;]$/, '')) ?? [];
        if (items) {
          into('');
          html += `<div class="order"><b>${inline(name)}</b><ol>${items
            .split(/[،,]\s*/)
            .map(li)
            .join('')}</ol></div>`;
        } else if (nth && NTH.test(one)) {
          into('ol tiles');
          html += li(one.replace(NTH, '').replace(/\.$/, ''));
        } else {
          into('ul lines');
          html += li(one);
        }
      }
      into('');
      // One sentence is no list.
      return `<div class="laid">${html.replace(/<ul class="lines">(<li(?:(?!<li)[^])*?<\/li>)<\/ul>/g, '<ul class="lone">$1</ul>')}</div>`;
    },
    /** A link by its name, and the button that copies it. The address itself says nothing to a reader. */
    take = (text, name) => `<button type="button" class="take" data-take="${esc(text)}" data-taken="${say('taken')}">${say(name)}</button>`,
    linked = (address, name) =>
      `<span class="link"><a href="${esc(address)}" target="_blank" rel="noreferrer">${name}</a>${take(address, 'copyLink')}</span>`,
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
  return { say, inline, anew, p, laid, take, linked, place, signOf, win, rows, item, page };
}

/**
 * The sections of the plan, by name. `at.inline` writes a sentence, `at.picture` a picture, `at.units` are the lines of the ticket,
 * and `at.checks` is part 8 as it is.
 */
export function drawPlan(plan, at) {
  const { picture } = at,
    { say, inline, anew, p, laid, linked, signOf, win, rows, item, page } = kit(
      plan.arabic,
      at.inline,
      plan.story.people.filter((it) => it.role),
      plan.words,
    );

  const toStep = (n, word = 'step') => `<button type="button" class="to" data-step="${n}">${say(word)} ${n}</button>`;
  /** Pictures, two in a row. Each says where it comes from, and which step builds it. */
  const shots = (pictures) =>
    pictures.length
      ? `<div class="shots">${[...pictures]
          .sort((a, b) => a.id - b.id)
          .map(
            ({ id, name, file, cover, note }) =>
              `<figure>${picture(name, file)}<figcaption>${id ? `<b>${id}</b>` : ''}<div><strong>${inline(name)}</strong>${note ? tag('span', note, inline(note)) : ''}${cover.steps.map((n) => toStep(n, 'buildsIt')).join('')}</div><i class="from">${say(id ? 'byDesign' : cover.today ? 'byApp' : 'byTicket')}</i></figcaption></figure>`,
          )
          .join('')}</div>`
      : '';
  /** What stands at the end of a line: the step, the question, or where it is today. */
  function coverOf(cover) {
    const to = (kind, all) => all.map((n) => `<button type="button" class="to" data-${kind}="${n}">${say(kind)} ${n}</button>`).join('');
    const today = cover.today?.map(({ name, line }) => `<code>${words(name)}${line ? `<wbr>:${line}` : ''}</code>`).join('');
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
    return `<div class="big">${plan.story.lead.map(laid).join('')}</div>${at.link}<div class="tabs"><button type="button" aria-pressed="true">${say('today')}</button><button type="button" aria-pressed="false">${say('after')}</button></div>${scene('now')}${scene('after', true)}`;
  }

  function ticket() {
    const all = plan.sections.flatMap((it) => it.rows).map((row) => kindOf(row.cover)),
      count = (kind, word) =>
        all.includes(kind)
          ? `<span class="${kind}">${(say(word).includes('$') ? say(word) : '$ ' + say(word)).replace('$', all.filter((it) => it === kind).length).replace('#', all.filter((it) => it !== 'info').length)}</span>`
          : '',
      drawn = plan.sections.map(({ own, name, pictures, rows }) => {
        anew();
        const head = name && `<h3>${inline(name)}${own !== name ? `<span class="en">${words(own)}</span>` : ''}</h3>`,
          body = rows.map(({ own, plain, cover, also }) => {
            const more = [cover.opened, cover.without && '«' + cover.without + '»', cover.info, also].filter(Boolean),
              address = own.length === 1 && /^(?:\[[^\]]*\]\()?(https?:\/\/[^\s()]+)\)?$/.exec(own[0].trim())?.[1],
              under = more.length ? `</div><div class="under">${more.map(laid).join('')}` : '';
            if (address)
              return line(kindOf(cover), plain, cover, under).replace(
                /<b( dir="\w+")?>[^]*?<\/b>(?=<\/div>)/,
                `<b$1>${linked(address, inline(plain))}</b>`,
              );
            return line(
              kindOf(cover),
              plain,
              cover,
              `</div><div class="en" dir="${/[a-z]{2}/i.test(own.join()) ? 'ltr' : 'rtl'}">${own.map(inTicket).join('')}${under}`,
            );
          }),
          shown = shots(pictures);
        return !shown && rows.every((row) => kindOf(row.cover) === 'info')
          ? `<details class="part"><summary>${head}<span>${say('info')}</span></summary>${body.join('')}</details>`
          : `<div class="part">${head}${shown}${body.join('')}</div>`;
      });
    return `<h2>${say('every')}</h2><div class="count">${count('all', 'covered')}${count('some', 'asks')}${count('none', 'closed')}${count('info', 'info')}</div>${drawn.join('')}`;
  }
  /** Words of the ticket: a table keeps its form. */
  function inTicket(text) {
    if (!text.startsWith('|'))
      return text
        .split(/((?<!\()https?:\/\/[^\s()<>]+)/)
        .map((it, i) =>
          i % 2
            ? linked(it, `<bdi>${esc(it.split('/')[2])}</bdi>`)
            : at.inline(it, false, !/[a-z]{2}/i.test(text)).replaceAll('\n', '<br>'),
        )
        .join('');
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
        laid(how),
        `<span class="seen">${inline(from)}</span>`,
        seen ? p(`${sign} ${seen}`, 'tried') : '',
      );
    });
    return `<h2>${say('missing')}</h2>${plan.cases.length ? p(say('from'), 'big') : p(`${say('none')}: ${plan.nothing ?? ''}`, 'big')}<div class="part">${cases.join('')}</div>
<div class="also"><strong>${say('same')}</strong> ${inline(plan.story.same ?? '')}</div>`;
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
        return `${anew()}<div class="step" data-step="${number}"><div class="why">${laid(why)}</div>${blocks.map((block) => win(name, block)).join('')}<div class="bar"><button type="button" class="final" data-other="${say('gone')}">${say('final')}</button>${next ? `<button type="button" class="next" data-step="${next.number}">${say('next')}: ${inline(next.name)}</button>` : ''}</div><div class="now"><h3>${say('reaches')}</h3>${people.join('')}</div>${shots(pictures)}</div>`;
      }),
      solution = `<h3>${say('solve')}</h3><div class="steps">${plan.steps.map((it) => `<button type="button" data-step="${it.number}">${it.number}. ${inline(it.name)}</button>`).join('')}</div>${steps.join('')}`;
    const buttons = plan.stops.map(
        ({ bad, name, blocks }, i) =>
          `<button type="button" data-stop="${i}"${bad ? ' class="fault"' : ''} aria-pressed="false"><b>${inline(name)}</b>${blocks[0]?.name ? `<code>${words(blocks[0].name.split('/').at(-1))}</code>` : ''}</button>`,
      ),
      drawn = plan.stops.map(
        ({ bad, name, what, blocks }, i) =>
          `${anew()}<div class="stop" data-stop="${i}"><h3>${say(bad ? 'fault' : 'right')} ${inline(what)}</h3>${blocks.map((block) => win(name, block, true)).join('')}${bad ? solution : ''}</div>`,
      );
    return `<h2>${say('stops').replace('$', plan.stops.length)}</h2>${p(say('guess'), 'big')}<div class="metro" style="--stops:${plan.stops.length}">${buttons.join('')}</div><div class="at" aria-live="polite">${drawn.join('')}</div>`;
  }

  function lesson() {
    const small = ({ name, small }) =>
      `<h3 class="ask">${inline(name || say('smaller'))}</h3><div class="notes small">${small.map(([about, ...cells]) => `<div class="note"><h3>${inline(about)}</h3><dl>${['use', 'not', 'because', 'any'].map((it, i) => `<dt>${say(it)}</dt><dd class="${it}">${inline(cells[i])}</dd>`).join('')}</dl></div>`).join('')}</div>`;
    const whole = ({ name, lead, pair, cost, rule, check, answers }) =>
      `${anew()}<h2>${inline(name)}</h2><div class="big">${lead.map(laid).join('')}</div><h3 class="ask">${inline(cost)}</h3><div class="race">${pair
        .map((way) => {
          const { good, name, count, cost: told, blocks } = way,
            isCounted = pair.some((it) => it.count !== undefined),
            dots = pair.some((it) => it.count > 1) ? '<i></i>'.repeat(Math.min(count ?? 0, 200)) : '';
          return `<div class="win ${good ? 'good' : 'bad'}"><header><small>${good ? '✓ ' + say('ours') : '✕ ' + say('wrong')}</small><b>${inline(name)}</b></header><div class="cost">${isCounted ? `<strong>${count ?? 0}</strong><div class="dots" aria-hidden="true">${dots}</div>` : ''}${laid(told)}</div><div class="codes">${blocks.map((block) => rows(block, !good)).join('')}</div></div>`;
        })
        .join(
          '',
        )}</div>${p(`${say('any')}: ${rule}`, 'rule')}<div class="quiz"><h3>${say('sure')}: ${inline(check)}</h3><div class="choice">${answers.map(({ good, words: [word, why] }) => `<button type="button" class="${good ? 'ok' : 'no'}" aria-pressed="false" data-say="${esc(`${say(good ? 'yes' : 'no')} ${why.replace(/[*`]/g, '')}`)}"><b>${inline(word)}</b></button>`).join('')}</div><p class="said" aria-live="polite"></p></div>`;
    return plan.decisions.length
      ? plan.decisions.map((it) => (it.small ? small(it) : whole(it))).join('')
      : `<h2>${say('lesson')}</h2>${p(plan.noDecision ?? '', 'big')}`;
  }

  /** What the ticket does not ask for. It is only done when the developer adds it. */
  function outside() {
    const notes = plan.outside.map(
      ({ isCare, what, left, advice, reply, steps }) =>
        `${anew()}<div class="note ${isCare ? 'care' : ''}"><span class="kind">${say(isCare ? 'care' : 'idea')}</span><h3>${inline(what)}</h3><dl><dt>${say('leave')}</dt><dd>${inline(left)}</dd><dt>${say('mine')}</dt><dd>${inline(advice)}</dd></dl>${steps.length ? steps.map(toStep).join('') : `<button type="button" class="add" aria-pressed="false" data-reply="${esc(reply)}" data-other="${say('added')}">${say('add')}</button>`}</div>`,
    );
    return notes.length ? `<h2>${say('outsideOf')}</h2>${p(say('notDone'), 'big')}<div class="notes">${notes.join('')}</div>` : '';
  }

  function answer() {
    const sectionOf = (quote) => plan.sections.find((it) => it.rows.some((row) => row.own.some((own) => own.includes(quote.slice(0, 60)))));
    const drawn = plan.questions.map(({ id, ask, quote, gap, at: today, picks, table }) => {
      const from = sectionOf(quote);
      return `${anew()}<div class="q" id="q${id}" data-id="${id}"><blockquote><cite>${say('quote')}${from ? `: ${inline(from.name)} <span class="en">${words(from.own)}</span>` : ''}</cite><span class="en" dir="auto">${at.inline(quote)}</span>${tag('p', gap, inline(gap))}<p class="said-at"><b>${say('now')}</b> ${inline(today)}</p></blockquote><h3>${id}. ${inline(ask)}</h3>${table.length ? `<table>${table.map(({ cells }) => `<tr>${cells.map((cell) => tag('td', cell, inline(cell))).join('')}</tr>`).join('')}</table>` : ''}<div class="choice">${picks.map(({ best, word, what, reply }) => `<button type="button" aria-pressed="false" data-reply="${esc(reply)}"><b>${inline(word)}${best ? `<small>${say('mine')}</small>` : ''}</b><span>${inline(what)}</span></button>`).join('')}</div></div>`;
    });
    return `<h2>${plan.questions.length ? say('open') : say('nothing')}</h2>${drawn.join('')}<div class="send"><h3>${say('reply')}</h3>${plan.questions.length ? p(say('writesItself')) : ''}<pre dir="ltr">go</pre><button type="button" class="go" data-left="${say('left')}" data-copied="${say('copied')}" data-marked="${say('marked')}">${say('copy')}</button></div>${at.checks}`;
  }
  return page(
    { story: story(), done: at.done, ticket: ticket(), gaps: gaps(), way: way(), lesson: lesson(), outsideOf: outside(), answer: answer() },
    at.title,
  );
}

/** The page of a review: the verdict, what colleagues said, each fault with its solution, and the comment to post. */
export function drawReview(review, at) {
  const { say, inline, p, take, signOf, win, item, page } = kit(review.arabic, at.inline, [], undefined, true),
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
    /** The fault as it happens: a row for each moment, and what somebody sees then. */
    scene = (moments) =>
      `<table class="moments"><tr>${['when', 'happens', 'sees'].map((name) => `<th>${say(name)}</th>`).join('')}</tr>${moments
        .map((cells) => {
          const [sign, sees] = signOf(cells[2]),
            kind = { '✘': 'old', '✔': 'new' }[sign] ?? '';
          return `<tr class="${kind}">${[cells[0], cells[1], sees].map((it, i) => tag('td', it, (i === 2 && sign ? `<b>${sign}</b> ` : '') + inline(it))).join('')}</tr>`;
        })
        .join('')}</table>`,
    found = review.found.map(
      ({ id, name, moments, cause, solution, blocks, quote }, i) =>
        `<div class="fault" id="n${id}"><h3>${i + 1}. ${inline(name)}</h3>${scene(moments)}<dl><dt>${say('cause')}</dt>${tag('dd', cause, inline(cause))}<dt>${say('solved')}</dt>${tag('dd', solution, inline(solution))}</dl>${blocks.map((block) => win(say('code'), block)).join('')}<blockquote><cite>${say('ready')}${take(quote, 'copyOne')}</cite><span class="en" dir="auto">${at.inline(quote)}</span></blockquote></div>`,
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
      post: `<h2>${say('post')}</h2><div class="send"><pre dir="ltr">${esc(comment)}</pre><button type="button" class="go" data-copied="${say('pasted')}" data-marked="${say('marked')}">${say('copyAll')}</button></div>`,
    },
    at.title,
  );
}
