import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { SHEET_MEMBERS, SHEET_SPONSORS, SP_HEAD } from '../src/constants.js';
import { buildEmailEvent, renoTime } from '../src/email-event.js';
import { resolveAudience } from '../src/email-composer.js';
import { createHandler } from '../src/index.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM = 'apwann.cloudflareaccess.com';
const NOW = Date.parse('2027-01-05T20:00:00Z');
const PNG = btoa('PNG');

async function setup({ kitFails = false } = {}) {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('draft-k1');
  const env = {
    APWA_KV: createMemoryKV(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: 'aud',
    MEMBERS_SHEET_ID: 'members', SPONSORS_SHEET_ID: 'sponsors',
    CHECKIN_URL: 'https://script.google.com/macros/s/MOCK/exec', DRAFT_API_KEY: 'k1', CHAIR_EMAIL: 'chapter@gmail.com',
  };
  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [['Name', 'E-mail Address'], ['One', 'm1@nv.gov'], ['Two', 'm2@nv.gov']],
    [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD,
      ['2026-12-01', 'Wilson Eng', '', '', '', 'December', 'm202612', 'Paid', '', 'Received by email', '', '', 's1'],
      ['2026-12-02', 'Future Co', '', '', '', 'January', 'NEXT', 'Paid', '', '', '', '', 's2']],
  });
  const asked = [], copies = {};
  const clock = { now: NOW };
  const jobs = [{ id: '1', title: 'Engineer', agency: 'City of Reno', closes: 'Closes in 2 weeks', url: 'https://jobs.test/1' }];
  const deps = {
    sheets, jobs,
    events: [{ id: 'NEXT', name: 'January Luncheon', start: '2027-01-21T19:30:00Z', url: 'https://sq.test/' }],
    eventDetails: [{ id: 'LAST', name: 'December Luncheon', date: '2026-12-17' },
      { id: 'NEXT', topic: 'Water', speaker: 'Lee, PE', abstract: ['Why <water> matters.'], bios: [{ name: 'Lee, PE', role: 'City Engineer', text: ['Lee runs water.'] }] }],
    get nowMs() { return clock.now; },
    fetchImpl: async (url, init) => {
      if (String(url).includes('/cdn-cgi/access/certs')) return new Response(JSON.stringify({ keys: [publicJwk] }));
      if (!String(url).startsWith('https://script.google.com/')) return new Response('{}', { status: 404 });
      const b = JSON.parse(init.body);
      asked.push(b);
      if (b.op === 'email-copies') return Response.json(b.id ? (copies[b.id] ? { ok: true, data: copies[b.id] } : { ok: false, error: 'the file is not in the folder any more' }) : { ok: true, files: [{ id: 'f1', name: 'Tour', folder: 'Ad-Hoc Templates' }] });
      if (b.op === 'newsletter-kit') {
        return new Response(JSON.stringify(kitFails ? { ok: false, error: 'key' } : {
          ok: true, skipped: [],
          signature: '<table><tr><td><img src="https://x.test/logo.png"></td><td style="border-left:1px solid"><div><b>Pat Chair</b>&nbsp;| Chair</div><div><a href="https://apwann.org/">Reno Branch</a></div><div>(775) 555-0100<br><a href="mailto:pat@x.test" onclick="x()">pat@x.test</a></div></td></tr></table>',
          headshot: b.pictures ? { type: 'image/png', data: PNG } : null, penned: null,
          logos: b.pictures ? { 'Wilson Eng': { type: 'image/png', data: PNG } } : {},
        }));
      }
      return new Response(JSON.stringify({ ok: true, threadId: 't1', count: b.bcc?.length }));
    },
  };
  const post = async (what, body) => {
    const jwt = await signRs256Jwt({ aud: 'aud', iss: `https://${TEAM}`, email: 'chapter@gmail.com', exp: Math.floor(clock.now / 1000) + 300 }, privateKey, { alg: 'RS256', kid: 'draft-k1' });
    const res = await createHandler({ ...deps, nowMs: clock.now }).fetch(new Request(`https://apwann.org/api/board/email/${what}`, {
      method: body ? 'POST' : 'GET', headers: { 'Cf-Access-Jwt-Assertion': jwt }, ...(body ? { body: JSON.stringify(body) } : {}),
    }), env);
    return { status: res.status, ...(await res.json()) };
  };
  return { post, asked, copies, jobs, clock, env };
}

const NEWS = { mode: 'newsletter', audience: 'all', subject: 'News', chairNote: 'Hello all' };

