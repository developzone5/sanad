// 2026-12-22 (owner, 1.6.5 item L: "When the tool cannot tell, Big."). Second read of 1.6.5: page code that sent an amount or
// a payment was Medium when the call was written through brackets or with types inside types, and when the payment address
// stood in a name. Now every call of the file is found by its open bracket, and one that cannot be read whole keeps it Big.
// A page that only shows money stays Medium.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { maySend } from '../scripts/page-money.mjs';

const page = (...body) => ['export function Order({ item, onDone, client, base }) {', '  const price = item.price * item.qty;', ...body, '  return <b>{price}</b>;', '}', ''].join('\n');
const answers = (cases) => cases.map(([why, ...body]) => `${why}: ${maySend('web/src/pages/Order.tsx', page(...body)) ? 'may send' : 'only shows'}`);
const allBig = (cases) => assert.deepEqual(answers(cases), cases.map(([why]) => `${why}: may send`));
const allShown = (cases) => assert.deepEqual(answers(cases), cases.map(([why]) => `${why}: only shows`));

test('a call that is not written as a plain name keeps the page Big', () => {
  allBig([
    ['the method in brackets', "  const save = () => api['post']('/orders', { price });"],
    ['the method in brackets, with ids only', "  const save = () => api['post']('/orders', { id: item.id });"],
    ['the method in brackets, by a name', '  const save = () => api[how](price);'],
    ['the method in brackets, asked first', "  const save = () => api?.['post']?.('/orders', { price });"],
    ['types inside types', "  const save = () => api.post<Reply<Order>>('/orders', { price });"],
    ['types with a function in them', "  const save = () => api.post<(x: Order) => void>('/orders', { price });"],
    ['a type named as a tag of the page', "  const save = () => api.post<b>('/orders', { price });"],
    ['types over two lines', '  const save = () => api.post<', '    Reply<Order>', "  >('/orders', { price });"],
    ['types after brackets', "  const save = () => api['post']<Order>('/orders', { price });"],
    ['a name said to be there', "  const save = () => api.post!('/orders', { price });"],
    ['a function that was picked', '  const save = () => (a || b)(price);'],
    ['a function that was given back', "  const save = () => use('orders')(price);"],
    ['a function called where it is written', '  !function (x) { onDone(x); }(price);'],
    ['a call handed on', "  const save = () => api.post.call(api, '/orders', { id: item.id });"],
    ['a request handed on by its name', '  const save = api.post;', '  save(item.id);'],
    ['fetch handed on by its name', '  const save = fetch;', '  save(item.id);'],
    ['fetch handed on, with no end mark', '  const save = fetch', '  save(item.id);'],
    ['a function said to be of any type', "  const save = () => (api.post as any)('/orders', { price });"],
    ['a template called by a name', '  const save = () => post`/orders/${price}`;'],
    ['a name written with an escape', "  const save = () => api.p\\u006fst('/orders', x);"],
    ['a call after a quote in a regular expression', "  const x = s.replace(/'/g, ''); api.post('/orders', { price });"],
    ['a function of the file, called with types', '  const give = (x) => onDone(x);', '  const save = () => give<Box<number>>(price);'],
  ]);
});

test('a request whose address is not written in the call keeps the page Big', () => {
  allBig([
    ['the payment address in a name', "  const url = '/checkout';", '  const save = () => fetch(url);'],
    ['the same, through a second name', "  const start = '/checkout';", '  const next = start;', '  const save = () => client(next);'],
    ['the same, in an object', "  const urls = { go: '/checkout' };", '  const save = () => client(urls.go);'],
    ['an address from elsewhere', '  const save = () => fetch(item.url);'],
    ['a read of an address from elsewhere', '  const load = () => api.get(url);'],
    ['a read of an address made of a name', '  const load = () => api.get(`${base}/orders`);'],
    ['a client the tool does not know, with an address from elsewhere', '  const load = () => client(item.url);'],
    ['a client the tool does not know, at a payment address', "  const save = () => client('/checkout', { id: item.id });"],
    ['a client the tool does not know, with a method and a body', "  const save = () => client('/orders', { method: 'POST', body });"],
    ['the same, given as one object', "  const save = () => client({ url: '/orders', method: 'POST', data });"],
    ['fetch with its options\' names in quotes', "  const save = () => fetch('/orders', { 'method': 'POST', 'body': x });"],
    ['fetch with its options\' names in brackets', "  const save = () => fetch('/orders', { ['method']: 'POST', ['body']: x });"],
    ['fetch with one of two options', "  const save = () => fetch('/orders', { headers: a } || { method: b });"],
    ['an amount in the address of a read', '  const load = () => api.get(`/next?sum=${price}`);'],
  ]);
});

test('a page that only shows money, or reads and writes with ids only, is still Medium', () => {
  allShown([
    ['a price', '  const text = price.toFixed(2);'],
    ['brackets of the page\'s text', '  const text = <p>{item.name} ({formatMoney(price)})</p>;'],
    // 2026-12-22 (third read of 1.6.5): the `<b>` stood right after a closing bracket here; `api['post']<b>(…)` is written
    // the same way and sends, so that one shape is Big now (r165-read3-page-money) and the tag stands after a comma.
    ['brackets after a tag', '  const text = <p><span>Sum</span> ({formatMoney(price)}), <b>({price})</b></p>;'],
    ['brackets after an arrow and a sign', '  const rows = list.map((r) => (r.price > (min + 1) ? r.price : 0));'],
    ['a map with types inside types', '  const seen = new Map<string, Array<number>>();'],
    ['state with types inside types', '  const [rows, setRows] = useState<Array<Row<number>>>([price]);'],
    ['a plain read', "  const load = () => fetch('/prices', { signal, headers: { a: 'b' } });"],
    ['a read with types', "  const load = () => api.get<Reply<Order>>('/prices');"],
    ['a read by id', '  const load = () => api.get(`/items/${item.id}`);'],
    ['a read over several lines', '  const load = axios', "    .get('/prices')", '    .then((r) => r.data);'],
    ['a value of the address',"  const sort = params.get('sort');"],
    ['a value by id', '  const row = byId.get(item.id);'],
    ['a move to another page', "  const go = () => navigate('/orders', { replace: true });"],
    ['a move by id', '  const go = () => navigate(`/orders/${item.id}`);'],
    ['a move after a read', "  const go = () => load().then(() => navigate('/orders'));"],
    ['a date with slashes', "  const day = item.day.replace('/', '-');"],
    ['a regular expression', "  const text = String(price).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');"],
    ['a write with an id', "  const like = () => api.post<Reply<Like>>('/likes', { id: item.id });"],
    ['a styled part', '  const Box = styled.div`color: ${(p) => p.theme.main};`;'],
    ['Arabic text', '  const text = <p>المجموع (شامل الشحن) {price}</p>;'],
  ]);
});
