import test from 'node:test';
import assert from 'node:assert/strict';
import { splitSeats } from '../src/square.js';

const reg = o => ({ id: 'abc', name: 'Ann Lee', extra: '', qty: 1, buyer: '', dietary: '', other: '', email: 'ann@x.com', paid: '2026-12-01T10:00:00Z', ...o });

test('one seat stays one row with the same id', () => {
  const r = splitSeats(reg());
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 'abc');
  assert.equal(r[0].guest, undefined);
});

test('each paid seat gets its own row, id and the payer and paid time', () => {
  const r = splitSeats(reg({ qty: 3, extra: 'Pat Ray', dietary: 'Vegetarian' }));
  assert.deepEqual(r.map(x => [x.id, x.name, x.qty, x.buyer]), [['abc', 'Ann Lee', 1, ''], ['abc+1', 'Pat Ray', 1, 'Ann Lee'], ['abc+2', 'Guest 2 of Ann Lee', 1, 'Ann Lee']]);
  assert.ok(r.every(x => x.paid === '2026-12-01T10:00:00Z'));
  assert.deepEqual(r.map(x => x.dietary), ['Vegetarian', '', '']);
});

test('names beyond the paid seats are noted, not given a seat', () => {
  const r = splitSeats(reg({ extra: 'Pat Ray, Sam Cho' }));
  assert.equal(r.length, 1);
  assert.match(r[0].other, /no paid seat: Pat Ray, Sam Cho/);
});
