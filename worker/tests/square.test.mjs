import assert from 'node:assert/strict';
import test from 'node:test';
import { RosterLock } from '../src/roster-lock.js';
import {
  handleSquareWebhook,
  isPaidTicketOrder,
  reconcileSquare,
  resolveEventsAndVariations,
  verifySquareSignature,
} from '../src/square.js';
import { createMemoryKV, createMockSheets, signSquareHmac } from './helpers.mjs';

const WEBHOOK_URL = 'https://apwann.org/api/webhooks/square';
const SIG_KEY = 'sq-wh-secret-key';
const EVENT_ID = 'ETOXZ2QXSDJ4REM7QDIOETGO';
const VARIATION_MAP = new Map([['VAR_MEMBER', EVENT_ID], ['VAR_NONMEMBER', EVENT_ID]]);
const EVENTS = [{
  id: EVENT_ID,
  name: 'APWA Northern Nevada January 2027 Luncheon',
  when: 'Thu, Jan 21 · 11:30 AM – 1:15 PM',
  start: '2027-01-21T19:30:00.000Z',
  end: '2027-01-21T21:15:00.000Z',
}];

function makeSignedRequest(payloadObj, sigOverride) {
  const rawBody = JSON.stringify(payloadObj);
  return async () => {
    const sig = sigOverride !== undefined
      ? sigOverride
      : await signSquareHmac(WEBHOOK_URL, rawBody, SIG_KEY);
    return new Request(WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-square-hmacsha256-signature': sig,
      },
      body: rawBody,
    });
  };
}

test('verifySquareSignature validates HMAC-SHA256 signatures and rejects invalid ones', async () => {
  const body = JSON.stringify({ event_id: 'evt-1', type: 'order.created' });
  const validSig = await signSquareHmac(WEBHOOK_URL, body, SIG_KEY);
  assert.equal(await verifySquareSignature(body, validSig, WEBHOOK_URL, SIG_KEY), true);
  assert.equal(await verifySquareSignature(body, 'invalid-sig', WEBHOOK_URL, SIG_KEY), false);
  assert.equal(await verifySquareSignature(`${body} `, validSig, WEBHOOK_URL, SIG_KEY), false);
  assert.equal(await verifySquareSignature(body, '', WEBHOOK_URL, SIG_KEY), false);
});

test('isPaidTicketOrder admits paid/completed and $0 comp orders, excludes OPEN carts and invoice orders', () => {
  const paidCompleted = {
    id: 'ord-1',
    state: 'COMPLETED',
    total_money: { amount: 3500, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }],
    tenders: [{ status: 'COMPLETED', created_at: '2027-01-10T10:00:00Z' }],
  };
  assert.equal(isPaidTicketOrder(paidCompleted, VARIATION_MAP), true);

  const openWithCapturedTender = {
    id: 'ord-2',
    state: 'OPEN',
    total_money: { amount: 3500, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }],
    tenders: [{ status: 'COMPLETED' }],
  };
  assert.equal(isPaidTicketOrder(openWithCapturedTender, VARIATION_MAP), true);

  const zeroComp = {
    id: 'ord-comp',
    state: 'OPEN',
    total_money: { amount: 0, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }],
  };
  assert.equal(isPaidTicketOrder(zeroComp, VARIATION_MAP), true);

  const unpaidOpenCart = {
    id: 'ord-cart',
    state: 'OPEN',
    total_money: { amount: 3500, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }],
    tenders: [],
  };
  assert.equal(isPaidTicketOrder(unpaidOpenCart, VARIATION_MAP), false);

  const invoiceSourceOrder = {
    id: 'ord-inv-1',
    state: 'COMPLETED',
    source: { name: 'Square Invoices' },
    total_money: { amount: 50000, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }],
    tenders: [{ status: 'COMPLETED' }],
  };
  assert.equal(isPaidTicketOrder(invoiceSourceOrder, VARIATION_MAP), false);

  const sponsorMetaOrder = {
    id: 'ord-inv-2',
    state: 'COMPLETED',
    metadata: { apwa_sponsor_id: 'sp_123456' },
    total_money: { amount: 50000, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }],
    tenders: [{ status: 'COMPLETED' }],
  };
  assert.equal(isPaidTicketOrder(sponsorMetaOrder, VARIATION_MAP), false);

  const nonEventOrder = {
    id: 'ord-other',
    state: 'COMPLETED',
    total_money: { amount: 50000, currency: 'USD' },
    line_items: [{ uid: 'li1', catalog_object_id: 'VAR_SPONSORSHIP', quantity: '1' }],
    tenders: [{ status: 'COMPLETED' }],
  };
  assert.equal(isPaidTicketOrder(nonEventOrder, VARIATION_MAP), false);
});

