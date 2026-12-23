// page-money.mjs — whether money words in a file are only shown on a page, or may be money logic. Read by size-check.mjs.
//
// 2026-12-22 (owner, 1.6.5 item L): "Money shown on a page is not money logic. […] money words in page code are Medium, with
// the seat "the server computes and checks this amount" […]. Money words in server code stay Big. Page code that sends a
// payment or a computed amount to the server (a checkout or payment call, or a write request whose body holds a money word)
// stays Big. When the tool cannot tell, Big." `export const total = (price: number) => price + " SAR"` in a page file sized
// the task Big, with the boss, the panel and a third reviewer.
//
// So the answer is "only shown" for the plain certain case alone: the file is surely page code (isPageCode), and nothing in
// the whole file may send an amount (maySend). The whole file is read, not the changed line: a changed amount and the call
// that sends it are often far apart. What it cannot see: an amount given to a component of another file whose name does not
// say that it pays (`<Summary total={total} />`).
//
// 2026-12-22 (second read of 1.6.5: `api['post']('/orders', { amount })`, a call with types inside types, and
// `const url = '/checkout'; fetch(url)` were Medium). The test is turned around: every call in the file is found by its open
// bracket (callsOf), and a call whose name cannot be read, a request handed on by its name, and a request whose address or
// options are not all written in the call keep the file Big. No shape of a call passes for not being known.
//
// 2026-12-22 (third read: `api.post<{ map<T = string>(): T }>('/orders', { amount })` and `{ dollars: 199 / 100 }` were
// Medium). No list of what types may look like any more: `<…>` after a name or a closing bracket is read as types, so what
// stands before it is the call (calleeOf). And the body of a write is ids and plain strings alone: a number in it, or any
// arithmetic, keeps the file Big, since a value with no name that says money may still be an amount.

const words = (...l) => l.join('|');

// Page code for sure: a component file, or a script in a page folder or with a UI library, with no sign of the server.
const COMPONENT_FILE = /\.(?:[jt]sx|vue|svelte)$/i;
const SCRIPT_FILE = /\.[cm]?[jt]s$/i;
const PAGE_FOLDER = /(?:^|\/)(?:pages|components|screens|widgets)\//i;
const UI_IMPORT = /(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)['"](?:react|react-dom|react-native|preact|vue|svelte|solid-js|@angular\/core)(?:\/(?!server)[^'"]*)?['"]/;
const SERVER_PATH = /(?:^|\/)(?:api|servers?|backend|functions|lambdas?|workers?|jobs|controllers?|middlewares?|actions|emails?)\/|\.server\.|(?:^|\/)\+(?:server|page|layout)\.[jt]s$/i;
const SERVER_TEXT = new RegExp(words(
  String.raw`['"]use server['"]`, String.raw`\bgetServerSideProps\b`, String.raw`\bgetStaticProps\b`, String.raw`\bcreateServerFn\b`, String.raw`\bdefineEventHandler\b`,
  String.raw`\bexport\s+(?:const|(?:async\s+)?function)\s+(?:loader|action)\b`,
  String.raw`\bexport\s+default\s+async\b`,   // a component that awaits runs on the server
  String.raw`\bprocess\.env\.(?!NODE_ENV\b|NEXT_PUBLIC_|REACT_APP_|VITE_)`,
  String.raw`(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](?:node:[^'"]*|server-only|fs|fs\/promises|https?|net|child_process|crypto|express|fastify|koa|hono|next\/(?:server|headers|cache)|react-dom\/server|@nestjs\/[^'"]*|@prisma\/[^'"]*|mongoose|mongodb|pg|mysql2?|knex|typeorm|sequelize|drizzle-orm[^'"]*|stripe)['"]`,
));
/** Whether a file is surely page code. `code`: its text without comment lines. */
export function isPageCode(name, code) {
  const file = String(name).replace(/\\/g, '/');
  if (SERVER_PATH.test(file) || SERVER_TEXT.test(code)) return false;
  return COMPONENT_FILE.test(file) || (SCRIPT_FILE.test(file) && (PAGE_FOLDER.test(file) || UI_IMPORT.test(code)));
}