test('the newsletter shows signature, pictures, leave link, and only the last luncheon\'s sponsors', async () => {
  const { post, asked } = await setup();
  const p = await post('preview', NEWS);
  assert.equal(p.status, 200);
  assert.equal(p.audienceCount, 2);
  assert.deepEqual(asked[0].logos, ['Wilson Eng']);
  assert.match(p.html, /Pat Chair/);
  assert.match(p.html, /src="data:image\/png;base64,/);
  assert.doesNotMatch(p.html, /cid:|\{\{|Future Co/);
  assert.match(p.html, /href="https:\/\/apwann\.org\/join\/\?leave"/);
  assert.match(p.html, /Next Luncheon<\/h2>[\s\S]*January Luncheon/);
  assert.match(p.text, /Closes in 2 weeks/);

  await post('test', NEWS);
  const sent = asked.at(-1);
  assert.equal(sent.op, 'send-email');
  assert.match(sent.htmlBody, /cid:headshot/);
  assert.deepEqual(sent.inline.map((x) => x.cid), ['headshot', 'logo0']);
});

test('email/draft saves one draft with the audience in Bcc and refuses a changed or empty list', async () => {
  const { post, asked } = await setup();
  assert.equal((await post('draft', NEWS)).status, 400);
  assert.equal((await post('draft', { ...NEWS, expectedCount: 9 })).status, 409);
  assert.equal(asked.some((b) => b.op === 'bulk-draft'), false);

  const r = await post('draft', { mode: 'adhoc', audience: 'all', subject: 'Notice', bodyText: 'Room B', expectedCount: 2 });
  assert.deepEqual([r.ok, r.count, r.threadId, r.gmailAccount], [true, 2, 't1', 'chapter@gmail.com']);
  const d = asked.at(-1);
  assert.deepEqual([d.op, d.to, d.bcc], ['bulk-draft', 'chapter@gmail.com', ['m1@nv.gov', 'm2@nv.gov']]);
  assert.match(d.body, /Room B\n\nPat Chair/);
  assert.match(d.htmlBody, /join\/\?leave/);
});

test('people chosen on the page: checked, once each, always private, and not told they are members', async () => {
  const { post, asked } = await setup();
  const msg = { mode: 'adhoc', audience: 'custom', subject: 'Tour', bodyText: 'Meet at 9' };
  assert.equal((await post('preview', { ...msg, recipients: [] })).audienceCount, 0);
  assert.deepEqual([(await post('preview', { ...msg, recipients: ['a@x.gov', 'nope'] })).error], ['"nope" is not an email address.']);
  assert.equal((await post('preview', { ...msg, recipients: Array(2001).fill('a@x.gov') })).status, 400);
  assert.equal((await post('preview', { ...msg, recipients: ['a@x.gov'], sendTo: 'to' })).status, 400);
  const recipients = ['A@x.gov', 'a@x.gov', 'b@x.gov'];
  const p = await post('preview', { ...msg, recipients });
  assert.equal(p.audienceCount, 2);
  assert.match(p.html, /from the APWA Northern Nevada Branch\. To stop, reply/);
  assert.doesNotMatch(p.html, /as a member of/);
  assert.equal((await post('draft', { ...msg, recipients, expectedCount: 2 })).ok, true);
  assert.deepEqual(asked.at(-1).bcc, ['a@x.gov', 'b@x.gov']);
});

test('a list split over several drafts: everyone once, the same jobs on each, and no empty part', async () => {
  const { post, asked } = await setup();
  const part = (index, size = 1) => post('draft', { ...NEWS, expectedCount: 2, part: { index, size } });
  assert.deepEqual([(await part(0)).count, (await part(1)).count], [1, 1]);
  const [a, b] = asked.filter((x) => x.op === 'bulk-draft');
  assert.deepEqual([a.bcc, b.bcc], [['m1@nv.gov'], ['m2@nv.gov']]);
  assert.match(a.body, /- Engineer /);
  assert.equal(a.body, b.body);
  const { listId } = await post('preview', NEWS);
  assert.equal((await post('draft', { ...NEWS, expectedCount: 2, listId, part: { index: 0, size: 2 } })).ok, true);
  assert.deepEqual(asked.pop().bcc, ['m1@nv.gov', 'm2@nv.gov']);
  // One person swapped for another: the same count, but not the list that was previewed
  const custom = { mode: 'adhoc', audience: 'custom', subject: 'S', bodyText: 'x', recipients: ['b@x.gov', 'a@x.gov'] };
  const seen = (await post('preview', custom)).listId;
  assert.equal((await post('draft', { ...custom, recipients: ['c@x.gov', 'a@x.gov'], expectedCount: 2, listId: seen })).status, 409);
  for (const [i, n] of [[2, 1], [-1, 1], [0, 0], [0.5, 1], ['x', 1]]) assert.equal((await part(i, n)).status, 400);
  assert.equal(asked.filter((x) => x.op === 'bulk-draft').length, 2);
});

test('the people of an audience for the page, and photos inside an announcement', async () => {
  const { post, asked } = await setup();
  assert.deepEqual((await post('people', { audience: 'all' })).people, [{ email: 'm1@nv.gov', name: 'One' }, { email: 'm2@nv.gov', name: 'Two' }]);
  assert.equal((await post('people', { audience: 'registered' })).status, 400);
  const paidAttendees = [{ name: 'Al', email: 'AL@nv.gov', qty: 1 }, { name: 'Guest', email: '', buyer: 'al@nv.gov', qty: 1 }, { name: 'No email', email: '', qty: 1 }];
  assert.deepEqual(await resolveAudience('registered', 'E1', {}, { sheets: createMockSheets({}), events: [{ id: 'E1', name: 'L', date: '2027-01-21' }], paidAttendees }), [{ email: 'al@nv.gov', name: '' }]);
  const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) + 'x'.repeat(30));
  const msg = { mode: 'adhoc', audience: 'all', subject: 'Photos', bodyText: 'Thanks', photos: [{ type: 'image/png', data: png, caption: 'The <crew>' }] };
  const p = await post('preview', msg);
  assert.match(p.html, /src="data:image\/png;base64,[\s\S]*The &lt;crew&gt;[\s\S]*Thanks/);
  assert.equal((await post('draft', { ...msg, expectedCount: 2 })).ok, true);
  assert.deepEqual(asked.at(-1).inline.map((x) => x.cid), ['photo0']);
  assert.match(asked.at(-1).body, /Photo: The <crew>/);
  assert.equal((await post('preview', { ...msg, photos: [{ data: btoa('hello') }] })).status, 400);
});

test('jobs already in a newsletter to all members are left out of the next one, but not of a rebuild', async () => {
  const { post, jobs, clock, env } = await setup();
  const titles = async () => { const { text } = await post('preview', NEWS); return ['Engineer', 'Planner'].filter((t) => text.includes(`- ${t} `)); };
  await post('draft', { ...NEWS, audience: 'board', expectedCount: 0 });
  assert.equal(await env.APWA_KV.get('newsletter:jobs', 'json'), null);

  assert.equal((await post('draft', { ...NEWS, expectedCount: 2 })).ok, true);
  assert.deepEqual(await titles(), ['Engineer']);              // same month: a rebuild keeps them
  jobs.push({ id: '2', title: 'Planner', agency: 'Washoe County', url: 'https://jobs.test/2' });
  clock.now += 30 * 86400_000;
  assert.deepEqual(await titles(), ['Planner']);
  await post('draft', { ...NEWS, expectedCount: 2 });
  assert.deepEqual(await titles(), ['Planner']);
  clock.now += 30 * 86400_000;
  assert.match((await post('preview', NEWS)).text, /No new job postings/);
});

test('a message is still built when the signature and pictures cannot be loaded', async () => {
  const { post } = await setup({ kitFails: true });
  const p = await post('preview', NEWS);
  assert.equal(p.ok, true);
  assert.match(p.notes.join(' '), /Could not load the signature/);
  assert.match(p.html, /Hello all/);
});

const EVENT = { title: 'Board; Meeting, é', date: '2027-01-21', start: '11:30', end: '13:15', place: 'Atlantis', details: 'Line 1\nLine 2', reminder: '1440' };
const icsOf = (a) => new TextDecoder().decode(Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0)));

