import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDetails } from '../../build/event-details.mjs';
import { clearJwksCache } from '../src/auth.js';
import {
  HC_C,
  HC_HEAD,
  SHEET_HEADCOUNT,
  SHEET_ROSTER,
  SHEET_SPEAKERS,
  SPK_C,
  SPK_HEAD,
} from '../src/constants.js';
import { getHeadcount } from '../src/headcount.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { descriptionHtml, moveSpeakersToEvents, speakerEmail, speakerInvite, squareChanges } from '../src/speakers.js';
import { resolveEventsAndVariations } from '../src/square.js';
import { base64Encode, utf8Encode } from '../src/utils.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-speakers';

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

test('POST /api/public/speak validates guards, required fields, PNG/JPEG <=200KB headshots, rejects SVG/>200KB, writes via RosterLock, and emails Chair', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`speakers!${SHEET_SPEAKERS}`]: [SPK_HEAD],
  });
  const env = {
    APWA_KV: kv,
    SPEAKERS_SHEET_ID: 'speakers',
    TURNSTILE_SECRET: 'ts-secret',
    CHAIR_EMAIL: 'chair@apwann.org',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const sentEmails = [];
  const fetchImpl = async (url) => {
    if (url.includes('turnstile')) return new Response(JSON.stringify({ success: true }), { status: 200 });
    return new Response('{}', { status: 404 });
  };

  const handler = createHandler({
    sheets,
    rosterLock,
    fetchImpl,
    ipLimit: 10,
    emailLimit: 10,
    nowMs: 1_780_000_000_000,
    sendEmail: async (msg) => { sentEmails.push(msg); },
  });

  // Reject SVG headshot with 400
  const svgRes = await handler.fetch(new Request('https://apwann.org/api/public/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      name: 'Dr. Jane Doe',
      email: 'jane@unr.edu',
      title: 'Bridge Inspection',
      abstract: 'Overview of UAV bridge inspection.',
      bio: 'Jane teaches at UNR.',
      headshot: `data:image/svg+xml;base64,${base64Encode(utf8Encode('<svg><script>alert(1)</script></svg>'))}`,
      el: 4000,
      ts: 'ok',
    }),
  }), env);
  assert.equal(svgRes.status, 400);
  assert.equal([...kv.store.keys()].some((k) => k.startsWith('speakers/')), false);

  // Reject > 200 KB headshot with 400
  const oversized = new Uint8Array(200 * 1024 + 1);
  oversized.set(VALID_PNG, 0);
  const bigRes = await handler.fetch(new Request('https://apwann.org/api/public/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      name: 'Dr. Jane Doe',
      email: 'jane@unr.edu',
      title: 'Bridge Inspection',
      abstract: 'Overview of UAV bridge inspection.',
      bio: 'Jane teaches at UNR.',
      headshot: base64Encode(oversized),
      el: 4000,
      ts: 'ok',
    }),
  }), env);
  assert.equal(bigRes.status, 400);
  assert.equal([...kv.store.keys()].some((k) => k.startsWith('speakers/')), false);

  // Reject spoofed non-PNG/JPEG bytes with 400
  const spoofRes = await handler.fetch(new Request('https://apwann.org/api/public/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      name: 'Dr. Jane Doe',
      email: 'jane@unr.edu',
      title: 'Bridge Inspection',
      abstract: 'Overview of UAV bridge inspection.',
      bio: 'Jane teaches at UNR.',
      headshot: base64Encode(utf8Encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
      el: 4000,
      ts: 'ok',
    }),
  }), env);
  assert.equal(spoofRes.status, 400);

  // The bio is required
  const noBio = await handler.fetch(new Request('https://apwann.org/api/public/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ name: 'Dr. Jane Doe', email: 'jane@unr.edu', title: 'T', abstract: 'A', bio: ' ', el: 4000, ts: 'ok' }),
  }), env);
  assert.deepEqual([noBio.status, (await noBio.json()).error], [400, 'bio']);

  // Accept valid JPEG headshot <= 200 KB -> stores in KV under speakers/${speakerId}.png, Headshot Approved = 'No'
  const okRes = await handler.fetch(new Request('https://apwann.org/api/public/speak', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      name: 'Dr. Jane Doe',
      credentials: 'PE',
      organization: 'UNR',
      email: 'Jane@UNR.edu',
      phone: '+17755550199',
      title: 'UAV Bridge Inspection',
      abstract: 'Using drones for rapid bridge deck surveys.',
      objectives: 'Identify thermal delamination.',
      bio: 'Jane teaches at UNR.',
      preferredMonths: ['March', 'April'],
      avNeeds: 'HDMI projector',
      headshot: `data:image/jpeg;base64,${base64Encode(VALID_JPEG)}`,
      el: 5000,
      ts: 'ok',
    }),
  }), env);
  assert.equal(okRes.status, 200);
  const okData = await okRes.json();
  assert.equal(okData.ok, true);
  assert.equal(okData.status, 'Proposed');
  assert.match(okData.speakerId, /^SPK-[a-f0-9]{8}$/);
  assert.equal(okData.headshotKey, `speakers/${okData.speakerId}.png`);
  assert.deepEqual(await kv.getWithMetadata(`speakers/${okData.speakerId}.png`), { value: VALID_JPEG, metadata: { type: 'image/jpeg' } });

  const spRows = sheets.sheets.get(`speakers!${SHEET_SPEAKERS}`);
  assert.equal(spRows.length, 2);
  assert.equal(spRows[1][SPK_C.Status], 'Proposed');
  assert.equal(spRows[1][SPK_C.Bio], 'Jane teaches at UNR.');
  assert.equal(spRows[1][SPK_C['Headshot Key']], `speakers/${okData.speakerId}.png`);
  assert.equal(spRows[1][SPK_C['Headshot Approved']], 'No');
  assert.equal(spRows[1][SPK_C.Phone], "'+17755550199");

  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'chair@apwann.org');
  assert.equal(sentEmails[0].replyTo, 'jane@unr.edu');
});

