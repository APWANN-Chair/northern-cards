import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAudience } from '../src/email-composer.js';
import { buildEmailEvent } from '../src/email-event.js';
import { listLstmpl, parseLstmpl } from '../src/email-lstmpl.js';

const MEETING = [
  '\u{feff}Subject: Board Luncheon', 'Attach: C:\\Users\\me\\Flyer 1.pdf', 'Event: 1', 'EventTitle: Board Meeting', 'EventDate: 2026-11-05', 'EventStart: 12:00',
  'EventEnd: 13:00', 'EventAllDay: 0', 'EventLocation: Main Hall', 'EventZone: Pacific Standard Time', 'EventReminders: 60,1440', 'EventDesc: One\\nTwo \\\\ three',
  'EventRepeat: 7', 'EventRepeatEnd: 2', 'EventRepeatCount: 10', 'EventRepeatUntil: 2027-07-01', 'EventEndDate: 2026-11-05', 'EventAddress: 1 Main Street, Reno',
  'EventUrl: ', 'EventExcept: 2026-12-03', 'EventRsvp: 1', 'BodyFormat: html', '---',
  '<p><style>a { color: red; }</style>Board, <span style="x">hello</span></p>', '<a class="x" href="https://forms.gle/a" onclick="evil()">Form</a><script>evil()</script>', '---', 'after',
].join('\r\n');

test('a List Sender message opens as an announcement with its event, plain formatting only', () => {
  const { data, notes } = parseLstmpl(MEETING);
  assert.equal(data.mode, 'adhoc');
  assert.equal(data.fields.subject, 'Board Luncheon');
  assert.equal(data.fields.audience, 'board');
  assert.match(data.fields.html, /^<p>Board, hello<\/p>\n<a href="https:\/\/forms\.gle\/a">Form<\/a>\n---\nafter$/);
  assert.deepEqual(data.cal, {
    on: true, title: 'Board Meeting', date: '2026-11-05', start: '12:00', end: '13:00', allDay: false, place: 'Main Hall, 1 Main Street, Reno', link: '',
    details: 'One\nTwo \\ three', reminders: ['60', '1440'], rsvp: true, repeat: 'monthnth', ends: 'until', count: '10', until: '2027-07-01', skip: ['2026-12-03'],
  });
  assert.deepEqual(notes, ['Attach again: Flyer 1.pdf.']);
  const ics = atob(buildEmailEvent(data.cal, { nowMs: Date.parse('2026-10-01') }).attachment.data);
  assert.deepEqual(ics.match(/TRIGGER:\S+/g), ['TRIGGER:-PT60M', 'TRIGGER:-PT1440M']);
});

test('older plain-text messages, custom repeats and messages without an event', () => {
  const plain = parseLstmpl('Subject: Hi\n---\nA < B\nsecond\n\nnext').data;
  assert.equal(plain.fields.html, '<p>A &lt; B<br>second</p><p>next</p>');
  assert.deepEqual([plain.cal, 'audience' in plain.fields], [{ on: false }, false]);
  const custom = parseLstmpl('Subject: Hi\nEvent: 1\nEventRepeat: 8\nEventZone: Mountain Standard Time\n---\nx');
  assert.equal(custom.data.cal.repeat, '');
  assert.equal(custom.notes.length, 2);
});

test('the list is sorted and named after the files; the test audience is only the chapter address', async () => {
  const r = await listLstmpl(async () => ({ files: [{ name: 'Zed.lstmpl', text: 'Subject: Z\n---\nz' }, { name: 'Able.LSTMPL', text: '' }] }));
  assert.deepEqual(r.files.map((f) => f.name), ['Able', 'Zed']);
  assert.deepEqual((await resolveAudience('test', '', { CHAIR_EMAIL: 'Chapter@gmail.com' })).map((x) => x.email), ['chapter@gmail.com']);
  assert.deepEqual(await resolveAudience('test', '', {}), []);
});