test('calendar event: Reno time in winter and summer, valid .ics, and plain errors', () => {
  assert.equal(new Date(renoTime('2027-01-21', '11:30')).toISOString(), '2027-01-21T19:30:00.000Z');
  assert.equal(new Date(renoTime('2027-07-15', '11:30')).toISOString(), '2027-07-15T18:30:00.000Z');

  const ev = buildEmailEvent({ ...EVENT, details: 'long '.repeat(60) + 'é'.repeat(80), link: 'zoom.us/j/1' }, { nowMs: NOW });
  const ics = icsOf(ev.attachment);
  assert.ok(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));
  const flat = ics.replace(/\r\n /g, '');
  assert.match(flat, /METHOD:PUBLISH\r\n/);
  assert.match(flat, /DTSTART:20270121T193000Z\r\nDTEND:20270121T211500Z\r\nSUMMARY:Board\\; Meeting\\, é\r\n/);
  assert.match(flat, /URL:https:\/\/zoom\.us\/j\/1/);
  assert.match(flat, /TRIGGER:-PT1440M/);
  const two = icsOf(buildEmailEvent({ ...EVENT, reminders: ['60', '1440'] }, { nowMs: NOW }).attachment);
  assert.deepEqual(two.match(/TRIGGER:\S+/g), ['TRIGGER:-PT60M', 'TRIGGER:-PT1440M']);
  assert.doesNotMatch(flat, /ATTENDEE|ORGANIZER/);
  assert.match(ev.text, /Thursday, January 21, 2027, 11:30 AM – 1:15 PM Pacific Time/);
  assert.equal(ev.attachment.filename, 'Board Meeting.ics');

  const bad = (o) => { try { buildEmailEvent({ ...EVENT, ...o }, { nowMs: NOW }); return ''; } catch (e) { return e.message; } };
  assert.match(bad({ date: '2026-12-01' }), /in the past/);
  assert.match(bad({ date: '2027-02-31' }), /Choose a date/);
  assert.match(bad({ end: '11:30' }), /end after it starts/);
  assert.match(bad({ link: 'javascript:alert(1)' }), /web address/);
  assert.match(bad({ title: '' }), /title/);
});