test('Board speaker routes schedule speaker with Headcount dedup comp sync, write the luncheon description, and send it to Square', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('spk-board-1');
  const nowSec = 1_780_000_000;
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`speakers!${SHEET_SPEAKERS}`]: [
      SPK_HEAD,
      [
        'SPK-101', '2027-01-05T10:00:00Z', 'Sam Speaker', 'PE', 'NDOT', 'sam.speaker@nv.gov', '',
        'Smart Signals', 'Adaptive traffic signal timing.', 'Understand corridor optimization.', 'March', 'Mic',
        'Proposed', '', '', '', 'speakers/SPK-101.png', 'No', '',
      ],
    ],
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
    [`checkin!${SHEET_ROSTER}`]: [
      ['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID'],
      [1, 'March Luncheon', 'Thu, Mar 18', 'Sam Speaker', '', 1, 'Member', '', '', 'sam.speaker@nv.gov', '', '2027-03-01T10:00:00Z', '', '', '', 'ord1-1', 'EVT_MAR'],
      [2, 'March Luncheon', 'Thu, Mar 18', 'Other Attendee', '', 1, 'Member', '', '', 'other@nv.gov', '', '2027-03-01T10:00:00Z', '', '', '', 'ord2-1', 'EVT_MAR'],
    ],
  });
  const env = {
    APWA_KV: kv,
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    SPEAKERS_SHEET_ID: 'speakers',
    CHECKIN_SHEET_ID: 'checkin',
    VENUE_NAME: 'Atlantis Casino Resort',
    R2_PUBLIC_BASE: ' https://assets.apwann.org ',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const events = [
    { id: 'EVT_MAR', name: 'March Luncheon', when: 'Thu, Mar 18, 2027 11:30 AM', start: '2027-03-18T11:30:00-07:00', end: '2027-03-18T13:00:00-07:00' },
    { id: 'EVT_APR', name: 'April Luncheon', when: 'Thu, Apr 15, 2027 11:30 AM', start: '2027-04-15T11:30:00-07:00', end: '2027-04-15T13:00:00-07:00' },
  ];

  const fetchImpl = async (url) => {
    if (url === `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const handler = createHandler({
    sheets,
    rosterLock,
    fetchImpl,
    events,
    nowMs: nowSec * 1000,
  });

  // Unauthenticated -> 401
  const unauthRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers'), env);
  assert.equal(unauthRes.status, 401);

  const jwt = await signRs256Jwt({
    aud: [AUD],
    iss: `https://${TEAM_DOMAIN}`,
    email: 'chair@apwann.org',
    exp: nowSec + 3600,
  }, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'spk-board-1' });
  const authHeaders = {
    'Cf-Access-Jwt-Assertion': jwt,
    'Content-Type': 'application/json',
  };

  // GET /api/board/speakers returns speakers + trimmed r2PublicBase
  const listRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers', { headers: authHeaders }), env);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.speakers.length, 1);
  assert.equal(listData.r2PublicBase, 'https://assets.apwann.org');

  // The uploaded headshot is served to the board only
  assert.equal(listData.speakers[0].headshotUrl, '/api/board/speakers/headshot?id=SPK-101');
  await kv.put('speakers/SPK-101.png', VALID_JPEG, { metadata: { type: 'image/jpeg' } });
  const hsUrl = `https://apwann.org${listData.speakers[0].headshotUrl}`;
  assert.equal((await handler.fetch(new Request(hsUrl), env)).status, 401);
  const hsRes = await handler.fetch(new Request(hsUrl, { headers: authHeaders }), env);
  assert.equal(hsRes.status, 200);
  assert.equal(hsRes.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await hsRes.arrayBuffer()), VALID_JPEG);
  assert.equal((await handler.fetch(new Request('https://apwann.org/api/board/speakers/headshot?id=SPK-none', { headers: authHeaders }), env)).status, 404);

  // Email button: a draft to the address on the row, worded for its status, whatever the request says
  const drafts = [];
  const mailer = createHandler({ sheets, rosterLock, fetchImpl, events, nowMs: nowSec * 1000, draftEmail: async (m) => { drafts.push(m); return { threadId: '19ab' }; } });
  const spkPost = (route, body, headers = authHeaders) => mailer.fetch(new Request(`https://apwann.org/api/board/speakers/${route}`, { method: 'POST', headers, body: JSON.stringify(body) }), env);
  assert.deepEqual(await (await spkPost('draft', { row: 'SPK-101', to: 'other@evil.test' })).json(), { ok: true, threadId: '19ab' });
  assert.deepEqual([drafts[0].to, drafts[0].keep, drafts[0].draftKey], ['sam.speaker@nv.gov', true, 'speaker_SPK-101_Proposed']);
  assert.equal(drafts[0].text, 'Hi Sam,\n\nThank you for offering to present "Smart Signals" at an APWA Northern Nevada luncheon. We are reviewing your proposal.\n\nMonths you prefer: March\nAV needs you listed: Mic\n\nPlease reply with a short bio that we can use to promote your talk.\n\n');
  assert.deepEqual(listData.speakers[0].reply, { subject: drafts[0].subject, text: drafts[0].text });
  assert.equal((await spkPost('draft', { row: 'nope' })).status, 404);
  assert.equal((await spkPost('draft', {})).status, 400);
  assert.equal((await spkPost('draft', { row: 'SPK-101' }, {})).status, 401);
  assert.equal((await handler.fetch(new Request('https://apwann.org/api/board/speakers/draft', { method: 'POST', headers: authHeaders, body: '{"row":"SPK-101"}' }), env)).status, 503);
  const base = { name: 'Sam Speaker', title: 'Smart Signals', eventName: 'March Luncheon', headshotKey: '', avNeeds: '', preferredMonths: '' };
  assert.match(speakerEmail({ ...base, status: 'Scheduled' }, events[0]).text, /at the March Luncheon\.\n\nWhen: Thu, Mar 18, 2027 11:30 AM\n\nPlease arrive around 11:30 AM[^]*starts at 12:00 PM[^]*reply with a headshot/);
  assert.match(speakerEmail({ ...base, status: 'Scheduled', eventName: '' }, null).text, /settle the date/);
  assert.match(speakerEmail({ ...base, status: 'Completed' }, null).text, /Thank you for presenting/);
  assert.match(speakerEmail({ ...base, status: 'Declined' }, null).text, /not able to fit/);

  // POST /api/board/speakers/status -> Scheduled on EVT_MAR syncs speaker into Headcount comps with email
  const schedRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers/status', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      speakerId: 'SPK-101',
      status: 'Scheduled',
      eventId: 'EVT_MAR',
      eventName: 'March Luncheon',
      pdh: '1.0',
      headshotApproved: 'Yes',
      notes: 'Confirmed for March',
    }),
  }), env);
  assert.equal(schedRes.status, 200);
  const schedData = await schedRes.json();
  assert.equal(schedData.headcountSynced, true);
  assert.match(schedData.reply.text, /agreeing to present "Smart Signals" at the March Luncheon/);
  assert.doesNotMatch(schedData.reply.text, /invite/, 'the plain email link cannot carry a file');

  // Once scheduled, the email carries the calendar invite
  assert.equal(drafts[0].attachments, undefined);
  await spkPost('draft', { row: 'SPK-101' });
  const withInvite = drafts.at(-1);
  assert.match(withInvite.text, /A calendar invite is attached\.\nAdd to Google Calendar: https:\/\/calendar\.google\.com\/\S+\n\nPlease reply/);
  assert.match(withInvite.html, /Hi Sam,<\/p>[^]*&quot;Smart Signals&quot;[^]*March Luncheon<\/div>[^]*When<[^]*href="https:\/\/calendar\.google\.com[^"]*"[^>]*>Add to Google Calendar[^]*href="https:\/\/outlook\.office\.com[^"]*"[^>]*>Add to Outlook[^]*outlook\.live\.com[^]*Still needed:/);
  assert.match(drafts[0].html, /Smart Signals<\/div>[^]*Months you prefer<[^]*March</);
  assert.doesNotMatch(drafts[0].html, /calendar\.google/, 'a proposal has no date to add');
  assert.equal(withInvite.draftKey, 'speaker_SPK-101_Scheduled_EVT_MAR_202703181130');
  assert.deepEqual(withInvite.attachments.map((a) => [a.filename, a.mimeType]), [['APWA Speaker Smart Signals.ics', 'text/calendar']]);
  const ics = Buffer.from(withInvite.attachments[0].data, 'base64').toString('utf8').replace(/\r\n /g, '');
  assert.match(ics, /UID:speaker-SPK-101@apwann\.org\r\n[^]*DTSTART:20270318T183000Z\r\nDTEND:20270318T200000Z\r\nSUMMARY:APWA Speaker: Smart Signals\r\nDESCRIPTION:March Luncheon\\nSpeaker: Sam Speaker\\, PE\\, NDOT\\nAV needs: Mic\r\n/);
  const sch = { speakerId: 'S1', name: 'A', status: 'Scheduled' };
  assert.match(Buffer.from(speakerInvite(sch, { ...events[0], where: 'Atlantis, Reno' }, nowSec * 1000).file.data, 'base64').toString(), /LOCATION:Atlantis\\, Reno/);
  assert.equal(speakerInvite(sch, null), null);
  // The place comes with the site's own list of luncheons
  const listed = await resolveEventsAndVariations({}, { fetchImpl: async () => Response.json([{ ...events[0], where: 'Atlantis, Reno' }]) });
  assert.equal(listed.events[0].where, 'Atlantis, Reno');
  assert.equal(speakerInvite(sch, events[0], Date.parse('2027-04-01')), null, 'not for a luncheon that is over');
  assert.equal(speakerInvite({ ...sch, status: 'Proposed' }, events[0], nowSec * 1000), null);

  const hcRows = sheets.sheets.get(`checkin!${SHEET_HEADCOUNT}`);
  assert.equal(hcRows.length, 2);
  const adj = JSON.parse(hcRows[1][HC_C['Adjustments JSON']]);
  assert.equal(adj.length, 1);
  assert.equal(adj[0].id, 'speaker:SPK-101');
  assert.equal(adj[0].email, 'sam.speaker@nv.gov');

  // Verify Headcount dedup prevents double-counting because sam.speaker@nv.gov already has a paid ticket!
  const hc = await getHeadcount('EVT_MAR', env, { sheets, events, bypassCache: true });
  assert.equal(hc.paidSeats, 2);
  assert.equal(hc.rawCompCount, 1);
  assert.equal(hc.effectiveCompCount, 0);
  assert.deepEqual(hc.duplicateEmails, ['sam.speaker@nv.gov']);
  assert.equal(hc.finalTotal, 2);

  // The description: written from the proposal, editable, and back to the standard text when cleared
  const sam = async () => (await (await handler.fetch(new Request('https://apwann.org/api/board/speakers', { headers: authHeaders }), env)).json()).speakers[0];
  const standard = (await sam()).description;
  assert.match(standard, /start at 11:30 AM\nThe presentation starts at 12:00 PM\n\nTopic: Smart Signals\nAdaptive traffic signal timing\.\n\nSpeaker: Sam Speaker, PE \(NDOT\)\n\nPDH: 1\.0$/);
  assert.deepEqual(parseDetails(descriptionHtml(standard)), { topic: 'Smart Signals', speaker: 'Sam Speaker, PE (NDOT)', pdh: 1 }, 'the site build reads it back from Square');
  assert.equal(descriptionHtml('Topic: A & <b>\n\nx'), '<p><strong>Topic: A &amp; &lt;b&gt;</strong></p><p><br></p><p>x</p>');
  assert.equal((await spkPost('description', { speakerId: 'SPK-101', description: 'Topic: Mine\n\nBody' })).status, 200);
  assert.equal((await sam()).description, 'Topic: Mine\n\nBody');
  assert.equal((await (await spkPost('description', { speakerId: 'SPK-101', description: '' })).json()).description, standard);
  assert.equal((await spkPost('description', { speakerId: 'nope', description: 'x' })).status, 404);
  assert.equal((await spkPost('description', { speakerId: 'SPK-101', description: 'x' }, {})).status, 401);

  // Send to Square: only the description changes, after a comparison, and never on a listing that moved on
  let item = { type: 'ITEM', id: 'EVT_MAR', version: 7, present_at_all_locations: true, item_data: { name: 'March Luncheon', product_type: 'EVENT', ecom_visibility: 'HIDDEN', event: { start_at: '2027-03-18T18:30:00Z' }, description: 'Old', description_html: '<p>Old</p>', description_plaintext: 'Old', tax_ids: ['T'], variations: [{ type: 'ITEM_VARIATION', id: 'V1', version: 7, item_variation_data: { name: 'Member', price_money: { amount: 3500, currency: 'USD' } } }] } };
  const before = structuredClone(item);
  const posted = [];
  let lose = false;
  let noPicture = false;
  const pictures = [];
  const square = createHandler({ sheets, rosterLock, events, nowMs: nowSec * 1000, fetchImpl: async (url, init) => {
    if (String(url).endsWith('/catalog/images')) {
      if (noPicture) return new Response('{"errors":[{"code":"BAD_REQUEST"}]}', { status: 400 });
      pictures.push([JSON.parse(init.body.get('request')), init.body.get('file')]);
      item = { ...item, version: item.version + 1, item_data: { ...item.item_data, image_ids: ['IMG1'] } };
      return new Response('{}');
    }
    if (!String(url).includes('/catalog/object')) return fetchImpl(url, init);
    if (init?.method === 'POST') {
      posted.push(JSON.parse(init.body).object);
      item = { ...posted.at(-1), version: item.version + 1 };
      if (lose) item.item_data = { ...item.item_data, variations: [] };
    } else assert.ok(String(url).endsWith(`/catalog/object/${item.id}`), url);
    return new Response(JSON.stringify({ object: item }));
  } });
  const send = (body, mode = 'on') => square.fetch(new Request('https://apwann.org/api/board/speakers/square', { method: 'POST', headers: authHeaders, body: JSON.stringify({ speakerId: 'SPK-101', ...body }) }), { ...env, SQUARE_DESCRIPTION_SEND: mode });
  assert.equal((await send({}, '')).status, 503, 'off unless turned on');
  const look = await (await send({})).json();
  assert.deepEqual([look.name, look.version, look.current, look.next, look.test], ['March Luncheon', '7', 'Old', standard, false]);
  assert.equal(posted.length, 0, 'looking changes nothing');
  assert.equal((await send({ version: '6' })).status, 409);
  assert.equal(posted.length, 0);
  assert.equal((await send({ version: '7' })).status, 200);
  const { description, description_html, description_plaintext, ...rest } = before.item_data;
  assert.deepEqual(posted[0], { ...before, item_data: { ...rest, description_html: descriptionHtml(standard) } });
  assert.deepEqual(await kv.get('square-backup:EVT_MAR:7', 'json'), before, 'the old listing is kept');
  assert.equal((await (await send({}, 'EVT_MAR')).json()).test, true, 'an item ID sends everything to that one item');
  // The headshot: only an approved one, as the main picture, and not offered twice
  await spkPost('status', { speakerId: 'SPK-101', headshotApproved: false });
  assert.equal((await (await send({})).json()).headshot, false);
  assert.equal((await send({ version: '8', headshot: true })).status, 400);
  assert.equal(pictures.length, 0);
  await spkPost('status', { speakerId: 'SPK-101', headshotApproved: true });
  const offer = await (await send({})).json();
  assert.deepEqual([offer.headshot, offer.headshotSent, offer.hasPicture], [true, false, false]);
  noPicture = true;
  assert.match((await (await send({ version: '8', headshot: true })).json()).error, /headshot was not: Square \/catalog\/images returned 400/);
  noPicture = false;
  assert.equal((await send({ version: '9', headshot: true })).status, 200, 'a new main picture is not reported as an unexpected change');
  assert.deepEqual([pictures[0][0].object_id, pictures[0][0].is_primary, pictures[0][1].type, pictures[0][1].size], ['EVT_MAR', true, 'image/jpeg', VALID_JPEG.length]);
  const again = await (await send({})).json();
  assert.deepEqual([again.version, again.headshotSent, again.hasPicture], ['11', true, true]);
  lose = true;
  assert.match((await (await send({ version: '11' })).json()).error, /also changed: variations\.V1/);
  assert.deepEqual(squareChanges(before, { ...before, version: 9, item_data: { ...before.item_data, description_html: 'x', ecom_visibility: 'UNINDEXED', tax_ids: ['T'] } }), ['ecom_visibility (HIDDEN → UNINDEXED)']);
  assert.deepEqual(squareChanges({ a: ['x', 'y'] }, { a: ['y', 'x'] }), [], 'order does not matter');
  // A month with no listed event: the new, still hidden event is given by its link, and must be in that month
  lose = false;
  await spkPost('status', { speakerId: 'SPK-101', eventId: 'm202705', eventName: 'May 2027 luncheon' });
  const NEW_ID = 'ABCDEFGHJKLMNPQRSTUVWX23';
  const link = `https://app.squareup.com/dashboard/items/library/${NEW_ID}?from=x`;
  item = { ...structuredClone(before), id: NEW_ID, item_data: { ...structuredClone(before.item_data), name: 'May Luncheon' } };
  const sent = posted.length;
  assert.match((await (await send({})).json()).error, /Paste the link/);
  assert.match((await (await send({ link: 'https://example.com/' })).json()).error, /not a link/);
  assert.match((await (await send({ link })).json()).error, /"May Luncheon" is in a different month/);
  assert.equal((await send({ link, version: '7' })).status, 400);
  assert.equal(posted.length, sent, 'an event in another month is never changed');
  delete item.item_data.event;
  assert.match((await (await send({ link })).json()).error, /no event date/);
  item.item_data.event = { start_at: '2027-05-20T18:30:00Z' };
  assert.equal((await (await send({ link })).json()).version, '7');
  assert.equal((await send({ link, version: '7' })).status, 200);
  assert.equal(posted.at(-1).id, NEW_ID);
  assert.equal((await (await send({})).json()).version, '8', 'the link is remembered after a send');
  await spkPost('status', { speakerId: 'SPK-101', status: 'Proposed' });
  assert.equal((await send({})).status, 400, 'only a Scheduled speaker');
});