test('handleSquareWebhook deduplicates event_id, rejects stale versions, and processes via ctx.waitUntil', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'checkin!Attendees': [['Reg #', 'Event']],
    'checkin!Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
  });
  const env = {
    APWA_KV: kv,
    SQUARE_WEBHOOK_URL: WEBHOOK_URL,
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY,
    SQUARE_TOKEN: 'sq-tok',
    CHECKIN_SHEET_ID: 'checkin',
  };
  const rosterLock = new RosterLock({}, env, { sheets });

  let squareFetchCount = 0;
  const fetchImpl = async (url) => {
    if (url.includes('/orders/ORDER_1001')) {
      squareFetchCount++;
      return new Response(JSON.stringify({
        order: {
          id: 'ORDER_1001',
          state: 'COMPLETED',
          created_at: '2027-01-10T18:00:00Z',
          total_money: { amount: 3500, currency: 'USD' },
          tenders: [{ status: 'COMPLETED', created_at: '2027-01-10T18:00:05Z' }],
          line_items: [{
            uid: 'LINE1',
            catalog_object_id: 'VAR_MEMBER',
            variation_name: 'Member',
            quantity: '2',
            note: 'Attendee Name: Jane Doe\nAdditional attendees: John Doe\nEmail: jane@city.gov\nDietary: Vegetarian',
          }],
        },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const deps = { fetchImpl, rosterLock, events: EVENTS, eventVariationMap: VARIATION_MAP };

  // 1. Invalid signature -> 401
  const badReq = await makeSignedRequest({ event_id: 'evt-bad' }, 'bad-sig')();
  const badRes = await handleSquareWebhook(badReq, env, ctx, deps);
  assert.equal(badRes.status, 401);

  // 2. Valid v2 webhook -> immediate 200 + waitUntil async seat split into Sheets & KV
  const reqV2 = await makeSignedRequest({
    event_id: 'evt-v2',
    type: 'order.updated',
    created_at: '2027-01-10T18:01:00Z',
    data: {
      object: {
        order_updated: { order_id: 'ORDER_1001', version: 2, updated_at: '2027-01-10T18:01:00Z' },
      },
    },
  })();
  const resV2 = await handleSquareWebhook(reqV2, env, ctx, deps);
  assert.equal(resV2.status, 200);
  const bodyV2 = await resV2.json();
  assert.equal(bodyV2.accepted, true);
  assert.equal(pending.length, 1);

  await Promise.all(pending);
  assert.equal(squareFetchCount, 1);
  const attRows = sheets.sheets.get('checkin!Attendees');
  assert.equal(attRows.length, 3); // header + 2 split seats
  assert.equal(attRows[1][3], 'Jane Doe');
  assert.equal(attRows[2][3], 'John Doe');

  // 3. Duplicate event_id -> 200 { duplicate: true }, no extra Square fetch
  const reqDup = await makeSignedRequest({
    event_id: 'evt-v2',
    type: 'order.updated',
    data: { object: { order_updated: { order_id: 'ORDER_1001', version: 2 } } },
  })();
  const resDup = await handleSquareWebhook(reqDup, env, ctx, deps);
  assert.equal((await resDup.json()).duplicate, true);
  assert.equal(squareFetchCount, 1);

  // 4. Out-of-order v1 event -> 200 { stale: true }, rejected
  const reqStale = await makeSignedRequest({
    event_id: 'evt-v1-late',
    type: 'order.created',
    created_at: '2027-01-10T18:00:00Z',
    data: {
      object: {
        order_created: { order_id: 'ORDER_1001', version: 1, updated_at: '2027-01-10T18:00:00Z' },
      },
    },
  })();
  const resStale = await handleSquareWebhook(reqStale, env, ctx, deps);
  assert.equal((await resStale.json()).stale, true);
  assert.equal(squareFetchCount, 1);
});

test('handleSquareWebhook invoice.payment_made marks Sponsor Paid by immutable Sponsor ID', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'sponsors!Sponsors': [
      ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID'],
      ['2027-01-02T10:00:00Z', 'Acme Civil', 'Pat Lee', 'pat@acme.com', '', 'Jan Luncheon', EVENT_ID, 'Confirmed', '', '', '', '', 'sp_immutable_99|inv_sq_555'],
    ],
  });
  const env = {
    APWA_KV: kv,
    SQUARE_WEBHOOK_URL: WEBHOOK_URL,
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY,
    SPONSORS_SHEET_ID: 'sponsors',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };

  const req = await makeSignedRequest({
    event_id: 'evt-inv-paid',
    type: 'invoice.payment_made',
    data: {
      object: {
        invoice: {
          id: 'inv_sq_555',
          version: 3,
          updated_at: '2027-01-12T09:00:00Z',
          status: 'PAID',
          metadata: { apwa_sponsor_id: 'sp_immutable_99' },
          payment_requests: [{ total_completed_amount_money: { amount: 50000, currency: 'USD' } }],
        },
      },
    },
  })();

  const res = await handleSquareWebhook(req, env, ctx, { rosterLock });
  assert.equal(res.status, 200);
  await Promise.all(pending);

  const row = sheets.sheets.get('sponsors!Sponsors')[1];
  assert.equal(row[7], 'Paid');
  assert.equal(row[8], 500);
  assert.match(row[10], /Square Invoice paid/);
});

