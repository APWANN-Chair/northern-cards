import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { HC_HEAD, SHEET_HEADCOUNT } from '../src/constants.js';
import {
  buildVenueEmail,
  dedupeComps,
  defaultHeadcountDueAt,
  getHeadcount,
  markHeadcountSent,
  saveHeadcount,
} from '../src/headcount.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-hc';

function createMemoryR2(initial = {}) {
  const bucket = new Map();
  for (const [k, v] of Object.entries(initial)) {
    bucket.set(k, v instanceof Uint8Array ? v : new TextEncoder().encode(String(v)));
  }
  return {
    bucket,
    async get(key) {
      if (!bucket.has(key)) return null;
      const bytes = bucket.get(key);
      return {
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
        async text() {
          return new TextDecoder().decode(bytes);
        },
        async json() {
          return JSON.parse(new TextDecoder().decode(bytes));
        },
      };
    },
  };
}

test('defaultHeadcountDueAt handles normal Thursdays, DST offsets, and US federal holidays (MLK Day 2027-01-18)', () => {
  // MLK Day 2027-01-18 (3rd Mon Jan) before 2027-01-21 Thursday -> shifts to Tuesday 2027-01-19 5:00 PM PST
  assert.equal(defaultHeadcountDueAt('2027-01-21'), '2027-01-19T17:00:00-08:00');

  // Normal PST Thursday 2026-12-17 -> Monday 2026-12-14 5:00 PM PST
  assert.equal(defaultHeadcountDueAt('2026-12-17'), '2026-12-14T17:00:00-08:00');

  // Normal PDT Thursday 2026-06-18 -> Monday 2026-06-15 5:00 PM PDT
  assert.equal(defaultHeadcountDueAt('2026-06-18'), '2026-06-15T17:00:00-07:00');

  // Memorial Day 2026-05-25 before 2026-05-28 -> shifts to Tuesday 2026-05-26 5:00 PM PDT
  assert.equal(defaultHeadcountDueAt('2026-05-28'), '2026-05-26T17:00:00-07:00');

  // Labor Day 2026-09-07 before 2026-09-10 -> shifts to Tuesday 2026-09-08 5:00 PM PDT
  assert.equal(defaultHeadcountDueAt('2026-09-10'), '2026-09-08T17:00:00-07:00');

  // Independence Day observed Mon 2027-07-05 before 2027-07-08 -> shifts to Tuesday 2027-07-06 5:00 PM PDT
  assert.equal(defaultHeadcountDueAt('2027-07-08'), '2027-07-06T17:00:00-07:00');

  // Presidents Day 2027-02-15 before 2027-02-18 -> shifts to Tuesday 2027-02-16 5:00 PM PST
  assert.equal(defaultHeadcountDueAt('2027-02-18'), '2027-02-16T17:00:00-08:00');

  // Juneteenth observed Mon 2028-06-19 before 2028-06-22 -> shifts to Tuesday 2028-06-20 5:00 PM PDT
  assert.equal(defaultHeadcountDueAt('2028-06-22'), '2028-06-20T17:00:00-07:00');
});

test('dedupeComps flags duplicate paid emails and prevents double-counting while preserving manual rows', () => {
  const paidAttendees = [
    { name: 'Doa Ross', email: 'Doa.Ross@tmwa.com', buyer: 'TMWA', qty: 1 },
    { name: 'Sponsor Person', email: 'guest@wilson.com', buyer: 'buyer@wilson.com', qty: 1 },
  ];

  const adjustments = [
    { id: 'speakers', label: 'Speakers', count: 2, emails: 'doa.ross@tmwa.com, second.speaker@unr.edu', dietary: 'Vegetarian' },
    { id: 'sponsors', label: 'Sponsor comps', count: 2, email: 'BUYER@wilson.com' },
    { id: 'buffer', label: 'Walk-in buffer', count: 3, dietary: '' },
  ];

  const res = dedupeComps(adjustments, paidAttendees);
  assert.deepEqual(res.duplicateEmails, ['doa.ross@tmwa.com', 'buyer@wilson.com']);
  assert.equal(res.rawCompCount, 7);
  // Speakers: 2 - 1 dupe = 1; Sponsors: 2 - 1 dupe = 1; Buffer: 3 (manual preserved) -> 5
  assert.equal(res.effectiveCompCount, 5);
  assert.equal(res.adjustments[0].effectiveCount, 1);
  assert.deepEqual(res.adjustments[0].duplicateEmails, ['doa.ross@tmwa.com']);
  assert.equal(res.adjustments[1].effectiveCount, 1);
  assert.equal(res.adjustments[2].effectiveCount, 3);
});

