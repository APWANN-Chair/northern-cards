// The board page's Agenda tab: what goes in an agenda, and what is passed to the APWA Check-In script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agendaRequest, dutyDates, luncheonRows, meetingAfter, nthWeekday, workday } from '../src/agenda.js';
import { SP_HEAD, SPK_HEAD } from '../src/constants.js';

const row = (head, x) => head.map((h) => x[h] ?? '');
const EVENTS = [{ id: 'EVJAN', name: 'January Luncheon', start: '2027-01-21T19:30:00.000Z' }];
const DETAILS = [{ id: 'EVJAN', name: 'January Luncheon', date: '2027-01-21', topic: 'Water', speaker: 'Doa Ross, PE' }];
const MONTHS = [{ id: 'EVJAN', end: '2027-01-21T21:15:00.000Z' }, { id: 'm202702', end: '2027-03-01T08:00:00.000Z' }, { id: 'm202703', end: '2027-04-01T08:00:00.000Z' }];

function setup({ speakers = [], sponsors = [], answer = { ok: true }, fail = false, env = {} } = {}) {
  const asked = [];
  const deps = {
    events: EVENTS, eventDetails: DETAILS,
    sheets: { getValues: async (e, id) => { if (fail) throw new Error('Sheets is down'); return id === 'SPK' ? [SPK_HEAD, ...speakers.map((s) => row(SPK_HEAD, s))] : [SP_HEAD, ...sponsors.map((s) => row(SP_HEAD, s))]; } },
    fetchImpl: async (url, init) => { const b = JSON.parse(init.body); asked.push(b); return new Response(JSON.stringify(typeof answer === 'function' ? answer(b) : answer)); },
  };
  const e = { CHECKIN_URL: 'https://script.google.com/macros/s/MOCK/exec', DRAFT_API_KEY: 'k1', SPEAKERS_SHEET_ID: 'SPK', SPONSORS_SHEET_ID: 'SPO', ...env };
  return { asked, ask: (body) => agendaRequest(body, e, deps) };
}

test('dates: third Thursday, first Thursday meetings, and days that move off weekends and holidays', () => {
  assert.equal(nthWeekday('2027-02', 4, 3), '2027-02-18');
  assert.equal(meetingAfter('2027-01-07'), '2027-02-04');
  assert.equal(meetingAfter('2026-12-03'), '2027-01-07');
  assert.equal(workday('2027-01-18'), '2027-01-19', 'MLK Day');
  assert.equal(workday('2027-01-16'), '2027-01-19', 'Saturday before MLK Day');
});

test('duties: when each is due, off weekends and holidays', () => {
  const due = (x) => Object.fromEntries(dutyDates(x).map((d) => [d.find, d.when]));
  const d = due({ meeting: '2027-01-07', luncheon: '2027-01-21', next: '2027-02-04' });
  assert.deepEqual(Object.values(d), ['January 7', 'January 8', 'January 22', 'January 28', 'January 7', 'January 20', 'January 7', 'January 19, 5:00 PM', 'January 20', 'January 14', 'January 28', 'January 21', 'January 28', 'January 14', 'January 21', 'January 4']);
  assert.ok(Object.keys(d).every((x) => x === x.toLowerCase()), 'the script compares in lower case');
  const none = due({ meeting: '2027-04-01', luncheon: '', next: '2027-05-06' });
  assert.deepEqual([none['send the final headcount'], none['send the newsletter']], ['No luncheon this month', 'April 2']);
});