test('a calendar event goes out with the test and the draft; RSVP and the To line only for the board', async () => {
  const { post, asked } = await setup();
  const msg = { mode: 'adhoc', audience: 'all', subject: 'Notice', bodyText: 'Hi', event: EVENT };
  assert.match((await post('preview', msg)).html, /Add to your calendar/);
  assert.match((await post('preview', { ...NEWS, event: EVENT })).html, /Add to your calendar/);
  assert.equal((await post('preview', { ...msg, event: { ...EVENT, date: '' } })).error, 'Choose a date for the calendar event.');

  await post('test', msg);
  assert.equal(asked.at(-1).attachments[0].filename, 'Board Meeting.ics');
  await post('draft', { ...msg, expectedCount: 2 });
  assert.deepEqual([asked.at(-1).line, asked.at(-1).attachments[0].method], ['bcc', 'PUBLISH']);

  const before = asked.length;
  assert.equal((await post('draft', { ...msg, sendTo: 'to', expectedCount: 2 })).status, 400);
  assert.equal((await post('draft', { ...msg, event: { ...EVENT, rsvp: true }, expectedCount: 2 })).status, 400);
  assert.equal(asked.slice(before).some((b) => b.op === 'bulk-draft'), false);

  const board = { ...msg, audience: 'board', sendTo: 'to', event: { ...EVENT, rsvp: true } };
  const count = (await post('preview', board)).audienceCount;
  const r = await post('draft', { ...board, expectedCount: count });
  assert.deepEqual([r.ok, r.line], [true, 'to']);
  const ics = icsOf(asked.at(-1).attachments[0]).replace(/\r\n /g, '');
  assert.match(ics, /METHOD:REQUEST/);
  assert.match(ics, /ORGANIZER;CN="APWA Northern Nevada Branch":mailto:chapter@gmail\.com/);
  assert.equal(ics.match(/^ATTENDEE/gm).length, count);
});