test('getHeadcount excludes OPEN carts and invoice orders, computes totals, and honors per-event headcountDueAt override', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`checkin!${SHEET_HEADCOUNT}`]: [
      HC_HEAD,
      ['EVT1', 'Jan Luncheon', '2027-01-21', '', 2, JSON.stringify([
        { id: 'speakers', label: 'Speakers', count: 2, email: 'paid.speaker@nv.gov', dietary: 'Gluten-free' },
        { id: 'buffer', label: 'Walk-in buffer', count: 3 },
      ]), 'Wireless lav mic', '', ''],
    ],
  });
  const env = {
    APWA_KV: kv,
    CHECKIN_SHEET_ID: 'checkin',
    VENUE_NAME: 'Atlantis Casino Resort',
    VENUE_EMAIL: 'catering@atlantis.example',
    VENUE_NOTES: 'Round tables of 8',
  };

  const eventVariationMap = new Map([['VAR_MEM', 'EVT1'], ['VAR_NON', 'EVT1']]);
  const events = [{
    id: 'EVT1',
    name: 'Jan Luncheon',
    date: '2027-01-21',
    headcountDueAt: '2027-01-19T16:00:00-08:00',
  }];
  const squareOrders = [
    {
      id: 'ORD_PAID_1',
      state: 'COMPLETED',
      created_at: '2027-01-10T10:00:00Z',
      total_money: { amount: 3500 },
      tenders: [{ status: 'COMPLETED' }],
      line_items: [{
        uid: 'LI1',
        catalog_object_id: 'VAR_MEM',
        variation_name: 'Member',
        quantity: '2',
        note: 'Attendee Name: Paid Speaker\nAdditional attendees: Guest Two\nEmail: paid.speaker@nv.gov\nDietary: Vegan',
      }],
    },
    {
      id: 'ORD_OPEN_CART',
      state: 'OPEN',
      total_money: { amount: 4500 },
      tenders: [],
      line_items: [{ uid: 'LI2', catalog_object_id: 'VAR_NON', variation_name: 'Non-Member', quantity: '4' }],
    },
    {
      id: 'ORD_INVOICE',
      state: 'COMPLETED',
      source: { name: 'Square Invoices' },
      metadata: { apwa_sponsor_id: 'sp_1' },
      total_money: { amount: 50000 },
      tenders: [{ status: 'COMPLETED' }],
      line_items: [{ uid: 'LI3', catalog_object_id: 'VAR_MEM', variation_name: 'Member', quantity: '2' }],
    },
  ];

  const hc = await getHeadcount('EVT1', env, { sheets, events, eventVariationMap, squareOrders });
  assert.equal(hc.paidSeats, 2);
  assert.deepEqual(hc.ticketBreakdown, { Member: 2 });
  assert.equal(hc.effectiveCompCount, 4); // 2-1 speaker + 3 buffer
  assert.equal(hc.finalTotal, 6);
  assert.equal(hc.revision, 2);
  assert.equal(hc.headcountDueAt, '2027-01-19T16:00:00-08:00');
  assert.deepEqual(hc.duplicateEmails, ['paid.speaker@nv.gov']);
  assert.equal(hc.dietaryList.length, 2);
  assert.equal(hc.venue.name, 'Atlantis Casino Resort');
  assert.equal(hc.venue.email, 'catering@atlantis.example');
  assert.equal(hc.venue.notes, 'Round tables of 8');
  assert.equal(hc.chairEmail, 'apwann.chair@gmail.com');
  assert.deepEqual(hc.paidEmails, ['paid.speaker@nv.gov']);
  assert.equal(await kv.get('headcount:EVT1') !== null, true);
});