test('POST /api/board/speakers/status normalizes headshotApproved and resolves/clears eventName when omitted', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('spk-norm-1');
  const nowSec = 1_780_000_000;
  const sheets = createMockSheets({
    [`speakers!${SHEET_SPEAKERS}`]: [
      SPK_HEAD,
      [
        'SPK-201', '2027-01-05T10:00:00Z', 'Alex Rivera', 'PE', 'RTC', 'alex@rtc.nv.gov', '',
        'Transit Lanes', 'Bus rapid transit.', 'Corridor study.', 'April', 'HDMI',
        'Confirmed', 'EVT_MAR', 'March Luncheon', '1.0', 'speakers/SPK-201.png', 'No', '',
      ],
    ],
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
  });
  const env = {
    APWA_KV: createMemoryKV(),
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    SPEAKERS_SHEET_ID: 'speakers',
    CHECKIN_SHEET_ID: 'checkin',
    EVENTS_JSON_URL: 'https://events.test/events.json',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const fetchImpl = async (url) => {
    if (url === `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url === 'https://events.test/events.json') {
      return new Response(JSON.stringify([
        { id: 'EVT_MAR', name: 'March Luncheon', when: 'Thu, Mar 18' },
        { id: 'EVT_APR', name: 'April Luncheon', when: 'Thu, Apr 15' },
      ]), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const handler = createHandler({ sheets, rosterLock, fetchImpl, nowMs: nowSec * 1000 });
  const jwt = await signRs256Jwt({
    aud: [AUD],
    iss: `https://${TEAM_DOMAIN}`,
    email: 'chair@apwann.org',
    exp: nowSec + 3600,
  }, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'spk-norm-1' });
  const authHeaders = {
    'Cf-Access-Jwt-Assertion': jwt,
    'Content-Type': 'application/json',
  };

  // headshotApproved truthy variants normalize to 'Yes', and eventId change without eventName resolves from events.json
  for (const truthy of [true, 'true', 'YES', '1']) {
    const res = await handler.fetch(new Request('https://apwann.org/api/board/speakers/status', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        speakerId: 'SPK-201',
        eventId: 'EVT_APR',
        headshotApproved: truthy,
      }),
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.headshotApproved, 'Yes');
    assert.equal(data.eventId, 'EVT_APR');
    assert.equal(data.eventName, 'April Luncheon');
    const row = sheets.sheets.get(`speakers!${SHEET_SPEAKERS}`)[1];
    assert.equal(row[SPK_C['Headshot Approved']], 'Yes');
    assert.equal(row[SPK_C['Event Name']], 'April Luncheon');
  }

  // headshotApproved falsy variants normalize to 'No', and empty eventId without eventName clears stale Event Name
  for (const falsy of [false, 'false', 'no', '0', '']) {
    const res = await handler.fetch(new Request('https://apwann.org/api/board/speakers/status', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        speakerId: 'SPK-201',
        eventId: '',
        headshotApproved: falsy,
      }),
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.headshotApproved, 'No');
    assert.equal(data.eventId, '');
    assert.equal(data.eventName, '');
    const row = sheets.sheets.get(`speakers!${SHEET_SPEAKERS}`)[1];
    assert.equal(row[SPK_C['Headshot Approved']], 'No');
    assert.equal(row[SPK_C['Event Name']], '');
  }

  // Direct RosterLock call with a new eventId and omitted eventName also clears stale Event Name
  await rosterLock.dispatch('speaker-status', {
    speakerId: 'SPK-201',
    eventId: 'EVT_MAR',
    eventName: 'March Luncheon',
  });
  const directRes = await rosterLock.dispatch('speaker-status', {
    speakerId: 'SPK-201',
    eventId: 'EVT_OTHER',
  });
  assert.equal(directRes.eventId, 'EVT_OTHER');
  assert.equal(directRes.eventName, '');

  // GET /api/board/speakers defaults r2PublicBase to '' when unset
  const listRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers', { headers: authHeaders }), env);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.r2PublicBase, '');
});