test('handleSquareWebhook invoice.payment_made finds the sponsor by Invoice ID when the invoice names none', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'sponsors!Sponsors': [
      ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID', 'Invoice ID'],
      ['2027-01-02T10:00:00Z', 'Acme Civil', 'Pat Lee', 'pat@acme.com', '', 'Jan Luncheon', EVENT_ID, 'Confirmed', '', '', '', '', 'SP-1', 'inv_sq_555'],
    ],
  });
  const env = {
    APWA_KV: kv,
    SQUARE_WEBHOOK_URL: WEBHOOK_URL,
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY,
    SPONSORS_SHEET_ID: 'sponsors',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };

  const req = await makeSignedRequest({
    event_id: 'evt-inv-paid-2',
    type: 'invoice.payment_made',
    data: {
      object: {
        invoice: {
          id: 'inv_sq_555',
          version: 3,
          updated_at: '2027-01-12T09:00:00Z',
          status: 'PAID',
          payment_requests: [{ total_completed_amount_money: { amount: 50000, currency: 'USD' } }],
        },
      },
    },
  })();

  const res = await handleSquareWebhook(req, env, ctx, { rosterLock });
  assert.equal(res.status, 200);
  await Promise.all(pending);

  const row = sheets.sheets.get('sponsors!Sponsors')[1];
  assert.equal(row[7], 'Paid');
  assert.equal(row[8], 500);
  assert.match(row[10], /Square Invoice paid/);
});