test('saveHeadcount enforces optimistic revision (409 conflict) and invalidates KV cache', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
    'checkin!Attendees': [['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID']],
  });
  const env = { APWA_KV: kv, CHECKIN_SHEET_ID: 'checkin' };
  const rosterLock = new RosterLock({}, env, { sheets });
  const events = [{ id: 'EVT1', name: 'Jan Luncheon', date: '2027-01-21' }];

  // Initial read populates KV cache at revision 0
  const initial = await getHeadcount('EVT1', env, { sheets, events });
  assert.equal(initial.revision, 0);
  assert.equal(await kv.get('headcount:EVT1') !== null, true);

  // First save at expectedRevision: 0 succeeds -> revision 1 and invalidates KV
  const save1 = await saveHeadcount('EVT1', {
    expectedRevision: 0,
    adjustments: [{ id: 'buffer', label: 'Walk-in buffer', count: 4 }],
    notes: 'Podium + mic',
  }, 'kelly.dustin@ges-west.com', env, { sheets, rosterLock, events });
  assert.equal(save1.ok, true);
  assert.equal(save1.revision, 1);
  assert.equal(await kv.get('headcount:EVT1'), null);

  // Stale save with expectedRevision: 0 fails with 409 conflict
  const conflict = await saveHeadcount('EVT1', {
    expectedRevision: 0,
    adjustments: [{ id: 'buffer', label: 'Walk-in buffer', count: 10 }],
  }, 'randy.rice@redwoodmaterials.com', env, { sheets, rosterLock, events });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.currentRevision, 1);

  // Re-reading populates cache with revision 1; markHeadcountSent invalidates cache & records sentAt/sentBy
  const refreshed = await getHeadcount('EVT1', env, { sheets, events });
  assert.equal(refreshed.revision, 1);
  assert.equal(await kv.get('headcount:EVT1') !== null, true);

  const sentRes = await markHeadcountSent('EVT1', 'kelly.dustin@ges-west.com', env, {
    sheets,
    rosterLock,
    events,
    sentAt: '2027-01-19T23:42:00.000Z',
  });
  assert.equal(sentRes.ok, true);
  assert.equal(sentRes.sentBy, 'kelly.dustin@ges-west.com');
  assert.equal(sentRes.sentAt, '2027-01-19T23:42:00.000Z');
  assert.equal(await kv.get('headcount:EVT1'), null);
});

test('saveHeadcount auto-creates missing Headcount tab on very first write', async () => {
  const sheets = createMockSheets({
    'checkin!Attendees': [['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID']],
  });
  const env = { CHECKIN_SHEET_ID: 'checkin' };
  const rosterLock = new RosterLock({}, env, { sheets });
  const events = [{ id: 'EVT_NEW', name: 'Feb Luncheon', date: '2027-02-18' }];

  assert.equal(sheets.sheets.has(`checkin!${SHEET_HEADCOUNT}`), false);
  const res = await saveHeadcount('EVT_NEW', {
    expectedRevision: 0,
    adjustments: [{ id: 'buffer', label: 'Walk-in buffer', count: 2 }],
    notes: 'First write',
  }, 'treasurer@apwa.org', env, { sheets, rosterLock, events });

  assert.equal(res.ok, true);
  assert.equal(res.revision, 1);
  assert.equal(sheets.calls.some((c) => c.op === 'batchUpdateSpreadsheet'), true);
  const hcRows = sheets.sheets.get(`checkin!${SHEET_HEADCOUNT}`);
  assert.deepEqual(hcRows[0], HC_HEAD);
  assert.equal(hcRows[1][0], 'EVT_NEW');
});

