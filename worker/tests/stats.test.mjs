import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { BOUNCED_HEAD, CK_HEAD, FB_HEAD, FY_SUMMARY_HEAD, PDH_HEAD, RO_HEAD, SP_HEAD, SU_HEAD } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import {
  buildStats, fiscalYearOf, fyOptions, fyRange, isValidFy, parseSheetDate, runNightlyStats, statsToCsv, writeFySummary,
} from '../src/stats.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const NOW = '2026-12-26T18:00:00Z';
const FY = '2026-2027';
const SNAP_HEAD = ['Event ID', 'Event', 'Date', 'Registered', 'Checked In', 'No Show', 'PDH Issued', 'Archived At'];
const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-xyz';

const usd = (amount) => ({ amount, currency: 'USD' });
const line = (uid, variation, name, cents, quantity = '1') => ({
  uid, catalog_object_id: variation, variation_name: name, quantity, total_money: usd(cents),
});
const roster = (n, name, date, id, count) => Array.from({ length: count }, (_, i) => {
  const r = RO_HEAD.map(() => '');
  Object.assign(r, { 0: n + i, 1: name, 2: date, 3: 'P' + i, 5: 1, 15: id + '-' + i, 16: id });
  return r;
});
const sponsor = (company, eventId, luncheon, status, amount, received) => {
  const r = SP_HEAD.map(() => '');
  Object.assign(r, { 0: received, 1: company, 5: luncheon, 6: eventId, 7: status, 8: amount });
  return r;
};