test('calendar event: all day, repeats, limited months, skipped dates, and ends', () => {
  const make = (o) => { const ev = buildEmailEvent({ ...EVENT, ...o }, { nowMs: NOW }); return { ...ev, ics: icsOf(ev.attachment).replace(/\r\n /g, '') }; };
  const bad = (o) => { try { make(o); return ''; } catch (e) { return e.message; } };

  const day = make({ allDay: true, start: '', end: '', endDate: '2027-01-22' });
  assert.match(day.ics, /DTSTART;VALUE=DATE:20270121\r\nDTEND;VALUE=DATE:20270123\r\n/);
  assert.notEqual(bad({ allDay: true, endDate: '2027-01-20' }), '');

  // The third Thursday, not in summer, with one month skipped: local time, so it holds through daylight saving time
  const months = [1, 2, 3, 4, 5, 9, 10, 11];
  const m = make({ repeat: 'monthnth', months, skip: ['2027-03-18'] });
  assert.match(m.ics, /BEGIN:VTIMEZONE/);
  assert.match(m.ics, /DTSTART;TZID=America\/Los_Angeles:20270121T113000/);
  assert.match(m.ics, /RRULE:FREQ=MONTHLY[^\r]*BYDAY=3TH/);
  assert.match(m.ics, /BYMONTH=1,2,3,4,5,9,10,11/);
  assert.match(m.ics, /EXDATE;TZID=America\/Los_Angeles:20270318T113000/);
  assert.match(m.text, /Repeats/);

  assert.match(make({ repeat: 'weekly', ends: 'count', count: 6 }).ics, /RRULE:FREQ=WEEKLY[^\r]*COUNT=6/);
  assert.match(make({ repeat: 'biweekly', ends: 'until', until: '2027-06-01' }).ics, /RRULE:FREQ=WEEKLY[^\r]*INTERVAL=2[^\r]*UNTIL=20270602T065959Z|RRULE:FREQ=WEEKLY[^\r]*UNTIL=2027060[12]T\d{6}Z/);
  assert.notEqual(bad({ repeat: 'weekly', ends: 'until', until: '2027-01-01' }), '');
  assert.notEqual(bad({ repeat: 'weekly', ends: 'count', count: 0 }), '');
  assert.notEqual(bad({ repeat: 'monthnth', months: [] }), '');
  assert.match(bad({ repeat: 'weekly', skip: ['2027-01-21'] }), /first date cannot/);
  assert.match(bad({ repeat: 'weekly', skip: ['2027-01-29'] }), /January 29, 2027 cannot be skipped/);
});

test('attachments go with the test and the draft, next to the calendar event; unsafe ones are refused', async () => {
  const { post, asked } = await setup();
  const files = [{ name: 'Agenda.pdf', data: 'JVBERg==' }, { name: 'Agenda.pdf', data: 'JVBERg==' }];
  const msg = { mode: 'adhoc', audience: 'all', subject: 'Notice', bodyText: 'Hi', event: EVENT, files };
  await post('test', msg);
  const names = asked.at(-1).attachments.map((a) => a.filename);
  assert.equal(new Set(names).size, 3);
  assert.deepEqual([names[0], names[2]], ['Agenda.pdf', 'Board Meeting.ics']);
  assert.equal((await post('draft', { ...msg, expectedCount: 2 })).ok, true);
  assert.equal(asked.at(-1).attachments.length, 3);

  const before = asked.length;
  for (const f of [[{ name: 'run.exe', data: 'JVBERg==' }], [{ name: 'a.pdf', data: '<x>' }], Array(11).fill(files[0])]) {
    assert.equal((await post('draft', { ...msg, files: f, expectedCount: 2 })).status, 400);
  }
  assert.equal(asked.slice(before).some((b) => b.op === 'bulk-draft'), false);
});

test('the formatted chair note keeps its formatting, loses scripts, and reads well as plain text', async () => {
  const { post } = await setup();
  const p = await post('preview', { ...NEWS, chairNote: '', chairNoteHtml: '<h2>Big news</h2><div>We <b>won</b></div><ul><li>One</li></ul><a href="https://apwann.org/x">Read</a><script>evil()</script><img src=x onerror=1>' });
  assert.match(p.html, /<h2[^>]*>Big news<\/h2>/);
  assert.match(p.html, /We <(b|strong)>won<\/(b|strong)>/);
  assert.match(p.html, /<li[^>]*>One/);
  assert.doesNotMatch(p.html, /evil\(|onerror/);
  assert.match(p.text, /- One/);
  assert.match(p.text, /Read \(https:\/\/apwann\.org\/x\)/);
});

test('saved messages are shared, replaced by name, and deleted', async () => {
  const { post } = await setup();
  assert.deepEqual((await post('saved')).messages, []);
  assert.equal((await post('saved', { name: ' ', data: {} })).status, 400);
  await post('saved', { name: 'Reminder', data: { mode: 'newsletter', fields: { subject: 'Old' } } });
  const clash = await post('saved', { name: 'Reminder', data: { mode: 'adhoc' } });
  assert.deepEqual([clash.status, clash.error], [400, 'a saved newsletter already has that name. Choose another one.'], 'one type never replaces the other');
  const r = await post('saved', { name: 'Reminder', data: { mode: 'newsletter' } });
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].data.fields, undefined);
  assert.deepEqual([r.messages[0].data.mode, r.messages[0].by], ['newsletter', 'chapter@gmail.com']);
  assert.deepEqual((await post('saved', { name: 'Reminder', remove: true })).messages, []);
});