test('POST /api/board/speakers/edit corrects what a speaker sent in, and does not overwrite a newer change', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('spk-edit-1');
  const nowSec = 1_780_000_000;
  const row = (id, description) => [
    id, '2027-01-05T10:00:00Z', 'Alex Rivera', 'PE', 'RTC', 'alex@rtc.nv.gov', '',
    'Transit Lanes', 'Bus rapid\ntransit.', 'Corridor study.', 'April', 'HDMI',
    'Scheduled', 'EVT_MAR', 'March Luncheon', '1.0', '', 'No', 'Keep me', 'Alex plans roads.', description,
  ];
  const sheets = createMockSheets({
    [`speakers!${SHEET_SPEAKERS}`]: [SPK_HEAD, row('SPK-401', ''), row('SPK-402', 'My own words')],
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
  });
  const env = {
    APWA_KV: createMemoryKV(), ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUD,
    SPEAKERS_SHEET_ID: 'speakers', CHECKIN_SHEET_ID: 'checkin', EVENTS_JSON_URL: 'https://events.test/events.json',
  };
  const fetchImpl = async (url) => (url === `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`
    ? new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 })
    : new Response('[]', { status: url === 'https://events.test/events.json' ? 200 : 404 }));
  const handler = createHandler({ sheets, rosterLock: new RosterLock({}, env, { sheets }), fetchImpl, nowMs: nowSec * 1000 });
  const jwt = await signRs256Jwt({ aud: [AUD], iss: `https://${TEAM_DOMAIN}`, email: 'chair@apwann.org', exp: nowSec + 3600 }, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'spk-edit-1' });
  const post = async (body, headers = { 'Cf-Access-Jwt-Assertion': jwt }) => {
    const res = await handler.fetch(new Request('https://apwann.org/api/board/speakers/edit', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    }), env);
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const saved = (i = 1) => sheets.sheets.get(`speakers!${SHEET_SPEAKERS}`)[i];

  assert.equal((await post({ speakerId: 'SPK-401', changes: { title: { was: 'Transit Lanes', now: 'X' } } }, {})).status, 401);

  const abstract = { was: 'Bus rapid\ntransit.', now: 'Bus rapid transit. It is faster.' };
  const ok = await post({ speakerId: 'SPK-401', changes: { abstract, name: { was: 'Alex Rivera', now: 'Alexa Rivera' }, status: { was: 'Scheduled', now: 'Declined' } } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.ownDescription, false);
  assert.match(ok.data.speaker.description, /It is faster\./);
  assert.match(ok.data.speaker.reply.text, /^Hi Alexa,/);
  const expected = row('SPK-401', '');
  expected[SPK_C.Name] = 'Alexa Rivera';
  expected[SPK_C.Abstract] = abstract.now;
  assert.deepEqual([...saved()], expected, 'only the corrected cells change, and only the listed fields can');
  assert.match(sheets.sheets.get(`checkin!${SHEET_HEADCOUNT}`)[1][HC_C['Adjustments JSON']], /Speaker: Alexa Rivera/);

  // Sending the same correction again is fine; one based on older text is not saved.
  assert.equal((await post({ speakerId: 'SPK-401', changes: { abstract } })).status, 200);
  const old = await post({ speakerId: 'SPK-401', changes: { title: { was: 'Transit Lanes', now: 'New title' }, abstract: { was: abstract.was, now: 'Other' } } });
  assert.deepEqual([old.status, old.data.error], [409, 'conflict']);
  assert.deepEqual([...saved()], expected);

  for (const [changes, error] of [
    [{ title: { was: 'Transit Lanes', now: '  ' } }, /title cannot be empty/],
    [{ email: { was: 'alex@rtc.nv.gov', now: 'nope' } }, /email address is not valid/],
    [{ bio: { was: 'Alex plans roads.', now: 'a'.repeat(2001) } }, /bio is too long/],
    [{ title: 'New' }, /Invalid change/],
    [{}, /Nothing was changed/],
  ]) {
    const res = await post({ speakerId: 'SPK-401', changes });
    assert.equal(res.status, 400);
    assert.match(res.data.error, error);
  }
  assert.equal((await post({ speakerId: 'SPK-999', changes: { title: { was: '', now: 'X' } } })).status, 404);

  const own = await post({ speakerId: 'SPK-402', changes: { bio: { was: 'Alex plans roads.', now: 'Alex plans transit.' } } });
  assert.deepEqual([own.data.ownDescription, own.data.speaker.description], [true, 'My own words']);
});

