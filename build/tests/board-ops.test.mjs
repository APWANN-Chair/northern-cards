import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { world } from './sponsors.test.mjs';

const SP = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked'];
const FB = ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'];
const at = s => new Date(s);
const sp = (co, ev, status, d) => [at(d), co, 'Pat', co.toLowerCase().replace(/\W/g, '') + '@x.com', '775-555-0100', 'March 2027 luncheon', ev, status, '', '', 'note', ''];
const key = crypto.createHash('sha256').update('apwa-checkin:pw').digest('hex');
const W = tabs => world(tabs, { props: { ATTENDEES_PASSPHRASE: 'pw' } });

test('board ops need the passphrase', () => {
  const w = W({ Sponsors: [SP, sp('Ray', 'm202703', 'Inquiry', '2026-12-01T10:00:00Z')] });
  for (const op of ['sp-board', 'fb-board', 'sp-status']) assert.deepEqual(w.post({ op }), { ok: false, error: 'key' });
  assert.deepEqual(w.post({ op: 'sp-status', key: 'bad', status: 'Paid' }), { ok: false, error: 'key' });
});

test('sp-board lists sponsors; sp-status changes only the named row, only to a valid status', () => {
  const w = W({ Sponsors: [SP, sp('Ray', 'm202703', 'Inquiry', '2026-12-01T10:00:00Z'), sp('Wood', 'm202703', 'Inquiry', '2026-12-02T10:00:00Z')] });
  const r = w.post({ op: 'sp-board', key });
  assert.equal(r.ok, true);
  assert.deepEqual(r.sponsors.map(s => [s.company, s.status, s.eventId]), [['Ray', 'Inquiry', 'm202703'], ['Wood', 'Inquiry', 'm202703']]);
  assert.ok(r.statuses.includes('Paid'));
  assert.deepEqual(w.post({ op: 'sp-status', key, rowKey: 'x', status: 'Bogus' }), { ok: false, error: 'status' });
  assert.deepEqual(w.rows().slice(1).map(x => x[7]), ['Inquiry', 'Inquiry'], 'a refused change touches nothing');
  assert.deepEqual(w.post({ op: 'sp-status', key, row: r.sponsors[1].key, status: 'Paid' }), { ok: true });
  assert.deepEqual(w.rows().slice(1).map(x => x[7]), ['Inquiry', 'Paid']);
  assert.deepEqual(w.post({ op: 'sp-status', key, row: 'nope|x|y', status: 'Paid' }), { ok: false, error: 'missing' });
});

test('fb-board gives averages, comments and topics per luncheon, never names or emails', () => {
  const w = W({ Feedback: [FB,
    [at('2026-11-19T21:00:00Z'), 'N', 'November', 5, 4, 'Great speaker', 'Water', 'Ann Lee', 'ann@x.com'],
    [at('2026-11-19T21:05:00Z'), 'N', 'November', 4, '', '', '', '', '']] });
  const r = w.post({ op: 'fb-board', key });
  assert.equal(r.luncheons.length, 1);
  const l = r.luncheons[0];
  assert.deepEqual([l.name, l.responses, l.overall, l.speaker], ['November', 2, 4.5, 4]);
  assert.deepEqual([l.comments.map(c => c.text), l.topics], [['Great speaker'], ['Water']]);
  assert.doesNotMatch(JSON.stringify(r), /Ann Lee|ann@x\.com/);
});