test('buildVenueEmail keeps mailtoUrl strictly < 1800 chars even with 50 long dietary notes', () => {
  const dietaryList = Array.from({ length: 50 }, (_, i) => ({
    source: 'square',
    name: `Attendee Number ${i + 1} With Long Name`,
    note: `Severe allergy to shellfish, tree nuts, dairy, gluten, and sesame item #${i + 1}`,
  }));

  const email = buildVenueEmail({
    eventId: 'EVT1',
    eventName: 'APWA Northern Nevada January 2027 Luncheon',
    eventDate: '2027-01-21',
    paidSeats: 55,
    effectiveCompCount: 5,
    finalTotal: 60,
    ticketBreakdown: { Member: 40, 'Non-Member': 15 },
    adjustments: [{ id: 'buffer', label: 'Walk-in buffer', effectiveCount: 5 }],
    dietaryList,
    notes: 'Standard podium, wireless lav mic, projector screen, and extra vegetarian plates.',
    venue: {
      name: 'Atlantis Casino Resort Spa',
      email: 'banquets@atlantiscasino.example',
      notes: 'Set 8 rounds of 8.',
    },
  }, { CHAIR_EMAIL: 'randy.rice@redwoodmaterials.com' });

  assert.equal(email.to, 'banquets@atlantiscasino.example');
  assert.equal(email.cc, 'randy.rice@redwoodmaterials.com');
  assert.equal(email.fullText.includes('Attendee Number 50'), true);
  assert.equal(email.mailtoUrl.startsWith('mailto:banquets@atlantiscasino.example?'), true);
  assert.equal(email.mailtoUrl.length < 1800, true, `mailtoUrl length was ${email.mailtoUrl.length}`);
  assert.equal(email.mailtoUrl.includes('+'), false); // uses %20 instead of + for spaces
});