test('reconcileSquare filters OPEN carts & invoice orders and heals dirty partial webhook failures', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'checkin!Attendees': [['Reg #', 'Event']],
    'checkin!Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
    'sponsors!Sponsors': [
      ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID'],
      ['2027-01-02T10:00:00Z', 'Sierra Geo', 'Sam', 'sam@sierra.com', '', 'Jan Luncheon', EVENT_ID, 'Confirmed', '', '', '', '', 'sp_heal_42'],
    ],
  });
  const env = {
    APWA_KV: kv,
    SQUARE_TOKEN: 'sq-tok',
    CHECKIN_SHEET_ID: 'checkin',
    SPONSORS_SHEET_ID: 'sponsors',
  };
  const rosterLock = new RosterLock({}, env, { sheets });

  // Simulate a partial failure left behind in KV from an earlier invoice webhook
  await kv.put('sq:dirty:invoice:inv_heal_42', JSON.stringify({
    payload: {
      event_id: 'evt-failed-inv',
      type: 'invoice.payment_made',
      data: {
        object: {
          invoice: {
            id: 'inv_heal_42',
            status: 'PAID',
            metadata: { apwa_sponsor_id: 'sp_heal_42' },
            payment_requests: [{ total_completed_amount_money: { amount: 75000 } }],
          },
        },
      },
    },
  }));

  const fetchImpl = async (url) => {
    if (url.endsWith('/locations')) {
      return new Response(JSON.stringify({ locations: [{ id: 'LOC_1' }] }), { status: 200 });
    }
    if (url.endsWith('/orders/search')) {
      return new Response(JSON.stringify({
        orders: [
          {
            id: 'ORD_PAID_1',
            state: 'COMPLETED',
            created_at: '2027-01-05T12:00:00Z',
            total_money: { amount: 3500 },
            tenders: [{ status: 'COMPLETED', created_at: '2027-01-05T12:00:02Z' }],
            line_items: [{ uid: 'L1', catalog_object_id: 'VAR_MEMBER', quantity: '1', note: 'Attendee Name: Paid Person\nEmail: paid@nv.gov' }],
          },
          {
            id: 'ORD_COMP_1',
            state: 'OPEN',
            created_at: '2027-01-06T12:00:00Z',
            total_money: { amount: 0 },
            line_items: [{ uid: 'L2', catalog_object_id: 'VAR_MEMBER', quantity: '1', note: 'Attendee Name: Comp Speaker\nEmail: comp@nv.gov' }],
          },
          {
            id: 'ORD_CART_UNPAID',
            state: 'OPEN',
            created_at: '2027-01-07T12:00:00Z',
            total_money: { amount: 3500 },
            tenders: [],
            line_items: [{ uid: 'L3', catalog_object_id: 'VAR_MEMBER', quantity: '1', note: 'Attendee Name: Abandoned Cart' }],
          },
          {
            id: 'ORD_SPONSOR_INV',
            state: 'COMPLETED',
            source: { name: 'Square Invoices' },
            metadata: { apwa_sponsor_id: 'sp_heal_42' },
            total_money: { amount: 75000 },
            tenders: [{ status: 'COMPLETED' }],
            line_items: [{ uid: 'L4', catalog_object_id: 'VAR_MEMBER', quantity: '1', note: 'Attendee Name: Should Exclude' }],
          },
        ],
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const summary = await reconcileSquare(env, {
    fetchImpl,
    rosterLock,
    events: EVENTS,
    eventVariationMap: VARIATION_MAP,
  });

  assert.equal(summary.ordersScanned, 4);
  assert.equal(summary.admittedOrders, 2);
  assert.equal(summary.excludedOrders, 2);
  assert.equal(summary.healedDirty, 1);

  const attendees = sheets.sheets.get('checkin!Attendees');
  assert.equal(attendees.length, 3); // Header + Paid Person + Comp Speaker
  assert.deepEqual(attendees.slice(1).map((r) => r[3]), ['Paid Person', 'Comp Speaker']);

  const sponsorRow = sheets.sheets.get('sponsors!Sponsors')[1];
  assert.equal(sponsorRow[7], 'Paid');
  assert.equal(sponsorRow[8], 750);
  assert.equal(await kv.get('sq:dirty:invoice:inv_heal_42'), null);
});

test('RosterLock serializes concurrent writes without overlapping', async () => {
  const activeOps = { count: 0, maxObserved: 0, timeline: [] };
  const delaySheets = createMockSheets({
    'checkin!Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
    'checkin!Attendees': [['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID']],
  });
  const origGet = delaySheets.getValues.bind(delaySheets);
  const origWrite = delaySheets.batchClearAndWrite.bind(delaySheets);

  delaySheets.getValues = async (...args) => {
    await new Promise((r) => setTimeout(r, 10));
    return origGet(...args);
  };
  delaySheets.batchClearAndWrite = async (...args) => {
    await new Promise((r) => setTimeout(r, 10));
    return origWrite(...args);
  };

  const lock = new RosterLock({}, { CHECKIN_SHEET_ID: 'checkin' }, { sheets: delaySheets });
  const origDispatch = lock.dispatch.bind(lock);
  lock.dispatch = async (op, payload) => {
    const id = payload.changes?.[0]?.id;
    activeOps.count++;
    activeOps.maxObserved = Math.max(activeOps.maxObserved, activeOps.count);
    activeOps.timeline.push(`start:${id}`);
    try {
      return await origDispatch(op, payload);
    } finally {
      activeOps.timeline.push(`end:${id}`);
      activeOps.count--;
    }
  };

  const reqs = ['att-1', 'att-2', 'att-3'].map((id) => lock.fetch(new Request('https://roster-lock/checkin-set', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      op: 'checkin-set',
      event: EVENT_ID,
      changes: [{ event: EVENT_ID, id, name: id, in: true, by: 'chair@apwann.org', at: '2027-01-21T19:00:00Z' }],
    }),
  })));

  const responses = await Promise.all(reqs);
  assert.equal(responses.every((r) => r.status === 200), true);
  assert.equal(activeOps.maxObserved, 1);
  assert.deepEqual(activeOps.timeline, [
    'start:att-1', 'end:att-1',
    'start:att-2', 'end:att-2',
    'start:att-3', 'end:att-3',
  ]);
  assert.equal(delaySheets.sheets.get('checkin!Check-ins').length, 4); // header + all 3 checkins preserved
});

