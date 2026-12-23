// 2026-12-22 (owner, 1.6.5 item L: "When the tool cannot tell, Big."). Third read of 1.6.5: a call whose types hold a type with
// a default was no call at all to the reader, and a write that sent `{ dollars: 199 / 100 }` passed as ids only. What stands
// before `<…>(` is the call now, whatever the types hold, and a write passes only with ids and plain strings.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { maySend } from '../scripts/page-money.mjs';

const page = (...body) => ['export function Order({ item, onDone, client, base }) {', '  const price = item.price * item.qty;', ...body, '  return <b>{price}</b>;', '}', ''].join('\n');
const answers = (cases) => cases.map(([why, ...body]) => `${why}: ${maySend('web/src/pages/Order.tsx', page(...body)) ? 'may send' : 'only shows'}`);
const allBig = (cases) => assert.deepEqual(answers(cases), cases.map(([why]) => `${why}: may send`));
const allShown = (cases) => assert.deepEqual(answers(cases), cases.map(([why]) => `${why}: only shows`));

test('a call is read by what stands before its types, whatever the types hold', () => {
  allBig([
    ['a method with a default type', "  const save = () => api.post<{ map<T = string>(): T }>('/orders', { price });"],
    ['a default type of its own', "  const save = () => api.post<Reply<T = Order>>('/orders', { price });"],
    ['a type that ends as an object', "  const save = () => api.post<{ a: string; b: Order }>('/orders', { price });"],
    ['types after a method in brackets, named as a tag of the page', "  const save = () => api['post']<b>('/orders', { price });"],
    ['the same on a function that was given back', "  const save = () => use('orders') <b>('/orders', { price });"],
    ['types of a function of another file, given the amount', '  const save = () => give<{ a?: () => void }>(price);'],
    ['a write with types, to a payment address', "  const save = () => api.post<{ on<T = Order>(x: T): void }>('/checkout', { id: item.id });"],
  ]);
});

test('a write whose body holds a number or any arithmetic keeps the page Big', () => {
  allBig([
    ['a division', "  const save = () => api.post('/orders', { dollars: 199 / 100 });"],
    ['a division of ids', "  const save = () => api.post('/orders', { dollars: item.id / 100 });"],
    ['a sum', "  const save = () => api.post('/orders', { dollars: 199 + 1 });"],
    ['a sum of ids', "  const save = () => api.post('/orders', { dollars: item.id + other.id });"],
    ['a difference', "  const save = () => api.post('/orders', { dollars: 200 - 1 });"],
    ['a number', "  const save = () => api.post('/orders', { dollars: 199 });"],
    ['a number after a point', "  const save = () => api.post('/orders', { dollars: .5 });"],
    ['a number in quotes', "  const save = () => api.post('/orders', { dollars: '199.00' });"],
    ['a value picked by an id', "  const save = () => api.post('/orders', { dollars: rowsById[item.id] });"],
    ['a division in the address', '  const save = () => api.post(`/orders/${item.id / 100}`);'],
  ]);
});

test('a page that only shows money, or writes with ids and plain strings, is still Medium', () => {
  allShown([
    ['a write by id', "  const like = () => api.post('/likes', { id: item.id, kind: 'star', on: true });"],
    ['a write with a list of ids', "  const like = () => api.post('/likes', { ids: [item.id, item.shopId] });"],
    ['a write to an address with an id', '  const drop = () => api.delete(`/items/${item.id}/notes`);'],
    ['the same address, joined', "  const drop = () => api.delete('/items/' + item.id + '/notes');"],
    ['a write with types', "  const like = () => api.post<{ ok: boolean }>('/likes', { id: item.id });"],
    ['a read with types that hold a default', "  const load = () => api.get<{ map<T = string>(): T }>('/prices');"],
    ['state with an object type', '  const [rows, setRows] = useState<{ id: string; price: number }[]>([]);'],
    ['brackets after a closed tag', '  const text = <p><span>Sum</span> ({formatMoney(price)})<br /> ({price})</p>;'],
    ['a tag inside a tag', '  const text = <p><b>({price})</b></p>;'],
    ['a tag with a name for its style', '  const text = <p>\n    <b className="x">({price})</b>\n  </p>;'],
    ['a price divided on the page', '  const text = (price / 100).toFixed(2);'],
  ]);
});
