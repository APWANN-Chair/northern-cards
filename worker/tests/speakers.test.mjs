import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import {
  APPROVED_TOPICS_HEAD,
  FB_HEAD,
  HC_C,
  HC_HEAD,
  SHEET_APPROVED_TOPICS,
  SHEET_FEEDBACK,
  SHEET_HEADCOUNT,
  SHEET_ROSTER,
  SHEET_SPEAKERS,
  SPK_C,
  SPK_HEAD,
} from '../src/constants.js';
import { getHeadcount } from '../src/headcount.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { moveSpeakersToEvents, speakerEmail } from '../src/speakers.js';
import { base64Encode, utf8Encode } from '../src/utils.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-speakers';

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

test('GET /api/public/speak/topics exposes ONLY Approved Topics allowlist and never raw Feedback', async () => {
  const sheets = createMockSheets({
    [`speakers!${SHEET_APPROVED_TOPICS}`]: [
      APPROVED_TOPICS_HEAD,
      ['Pavement Preservation', 'chair@apwann.org', '2027-01-01T10:00:00Z'],
      ['Stormwater BMPs', 'chair@apwann.org', '2027-01-02T10:00:00Z'],
    ],
    [`checkin!${SHEET_FEEDBACK}`]: [
      FB_HEAD,
      ['2027-01-05T10:00:00Z', 'EVT1', 'Jan Luncheon', 5, 5, 'Great!', 'Unmoderated Secret Topic', 'Bob', 'bob@nv.gov'],
    ],
  });
  const env = {
    SPEAKERS_SHEET_ID: 'speakers',
    CHECKIN_SHEET_ID: 'checkin',
  };
  const handler = createHandler({ sheets });

  const res = await handler.fetch(new Request('https://apwann.org/api/public/speak/topics'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { ok: true, topics: ['Pavement Preservation', 'Stormwater BMPs'] });
  assert.equal(sheets.calls.some((c) => c.range.includes(SHEET_FEEDBACK)), false);
});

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
      headshot: base64Encode(utf8Encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
      el: 4000,
      ts: 'ok',
    }),
  }), env);
  assert.equal(spoofRes.status, 400);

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
  assert.equal(spRows[1][SPK_C['Headshot Key']], `speakers/${okData.speakerId}.png`);
  assert.equal(spRows[1][SPK_C['Headshot Approved']], 'No');
  assert.equal(spRows[1][SPK_C.Phone], "'+17755550199");

  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'chair@apwann.org');
  assert.equal(sentEmails[0].replyTo, 'jane@unr.edu');
});