test('an imported copy keeps the message and nothing else; it is not saved', async () => {
  const { post, copies } = await setup();
  const open = (msg) => { copies.f1 = JSON.stringify(msg); return post('import', { id: 'f1' }); };
  assert.deepEqual((await post('import', {})).files, [{ id: 'f1', name: 'Tour', folder: 'Ad-Hoc Templates' }]);
  const gone = await post('import', { id: 'zz' });
  assert.deepEqual([gone.status, gone.error], [502, 'the file is not in the folder any more']);
  const png = 'iVBORw0KGgo=';
  const data = { mode: 'adhoc', sendTo: 'to', fields: { subject: 'S', html: '<p>Hi <b>all</b></p><img src=x onerror=evil()><script>evil()</script>', audience: 'board', photos: [{ type: 'text/html', data: png, caption: 'Us' }], extra: 'x' },
    cal: { on: true, title: 'T', date: '2027-03-01', count: 8, reminders: ['30', '<b>'], months: [1, 13, '"><img>'], skip: ['2027-04-15', '2027-99-99', 'x'], other: 1 } };
  const r = await open({ name: 'Tour', data });
  assert.deepEqual([r.status, r.name, r.data.mode, r.data.sendTo, r.data.fields.subject, r.data.fields.audience, r.data.fields.photos[0].type], [200, 'Tour', 'adhoc', 'to', 'S', 'board', 'image/png']);
  assert.match(r.data.fields.html, /Hi <(b|strong)>all/);
  assert.doesNotMatch(JSON.stringify(r.data), /evil|onerror|extra|other/);
  assert.deepEqual(r.data.cal, { title: 'T', date: '2027-03-01', count: '8', on: true, reminders: ['30'], months: [1], skip: ['2027-04-15'] });
  for (const bad of [{}, { data: [] }, { data: { mode: 'x', fields: {} } }, { data: { mode: 'adhoc' } }, { data: { mode: 'adhoc', fields: { photos: [{ type: 'image/png', data: 'PGI+aGk8L2I+' }] } } }]) assert.equal((await open(bad)).status, 400);
  assert.deepEqual((await post('saved')).messages, []);
});

test('test audience drafts go only to the chapter address and leave the jobs unannounced; with no address set there is no audience', async () => {
  const { post, asked, env } = await setup();
  const r = await post('draft', { ...NEWS, audience: 'test', sendTo: 'to', expectedCount: 1 });
  assert.deepEqual([r.status, r.count], [200, 1]);
  assert.deepEqual(asked.at(-1).bcc, ['chapter@gmail.com']);
  assert.equal(await env.APWA_KV.get('newsletter:jobs'), null);
  assert.deepEqual((await resolveAudience('test', '', { CHAIR_EMAIL: 'Chapter@gmail.com' })).map((x) => x.email), ['chapter@gmail.com']);
  assert.deepEqual(await resolveAudience('test', '', {}), []);
});

test('the newsletter carries the next talk\'s description and speaker bio unless they are turned off', async () => {
  const { post } = await setup();
  const p = await post('preview', NEWS);
  assert.match(p.html, /About the Talk[\s\S]*Why &lt;water&gt; matters\.[\s\S]*About Lee, PE[\s\S]*City Engineer[\s\S]*Lee runs water\.[\s\S]*Register Now/);
  assert.match(p.text, /About Lee, PE:\nLee runs water\./);
  assert.doesNotMatch((await post('preview', { ...NEWS, includeSpeaker: false })).html, /About the Talk|Lee runs water/);
});

