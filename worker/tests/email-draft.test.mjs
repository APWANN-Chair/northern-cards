import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { SHEET_MEMBERS, SHEET_SPONSORS, SP_HEAD } from '../src/constants.js';
import { buildEmailEvent, renoTime } from '../src/email-event.js';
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
  const asked = [];
  const clock = { now: NOW };
  const jobs = [{ id: '1', title: 'Engineer', agency: 'City of Reno', closes: 'Closes in 2 weeks', url: 'https://jobs.test/1' }];
  const deps = {
    sheets, jobs,
    events: [{ id: 'NEXT', name: 'January Luncheon', start: '2027-01-21T19:30:00Z', url: 'https://sq.test/' }],
    eventDetails: [{ id: 'LAST', name: 'December Luncheon', date: '2026-12-17' }],
    get nowMs() { return clock.now; },
    fetchImpl: async (url, init) => {
      if (String(url).includes('/cdn-cgi/access/certs')) return new Response(JSON.stringify({ keys: [publicJwk] }));
      if (!String(url).startsWith('https://script.google.com/')) return new Response('{}', { status: 404 });
      const b = JSON.parse(init.body);
      asked.push(b);
      if (b.op === 'newsletter-kit') {
        return new Response(JSON.stringify(kitFails ? { ok: false, error: 'key' } : {
          ok: true, signature: '<div>Pat Chair</div>', skipped: [],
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
  return { post, asked, jobs, clock, env };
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
  assert.match(p.html, /Upcoming Luncheon: January Luncheon/);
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
  assert.match(p.notes.join(' '), /Could not load the Gmail signature/);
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

test('saved messages are shared, replaced by name, and deleted', async () => {
  const { post } = await setup();
  assert.deepEqual((await post('saved')).messages, []);
  assert.equal((await post('saved', { name: ' ', data: {} })).status, 400);
  await post('saved', { name: 'Reminder', data: { mode: 'adhoc' } });
  const r = await post('saved', { name: 'Reminder', data: { mode: 'newsletter' } });
  assert.equal(r.messages.length, 1);
  assert.deepEqual([r.messages[0].data.mode, r.messages[0].by], ['newsletter', 'chapter@gmail.com']);
  assert.deepEqual((await post('saved', { name: 'Reminder', remove: true })).messages, []);
});
