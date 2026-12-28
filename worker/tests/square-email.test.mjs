import test from 'node:test';
import assert from 'node:assert/strict';
import { pickEmail } from '../src/square.js';

test('the attendee\'s own Email answer on the form wins', () => {
  const f = [['Attendee Name', 'Ann Lee'], ['Attendee Email', ' ann@city.gov ']];
  assert.deepEqual(pickEmail(f, { email_address: 'boss@firm.com' }), { email: 'ann@city.gov', from: 'form' });
});

test('then recipient, customer, payment', () => {
  assert.deepEqual(pickEmail([], { email_address: 'r@x.com' }, { email_address: 'c@x.com' }), { email: 'r@x.com', from: 'recipient' });
  assert.deepEqual(pickEmail([], {}, { email_address: 'c@x.com' }, { buyer_email_address: 'p@x.com' }), { email: 'c@x.com', from: 'customer' });
  assert.deepEqual(pickEmail([], {}, {}, { buyer_email_address: 'p@x.com' }), { email: 'p@x.com', from: 'payment' });
});

test('blank or broken addresses are skipped', () => {
  assert.deepEqual(pickEmail([['Email', 'n/a']], { email_address: '' }, { email_address: 'not an email' }, {}), { email: '', from: 'none' });
  assert.deepEqual(pickEmail(), { email: '', from: 'none' });
});