test('luncheon rows: only approved speakers and sponsors, by event or by month, with Square as the fallback', () => {
  const rows = luncheonRows({
    months: [{ id: 'EVJAN', ym: '2027-01' }, { id: 'm202702', ym: '2027-02' }],
    events: [{ id: 'EVJAN', date: '2027-01-21', details: DETAILS[0] }],
    speakers: [{ name: 'Kay', credentials: 'PG', organization: 'GES', title: 'Drilling', status: 'Scheduled', eventId: 'm202702' }, { name: 'Zed', title: 'No', status: 'Proposed', eventId: 'm202702' }],
    sponsors: [{ company: 'A', status: 'Paid', eventId: 'm202701' }, { company: 'B', status: 'Confirmed', eventId: 'EVJAN' }, { company: 'C', status: 'Inquiry', eventId: 'EVJAN' }, { company: 'D', status: 'Declined', eventId: 'EVJAN' }],
  });
  assert.deepEqual(rows[0], { month: 'January 2027', date: '2027-01-21', sure: false, name: 'Doa Ross, PE', company: '', topic: 'Water', inquiry: false, contact: '', sponsor: 'A, B' });
  assert.deepEqual([rows[1].sure, rows[1].name, rows[1].company, rows[1].topic, rows[1].date, rows[1].sponsor], [true, 'Kay, PG', 'GES', 'Drilling', '2027-02-18', '']);
  const [asked] = luncheonRows({ months: [{ id: 'm202703', ym: '2027-03' }], events: [], speakers: [], sponsors: [{ company: 'C', contact: 'Cy', status: 'Inquiry', eventId: 'm202703' }] });
  assert.deepEqual([asked.inquiry, asked.contact, asked.sponsor], [true, 'Cy', 'C (inquiry)']);
});

test('make: sends the new dates and the coming luncheons, and nothing extra from the page', async () => {
  const { ask, asked } = setup({ sponsors: [{ Company: 'JUB', Contact: 'Mo', Status: 'Inquiry' }, { Company: 'DOWL', Status: 'Inquiry' }] });
  const r = await ask({ do: 'make', date: '2027-02-04', time: '12:00', place: 'Reno', months: MONTHS, op: 'send-email', key: 'x' });
  assert.equal(r.status, 200);
  const { plan, ...sent } = asked.at(-1);
  assert.deepEqual(sent, { op: 'agenda-make', key: 'k1', date: '2027-02-04' });
  assert.deepEqual([plan.title, plan.day, plan.next, plan.time, plan.place, plan.open], ['February 2027', 'Thursday, February 4, 2027', 'March 4, 2027', '12:00', 'Reno', 'JUB (Mo) and DOWL']);
  assert.deepEqual(plan.rows.map((x) => x.month), ['February 2027', 'March 2027'], 'past months are left out');
  assert.deepEqual(plan.luncheons, [{ month: 'February 2027', date: '2027-02-18', label: 'February 18' }, { month: 'March 2027', date: '2027-03-18', label: 'March 18' }]);
  assert.ok(plan.duties.some((d) => d.when === 'February 5'));
});

test('update sends only what the luncheon lists need', async () => {
  const { ask, asked } = setup({ answer: { ok: true, changed: [] } });
  await ask({ do: 'update', date: '2027-01-07', months: MONTHS });
  assert.deepEqual(Object.keys(asked[0]).sort(), ['date', 'key', 'op', 'plan']);
  assert.deepEqual(Object.keys(asked[0].plan).sort(), ['luncheons', 'open', 'rows']);
  assert.equal(asked[0].plan.rows.length, 3);
});

test('bad requests, unreadable lists and script errors are explained, and never plain "key"', async () => {
  const { ask, asked } = setup();
  for (const b of [null, {}, { do: 'constructor' }, { do: 'make' }, { do: 'make', date: '2027-02-31', months: MONTHS }, { do: 'update', date: '2027-01-07', months: [{ id: 'bad id', end: 'x' }] }]) assert.equal((await ask(b)).status, 400);
  assert.equal(asked.length, 0);
  const down = setup({ fail: true });
  const r = await down.ask({ do: 'update', date: '2027-01-07', months: MONTHS });
  assert.deepEqual([r.status, r.data.error, down.asked.length], [502, 'Sheets is down', 0], 'an open month is never claimed when the lists cannot be read');
  assert.match((await setup({ answer: { ok: false, error: 'key' } }).ask({ do: 'list' })).data.error, /does not accept the website key/);
  assert.equal((await setup({ env: { DRAFT_API_KEY: '' } }).ask({ do: 'list' })).status, 503);
});