test('resolveEventsAndVariations and reconcileSquare seed roster:events from EVENTS_JSON_URL when KV is empty', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'checkin!Attendees': [['Reg #', 'Event']],
    'checkin!Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
  });
  const env = {
    APWA_KV: kv,
    EVENTS_JSON_URL: 'https://example.test/events.json',
    SQUARE_TOKEN: 'sq-tok',
    CHECKIN_SHEET_ID: 'checkin',
  };
  const rosterLock = new RosterLock({}, env, { sheets });

  const fetchedUrls = [];
  const fetchImpl = async (url) => {
    fetchedUrls.push(url);
    if (url === 'https://example.test/events.json') {
      return new Response(JSON.stringify(EVENTS), { status: 200 });
    }
    if (url.includes(`/catalog/object/${EVENT_ID}`)) {
      return new Response(JSON.stringify({
        object: { item_data: { variations: [{ id: 'VAR_MEMBER' }] } },
      }), { status: 200 });
    }
    if (url.endsWith('/locations')) {
      return new Response(JSON.stringify({ locations: [{ id: 'LOC_1' }] }), { status: 200 });
    }
    if (url.endsWith('/orders/search')) {
      return new Response(JSON.stringify({
        orders: [{
          id: 'ORD_SEED_1',
          state: 'COMPLETED',
          created_at: '2027-01-05T12:00:00Z',
          total_money: { amount: 3500 },
          tenders: [{ status: 'COMPLETED', created_at: '2027-01-05T12:00:02Z' }],
          line_items: [{ uid: 'L1', catalog_object_id: 'VAR_MEMBER', quantity: '1', note: 'Attendee Name: Seeded Guest\nEmail: seed@nv.gov' }],
        }],
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  // Start with empty roster:events in KV -> resolveEventsAndVariations seeds KV
  await kv.put('roster:events', JSON.stringify([]));
  const resolved = await resolveEventsAndVariations(env, { fetchImpl });
  assert.equal(resolved.events.length, 1);
  assert.equal(resolved.events[0].id, EVENT_ID);
  assert.equal(resolved.eventVariationMap.get('VAR_MEMBER'), EVENT_ID);
  assert.equal(fetchedUrls.includes('https://example.test/events.json'), true);

  const seededInKv = await kv.get('roster:events', 'json');
  assert.equal(seededInKv.length, 1);
  assert.equal(seededInKv[0].id, EVENT_ID);

  // Clear KV completely and run reconcileSquare without deps.events -> seeds KV and writes attendee
  await kv.delete('roster:events');
  await kv.delete('square:variation_map');
  const summary = await reconcileSquare(env, { fetchImpl, rosterLock });
  assert.equal(summary.events, 1);
  assert.equal(summary.admittedOrders, 1);
  assert.equal((await kv.get('roster:events', 'json')).length, 1);
  assert.equal(sheets.sheets.get('checkin!Attendees')[1][3], 'Seeded Guest');
});

test('handleSquareWebhook scopes sq:ver by resource type so payment.updated v1 after order.updated v5 is not rejected as stale', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'checkin!Attendees': [['Reg #', 'Event']],
    'checkin!Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
  });
  const env = {
    APWA_KV: kv,
    SQUARE_WEBHOOK_URL: WEBHOOK_URL,
    SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY,
    SQUARE_TOKEN: 'sq-tok',
    CHECKIN_SHEET_ID: 'checkin',
  };
  const rosterLock = new RosterLock({}, env, { sheets });

  let orderFetchCount = 0;
  const fetchImpl = async (url) => {
    if (url.includes('/orders/ORDER_555')) {
      orderFetchCount++;
      return new Response(JSON.stringify({
        order: {
          id: 'ORDER_555',
          state: 'COMPLETED',
          created_at: '2027-01-10T18:00:00Z',
          total_money: { amount: 3500, currency: 'USD' },
          tenders: [{ status: 'COMPLETED', created_at: '2027-01-10T18:00:05Z' }],
          line_items: [{
            uid: 'LINE1',
            catalog_object_id: 'VAR_MEMBER',
            variation_name: 'Member',
            quantity: '1',
            note: 'Attendee Name: Pay Webhook User\nEmail: pay@city.gov',
          }],
        },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const deps = { fetchImpl, rosterLock, events: EVENTS, eventVariationMap: VARIATION_MAP };

  // 1. order.updated v5 arrives first
  const orderReq = await makeSignedRequest({
    event_id: 'evt-ord-v5',
    type: 'order.updated',
    created_at: '2027-01-10T18:05:00Z',
    data: {
      object: {
        order_updated: { order_id: 'ORDER_555', version: 5, updated_at: '2027-01-10T18:05:00Z' },
      },
    },
  })();
  const orderRes = await handleSquareWebhook(orderReq, env, ctx, deps);
  assert.equal(orderRes.status, 200);
  assert.equal((await orderRes.json()).accepted, true);

  // 2. payment.updated v1 for the same order arrives next -> must NOT be treated as stale
  const payReq = await makeSignedRequest({
    event_id: 'evt-pay-v1',
    type: 'payment.updated',
    created_at: '2027-01-10T18:06:00Z',
    data: {
      object: {
        payment: { id: 'PAY_999', order_id: 'ORDER_555', version: 1, updated_at: '2027-01-10T18:06:00Z' },
      },
    },
  })();
  const payRes = await handleSquareWebhook(payReq, env, ctx, deps);
  assert.equal(payRes.status, 200);
  const payBody = await payRes.json();
  assert.equal(payBody.stale, undefined);
  assert.equal(payBody.accepted, true);

  await Promise.all(pending);
  assert.equal(orderFetchCount, 2);
  assert.equal((await kv.get('sq:ver:order:ORDER_555', 'json')).version, 5);
  assert.equal((await kv.get('sq:ver:payment:PAY_999', 'json')).version, 1);

  // 3. Stale order.updated v4 still rejected because order version remained 5
  const staleOrderReq = await makeSignedRequest({
    event_id: 'evt-ord-v4',
    type: 'order.updated',
    created_at: '2027-01-10T18:04:00Z',
    data: {
      object: {
        order_updated: { order_id: 'ORDER_555', version: 4, updated_at: '2027-01-10T18:04:00Z' },
      },
    },
  })();
  const staleOrderRes = await handleSquareWebhook(staleOrderReq, env, ctx, deps);
  assert.equal((await staleOrderRes.json()).stale, true);
  assert.equal(orderFetchCount, 2);
});

const JSON_OK = (data) => new Response(JSON.stringify(data), { status: 200 });
const FEB = { id: 'EVENT_FEB', name: 'February 2027 Luncheon', when: 'Thu, Feb 18', start: '2027-02-18T19:30:00.000Z', end: '2027-02-18T21:15:00.000Z' };

test('a luncheon newly listed on the site joins the sync, an item Square no longer has is skipped, and an ended one is left alone', async () => {
  const kv = createMemoryKV();
  await kv.put('roster:events', JSON.stringify([{ id: 'EVENT_DEC', name: 'December' }]));
  await kv.put('square:variation_map', JSON.stringify({ VAR_DEC: 'EVENT_DEC', VAR_MEMBER: EVENT_ID }));
  const sheets = createMockSheets({ 'checkin!Attendees': [['Reg #', 'Event']] });
  const env = { APWA_KV: kv, EVENTS_JSON_URL: 'https://example.test/events.json', SQUARE_TOKEN: 'sq-tok', CHECKIN_SHEET_ID: 'checkin' };
  const rosterLock = new RosterLock({}, env, { sheets });
  const line = (v, n) => ({ uid: 'L1', catalog_object_id: v, quantity: '1', note: `Attendee Name: ${n}` });
  const order = (id, v, n) => ({ id, state: 'COMPLETED', created_at: '2027-01-05T12:00:00Z', total_money: { amount: 3500 }, line_items: [line(v, n)] });
  const fetchImpl = async (url) => {
    if (url === 'https://example.test/events.json') return JSON_OK([...EVENTS, FEB, { id: 'EVENT_GONE', name: 'Deleted in Square' }]);
    if (url.includes('/catalog/object/EVENT_FEB')) return JSON_OK({ object: { item_data: { variations: [{ id: 'VAR_FEB' }] } } });
    if (url.endsWith('/locations')) return JSON_OK({ locations: [{ id: 'LOC_1' }] });
    if (url.endsWith('/orders/search')) {
      return JSON_OK({ orders: [order('ORDER_JAN1', 'VAR_MEMBER', 'Jan Guest'), order('ORDER_FEB1', 'VAR_FEB', 'Feb Guest'), order('ORDER_DEC1', 'VAR_DEC', 'Dec Guest')] });
    }
    return new Response('{}', { status: 404 });
  };
  const summary = await reconcileSquare(env, { fetchImpl, rosterLock });
  assert.equal(summary.ok, true);
  assert.deepEqual(sheets.sheets.get('checkin!Attendees').slice(1).map((r) => r[3]), ['Jan Guest', 'Feb Guest'], 'the archived December row does not come back');
  assert.ok((await kv.get('roster:events', 'json')).some((e) => e.id === 'EVENT_FEB'));
});

test('the saved luncheon list is used only when the site cannot be read', async () => {
  const kv = createMemoryKV();
  await kv.put('roster:events', JSON.stringify(EVENTS));
  const env = { APWA_KV: kv, EVENTS_JSON_URL: 'https://example.test/events.json' };
  const down = await resolveEventsAndVariations(env, { eventVariationMap: VARIATION_MAP, fetchImpl: async () => new Response('', { status: 503 }) });
  assert.deepEqual(down.events.map((e) => e.id), [EVENT_ID]);
  await kv.put('roster:events', JSON.stringify([{ ...EVENTS[0], start: '2020-01-16T19:30:00Z', end: '2020-01-16T21:15:00Z' }]));
  const none = await resolveEventsAndVariations(env, { eventVariationMap: VARIATION_MAP, fetchImpl: async () => JSON_OK([]) });
  assert.deepEqual(none.events, [], 'nothing listed and nothing still to come means nothing to sync');
});

test('Square trouble other than a missing item still stops the sync', async () => {
  const env = { APWA_KV: createMemoryKV(), SQUARE_TOKEN: 'sq-tok' };
  await assert.rejects(resolveEventsAndVariations(env, { events: EVENTS, fetchImpl: async () => new Response('{}', { status: 500 }) }), /returned 500/);
});

const paidInvoice = (id, sponsor) => ({ event_id: `evt-${id}`, type: 'invoice.payment_made', data: { object: { invoice: {
  id, version: 3, updated_at: '2027-01-12T09:00:00Z', status: 'PAID', metadata: { apwa_sponsor_id: sponsor },
  payment_requests: [{ total_completed_amount_money: { amount: 40000 } }] } } } });

test('a payment that could not be saved is kept and saved by the next hourly sync', async () => {
  const kv = createMemoryKV();
  const env = { APWA_KV: kv, SQUARE_WEBHOOK_URL: WEBHOOK_URL, SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY, SQUARE_TOKEN: 'sq-tok' };
  let down = true;
  const saved = [];
  const rosterLock = { dispatch: async (op, p) => {
    if (down) return { ok: false, error: 'Sheets API error: HTTP 503' };
    if (op === 'sponsor-status') saved.push(p.sponsorId);
    return { ok: true };
  } };
  const req = await makeSignedRequest(paidInvoice('inv_1', 'sp_1'))();
  await handleSquareWebhook(req, env, null, { rosterLock });
  assert.match((await kv.get('sq:dirty:invoice:inv_1', 'json')).error, /503/);

  const fetchImpl = async (url) => (url.endsWith('/locations') ? JSON_OK({ locations: [{ id: 'L' }] }) : JSON_OK({ orders: [] }));
  const deps = { rosterLock, fetchImpl, events: EVENTS, eventVariationMap: VARIATION_MAP };
  await assert.rejects(reconcileSquare(env, deps), /503/, 'a sync that saved nothing does not count as done');
  assert.equal(await kv.get('reconcile:last'), null);

  down = false;
  await reconcileSquare(env, deps);
  assert.deepEqual(saved, ['sp_1']);
  assert.equal(await kv.get('sq:dirty:invoice:inv_1'), null);
});

test('a paid invoice that belongs to no sponsor is dropped, and one that fails does not hold up the others', async () => {
  const kv = createMemoryKV();
  const env = { APWA_KV: kv, SQUARE_TOKEN: 'sq-tok' };
  for (const [id, sp] of [['inv_a', 'none'], ['inv_b', 'bad'], ['inv_c', 'good']]) {
    await kv.put(`sq:dirty:invoice:${id}`, JSON.stringify({ payload: paidInvoice(id, sp) }));
  }
  const rosterLock = { dispatch: async (op, p) => ({
    none: { ok: false, status: 404, error: 'missing' }, bad: { ok: false, status: 500, error: 'quota' },
  }[p.sponsorId] || { ok: true }) };
  const fetchImpl = async (url) => (url.endsWith('/locations') ? JSON_OK({ locations: [{ id: 'L' }] }) : JSON_OK({ orders: [] }));
  const summary = await reconcileSquare(env, { rosterLock, fetchImpl, events: EVENTS, eventVariationMap: VARIATION_MAP });
  assert.equal(summary.healedDirty, 2);
  assert.deepEqual((await kv.list({ prefix: 'sq:dirty:' })).keys.map((k) => k.name), ['sq:dirty:invoice:inv_b']);
});

test('attendees are kept when Square no longer has the luncheon item, from the hourly sync and from a webhook', async () => {
  const kv = createMemoryKV();
  const rows = [{ id: 'ORDERXYZ-L1', name: 'Jane' }];
  await kv.put(`roster:${EVENT_ID}`, JSON.stringify({ id: EVENT_ID, rows }));
  const env = { APWA_KV: kv, SQUARE_TOKEN: 'sq-tok', SQUARE_WEBHOOK_URL: WEBHOOK_URL, SQUARE_WEBHOOK_SIGNATURE_KEY: SIG_KEY };
  const order = { id: 'ORDERXYZ', state: 'COMPLETED', created_at: '2027-01-05T12:00:00Z', total_money: { amount: 3500 }, line_items: [{ uid: 'L1', catalog_object_id: 'VAR_MEMBER', quantity: '1' }] };
  const fetchImpl = async (url) => {
    if (url.endsWith('/locations')) return JSON_OK({ locations: [{ id: 'L' }] });
    if (url.endsWith('/orders/search')) return JSON_OK({ orders: [order] });
    if (url.includes('/orders/')) return JSON_OK({ order });
    return new Response('{}', { status: 404 });
  };
  const saved = [];
  const rosterLock = { dispatch: async (op, p) => { saved.push([op, p]); return { ok: true }; } };
  assert.equal((await reconcileSquare(env, { events: EVENTS, fetchImpl, rosterLock })).ok, true);
  const hook = await makeSignedRequest({ event_id: 'e1', type: 'order.updated', data: { object: { order_updated: { order_id: 'ORDERXYZ', version: 2 } } } })();
  await handleSquareWebhook(hook, env, null, { events: EVENTS, fetchImpl, rosterLock });
  assert.deepEqual(saved, []);
  assert.deepEqual((await kv.get(`roster:${EVENT_ID}`, 'json')).rows, rows);
});

test('a luncheon hidden in Square keeps syncing until it is over; a deleted or finished one drops out', async () => {
  const kv = createMemoryKV();
  const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const ev = (id, h) => ({ id, name: id, when: '', start: at(h - 2), end: at(h) });
  await kv.put('roster:events', JSON.stringify([ev('HIDDEN', 200), ev('DELETED', 300), ev('OVER', -48)]));
  const env = { APWA_KV: kv, EVENTS_JSON_URL: 'https://example.test/events.json', SQUARE_TOKEN: 'sq-tok' };
  const fetchImpl = async (url) => {
    if (url === env.EVENTS_JSON_URL) return JSON_OK([ev('LISTED', 900)]);
    const id = url.split('/').pop();
    return id === 'DELETED' ? new Response('{}', { status: 404 }) : JSON_OK({ object: { item_data: { variations: [{ id: 'VAR_' + id }] } } });
  };
  const { events, eventVariationMap } = await resolveEventsAndVariations(env, { fetchImpl });
  assert.deepEqual(events.map((e) => e.id), ['HIDDEN', 'LISTED']);
  assert.deepEqual([...eventVariationMap.values()].sort(), ['HIDDEN', 'LISTED']);
  assert.deepEqual((await kv.get('roster:events', 'json')).map((e) => e.id), ['HIDDEN', 'LISTED']);
});