function fixture({ payouts = 200, square = 200 } = {}) {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'checkin!Attendees': [
      RO_HEAD,
      ...roster(1, 'January 2027 Luncheon', 'Thu, Jan 21 · 11:30 AM', 'JAN', 4),
      ...roster(1, 'December 2026 Luncheon', 'Thu, Dec 17 · 11:30 AM', 'DEC', 4),
      // A late row for a luncheon that was already archived.
      ...roster(1, 'October 2026 Luncheon', '', 'OCT', 1),
    ],
    'checkin!Check-ins': [
      CK_HEAD,
      ['DEC', 'December 2026 Luncheon', 'DEC-0', 'P0', 'TRUE', '', '', ''],
      ['DEC', 'December 2026 Luncheon', 'DEC-1', 'P1', 'TRUE', '', '', ''],
      ['DEC', 'December 2026 Luncheon', 'DEC-2', 'P2', 'TRUE', '', '', ''],
      ['DEC', 'December 2026 Luncheon', 'DEC-3', 'P3', 'FALSE', '', '', ''],
    ],
    'checkin!Event Snapshots': [
      SNAP_HEAD,
      ['OCT', 'October 2026 Luncheon', '10/15/2026', '40', '30', '10', '30', ''],
      ['JUN', 'June 2026 Luncheon', '2026-06-30', '99', '90', '9', '90', ''],
    ],
    'checkin!Feedback': [
      FB_HEAD,
      ['', 'DEC', 'December 2026 Luncheon', 5, 4, '', '', '', ''],
      ['', 'DEC', 'December 2026 Luncheon', 4, '', '', '', '', ''],
      ['', 'JUN', 'June 2026 Luncheon', 1, 1, '', '', '', ''],
    ],
    'checkin!PDH Index': [
      PDH_HEAD,
      ['NN-20261217-001', 'a@x.com', 'A', 'December 2026 Luncheon', '2026-12-17', 'T', '1', 'f', ''],
      ['NN-20261217-002', 'b@x.com', 'B', 'December 2026 Luncheon', '12/17/2026', 'T', '1.5', 'f', ''],
      ['NN-20260630-001', 'c@x.com', 'C', 'June 2026 Luncheon', '2026-06-30', 'T', '1', 'f', ''],
    ],
    'checkin!FY Summary': [
      FY_SUMMARY_HEAD,
      ['2025-2026', 'OLD', 'Old Luncheon', '2025-09-18', '50', '45', '10', '1,200.50', '40', '0', '-5.25', '0', '1160.5', '', '', '', '', 'x'],
      ['2026-2027', 'STALE', 'Stale row', '2026-09-17', '1', '1', '0', '1', '0', '0', '1', '0', '1', '', '', '', '', 'x'],
    ],
    'sponsors!Sponsors': [
      SP_HEAD,
      sponsor('Acme', 'DEC', 'December 2026 Luncheon', 'Paid', '$250.00', '11/1/2026'),
      sponsor('Bolt', '', 'December 2026 Luncheon', 'Thanked', '1,000', '11/1/2026'),
      sponsor('Later', 'DEC', 'December 2026 Luncheon', 'Confirmed', '250', '11/1/2026'),
      sponsor('Loose', '', 'Golf event', 'Paid', '100', '8/2/2026'),
      sponsor('Past', 'JUN', 'June 2026 Luncheon', 'Paid', '250', '7/2/2026'),
    ],
    'members!Sign-ups': [
      SU_HEAD,
      ['a@x.com', '', '', 'Join', 'Done', '', '7/1/2026 8:00:00', ''],
      ['b@x.com', '', '', 'Join', 'Done', '', '2026-12-01T18:00:00.000Z', ''],
      ['c@x.com', '', '', 'Join', 'Pending', '', '', ''],
      ['d@x.com', '', '', 'Leave', 'Done', '', '2026-07-01T06:59:00.000Z', ''],
      ['e@x.com', '', '', 'Leave', 'Done', '', '2026-08-01T18:00:00.000Z', ''],
    ],
    'members!Bounced': [BOUNCED_HEAD, ['z@x.com', '', '', 'Permanent', '2026-09-01T18:00:00.000Z']],
  });

  const orders = [
    // Two DEC tickets and one other item: fees and refunds follow the ticket share (80%).
    { id: 'o1', state: 'COMPLETED', created_at: '2026-12-01T18:00:00Z', total_money: usd(10000),
      line_items: [line('l1', 'v-dec-m', 'Member', 3000), line('l2', 'v-dec-n', 'Non-Member', 5000), line('l3', 'v-mug', 'Mug', 2000)] },
    // Paid but left OPEN by Square Online.
    { id: 'o2', state: 'OPEN', created_at: '2026-12-02T18:00:00Z', total_money: usd(3000),
      tenders: [{ card_details: { status: 'CAPTURED' } }], line_items: [line('l1', 'v-dec-m', 'Member', 3000)] },
    // Unpaid cart and sponsor invoices: never ticket money.
    { id: 'o3', state: 'OPEN', created_at: '2026-12-02T18:00:00Z', total_money: usd(3000), line_items: [line('l1', 'v-dec-m', 'Member', 3000)] },
    { id: 'o4', state: 'COMPLETED', created_at: '2026-12-02T18:00:00Z', metadata: { apwa_kind: 'sponsor_invoice' }, total_money: usd(25000), line_items: [line('l1', 'v-dec-m', 'Member', 25000)] },
    { id: 'o5', state: 'COMPLETED', created_at: '2026-12-02T18:00:00Z', metadata: { apwa_sponsor_id: 'SP1' }, total_money: usd(25000), line_items: [line('l1', 'v-dec-m', 'Member', 25000)] },
    { id: 'o6', state: 'COMPLETED', created_at: '2026-12-20T18:00:00Z', total_money: usd(3000), line_items: [line('l1', 'v-jan', 'Member', 3000)] },
    // Bought before July 1 for last year's luncheon.
    { id: 'o7', state: 'COMPLETED', created_at: '2026-06-01T18:00:00Z', total_money: usd(9900), line_items: [line('l1', 'v-jun', 'Member', 9900)] },
  ];
  const variation = (id, item) => ({ type: 'ITEM_VARIATION', id, item_variation_data: { item_id: item } });
  const item = (id, name, type) => ({ type: 'ITEM', id, item_data: { name, product_type: type } });
  const catalog = {
    'v-dec-m': 'DEC', 'v-dec-n': 'DEC', 'v-mug': 'MUG', 'v-jun': 'JUN',
  };
  const items = {
    DEC: item('DEC', 'December 2026 Luncheon', 'EVENT'),
    JUN: item('JUN', 'June 2026 Luncheon', 'EVENT'),
    MUG: item('MUG', 'Mug', 'REGULAR'),
  };

  const calls = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    if (u.hostname === 'connect.squareup.com') {
      if (square !== 200) return json({ errors: [{ code: 'DOWN' }] }, square);
      const body = init.body ? JSON.parse(init.body) : null;
      switch (u.pathname) {
        case '/v2/locations': return json({ locations: [{ id: 'L1' }] });
        case '/v2/orders/search':
          return body.cursor ? json({ orders: orders.slice(3) }) : json({ orders: orders.slice(0, 3), cursor: 'next' });
        case '/v2/catalog/batch-retrieve': {
          const objects = body.object_ids.filter((id) => catalog[id]).map((id) => variation(id, catalog[id]));
          return json({
            objects: objects.concat(body.object_ids.filter((id) => items[id]).map((id) => items[id])),
            related_objects: objects.length ? [items.DEC, items.MUG] : [],
          });
        }
        case '/v2/payments':
          return json({ payments: [
            { id: 'p1', order_id: 'o1', processing_fee: [{ amount_money: usd(320) }] },
            { id: 'p2', order_id: 'o2', processing_fee: [{ amount_money: usd(117) }] },
            { id: 'p4', order_id: 'o4', processing_fee: [{ amount_money: usd(999) }] },
          ] });
        case '/v2/refunds':
          return json({ refunds: [
            { payment_id: 'p1', status: 'COMPLETED', amount_money: usd(1000) },
            { payment_id: 'p2', status: 'REJECTED', amount_money: usd(3000) },
          ] });
        case '/v2/payouts':
          return payouts === 200
            ? json({ payouts: [{ status: 'PAID', amount_money: usd(12345) }, { status: 'FAILED', amount_money: usd(1) }] })
            : json({ errors: [{ code: 'INSUFFICIENT_SCOPES' }] }, payouts);
        default: return json({}, 404);
      }
    }
    if (u.pathname.endsWith('/jobs.json')) return json([{ id: 1 }, { id: 2 }]);
    if (u.hostname.endsWith('goatcounter.com')) return json({ total: 777 });
    return json({}, 404);
  };

  const env = {
    APWA_KV: kv, SQUARE_TOKEN: 'sq', CHECKIN_SHEET_ID: 'checkin', SPONSORS_SHEET_ID: 'sponsors', MEMBERS_SHEET_ID: 'members',
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUD,
  };
  const deps = {
    sheets, fetchImpl, now: NOW,
    events: [{ id: 'JAN', name: 'January 2027 Luncheon', start: '2027-01-21T19:30:00Z' }],
    eventDetails: [{ id: 'DEC', name: 'December 2026 Luncheon', date: '2026-12-17' }],
    eventVariationMap: new Map([['v-jan', 'JAN']]),
  };
  deps.rosterLock = new RosterLock({}, env, { sheets });
  return { env, deps, kv, sheets, calls };
}