test('the chair\'s sign-off has the Gmail signature\'s words and links, without its pictures or layout', async () => {
  const { post } = await setup();
  const { html } = await post('preview', NEWS);
  assert.match(html, />Pat Chair<\/div><div[^>]*>Chair, Reno Branch<\/div><div[^>]*><span[^>]*>\(775\) 555-0100<\/span>[^<]*<span[^>]*><a style="[^"]*" href="mailto:pat@x\.test">pat@x\.test<\/a><\/span><\/div>/);
  assert.doesNotMatch(html, /x\.test\/logo|onclick|border-left:1px solid"/);
});

test('signature and pictures: start from Gmail and Drive, then the saved copy is used and Drive is left alone', async () => {
  const { post, asked, env } = await setup();
  const png = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3));
  const start = await post('look');
  assert.equal(start.saved, false);
  assert.equal(start.signature, '<p>Pat Chair | Chair</p><p><a href="https://apwann.org/">Reno Branch</a></p><p>(775) 555-0100</p><p><a href="mailto:pat@x.test">pat@x.test</a></p>');
  assert.equal(start.headshot.data, PNG);
  assert.equal(await env.APWA_KV.get('email:look', 'json'), null, 'looking saves nothing');

  const pic = { type: 'image/svg+xml', data: png };
  for (const bad of [
    null,
    { signature: 'x', headshot: null },
    { signature: 'x', headshot: { data: btoa('<svg>') }, penned: null },
    { signature: 'x', headshot: { data: btoa('\x89PNG\r\n\x1a\n' + 'x'.repeat(210 * 1024)) }, penned: null },
    { signature: 'x'.repeat(6000), headshot: null, penned: null },
  ]) assert.equal((await post('look', bad || 'nothing')).status, 400);
  assert.equal(await env.APWA_KV.get('email:look', 'json'), null);

  const r = await post('look', { signature: '<p>Sam New | Branch Chair<script>x()</script></p><p onclick="x()">sam@x.test</p>', headshot: pic, penned: null });
  assert.equal(r.ok, true);
  assert.equal(r.headshot.type, 'image/png', 'the type comes from the picture itself');
  assert.equal((await post('look')).saved, true);

  asked.length = 0;
  const adhoc = await post('preview', { mode: 'adhoc', audience: 'all', subject: 'Notice', bodyText: 'Room B' });
  assert.match(adhoc.html, /Sam New/);
  assert.doesNotMatch(adhoc.html, /Pat Chair|onclick|<script/);
  assert.equal(asked.length, 0, 'no call to the script');

  const news = await post('preview', NEWS);
  assert.match(news.html, /Sam New[\s\S]*Branch Chair/);
  assert.ok(news.html.includes(png));
  assert.match(news.notes.join(' '), /No signature picture yet/);
  assert.deepEqual(asked.map((b) => b.logos), [['Wilson Eng']], 'only for the logo nobody uploaded');
});

test('a saved signature still works when the script is down, and the missing logo is named', async () => {
  const { post } = await setup({ kitFails: true });
  assert.equal((await post('look')).status, 502);
  await post('look', { signature: '<p>Sam New</p>', headshot: null, penned: null });
  const p = await post('preview', NEWS);
  assert.match(p.html, /Sam New/);
  assert.match(p.notes.join(' '), /No logo for Wilson Eng: upload it on the Sponsors tab/);
});

