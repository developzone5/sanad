// 2026-12-22 (owner, 1.6.5 item L): "Money shown on a page is not money logic. […] Add moneyUi the same way: money words in
// page code are Medium, with the seat "the server computes and checks this amount", and they are LOOK-only in a plan like the
// other page signals. Money words in server code stay Big. Page code that sends a payment or a computed amount to the server
// (a checkout or payment call, or a write request whose body holds a money word) stays Big. When the tool cannot tell, Big.
// Test each case both ways."
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sizeTask, SIGNALS, PLAN_LOOK_ONLY, planLook, bigLook } from '../scripts/size-check.mjs';
import { buildLaunch } from '../scripts/review-brief.mjs';
import { pickLevel } from '../scripts/review-level.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-money-pages-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
/** A repository with `before` on main and `after` committed on a branch. */
function repoOf(before, after = {}) {
  const repo = path.join(root, `r${++n}`);
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (files) => { for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), text); } };
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write({ 'README.md': 'x\n', ...before }); git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  write(after); git('add', '-A'); git('commit', '-qm', 'task', '--allow-empty');
  return repo;
}
/** The diff size of one new file. */
const sized = (file, text) => sizeTask({ repo: repoOf({}, { [file]: text }), base: 'main' });
const lines = (...l) => l.join('\n') + '\n';
const PAGE = 'web/src/pages/Order.tsx';
const isMedium = (why, r) => {
  assert.equal(r.size, 'medium', why + ': ' + JSON.stringify(r.signals));
  assert.ok(r.signals.moneyUi, why + ': ' + JSON.stringify(r.signals));
  assert.equal(r.signals.money, undefined, why);
};
const isBig = (why, r) => {
  assert.equal(r.size, 'big', why + ': ' + JSON.stringify(r.signals));
  assert.ok(r.signals.money, why + ': ' + JSON.stringify(r.signals));
  assert.equal(r.signals.moneyUi, undefined, why);
};

test('[L] money shown on a page is Medium, with the seat that the server computes and checks the amount', () => {
  const r = sized(PAGE, 'export const total = (price: number) => price + " SAR";\n');
  isMedium('the owner\'s example', r);
  assert.match(r.roles.join('; '), /\+ the server computes and checks this amount/);
  assert.doesNotMatch(r.roles.join('; '), /boss/);
  assert.equal((SIGNALS.moneyUi || {}).size, 'medium');
  isMedium('a row that formats a price', sized(PAGE, lines('export function Row({ item }) {', '  const price = formatMoney(item.price);', '  return <b>{price.toFixed(2)}</b>;', '}')));
  isMedium('a Vue page', sized('web/src/Order.vue', lines('<script setup>', 'const price = computed(() => item.price + tax);', '</script>', '<template><b>{{ price }}</b></template>')));
  isMedium('a helper in a page folder', sized('web/src/components/price.ts', 'export const label = (price: number) => price + " SAR";\n'));
});

test('[L] money words in server code stay Big, and so does code that may run on the server', () => {
  const body = 'export const total = (price: number) => price + " SAR";\n';
  isBig('C#', sized('Api/Fees.cs', lines('public class Fees', '{', '    public decimal Total(decimal price)', '    {', '        return price * 2;', '    }', '}')));
  for (const [why, file, text] of [
    ['a route handler', 'web/src/app/order/route.ts', body],
    ['an API folder', 'web/src/pages/api/total.ts', body],
    ['an api folder inside the page code', 'web/src/api/total.ts', body],
    ['a server folder', 'web/server/pages/total.ts', body],
    ['a server file', 'web/src/pages/total.server.ts', body],
    ['a script in no page folder: not sure', 'src/billing/invoice.ts', body],
    ['a server action below the imports', PAGE, lines('export default function Order({ price }) {', '  async function keep() {', "    'use server';", '  }', '  return <b>{price}</b>;', '}')],
    ['a page that reads the database', PAGE, lines("import { prisma } from '../db';", 'export default async function Order({ id }) {', '  const row = await prisma.order.findUnique({ where: { id } });', '  return <b>{row.price}</b>;', '}')],
    ['a page with a server loader', PAGE, lines('export async function getServerSideProps() {', '  return { props: { price: 5 } };', '}', 'export default function Order({ price }) { return <b>{price}</b>; }')],
    ['a component that runs on the server', PAGE, lines('export default async function Order({ id }) {', '  const row = await getOrder(id);', '  return <b>{row.price}</b>;', '}')],
    ['a node module', 'web/src/components/price.ts', lines("import fs from 'node:fs';", "export const price = () => fs.readFileSync('price');")],
    ['a Razor page', 'Web/Pages/Order.cshtml', '<b>@Model.Price</b>\n'],
    ['a Blazor component', 'Web/Pages/Order.razor', '<b>@Price</b>\n'],
  ]) isBig(why, sized(file, text));
});