test('fiscal year runs July 1 to June 30 and labels are validated', () => {
  assert.equal(fiscalYearOf('2026-06-30'), '2025-2026');
  assert.equal(fiscalYearOf('2026-07-01'), '2026-2027');
  assert.deepEqual(fyRange(FY), { start: '2026-07-01', end: '2027-06-30' });
  // 11 PM Pacific on June 30 is still the old year.
  assert.deepEqual(fyOptions(new Date('2026-07-01T06:00:00Z')), ['2025-2026', '2024-2025', '2023-2024', '2022-2023']);
  for (const bad of ['2026', '2026-2028', '2027-2026', '', null]) assert.equal(isValidFy(bad), false);
});

test('parseSheetDate reads the date formats Sheets displays and refuses dates with no year', () => {
  assert.equal(parseSheetDate('1/5/2027 8:30:00'), '2027-01-05');
  assert.equal(parseSheetDate('2026-07-01T06:59:00.000Z'), '2026-06-30');
  assert.equal(parseSheetDate("'2026-12-17"), '2026-12-17');
  assert.equal(parseSheetDate('Thursday, January 21, 2027'), '2027-01-21');
  assert.equal(parseSheetDate('Thu, Jan 21 · 11:30 AM – 1:15 PM'), '');
});

test('buildStats: past-event tickets, fees, refunds, sponsors and attendance reconcile', async () => {
  const { env, deps } = fixture();
  const s = await buildStats(env, FY, deps);
  assert.deepEqual(s.luncheons.map((l) => [l.eventId, l.date]), [['OCT', '2026-10-15'], ['DEC', '2026-12-17'], ['JAN', '2027-01-21']]);

  const [oct, dec, jan] = s.luncheons;
  // Archived: the snapshot, not the snapshot plus the late row.
  assert.deepEqual([oct.registered, oct.checkedIn, oct.noShowPct], [40, 30, 25]);

  assert.equal(dec.grossTickets, 110);
  assert.equal(dec.squareFees, 3.73);   // 80% of 3.20 + 1.17
  assert.equal(dec.refunds, 8);         // 80% of 10.00; the rejected refund is ignored
  assert.equal(dec.netTickets, 98.27);
  assert.deepEqual([dec.members, dec.nonMembers], [2, 1]);
  assert.equal(dec.sponsorRevenue, 1250);
  assert.equal(dec.totalNet, 1348.27);
  assert.deepEqual([dec.registered, dec.checkedIn, dec.noShow, dec.noShowPct], [4, 3, 1, 25]);
  assert.deepEqual([dec.pdhIssued, dec.feedbackCount, dec.avgOverall, dec.avgSpeaker], [2.5, 2, 4.5, 4]);

  // An upcoming luncheon is not a 100% no-show and is not counted as held.
  assert.deepEqual([jan.registered, jan.grossTickets, jan.noShow, jan.noShowPct], [4, 30, null, null]);
  const t = s.totals;
  assert.deepEqual([t.luncheons, t.registered, t.checkedIn, t.noShowPct], [2, 44, 33, 25]);
  assert.deepEqual([t.grossTickets, t.netTickets, t.sponsorRevenue, t.sponsorsPaid, t.totalNet], [140, 128.27, 1350, 3, 1478.27]);
  assert.equal(s.unassignedSponsorRevenue, 100);
  assert.deepEqual([t.pdhHours, t.feedbackCount], [2.5, 2]);
  assert.deepEqual([t.listservJoins, t.listservLeaves, t.listservNet, t.bounced], [2, 1, 1, 1]);
  assert.deepEqual([t.jobsActive, t.gcViews, s.payoutsTotal], [2, null, 123.45]);
});