test('the newsletter has a Young Professionals section, what happened and what is coming up, only when filled in', async () => {
  const { post } = await setup();
  assert.doesNotMatch((await post('preview', { ...NEWS, yp: { past: '<p><br></p>', next: '' } })).html, /Young Professionals/);
  const yp = { past: '<p><b>Airport tour</b></p><script>evil()</script>', next: '<ul><li>Trivia <a href="https://apwann.org/yp">details</a><img src=x onerror=1></li></ul>' };
  const p = await post('preview', { ...NEWS, yp });
  assert.match(p.html, /Next Luncheon<\/h2>[\s\S]*Young Professionals<\/h2>[\s\S]*What Happened[\s\S]*Airport tour[\s\S]*Coming Up[\s\S]*Trivia[\s\S]*href="https:\/\/apwann\.org\/yp"[\s\S]*Thank You, Sponsors/);
  assert.doesNotMatch(p.html, /evil\(|onerror/);
  assert.match(p.text, /YOUNG PROFESSIONALS\nWhat Happened:\nAirport tour\n\nComing Up:\n- Trivia details \(https:\/\/apwann\.org\/yp\)/);
  const one = await post('preview', { ...NEWS, yp: { next: yp.next } });
  assert.match(one.html, /Coming Up/);
  assert.doesNotMatch(one.html, /What Happened/);
  const saved = await post('saved', { name: 'YP', data: { mode: 'newsletter', fields: { ypPastHtml: yp.past, ypNextHtml: yp.next } } });
  assert.doesNotMatch(JSON.stringify(saved.messages), /evil|onerror/);
});

test('Branch News: text and photos, checked, inside the message, and kept with a saved message', async () => {
  const { post, asked } = await setup();
  const jpg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8));
  const photo = { type: 'text/html', data: jpg, caption: 'Raffle "table" <b>' };
  assert.doesNotMatch((await post('preview', { ...NEWS, newsHtml: '<p><br></p>', photos: [] })).html, /Branch News/);
  const body = { ...NEWS, newsHtml: '<p>We <b>raised</b> a lot</p><script>evil()</script>', photos: [photo, photo, photo] };
  const p = await post('preview', body);
  assert.match(p.html, /Next Luncheon<\/h2>[\s\S]*Branch News<\/h2>[\s\S]*colspan="2"[\s\S]*src="data:image\/jpeg;base64,[\s\S]*Raffle &quot;table&quot; &lt;b&gt;[\s\S]*raised[\s\S]*Thank You, Sponsors/);
  assert.equal(p.html.match(/data:image\/jpeg;base64,/g).length, 3);
  assert.doesNotMatch(p.html, /cid:|evil\(|text\/html;base64/);
  assert.match(p.text, /BRANCH NEWS\nWe raised a lot\nPhoto: Raffle/);
  await post('test', body);
  assert.deepEqual(asked.at(-1).inline.filter((x) => x.cid.startsWith('photo')).map((x) => [x.cid, x.type]), [['photo0', 'image/jpeg'], ['photo1', 'image/jpeg'], ['photo2', 'image/jpeg']]);
  for (const photos of [Array(5).fill(photo), [{ data: btoa('<svg onload=x>') }], [{ data: 'x"onerror="y' }], 'x']) {
    assert.equal((await post('preview', { ...NEWS, photos })).status, 400);
    assert.equal((await post('saved', { name: 'Bad', data: { mode: 'newsletter', fields: { photos } } })).status, 400);
  }
  const { messages } = await post('saved', { name: 'News', data: { mode: 'newsletter', fields: { newsHtml: body.newsHtml, photos: [photo] } } });
  assert.deepEqual(messages[0].data.fields.photos, [{ type: 'image/jpeg', data: jpg, caption: 'Raffle "table" <b>' }]);
  assert.doesNotMatch(messages[0].data.fields.newsHtml, /evil/);
});

test('a fancy headline goes first, with its words as alt text and plain text, and is kept with a saved message', async () => {
  const { post, asked } = await setup();
  const gif = btoa('GIF89a' + String.fromCharCode(0x68, 1) + 'x'.repeat(20));   // 360 wide
  const banner = { type: 'text/html', data: gif, text: 'Happy "New"\n Year <b>', code: 'rt1.abc_-9' };
  for (const msg of [NEWS, { mode: 'adhoc', audience: 'all', subject: 'Hi', bodyHtml: '<p>Body words</p>' }]) {
    const p = await post('preview', { ...msg, banner });
    assert.match(p.html, /<img src="data:image\/gif;base64,[^"]+" alt="Happy &quot;New&quot; Year &lt;b&gt;" width="360"/);
    if (msg !== NEWS) assert.ok(p.html.indexOf('image/gif') < p.html.indexOf('Body words'));
    assert.match(p.text, /Happy "New" Year <b>/);
    await post('test', { ...msg, banner });
    assert.deepEqual(asked.at(-1).inline.filter((x) => x.cid === 'banner').map((x) => x.type), ['image/gif']);
    for (const bad of [{ text: 'No picture' }, { data: gif }, { text: 'x', data: btoa('<svg onload=x>') }, { text: 'x', data: btoa('GIF89a' + 'x'.repeat(701 * 1024)) }]) {
      assert.equal((await post('preview', { ...msg, banner: bad })).status, 400);
    }
  }
  const save = (b) => post('saved', { name: 'NY', data: { mode: 'adhoc', fields: { html: '<p>x</p>', banner: b } } });
  const kept = { type: 'image/gif', data: gif, text: 'Happy "New" Year <b>', code: 'rt1.abc_-9', width: 360 };
  assert.deepEqual((await save(banner)).messages[0].data.fields.banner, kept);
  assert.equal((await save({ ...banner, code: '"><script>' })).messages[0].data.fields.banner.code, '');
  assert.equal((await save({ ...banner, data: 'x"onerror="y' })).status, 400);
});

test('a GIF among the photos keeps moving and its own width; too much together is refused', async () => {
  const { post } = await setup();
  const gif = (kb) => ({ type: 'image/png', caption: 'Plow', data: btoa('GIF89a' + String.fromCharCode(200, 0) + 'x'.repeat(kb * 1024)) });
  const msg = { mode: 'adhoc', audience: 'all', subject: 'Hi', bodyHtml: '<p>x</p>' };
  assert.match((await post('preview', { ...msg, photos: [gif(1)] })).html, /<img src="data:image\/gif;base64,[^"]+" alt="Plow" width="200" style="display:block;width:100%;max-width:200px;/);
  assert.equal((await post('preview', { ...msg, photos: [gif(1540)] })).status, 400);
  const both = await post('preview', { ...msg, photos: [gif(1500), gif(1500)] });
  assert.equal(both.status, 400);
  assert.match(both.error, /too large together/);
});