test('board API headcount & promo/draft routes enforce Access JWT, return 409 on conflict, and relay to GAS draft-email', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('hc-k1');
  const nowSec = 1_780_000_000;
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
    'checkin!Attendees': [
      ['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID'],
      [1, 'Jan Luncheon', '2027-01-21', 'Taylor Member', '', 1, 'Member', 'Vegetarian', '', 'taylor@nv.gov', '', '2027-01-10T10:00:00Z', '', '', '', 'o1-l1', 'EVT1'],
    ],
  });
  const r2 = createMemoryR2({
    'promo.json': JSON.stringify({ eventId: 'EVT1', caption: 'Join us Jan 21!', images: ['promo/jan-li.png'] }),
    'promo/jan-li.png': new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]),
  });

  const gasCalls = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url === 'https://apwann-chair.github.io/northern-cards/social/luncheon-EVT1-square.png') {
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 });
    }
    if (url === 'https://script.google.com/macros/s/MOCK_GAS/exec') {
      const payload = JSON.parse(init.body);
      gasCalls.push(payload);
      return new Response(JSON.stringify({ ok: true, draftId: 'draft-abc-123', updated: false, eventKey: payload.eventKey }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const env = {
    APWA_KV: kv,
    APWA_R2: r2,
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    CHECKIN_SHEET_ID: 'checkin',
    VENUE_NAME: 'Atlantis',
    VENUE_EMAIL: 'venue@example.com',
    CHAIR_EMAIL: 'chair@example.com',
    CHECKIN_URL: 'https://script.google.com/macros/s/MOCK_GAS/exec',
    DRAFT_API_KEY: 'super-secret-draft-key',
    CHAPTER_SOCIAL_EMAIL: 'social@apwa-nevada.example',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const events = [{ id: 'EVT1', name: 'Jan Luncheon', date: '2027-01-21' }];
  const handler = createHandler({ sheets, rosterLock, fetchImpl, events, nowMs: nowSec * 1000 });

  const jwt = await signRs256Jwt({
    aud: AUD,
    iss: `https://${TEAM_DOMAIN}`,
    email: 'Kelly.Dustin@ges-west.com',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'hc-k1' });
  const headers = { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' };

  // GET /api/board/headcount
  const getRes = await handler.fetch(new Request('https://apwann.org/api/board/headcount?eventId=EVT1', { headers }), env);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('Cache-Control'), 'private, no-store');
  const getData = await getRes.json();
  assert.equal(getData.paidSeats, 1);
  assert.equal(getData.finalTotal, 1);
  assert.equal(getData.revision, 0);
  assert.equal(getData.headcountDueAt, '2027-01-19T17:00:00-08:00');
  assert.equal(getData.chairEmail, 'chair@example.com');
  assert.deepEqual(getData.paidEmails, ['taylor@nv.gov']);
  assert.equal(getData.email.to, 'venue@example.com');

  // POST /api/board/headcount (save revision 0 -> 1)
  const postRes = await handler.fetch(new Request('https://apwann.org/api/board/headcount', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      eventId: 'EVT1',
      expectedRevision: 0,
      adjustments: [{ id: 'buffer', label: 'Buffer', count: 3 }],
      notes: 'AV ready',
    }),
  }), env);
  assert.equal(postRes.status, 200);
  const postData = await postRes.json();
  assert.equal(postData.revision, 1);
  assert.equal(postData.finalTotal, 4);

  // Stale POST -> 409
  const staleRes = await handler.fetch(new Request('https://apwann.org/api/board/headcount', {
    method: 'POST',
    headers,
    body: JSON.stringify({ eventId: 'EVT1', expectedRevision: 0, adjustments: [] }),
  }), env);
  assert.equal(staleRes.status, 409);

  // POST /api/board/headcount/sent stamps Access JWT email
  const sentRes = await handler.fetch(new Request('https://apwann.org/api/board/headcount/sent', {
    method: 'POST',
    headers,
    body: JSON.stringify({ eventId: 'EVT1' }),
  }), env);
  assert.equal(sentRes.status, 200);
  const sentBody = await sentRes.json();
  assert.equal(sentBody.sentBy, 'kelly.dustin@ges-west.com');
  assert.equal(Boolean(sentBody.sentAt), true);

  // What the venue was told is kept through later saves, on a tab made before those two columns existed too
  const post = (path, body) => handler.fetch(new Request('https://apwann.org/api/board/headcount' + path, { method: 'POST', headers, body: JSON.stringify({ eventId: 'EVT1', ...body }) }), env).then((r) => r.json());
  const hcTab = sheets.sheets.get(`${env.CHECKIN_SHEET_ID}!${SHEET_HEADCOUNT}`);
  hcTab[0] = hcTab[0].slice(0, 9);
  await post('/sent', { sentTotal: 4 });
  await post('', { adjustments: [{ id: 'buffer', label: 'Buffer', count: 5 }], notes: 'AV ready, podium' });
  const later = await (await handler.fetch(new Request('https://apwann.org/api/board/headcount?eventId=EVT1', { headers }), env)).json();
  assert.deepEqual([later.sentTotal, later.sentNotes, later.finalTotal, later.notes], [4, 'AV ready', 6, 'AV ready, podium']);
  assert.deepEqual(sheets.sheets.get(`${env.CHECKIN_SHEET_ID}!${SHEET_HEADCOUNT}`)[0].slice(9), ['Sent Total', 'Sent Notes']);

  // GET /api/board/promo reads promo.json from R2
  const promoRes = await handler.fetch(new Request('https://apwann.org/api/board/promo', { headers }), env);
  assert.equal(promoRes.status, 200);
  const promoBody = await promoRes.json();
  assert.equal(promoBody.promo.eventId, 'EVT1');

  // POST /api/board/promo/draft relays to GAS draft-email with R2 base64 PNG
  const draftRes = await handler.fetch(new Request('https://apwann.org/api/board/promo/draft', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      eventId: 'EVT1',
      subject: 'Jan Luncheon Promo Cards',
      caption: 'Register now at apwann.org/register!',
      r2Keys: ['promo/jan-li.png'],
    }),
  }), env);
  assert.equal(draftRes.status, 200);
  assert.deepEqual(await draftRes.json(), {
    ok: true,
    draftId: 'draft-abc-123',
    updated: false,
    eventKey: 'EVT1',
  });

  assert.equal(gasCalls.length, 1);
  assert.equal(gasCalls[0].op, 'draft-email');
  assert.equal(gasCalls[0].key, 'super-secret-draft-key');
  assert.equal(gasCalls[0].to, 'social@apwa-nevada.example');
  assert.equal(gasCalls[0].replyTo, 'kelly.dustin@ges-west.com');
  assert.equal(gasCalls[0].attachments.length, 1);
  assert.equal(gasCalls[0].attachments[0].filename, 'jan-li.png');
  assert.equal(gasCalls[0].attachments[0].mimeType, 'image/png');
  assert.equal(gasCalls[0].attachments[0].data, 'iVBORw0KGgoBAgME');

  // No chapter address and no R2: still drafted with To blank, and the pictures come from the published site
  const blankRes = await handler.fetch(new Request('https://apwann.org/api/board/promo/draft', {
    method: 'POST',
    headers,
    body: JSON.stringify({ subject: 'Jan Luncheon', caption: 'Hi', squareUrl: 'https://apwann.org/social/luncheon-EVT1-square.png' }),
  }), { ...env, CHAPTER_SOCIAL_EMAIL: '', APWA_R2: undefined });
  assert.equal(blankRes.status, 200);
  assert.equal((await blankRes.json()).needsTo, true);
  const blankCall = gasCalls.pop();
  assert.equal(blankCall.to, '');
  assert.deepEqual(blankCall.attachments.map((a) => a.filename), ['luncheon-EVT1-square.png']);

  // POST /api/board/promo/draft without r2Keys derives R2 keys from linkedinUrl / squareUrl (stripping R2_PUBLIC_BASE and leading '/')
  r2.bucket.set('social/jan-sq.png', new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]));
  const derivedDraftRes = await handler.fetch(new Request('https://apwann.org/api/board/promo/draft', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      eventId: 'EVT1',
      subject: 'Jan Luncheon Promo Derived',
      caption: 'See cards!',
      linkedinUrl: 'https://cdn.apwann.org/assets/promo/jan-li.png',
      squareUrl: '/social/jan-sq.png',
    }),
  }), { ...env, R2_PUBLIC_BASE: 'https://cdn.apwann.org/assets/' });
  assert.equal(derivedDraftRes.status, 200);
  assert.equal(gasCalls.length, 2);
  assert.equal(gasCalls[1].attachments.length, 2);
  assert.equal(gasCalls[1].attachments[0].filename, 'jan-li.png');
  assert.equal(gasCalls[1].attachments[1].filename, 'jan-sq.png');
});