test('optional sources degrade to null, but a Square or Sheets outage fails instead of reporting zeros', async () => {
  const denied = fixture({ payouts: 403 });
  assert.equal((await buildStats(denied.env, FY, denied.deps)).payoutsTotal, null);

  const goat = fixture();
  goat.env.GOATCOUNTER_API_TOKEN = 'gc';
  assert.equal((await buildStats(goat.env, FY, goat.deps)).totals.gcViews, 777);

  const down = fixture({ square: 500 });
  await assert.rejects(buildStats(down.env, FY, down.deps), /Square .* returned 500/);

  const sheetFail = (range, message) => {
    const f = fixture();
    const orig = f.sheets.getValues;
    f.sheets.getValues = async function getValues(e, id, r) {
      if (r.startsWith(range)) throw new Error(message);
      return orig.call(this, e, id, r);
    };
    return f;
  };
  const broken = sheetFail('Attendees', 'Sheets API error: HTTP 503');
  await assert.rejects(buildStats(broken.env, FY, broken.deps), /503/);
  const missing = sheetFail('Event Snapshots', 'Sheets API error: Unable to parse range: Event Snapshots!A:H');
  assert.equal((await buildStats(missing.env, FY, missing.deps)).ok, true);
  const members = sheetFail('Sign-ups', 'Sheets API error: HTTP 403');
  assert.equal((await buildStats(members.env, FY, members.deps)).totals.listservNet, null);
});

test('writeFySummary replaces only its own fiscal year and keeps other years numeric', async () => {
  const { env, deps, sheets } = fixture();
  await writeFySummary(env, await buildStats(env, FY, deps), deps);
  const rows = sheets.sheets.get('checkin!FY Summary');
  assert.deepEqual(rows[0], FY_SUMMARY_HEAD);
  assert.deepEqual(rows.slice(1).map((r) => r[1] || r[2]), ['OLD', 'OCT', 'DEC', 'JAN', 'Sponsors not tied to a luncheon']);
  assert.deepEqual([rows[1][7], rows[1][10]], [1200.5, -5.25]);
  assert.ok(rows.every((r) => r.length === FY_SUMMARY_HEAD.length));

  // A failed read must not lead to a write that erases the other years.
  const before = sheets.calls.filter((c) => c.op === 'batchClearAndWrite').length;
  const orig = sheets.getValues;
  sheets.getValues = async function getValues(e, id, r) {
    if (r === 'FY Summary!A:R') throw new Error('HTTP 503');
    return orig.call(this, e, id, r);
  };
  await assert.rejects(writeFySummary(env, { fy: FY, luncheons: [], generatedAt: NOW }, deps), /503/);
  assert.equal(sheets.calls.filter((c) => c.op === 'batchClearAndWrite').length, before);
});

