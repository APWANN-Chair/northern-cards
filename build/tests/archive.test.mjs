import test from 'node:test';
import assert from 'node:assert/strict';
import { CK_HEAD, CHECKS, ROSTER, load } from './fixtures.mjs';

const CERT_HEAD = ['Cert ID', 'Event ID', 'Event', 'Date', 'Name', 'Email', 'PDH', 'Topic', 'Speaker', 'Location', 'Attendee ID', 'Note', 'Status', 'PDF', 'Issued'];
const cert = (id, event, att, name) => [id, event, 'December Luncheon', new Date('2026-12-17T20:00:00Z'), name, 'x@y.com', 1, 'T', '', '', att, '', 'Drafted', '', ''];
const tabs = () => ({ 'Check-ins': CHECKS, Attendees: ROSTER, Certificates: [CERT_HEAD, cert('NN-20261217-004', 'EV2', 'a1', 'Ann Lee')] });
const open = (now, opts) => {
  const w = load(tabs(), opts);
  w.gs.certNow_ = () => new Date(now);
  return w;
};
const ids = (book, tab, col) => Array.from(book.getSheetByName(tab).rows.slice(1), r => r[col]);
const only = w => Object.values(w.books)[0];

test('archive: an event cannot be archived until two days after it', () => {
  const w = open('2026-12-18T23:00:00Z');
  assert.deepEqual(Array.from(w.gs.certArchivable_({}), e => e.id), ['EV1']);
  const x = open('2026-12-19T20:00:00Z');
  assert.deepEqual(Array.from(x.gs.certArchivable_({}), e => e.id), ['EV2', 'EV1']);
});

test('archive: moves the event into its own dated Sheet and leaves other events', () => {
  const w = open('2026-12-21T20:00:00Z', { reply: '1' });
  w.gs.certArchive();
  const book = only(w);
  assert.equal(book.name, '2026-12-17 December Luncheon');
  assert.deepEqual(ids(book, 'Attendees', 15), ['a1', 'a2', 'a3']);
  assert.deepEqual(ids(book, 'Check-ins', 2), ['a1', 'a2', 'a3', 'a4']);
  assert.deepEqual(ids(book, 'Certificates', 10), ['a1']);
  assert.equal(w.ss.getSheetByName('Attendees').rows.length, 1);
  assert.deepEqual(ids(w.ss, 'Check-ins', 0), ['EV1', 'EV3']);
  assert.equal(w.ss.getSheetByName('Certificates').rows.length, 1);
  assert.match(w.log.alerts.join(), /WARNING: 2 checked-in people have no certificate/);
  assert.ok(Array.from(w.gs.certUsedIds_()).includes('NN-20261217-004'), 'certificate numbers are not reused');
});

test('archive: a second run adds late check-ins to the same Sheet', () => {
  const w = open('2026-12-21T20:00:00Z');
  w.gs.certArchive();
  w.ss.getSheetByName('Check-ins').appendRow(['EV2', 'December Luncheon', 'late', 'Lee Late', true, 'Randy', new Date('2026-12-17T20:00:00Z'), new Date()]);
  w.gs.certArchive();
  assert.equal(Object.keys(w.books).length, 1);
  assert.deepEqual(ids(only(w), 'Check-ins', 2), ['a1', 'a2', 'a3', 'a4', 'late']);
  assert.equal(only(w).getSheetByName('Check-ins').rows[0][0], CK_HEAD[0]);
});

test('archive: saying no changes nothing', () => {
  const w = open('2026-12-21T20:00:00Z', { answer: 'NO' });
  w.gs.certArchive();
  assert.equal(Object.keys(w.books).length, 0);
  assert.equal(w.ss.getSheetByName('Attendees').rows.length, 4);
});