test('a luncheon no longer on sale is counted from the Attendees tab, not as zero', async () => {
  const row = (name, type, diet, ev) => ['1', 'Dec', 'Thu, Dec 17', name, '', '1', type, diet, '', name.toLowerCase() + '@x.test', '', '12/4/2026', '', '', '', 'id-' + name, ev];
  const sheets = createMockSheets({ 'ck!Attendees': [['Reg #'], row('Ann', 'Member', 'Vegan', 'DEC'), row('Bo', 'Non Member', 'N/A', 'DEC'), row('Cy', 'Member', '', 'JAN')] });
  const env = { CHECKIN_SHEET_ID: 'ck', SQUARE_TOKEN: 't', APWA_KV: createMemoryKV() };
  const asked = [];
  const deps = { sheets, events: [{ id: 'JAN', name: 'Jan' }], eventVariationMap: { VAR: 'JAN' }, fetchImpl: async (url) => { asked.push(String(url)); return Response.json({ locations: [] }); } };
  const dec = await getHeadcount('DEC', env, deps);
  assert.equal(dec.paidSeats, 2);
  assert.deepEqual(dec.ticketBreakdown, { Member: 1, 'Non Member': 1 });
  assert.deepEqual(dec.dietaryList, [{ source: 'square', name: 'Ann', note: 'Vegan' }]);
  assert.equal(asked.length, 0);
  assert.equal((await getHeadcount('JAN', env, deps)).paidSeats, 0, 'one on sale still comes from Square');
  assert.ok(asked.length > 0);
});

test('buildVenueEmail greets the venue contact by first name', () => {
  const mail = buildVenueEmail({ eventName: 'Jan Luncheon', finalTotal: 66 }, { VENUE_EMAIL: 'v@x.test', VENUE_CONTACT: 'Pat Doe', VENUE_NAME: 'Hall' });
  assert.equal(mail.to, 'v@x.test');
  assert.match(mail.fullText, /^Hello Pat,/);
  assert.match(mail.fullText, /HEADCOUNT: 66\nTables: 9 tables of 8 \(72 seats, 6 open\)/);
});