// An amount by its name, anywhere in a name (`itemPrice`, `orderTotal`): wider than the size check's own money words, since
// here a hit only makes the answer stricter.
const AMOUNT = /price|amount|payment|invoice|refund|wallet|currency|billing|payout|total|discount|cost|fee(?![dl])|balance|\bsum\b|\btax|Tax/i;
// A name that pays: any call of it, or a write to an address with it, is a payment call. A read of an address with PAY_ACTION
// counts too: what it does there cannot be told from here.
const PAY_ACTION = /checkout|pay(?!load)|charge|refund|purchase/i;
const PAYS = new RegExp(`${PAY_ACTION.source}|withdraw|deposit|top_?up|invoice|billing|stripe`, 'i');
// A name that saves or sends something (`saveOrder`, `onSave`, `handleBuy`). PAGE_CREATORS are the page's own, which send nothing.
const ACTIONS = ['create', 'save', 'update', 'submit', 'place', 'confirm', 'buy', 'book', 'order', 'mutate', 'sync', 'publish', 'upload', 'upsert', 'store', 'persist', 'commit', 'transfer', 'approve', 'execute', 'trigger', 'enqueue', 'dispatch', 'emit'];
const SENDS = new RegExp(`^(?:(?:${words(...ACTIONS)})|(?:on|handle|do)(?:${words(...ACTIONS.map((a) => a[0].toUpperCase() + a.slice(1)))}))(?=[A-Z_]|$)`);
const PAGE_CREATORS = new Set(['createElement', 'createContext', 'createRef', 'createPortal', 'createRoot', 'createApp', 'createColumnHelper', 'orderBy', 'storeToRefs']);
// A write request, and a request that reads only when its arguments say so (readsOnly).
const WRITES = /^(?:post|put|patch|delete|destroy|request|send)(?=[A-Z_]|$)/;
const FETCHES = new Set(['fetch', '$fetch', 'useFetch', 'axios', 'got', 'ky', 'ajax', '$http']);
// Functions that hand an amount to nobody: formatting, arithmetic, lists and page state.
const SHOWS = new RegExp(`^(?:${words('(?:format|fmt|calc|calculate|compute|round|sum|convert|parse)[A-Z]\\w*', 'format', 'formatToParts', 'NumberFormat', 'DateTimeFormat', 'toFixed', 'toLocaleString', 'toString', 'toPrecision', 'Number', 'String', 'Boolean', 'BigInt', 'parseInt', 'parseFloat', 'is[A-Z]\\w*', 'has[A-Z]\\w*',
  'round', 'floor', 'ceil', 'trunc', 'abs', 'min', 'max', 'map', 'filter', 'reduce', 'forEach', 'some', 'every', 'find', 'findIndex', 'flatMap', 'sort', 'slice', 'includes', 'join', 'concat', 'entries', 'keys', 'values',
  'useState', 'useMemo', 'useCallback', 'useRef', 'useEffect', 'useLayoutEffect', 'useQuery', 'computed', 'ref', 'reactive', 'watch', 'watchEffect', 'memo', 'forwardRef', 'defineComponent', 'defineProps', 'createElement', '\\$state', '\\$derived', '\\$props',
  't', 'cn', 'clsx', 'classNames', 'log', 'warn', 'error')})$`);
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'await', 'typeof', 'function', 'async', 'super', 'in', 'of', 'do', 'else', 'case', 'void', 'yield', 'throw']);
// Signs of a send that are no plain call.
const SEND_TEXT = /\buse\w*Mutation\b|\bmutation\b\s*\w*\s*[({]|sendBeacon|XMLHttpRequest|\bWebSocket\b|FormData|<\w*form\b|submit|\blocation(?:\.href)?\s*=(?!=)|<\w*(?:checkout|paypal|stripe)|<\w*Pay(?:ment)?(?:Button|Element|Now|\b)/i;

// A string's place in the code text: '!' when it names a payment action, '#' when it names money or is a number itself
// ('199.00'), else empty; a "/" goes before the mark when the string is an address ('/orders' is '/').
const stringMark = (s) => `'${/^(?:https?:)?\/\/?[\w$-]/i.test(s) ? '/' : ''}${PAY_ACTION.test(s) ? '!' : PAYS.test(s) || AMOUNT.test(s) || /^[^\w/]*\d/.test(s) ? '#' : ''}'`;
const PAY_MARK = /'\/?!'/;
/**
 * The text with every string emptied to its mark; the `${…}` parts of a template stay, as code. null: a template with no end.
 * 2026-12-23 (last read of 1.6.5): `api.post`, 80 spaces and `<Reply>('/orders', { price })` was read as no call, as the rules
 * below look only so far back or ahead. Every stretch of spaces, line ends and comments is one space or one line end here.
 */
function withoutStrings(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (/\s/.test(c)) {
      const line = c === '\n' || c === '\r', had = /\s$/.test(out.slice(-1));
      if (!had) out += line ? '\n' : ' '; else if (line && !out.endsWith('\n')) out = out.slice(0, -1) + '\n';
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      // No closing quote on the line: an apostrophe in page text. Two of them on one line may hold code between them.
      const inside = text.slice(i + 1, j);
      if (text[j] === c && !(/[\w$]\(/.test(inside) && /[<>{}]/.test(inside))) { out += stringMark(inside); i = j + 1; continue; }
    }
    if (c === '`') {
      let j = i + 1, plain = '', code = '';
      while (j < text.length && text[j] !== '`') {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '$' && text[j + 1] === '{') {
          const end = closing(text, j + 1), part = end < 0 ? null : withoutStrings(text.slice(j + 2, end));
          if (part === null) return null;
          code += `+(${part})`;
          j = end + 1;
          continue;
        }
        plain += text[j++];
      }
      if (j >= text.length) return null;
      // A template right after a name is a call of that name (post`/orders/${price}`), so it is written as one.
      const mark = stringMark(plain), call = (code || PAY_MARK.test(mark)) && /[\w$)\]>]\s*$/.test(out.slice(-80));
      out += call ? `(${mark}${code})` : mark + code;
      i = j + 1;
      continue;
    }
    out += c; i++;
  }
  return out;
}
/** The place of the bracket that closes the one at `at`; -1 when there is none. */
function closing(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if ('([{'.includes(text[i])) depth++;
    else if (')]}'.includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}
/** The place of the bracket that opens the one that closes at `at`; -1 when there is none. */
function opening(text, at) {
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    if (')]}'.includes(text[i])) depth++;
    else if ('([{'.includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}
/** The place of the `<` that the `>` at `at` closes, or -1 when that `>` compares two values. Brackets between are skipped. */
function typesStart(text, at) {
  let angle = 0, depth = 0;
  for (let i = at; i >= 0; i--) {
    const c = text[i];
    if (')]}'.includes(c)) depth++;
    else if ('([{'.includes(c)) { if (--depth < 0) return -1; }
    else if (depth) continue;
    else if (c === ';') return -1;
    else if (c === '>' && text[i - 1] !== '=') angle++;
    else if (c === '<' && --angle === 0) return i;
  }
  return -1;
}
// What may have types after it: a name, or the end of something that was called or picked.
const MAY_HAVE_TYPES = /[\p{L}\p{N}_$)\].!]\s*$/u;
const CALLEE = /((?:[\p{L}\p{N}_$\\]+\s*[?!]?\.\s*#?)*[\p{L}\p{N}_$\\]+)$/u;
/**
 * What the open bracket at `open` calls: { parts, bare } (the names of `api.orders.post`; bare: one name, of no object),
 * { unread: true } for a call of something that is no plain name (`api['post'](…)`, `pick()(…)`, `(a || b)(…)`), or null when
 * the bracket only groups code or stands in the page's text.
 */
function calleeOf(text, open) {
  let i = open;
  for (;;) {
    while (i > 0 && /\s/.test(text[i - 1])) i--;
    if (text.slice(Math.max(0, i - 2), i) === '?.') { i -= 2; continue; }
    if (text[i - 1] === '!' && /[\w$)\]]/.test(text[i - 2] || '')) { i--; continue; }
    if (text[i - 1] !== '>' || text[i - 2] === '=') break;
    const from = typesStart(text, i - 1), types = from < 0 ? '' : text.slice(from + 1, i - 1).trim();
    // Surely no types: a comparison (no `<` belongs to that `>`), a tag that closes (`</b>`, `<br />`, `<>`), and a tag after
    // anything that cannot be called. After a name or a closing bracket it is read as types, whatever it holds.
    if (!types || types[0] === '/' || types.endsWith('/') || !MAY_HAVE_TYPES.test(text.slice(Math.max(0, from - 80), from))) return null;
    i = from;
  }
  if (text[i - 1] === ')' || text[i - 1] === ']') return { unread: true };
  // A function called where it is written; any other `{…}` before a bracket is a value in the page's text.
  if (text[i - 1] === '}') return /\)\s*$/.test(text.slice(0, Math.max(0, opening(text, i - 1))).slice(-40)) ? { unread: true } : null;
  const near = text.slice(Math.max(0, i - 400), i), m = CALLEE.exec(near);
  if (!m) return null;
  if (m[1].includes('\\')) return { unread: true };
  const before = near.slice(0, m.index), parts = m[1].split(/\s*[?!]?\.\s*#?/);
  return /\bfunction\s*\*?\s*$/.test(before) ? null : { parts, bare: parts.length === 1 && !/[.#]\s*$/.test(before) };
}
/** Every call in the text: { parts, last, bare, end, args }, or { unread: true } for one that cannot be read whole. */
function callsOf(text) {
  const out = [];
  for (let open = text.indexOf('('); open >= 0; open = text.indexOf('(', open + 1)) {
    const callee = calleeOf(text, open);
    if (!callee) continue;
    const last = callee.unread ? '' : callee.parts[callee.parts.length - 1];
    if (NOT_CALLS.has(last) && (callee.bare || last === 'catch')) continue;
    const end = closing(text, open);
    // `post.call(api, …)` hands the call on: its arguments are not the ones of `call`.
    out.push(callee.unread || end < 0 || (!callee.bare && /^(?:call|apply|bind)$/.test(last)) ? { unread: true } : { ...callee, last, end, args: text.slice(open + 1, end) });
  }
  return out;
}
/** The value that starts at `at`, to the `;` or the line end where its statement ends. */
function valueFrom(text, at) {
  let depth = 0, i = at;
  for (; i < text.length; i++) {
    const c = text[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (--depth < 0) break; }
    else if (depth === 0 && c === ';') break;
    else if (depth === 0 && c === '\n' && !/[=+\-*/%&|?:,<>(]\s*$/.test(text.slice(Math.max(at, i - 40), i)) && !/^\s*[.?:+\-*/%&|=<>,)\]}]/.test(text.slice(i, i + 40))) break;
  }
  return text.slice(at, i);
}
const NAME = /[A-Za-z_$][\w$]*/g;
const TYPE_WORD = /^(?:number|string|boolean|any|unknown|void|null|undefined|true|false|React|Date|Array|Promise|Record)$/;
/** The functions written in this file, by name, with the names of their parameters. */
function localFunctions(text) {
  const out = new Map();
  const add = (name, open) => { const end = closing(text, open); out.set(name, end < 0 ? [] : (text.slice(open + 1, end).match(NAME) || []).filter((n) => !TYPE_WORD.test(n))); };
  for (const m of text.matchAll(/\bfunction\s*\*?\s*([\w$]+)\s*(?:<[^<>()]*>\s*)?\(/g)) add(m[1], m.index + m[0].length - 1);
  for (const m of text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;\n]+)?=\s*(?:(?:React\.)?useCallback\s*\(\s*)?(?:async\s*)?(?:function\b\s*)?(\((?=[^()]*(?:\([^()]*\)[^()]*)*\)\s*(?::[^=;\n{]+)?(?:=>|\{))|[\w$]+\s*=>)/g)) {
    if (m[2] === '(') add(m[1], m.index + m[0].length - 1); else out.set(m[1], m[2].match(NAME) || []);
  }
  return out;
}
/** The page state a setter fills: { setQty: 'qty' }. */
const stateSetters = (text) => new Map([...text.matchAll(/\[\s*([\w$]+)\s*,\s*(set\w+)\s*\]\s*=\s*(?:React\.)?useState\b/g)].map((m) => [m[2], m[1]]));
/**
 * Whether a piece of code holds an amount: a money word, a name made of an amount (`names`), or a whole object the file
 * reads an amount from (`holders`: `save(item)` where `item.price` is shown; `item.id` alone is no amount). The name of a
 * payment action in a string counts as an amount, so a payment address is followed through the names that hold it.
 */
function holdsAmount(text, { names, holders }) {
  if (AMOUNT.test(text) || PAY_MARK.test(text)) return true;
  for (const m of text.matchAll(NAME)) {
    if (names.has(m[0])) return true;
    if (!holders.has(m[0])) continue;
    const before = text.slice(0, m.index), after = text.slice(m.index + m[0].length);
    if (!/[\w$)\]?]\.\s*$/.test(before) && !/^\s*(?:\??\.|:|\[)/.test(after)) return true;
  }
  return false;
}
/** What holds an amount in this file: names declared, assigned, set or given as an argument from one, and holders. */
function amounts(text, calls, local, setters) {
  const known = { names: new Set(), holders: new Set([...text.matchAll(/([\w$]+)\s*\??\.\s*([\w$]+)/g)].filter((m) => AMOUNT.test(m[2])).map((m) => m[1])) };
  const made = [];
  for (const m of text.matchAll(/(?:\b(?:const|let|var)\s+|^\s*|[;{]\s*)([\w$]+(?:\.[\w$]+)*|[{[][^=;(){}]*[}\]])\s*(?::[^=;\n]+)?[+\-*/]?=(?![=>])/gm)) made.push({ to: m[1], value: valueFrom(text, m.index + m[0].length) });
  for (const m of text.matchAll(/\bfunction\s*\*?\s*([\w$]+)\s*\(/g)) { const end = closing(text, m.index + m[0].length - 1), open = end < 0 ? -1 : text.indexOf('{', end), close = open < 0 ? -1 : closing(text, open); if (open >= 0) made.push({ to: m[1], value: text.slice(open, close < 0 ? text.length : close) }); }
  for (const { last, bare, args } of calls) {
    const to = !bare ? '' : local.has(last) ? local.get(last).join(' ') : setters.get(last);
    if (to) made.push({ to, value: args });
  }
  const none = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const { to, value } of made) {
      const fresh = (to.match(NAME) || []).filter((n) => !known.names.has(n));
      // `const { id } = item` takes one field of the object, not its amount; `...rest` may take it.
      if (!fresh.length || !holdsAmount(value, /^[{[]/.test(to) && !to.includes('...') ? { names: known.names, holders: none } : known)) continue;
      for (const n of fresh) known.names.add(n);
      grew = true;
    }
  }
  return known;
}
/** The arguments of a call, split at its own commas. */
function argumentsOf(text) {
  const out = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    if ('([{'.includes(text[i])) depth++;
    else if (')]}'.includes(text[i])) depth--;
    else if (text[i] === ',' && depth === 0) { out.push(text.slice(from, i)); from = i + 1; }
  }
  return [...out, text.slice(from)].map((a) => a.trim()).filter(Boolean);
}
/** Arguments that surely hold no amount: only strings with no money word, true, false, null, whole numbers and ids. A sign of
 *  arithmetic refuses them (a `+` only joins the parts of an address), and so does a value picked from a list by an id. */
function idsOnly(args) {
  const code = args.replace(/'\/?'/g, "''");   // the "/" of an address mark is no division
  if (!code.trim() || !/^[\w$.?,:{}()[\]+\s']*$/.test(code) || code.includes('...') || /[\w$)\]]\s*(?:\?\.\s*)?\[/.test(code)) return false;
  if (/\+/.test(code.replace(/''\s*(?:\+\s*(?:''|\([\w$.?\s]*\)|[\w$.?]+)\s*)+/g, ''))) return false;
  for (const m of args.matchAll(/[A-Za-z_$][\w$]*(?:\??\.[\w$]+)*/g)) {
    if (/^\s*:/.test(args.slice(m.index + m[0].length)) || /^(?:true|false|null|undefined)$/.test(m[0])) continue;
    if (!/(?:^|\.)ids?$|I[dD]s?$/.test(m[0])) return false;
  }
  return true;
}
// The options of a request that say nothing about a write; any other one (method, body, a name in quotes) is not known here.
const READ_OPTION = /^(?:signal|headers|cache|credentials|mode|params|redirect|replace|priority|timeout|responseType)\s*(?::|$)/;
/** A request that surely only reads: its address written here (a string, and ids after it) with no amount, and only options
 *  of READ_OPTION, written here. */
function readsOnly(args, known) {
  const [address = '', options = '', ...rest] = argumentsOf(args);
  if (rest.length || holdsAmount(args, known)) return false;
  if (!/^'\/?#?'(?:$|\s*\+)/.test(address) || !idsOnly(address.replace('#', ''))) return false;
  return !options || (options[0] === '{' && closing(options, 0) === options.length - 1 && argumentsOf(options.slice(1, -1)).every((o) => READ_OPTION.test(o)));
}
// An argument that makes a call of unknown code look like a request: an address, or a method or body. A function given as an
// argument is no such sign: the calls inside it are read by themselves.
const REQUEST_SIGN = /'\/[#!]?'|(?:url|uri|path|href|endpoint)\b|\b(?:method|body)\s*[:,}]/i;
const GIVEN_FUNCTION = /^(?:async\s*)?(?:function\b|[\w$]+\s*=>|\([^()]*(?:\([^()]*\)[^()]*)*\)\s*(?::[^=;{]+)?=>)/;
const mayRequest = (args) => argumentsOf(args).some((a) => !GIVEN_FUNCTION.test(a) && REQUEST_SIGN.test(a));
// A request handed on by its name and not called there (`const call = api.post`, `run(fetch)`): what it is given is not read.
const NOT_CALLED = String.raw`(?=\s*(?:[),;:\]}|&]|\?(?!\.)|$)|[ \t]*\n(?!\s*[.(?<]))`;
const HANDED_ON = new RegExp(String.raw`\.\s*(?:post|put|patch|delete|request|send)${NOT_CALLED}|[=(,:?|&[]\s*(?:${[...FETCHES].map((f) => f.replace('$', '\\$')).join('|')})${NOT_CALLED}`);
const IMPORTS = /^\s*import\b[^;']*'[^']*'/gm;
// A regular expression written in the code. One that holds a quote hides where the strings after it start and end. One with a
// backslash is surely no page text, so it is emptied: its brackets call nothing (`/\B(?=(\d{3})+(?!\d))/g` in a price).
const REGEX_LITERAL = /((?:[(,=:?&|!{;[]|\breturn)\s*)\/(?![/*])((?:\[(?:\\.|[^\]\\\n])*\]|\\.|[^\\/\n[])+)\//g;
// Vue and Svelte keep code inside attribute quotes (`@click="pay(price)"`), which the string rule would empty.
const ATTRIBUTE_CODE = /(?:\s@|\sv-[\w-]+:?|\s:|\son:?)[\w.:-]*\s*=\s*(["'])([^]*?)\1/g;

/** Whether anything in the file may send an amount or a payment to the server. `code`: its text without comment lines. */
export function maySend(name, code) {
  if (code.length > 300000) return true;   // too long to read for certain
  let raw = code;
  if (/\.(?:vue|svelte)$/i.test(name)) for (const m of code.matchAll(ATTRIBUTE_CODE)) raw += `\n;${/^\s*[\w$.]+\s*$/.test(m[2]) && /^\s(?:@|v-on|on)/.test(m[0]) ? m[2].trim() + '()' : m[2]};`;
  // A handler given by its name (`onClick={payNow}`) is called when the user acts.
  for (const m of code.matchAll(/\bon(?:[A-Z]\w*|:?[a-z]+)=\{\s*([\w$.]+)\s*\}/g)) raw += `\n;${m[1]}();`;
  if (SEND_TEXT.test(raw) || [...raw.matchAll(REGEX_LITERAL)].some((m) => /["'`]/.test(m[2]))) return true;
  const text = withoutStrings(raw.replace(REGEX_LITERAL, (all, before, body) => (body.includes('\\') ? `${before}/x/` : all)));
  if (text === null || HANDED_ON.test(text.replace(IMPORTS, ''))) return true;
  const calls = callsOf(text);
  if (calls.some((c) => c.unread)) return true;
  const local = localFunctions(text), setters = stateSetters(text), known = amounts(text, calls, local, setters);
  // A link that carries an amount to its address.
  for (const m of text.matchAll(/\b(?:href|to|action|src)\s*=\s*\{/g)) { const open = m.index + m[0].length - 1, end = closing(text, open); if (end < 0 || holdsAmount(text.slice(open + 1, end), known)) return true; }
  for (const { parts, last, bare, end, args } of calls) {
    if (bare && /^\s*(?::[^=;{()]+)?\{/.test(text.slice(end + 1, end + 80))) continue;   // a method written here, no call
    // The code of a function written in this file is read here, so its name says nothing more.
    if (bare && (local.has(last) || setters.has(last))) continue;
    // fetch('/x') and its kind: the whole address is one string.
    if (FETCHES.has(last)) { if (!/^\s*'[^']*'\s*(?:,|$)/.test(args) || !readsOnly(args, known)) return true; continue; }
    if (SHOWS.test(last)) continue;
    if (parts.some((p) => PAYS.test(p))) return true;
    // A number written in a write (`{ dollars: 199 }`) may be an amount, whatever its name says.
    if (WRITES.test(last)) { if (holdsAmount(args, known) || !idsOnly(args) || /(?<![\w$])\d/.test(args)) return true; continue; }
    if (SENDS.test(last) && !PAGE_CREATORS.has(last)) return true;
    if (holdsAmount(args, known)) return true;   // an amount given to code this file does not hold
    // `get` of a client or of a list, and unknown code given an address: a read written whole, or not sure.
    if (last === 'get' ? args.trim() && !idsOnly(args) && !readsOnly(args, known) : mayRequest(args) && !readsOnly(args, known)) return true;
  }
  return false;
}