const page = (...body) => lines('export function Order({ item, onDone }) {', '  const price = item.price * item.qty;', ...body, '  return <b>{price}</b>;', '}');

test('[L] page code that sends a payment or an amount to the server stays Big', () => {
  for (const [why, ...body] of [
    ['a write request with a price in its body', "  const save = () => api.post('/orders', { id: item.id, price });"],
    ['put', "  const save = () => http.put('/orders/1', { price });"],
    ['fetch with a body', "  const save = () => fetch('/orders', { method: 'POST', body: JSON.stringify({ price }) });"],
    ['fetch over several lines', "  const save = () => fetch(", "    '/orders',", '    {', "      method: 'POST',", '      body: JSON.stringify({ price }),', '    },', '  );'],
    ['a body built above the call', '  const body = { id: item.id, sum: price };', "  const save = () => api.post('/orders', body);"],
    ['fetch with options built above the call', "  const save = () => fetch('/orders', options);"],
    ['axios called with one object', '  const save = () => axios({ url, data });'],
    ['an amount in the address of a read', '  const save = () => fetch(`/pay?sum=${price}`);'],
    ['a checkout call', '  const save = () => startCheckout(item.id);'],
    ['a payment call', '  const save = () => stripe.confirmPayment(item.id);'],
    ['a write with no amount to a payment address', "  const save = () => api.post('/payments', { id: item.id });"],
    ['a mutation hook', '  const save = useMutation(saveOrder);'],
    ['an RTK endpoint', '  const [save] = [builder.mutation({ query })];'],
    ['a GraphQL mutation', '  const DOC = `mutation Save($id: ID!) { save(id: $id) { id } }`;'],
    ['a beacon', "  const save = () => navigator.sendBeacon('/x', data);"],
    ['a form that submits', '  const form = <form onSubmit={onDone}><input /></form>;'],
    ['a form with an address', '  const form = <form action="/orders"><input /></form>;'],
    ['a store dispatch', '  const save = () => dispatch(setOrder(item));'],
    ['a saver of the project', '  const save = () => saveOrder(item);'],
    ['a call the tool does not know, given the amount', '  const save = () => onDone(price);'],
    ['the same, given a name made of the amount', '  const x = price * 2;', '  const save = () => onDone(x);'],
    ['the whole object the amount is in', '  const save = () => onDone(item);'],
    ['the same, through page state', '  const [x, setX] = useState(0);', '  setX(price);', '  const save = () => onDone(x);'],
    ['the same, through a function of the file', '  const give = (x) => onDone(x);', '  const save = () => give(price);'],
    ['a handler of the caller that saves', '  const b = <button onClick={item.onSave} />;'],
    ['a link that carries the amount', '  const a = <a href={`/next?sum=${price}`}>x</a>;'],
    ['a move to an address that carries it', "  const go = () => { window.location.href = '/next?sum=' + price; };"],
    ['a checkout component', '  const box = <StripeCheckout amount={price} />;'],
    ['a call between two apostrophes', "  const a = <p>Don't {onDone(price)} can't</p>;"],
    ['a template with no end', '  const a = `x;', '  onDone(price);'],
    ['a read of a payment address: not sure', "  const load = () => api.get('/checkout/start');"],
    ['an old request object', '  const save = () => new XMLHttpRequest();'],
    ['a call whose end is not found', "  const save = () => api.post('/orders', { id: item.id"],
  ]) isBig(why, sized(PAGE, page(...body)));
});