test('statsToCsv quotes fields, blocks formulas, keeps negative numbers, and totals match', async () => {
  const { env, deps } = fixture();
  const s = await buildStats(env, FY, deps);
  s.luncheons[0].name = '=HYPERLINK("http://x"), Oct';
  s.luncheons[0].netTickets = -5;
  const lines = statsToCsv(s).trimEnd().split('\r\n');
  assert.equal(lines[0], FY_SUMMARY_HEAD.join(','));
  assert.ok(lines[1].includes('"\'=HYPERLINK(""http://x""), Oct"'));
  assert.ok(lines[1].includes(',-5,'));
  assert.equal(lines.length, 6);
  assert.match(lines[5], /^2026-2027,,TOTAL,,44,33,25,140,3\.73,8,128\.27,1350,1478\.27,/);
});

test('stats routes require Access, validate fy, cache, refresh and export', async () => {
  clearJwksCache();
  const keys = await generateRsaKeyPair('k1');
  const f = fixture();
  const inner = f.deps.fetchImpl;
  const nowSec = Math.floor(Date.now() / 1000);
  const handler = createHandler({
    ...f.deps,
    sendEmail: null,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/cdn-cgi/access/certs')) return new Response(JSON.stringify({ keys: [keys.publicJwk] }), { status: 200 });
      if (String(url).endsWith('/officers.yml')) return new Response('', { status: 404 });
      return inner(url, init);
    },
  });
  const token = await signRs256Jwt(
    { iss: 'https://' + TEAM_DOMAIN, aud: [AUD], email: 'chair@x.com', iat: nowSec, exp: nowSec + 600 },
    keys.privateKey,
    { alg: 'RS256', typ: 'JWT', kid: 'k1' },
  );
  const call = (path, init = {}) => handler.fetch(new Request('https://apwann.org/api/board/stats' + path, {
    ...init, headers: { 'Cf-Access-Jwt-Assertion': token },
  }), f.env);

  assert.equal((await handler.fetch(new Request('https://apwann.org/api/board/stats'), f.env)).status, 401);
  assert.equal((await call('?fy=2026-2029')).status, 400);
  assert.equal((await call('/refresh', { method: 'POST', body: '{"fy":"nope"}' })).status, 400);

  const first = await call('');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('Cache-Control'), 'private, no-store');
  assert.equal((await first.json()).fy, FY);
  const after = f.calls.length;
  await call('?fy=' + FY);
  assert.equal(f.calls.length, after, 'second read comes from KV');
  assert.equal(f.sheets.calls.some((c) => c.op === 'batchClearAndWrite'), false, 'reading never writes the Sheet');

  assert.equal((await call('/refresh', { method: 'POST', body: JSON.stringify({ fy: FY }) })).status, 200);
  assert.ok(f.calls.length > after);
  assert.equal(f.sheets.calls.filter((c) => c.op === 'batchClearAndWrite').length, 1);

  const csv = await call('/export?fy=' + FY);
  assert.equal(csv.headers.get('Content-Type'), 'text/csv; charset=utf-8');
  assert.equal(csv.headers.get('Content-Disposition'), 'attachment; filename="apwa-nn-fy-2026-2027.csv"');

  const down = fixture({ square: 500 });
  const res = await createHandler({ ...down.deps, sendEmail: null, fetchImpl: async (url, init) => (String(url).includes('/certs')
    ? new Response(JSON.stringify({ keys: [keys.publicJwk] })) : down.deps.fetchImpl(url, init)) })
    .fetch(new Request('https://apwann.org/api/board/stats', { headers: { 'Cf-Access-Jwt-Assertion': token } }), down.env);
  assert.equal(res.status, 502);
});

test('nightly stats run once in the 3 AM Pacific hour, in winter and summer, and retry after a failure', async () => {
  const f = fixture();
  assert.equal((await runNightlyStats(new Date('2026-12-26T10:00:00Z'), f.env, f.deps)).skipped, 'hour');
  assert.equal((await runNightlyStats(new Date('2026-12-26T11:00:00Z'), f.env, f.deps)).fy, FY);
  assert.equal((await runNightlyStats(new Date('2026-12-26T11:30:00Z'), f.env, f.deps)).skipped, 'idempotent');
  assert.equal((await runNightlyStats(new Date('2027-06-15T10:00:00Z'), f.env, f.deps)).fy, FY);

  const down = fixture({ square: 500 });
  await assert.rejects(runNightlyStats(new Date('2026-12-26T11:00:00Z'), down.env, down.deps));
  assert.equal(await down.kv.get('stats:nightly:2026-12-26'), null);
  // Through the Worker entry point a stats failure is logged, not thrown.
  await createHandler({ ...down.deps, sendEmail: null }).scheduled({ cron: '0 10,11 * * *', scheduledTime: Date.parse('2026-12-26T11:00:00Z') }, down.env);
});