test('Board speaker routes manage topics, schedule speaker with Headcount dedup comp sync, and generate Speaker Kit (.ics, Square desc, email)', async () => {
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
    [`speakers!${SHEET_APPROVED_TOPICS}`]: [
      APPROVED_TOPICS_HEAD,
      ['Pavement Preservation', 'chair@apwann.org', '2027-01-01T00:00:00Z'],
    ],
    [`checkin!${SHEET_FEEDBACK}`]: [
      FB_HEAD,
      ['2027-01-06T10:00:00Z', 'EVT_JAN', 'Jan Luncheon', 5, 5, 'Great', 'Bridge Scour', 'Pat', 'pat@nv.gov'],
      ['2027-01-07T10:00:00Z', 'EVT_JAN', 'Jan Luncheon', 4, 4, 'Good', 'Bridge Scour', 'Lee', 'lee@nv.gov'],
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

  // GET /api/board/speakers returns speakers + approvedTopics + raw feedbackTopics + trimmed r2PublicBase
  const listRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers', { headers: authHeaders }), env);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.speakers.length, 1);
  assert.equal(listData.approvedTopics.length, 1);
  assert.equal(listData.feedbackTopics[0].topic, 'Bridge Scour');
  assert.equal(listData.feedbackTopics[0].count, 2);
  assert.equal(listData.feedbackTopics[0].approved, false);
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
  assert.equal(drafts[0].text, 'Hi Sam,\n\nThank you for offering to present "Smart Signals" at an APWA Northern Nevada luncheon. We are reviewing your proposal.\n\nMonths you prefer: March\nAV needs you listed: Mic\n\n');
  assert.deepEqual(listData.speakers[0].reply, { subject: drafts[0].subject, text: drafts[0].text });
  assert.equal((await spkPost('draft', { row: 'nope' })).status, 404);
  assert.equal((await spkPost('draft', {})).status, 400);
  assert.equal((await spkPost('draft', { row: 'SPK-101' }, {})).status, 401);
  assert.equal((await handler.fetch(new Request('https://apwann.org/api/board/speakers/draft', { method: 'POST', headers: authHeaders, body: '{"row":"SPK-101"}' }), env)).status, 503);
  const base = { name: 'Sam Speaker', title: 'Smart Signals', eventName: 'March Luncheon', headshotKey: '', avNeeds: '', preferredMonths: '' };
  assert.match(speakerEmail({ ...base, status: 'Scheduled' }, events[0]).text, /at the March Luncheon\.\n\nWhen: Thu, Mar 18, 2027 11:30 AM\n\nPlease arrive by 11:15 AM[^]*reply with a headshot/);
  assert.match(speakerEmail({ ...base, status: 'Scheduled', eventName: '' }, null).text, /settle the date/);
  assert.match(speakerEmail({ ...base, status: 'Completed' }, null).text, /Thank you for presenting/);
  assert.match(speakerEmail({ ...base, status: 'Declined' }, null).text, /not able to fit/);

  // POST /api/board/speakers/topics (approve & remove)
  const appRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers/topics', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'approve', topic: 'Bridge Scour' }),
  }), env);
  assert.equal(appRes.status, 200);

  const pubTopicsRes = await handler.fetch(new Request('https://apwann.org/api/public/speak/topics'), env);
  assert.deepEqual((await pubTopicsRes.json()).topics, ['Pavement Preservation', 'Bridge Scour']);

  const remRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers/topics', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'remove', topic: 'Pavement Preservation' }),
  }), env);
  assert.equal(remRes.status, 200);
  const pubTopicsAfter = await handler.fetch(new Request('https://apwann.org/api/public/speak/topics'), env);
  assert.deepEqual((await pubTopicsAfter.json()).topics, ['Bridge Scour']);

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

  // POST /api/board/speakers/kit -> Square description, logistics email, valid RFC 5545 .ics
  const kitRes = await handler.fetch(new Request('https://apwann.org/api/board/speakers/kit', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ speakerId: 'SPK-101' }),
  }), env);
  assert.equal(kitRes.status, 200);
  const kit = await kitRes.json();
  assert.match(kit.squareDescription, /^Topic: Smart Signals\nSpeaker: Sam Speaker, PE \(NDOT\)\nPDH: 1\.0/);
  assert.equal(kit.logisticsEmail.to, 'sam.speaker@nv.gov');
  assert.match(kit.logisticsEmail.subject, /March Luncheon/);
  assert.match(kit.logisticsEmail.body, /Smart Signals/);
  assert.match(kit.ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
  assert.match(kit.ics, /BEGIN:VEVENT\r\n/);
  assert.match(kit.ics, /UID:SPK-101@apwann\.org\r\n/);
  assert.match(kit.ics, /DTSTART:20270318T183000Z\r\n/);
  assert.match(kit.ics, /DTEND:20270318T200000Z\r\n/);
  assert.match(kit.ics, /LOCATION:Atlantis Casino Resort\r\n/);
  assert.match(kit.ics, /END:VEVENT\r\nEND:VCALENDAR\r\n$/);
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
  assert.doesNotMatch(mail, /11:15/);

  assert.deepEqual(await moveSpeakersToEvents([{ id: 'JAN', start: '2027-01-21T19:30:00Z' }], env, deps), []);
  const events = [{ id: 'MAY', name: 'May Luncheon', start: '2027-05-20T18:30:00Z' }];
  assert.deepEqual(await moveSpeakersToEvents(events, env, deps), ['SPK-301']);
  assert.deepEqual([row()[SPK_C['Event ID']], row()[SPK_C['Event Name']], row()[SPK_C.Status]], ['MAY', 'May Luncheon', 'Scheduled']);
  assert.equal(headcount()[1][HC_C['Event ID']], 'MAY');
  assert.equal(JSON.parse(headcount()[1][HC_C['Adjustments JSON']])[0].email, 'may@nv.gov');
  assert.deepEqual(await moveSpeakersToEvents(events, env, deps), []);
});