test('[L] a page that only reads, or writes with no amount, stays Medium', () => {
  for (const [why, ...body] of [
    ['a read', "  const load = () => api.get('/prices');"],
    ['a plain fetch', "  const load = () => fetch('/prices');"],
    ['a fetch with read options', "  const load = () => fetch('/prices', { signal });"],
    ['a read hook', "  const q = useQuery({ queryKey: ['price'], queryFn: load });"],
    ['a write of an id only', "  const like = () => api.post('/likes', { id: item.id });"],
    ['a delete by id', '  const drop = () => api.delete(`/items/${item.id}`);'],
    ['a set of ids', '  selected.delete(item.id);'],
    ['page state', '  const [amount, setAmount] = useState(price);', '  setAmount(price + 1);'],
    ['formatting', "  const text = t('price.label', { price: formatCurrency(price) });"],
    ['the browser\'s own money format', "  const text = new Intl.NumberFormat('ar', { style: 'currency', currency: 'SAR' }).format(price);"],
    ['a handler given the id only', '  const open = () => onDone(item.id);'],
    ['a function of the file', '  const label = (x) => x + 1;', '  const text = label(price);'],
    ['a sum over the rows', '  const sum = rows.reduce((s, r) => s + Number(r.price), 0);'],
    ['a payment component on show', '  const badge = <PaymentBadge amount={price} />;'],
    ['a comment about a payment call', "  // api.post('/payments', { price })"],
  ]) isMedium(why, sized(PAGE, page(...body)));
});

test('[L] a change that takes the payment call out of a page is still a change of money logic', () => {
  const before = page("  const save = () => api.post('/orders', { price });"), after = page();
  isBig('the old code sent the amount', sizeTask({ repo: repoOf({ [PAGE]: before }, { [PAGE]: after }), base: 'main' }));
  const shown = sizeTask({ repo: repoOf({ [PAGE]: page() }, { [PAGE]: page().replace('item.qty', 'item.count') }), base: 'main' });
  isMedium('the old code only showed it', shown);
});

test('[L] in a plan page money is a LOOK line that never sizes; server money sizes by its signature; page money that is sent asks a question', () => {
  assert.ok(PLAN_LOOK_ONLY.has('moneyUi'));
  const plan = (file, text, name) => { const repo = repoOf({ [file]: text }); return { repo, r: sizeTask({ repo, files: [file], names: [name] }) }; };
  const shown = plan(PAGE, 'export const total = (price: number) => price + " SAR";\n', 'total');
  assert.equal(shown.r.size, 'small', JSON.stringify(shown.r.signals));
  assert.deepEqual(shown.r.look, { moneyUi: ['Order.tsx:total'] });
  assert.deepEqual(bigLook(planLook({ repo: shown.repo, files: [PAGE], names: ['total'] })), {}, 'no question and no risk seat, like the other page signals');
  const sent = plan(PAGE, page("  const save = () => api.post('/orders', { price });"), 'Order');
  assert.deepEqual(sent.r.look, { money: ['Order.tsx:Order'] }, 'big, found only in the body: the owner\'s item 4 rule');
  const server = plan('Api/Fees.cs', lines('public class Fees', '{', '    public decimal Total(decimal price)', '    {', '        return price * 2;', '    }', '}'), 'Total');
  assert.equal(server.r.size, 'big', JSON.stringify(server.r.signals));
});

test('[L] the risk reviewer and the review level know the page money signal', () => {
  const launch = buildLaunch({ brief: 'C:/n/brief.md', fresh: 'C:/n/brief-fresh.md', repo: 'C:/r', branch: 'b', size: 'big', facts: { stack: '', size: '', callers: '', signals: { moneyUi: ['Order.tsx'] } }, changed: [{ name: PAGE }] });
  assert.match(launch, /^- web\/src\/pages\/Order\.tsx — money shown on a page$/m, launch);
  assert.match(launch, /^1\. Does the server compute and check every amount this page shows or sends/m, launch);
  assert.match(pickLevel({ files: [{ name: 'web/src/Row.tsx', lines: 1 }], size: { size: 'medium', signals: { moneyUi: ['Row.tsx'] } } }).why, /money shown on a page/);
});