test('a speaker scheduled for a month with no Square event yet joins the headcount once the event exists', async () => {
  const sp = SPK_HEAD.map(() => '');
  Object.assign(sp, { [SPK_C['Speaker ID']]: 'SPK-301', [SPK_C.Name]: 'May Speaker', [SPK_C.Email]: 'may@nv.gov', [SPK_C.Title]: 'Bridges', [SPK_C.Status]: 'Proposed' });
  const sheets = createMockSheets({ [`speakers!${SHEET_SPEAKERS}`]: [SPK_HEAD, sp], [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD] });
  const env = { APWA_KV: createMemoryKV(), SPEAKERS_SHEET_ID: 'speakers', CHECKIN_SHEET_ID: 'checkin' };
  const deps = { sheets, rosterLock: new RosterLock({}, env, { sheets }) };
  const row = () => sheets.sheets.get(`speakers!${SHEET_SPEAKERS}`)[1];
  const headcount = () => sheets.sheets.get(`checkin!${SHEET_HEADCOUNT}`);

  const res = await deps.rosterLock.dispatch('speaker-status', { speakerId: 'SPK-301', status: 'Scheduled', eventId: 'm202705', eventName: 'May 2027 luncheon' });
  assert.equal(res.headcountSynced, false);
  assert.equal(headcount().length, 1, 'no headcount row for a month');
  const mail = speakerEmail({ name: 'May Speaker', title: 'Bridges', status: 'Scheduled', eventName: 'May 2027 luncheon' }, null).text;
  assert.match(mail, /at the May 2027 luncheon\.\n\nWe will send the exact date/);
  assert.doesNotMatch(mail, /11:30/);

  assert.deepEqual(await moveSpeakersToEvents([{ id: 'JAN', start: '2027-01-21T19:30:00Z' }], env, deps), []);
  const events = [{ id: 'MAY', name: 'May Luncheon', start: '2027-05-20T18:30:00Z' }];
  assert.deepEqual(await moveSpeakersToEvents(events, env, deps), ['SPK-301']);
  assert.deepEqual([row()[SPK_C['Event ID']], row()[SPK_C['Event Name']], row()[SPK_C.Status]], ['MAY', 'May Luncheon', 'Scheduled']);
  assert.equal(headcount()[1][HC_C['Event ID']], 'MAY');
  assert.equal(JSON.parse(headcount()[1][HC_C['Adjustments JSON']])[0].email, 'may@nv.gov');
  assert.deepEqual(await moveSpeakersToEvents(events, env, deps), []);
});
