// The board page's Agenda tab: what goes in an agenda, and what is passed to the APWA Check-In script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agendaRequest, luncheonRows, meetingAfter, monthlyDuties, nthWeekday, workday } from '../src/agenda.js';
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

test('duties: January 2027 due dates, in date order', () => {
  const d = monthlyDuties({ meeting: '2027-01-07', luncheon: '2027-01-21', next: '2027-02-04' });
  assert.deepEqual(d.treasurer.map((x) => x.split(':')[0]), ['Thu, Jan 7', 'Tue, Jan 19', 'Wed, Jan 20']);
  assert.deepEqual(d.chair.map((x) => x.split(':')[0]), ['Thu, Jan 7', 'Fri, Jan 8', 'Fri, Jan 22', 'Thu, Jan 28', 'Thu, Feb 4']);
  assert.match(d.yp[0], /^Mon, Jan 4: /);
  const none = monthlyDuties({ meeting: '2027-04-01', luncheon: '', next: '2027-05-06' });
  assert.ok(!Object.values(none).flat().some((x) => /luncheon listing|headcount|photos at/i.test(x)), 'no luncheon duties in a month without one');
});

test('luncheon rows: only approved speakers and sponsors, by event or by month, with Square as the fallback', () => {
  const rows = luncheonRows({
    months: [{ id: 'EVJAN', ym: '2027-01' }, { id: 'm202702', ym: '2027-02' }],
    events: [{ id: 'EVJAN', date: '2027-01-21', details: DETAILS[0] }],
    speakers: [{ name: 'Kay', credentials: 'PG', organization: 'GES', title: 'Drilling', status: 'Scheduled', eventId: 'm202702' }, { name: 'Zed', title: 'No', status: 'Proposed', eventId: 'm202702' }],
    sponsors: [{ company: 'A', status: 'Paid', eventId: 'm202701' }, { company: 'B', status: 'Confirmed', eventId: 'EVJAN' }, { company: 'C', status: 'Inquiry', eventId: 'EVJAN' }, { company: 'D', status: 'Declined', eventId: 'EVJAN' }],
  });
  assert.deepEqual(rows[0], { month: 'January 2027', date: '2027-01-21', speaker: 'Doa Ross, PE', topic: 'Water', sponsor: 'A\nB', asked: ['C'] });
  assert.deepEqual([rows[1].speaker, rows[1].topic, rows[1].sponsor], ['Kay, PG, GES', 'Drilling', '']);
});

test('make: sends the whole agenda, with officers in their own sections and nothing extra from the page', async () => {
  const { ask, asked } = setup({
    sponsors: [{ Company: 'JUB', Status: 'Inquiry' }],
    answer: (b) => (b.op === 'agenda-list' ? { ok: true, agendas: [{ date: '2027-01-07' }, { date: '2027-03-04' }] } : { ok: true, agenda: { date: b.date } }),
  });
  const r = await ask({ do: 'make', date: '2027-02-04', time: '12:00', place: 'Reno', months: MONTHS, officers: [{ name: 'Al', role: 'Branch Chair' }, { name: 'Mo', role: 'Branch Past-Chair' }, { name: 'Yo', role: 'Young Professional Chair' }], op: 'send-email', key: 'x' });
  assert.equal(r.status, 200);
  const sent = asked.at(-1), text = JSON.stringify(sent.blocks), table = sent.blocks.find((b) => b.name === 'luncheons');
  assert.deepEqual(Object.keys(sent).sort(), ['blocks', 'date', 'key', 'op']);
  assert.deepEqual([sent.op, sent.key], ['agenda-make', 'k1']);
  assert.deepEqual(table.luncheons.map((x) => x.month), ['February 2027', 'March 2027'], 'past months are left out');
  assert.match(text, /"Chair: Al"/);
  assert.match(text, /"Young Professionals: Yo"/);
  assert.match(text, /Minutes from January 7:/);
  assert.match(text, /Thu, Feb 18: February 2027 luncheon/);
  assert.match(text, /no month yet","items":\["JUB"\]/);
  assert.ok(text.indexOf('Decisions and action items') < text.indexOf('"Luncheons"') && text.indexOf('"Luncheons"') < text.indexOf('"Reports"'));
});

test('update sends only the luncheon rows', async () => {
  const { ask, asked } = setup({ answer: { ok: true, changed: [] } });
  await ask({ do: 'update', date: '2027-01-07', months: MONTHS, officers: [{ name: 'Al', role: 'Chair' }] });
  assert.deepEqual(Object.keys(asked[0]).sort(), ['date', 'key', 'op', 'rows']);
  assert.equal(asked[0].rows.length, 3);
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
