import {
  FY_SUMMARY_HEAD,
  PDH_C,
  SHEET_BOUNCED,
  SHEET_CHECKINS,
  SHEET_EVENT_SNAPSHOTS,
  SHEET_FEEDBACK,
  SHEET_PDH_INDEX,
  SHEET_ROSTER,
  SHEET_SIGNUPS,
  SHEET_SPONSORS,
  SP_C,
  SU_C,
  sheetIds,
} from './constants.js';
import { callRosterLock } from './roster-lock.js';
import { loadMergedEvents, pacificNowParts } from './runbook.js';
import * as defaultSheets from './sheets.js';
import { isPaidTicketOrder, resolveEventsAndVariations, squareFetch } from './square.js';
import { sheetText } from './utils.js';

const DEFAULT_JOBS_JSON_URL = 'https://apwann-chair.github.io/apwa-nn-jobs-board/jobs.json';
const STATS_TTL_SEC = 3600;
const NIGHTLY_TTL_SEC = 3 * 86400;
const DAY_MS = 86400_000;
// Tickets go on sale before July 1 and refunds can land after June 30, so look past both ends.
const ORDER_LEAD_DAYS = 120;
const REFUND_TAIL_DAYS = 120;
const PAID_SPONSOR_STATUSES = new Set(['paid', 'thanked']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const UNASSIGNED_LABEL = 'Sponsors not tied to a luncheon';

const strip = (v) => String(v ?? '').replace(/^'/, '').trim();
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const dollars = (cents) => round2(cents / 100);
const nameKey = (v) => strip(v).toLowerCase().replace(/\s+/g, ' ');
const parseBool = (v) => /^(true|yes)$/i.test(strip(v));

function toNumber(v) {
  const n = Number(strip(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

// ---- Fiscal year (July 1 - June 30, Pacific) ----

export function fiscalYearOf(dateStr) {
  const m = /^(\d{4})-(\d{2})/.exec(String(dateStr || ''));
  if (!m) return '';
  const start = Number(m[2]) >= 7 ? Number(m[1]) : Number(m[1]) - 1;
  return `${start}-${start + 1}`;
}

export function isValidFy(label) {
  const m = /^(\d{4})-(\d{4})$/.exec(String(label || ''));
  return Boolean(m) && Number(m[2]) === Number(m[1]) + 1;
}

export function fyRange(label) {
  if (!isValidFy(label)) throw new Error('Invalid fiscal year');
  const [a, b] = String(label).split('-');
  return { start: `${a}-07-01`, end: `${b}-06-30` };
}

export function currentFy(now = new Date()) {
  return fiscalYearOf(pacificNowParts(now).dateStr);
}

export function fyOptions(now = new Date()) {
  const first = Number(currentFy(now).slice(0, 4));
  return [0, 1, 2, 3].map((k) => `${first - k}-${first - k + 1}`);
}

/** Midnight Pacific on July 1 is always PDT (UTC-7). */
function fyInstants({ start, end }) {
  return {
    startMs: Date.parse(`${start}T07:00:00Z`),
    endMs: Date.parse(`${end}T07:00:00Z`) + DAY_MS,
  };
}

/**
 * Sheets returns dates as displayed text: ISO, "1/21/2027 11:30:00", or "Jan 21, 2027".
 * Returns YYYY-MM-DD, or '' when there is no unambiguous year.
 */
export function parseSheetDate(raw) {
  const s = strip(raw);
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : pacificNowParts(d).dateStr;
  }
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = /\b([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i.exec(s);
  if (m) {
    const mo = MONTHS.findIndex((x) => x.startsWith(m[1].toLowerCase()));
    if (mo >= 0) return `${m[3]}-${String(mo + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return '';
}

/** "November 2026 Luncheon" -> "2026-11". Used only when no exact date is on file. */
function monthFromName(name) {
  const m = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/i.exec(String(name || ''));
  return m ? `${m[2]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}` : '';
}

function inRange(date, { start, end }) {
  if (!date) return false;
  const d = date.length === 7 ? `${date}-01` : date;
  return d >= start && d <= end;
}

// ---- Square ----

async function squarePages(env, path, params, listKey, deps) {
  const out = [];
  let cursor = '';
  do {
    const q = new URLSearchParams({ ...params, limit: '100' });
    if (cursor) q.set('cursor', cursor);
    const res = await squareFetch(env, `${path}?${q}`, null, deps);
    out.push(...(res[listKey] || []));
    cursor = res.cursor || '';
  } while (cursor);
  return out;
}

const sumFees = (list) => (list || []).reduce((s, f) => s + (Number(f?.amount_money?.amount) || 0), 0);

function isSponsorInvoiceOrder(order) {
  return order?.metadata?.apwa_kind === 'sponsor_invoice' || Boolean(order?.metadata?.apwa_sponsor_id);
}

/**
 * The shared variation map covers upcoming events only. Past luncheons are looked up in the
 * catalog (deleted items included) so their ticket sales are not silently dropped.
 */
async function resolvePastVariations(env, orders, variationMap, knownEventIds, deps) {
  const map = new Map(variationMap);
  const names = new Map();
  const unknown = new Set();
  for (const o of orders) {
    for (const li of o.line_items || []) {
      if (li.catalog_object_id && !map.has(li.catalog_object_id)) unknown.add(li.catalog_object_id);
    }
  }
  const batch = async (idList) => {
    const objects = [];
    for (let i = 0; i < idList.length; i += 500) {
      const res = await squareFetch(env, '/catalog/batch-retrieve', {
        object_ids: idList.slice(i, i + 500),
        include_related_objects: true,
        include_deleted_objects: true,
      }, deps);
      objects.push(...(res.objects || []), ...(res.related_objects || []));
    }
    return objects;
  };
  if (!unknown.size) return { map, names };

  const items = new Map();
  const parents = new Map();
  const take = (objects) => {
    for (const obj of objects) {
      if (obj?.type === 'ITEM') items.set(obj.id, obj);
      if (obj?.type === 'ITEM_VARIATION' && obj.item_variation_data?.item_id) {
        parents.set(obj.id, obj.item_variation_data.item_id);
      }
    }
  };
  take(await batch([...unknown]));
  const missing = [...new Set(parents.values())].filter((id) => !items.has(id));
  if (missing.length) take(await batch(missing));

  for (const vId of unknown) {
    const itemId = parents.get(vId);
    const item = items.get(itemId);
    if (!itemId || (item?.item_data?.product_type !== 'EVENT' && !knownEventIds.has(itemId))) continue;
    map.set(vId, itemId);
    if (item?.item_data?.name) names.set(itemId, item.item_data.name);
  }
  return { map, names };
}

async function collectPayouts(env, locationIds, startMs, endMs, deps) {
  try {
    let cents = 0;
    for (const locationId of locationIds) {
      const list = await squarePages(env, '/payouts', {
        location_id: locationId,
        begin_time: new Date(startMs).toISOString(),
        end_time: new Date(endMs).toISOString(),
      }, 'payouts', deps);
      for (const p of list) if (p.status !== 'FAILED') cents += Number(p.amount_money?.amount) || 0;
    }
    return dollars(cents);
  } catch (err) {
    // The token may lack PAYOUTS_READ; the rest of the report does not need it.
    console.warn('Stats: payouts unavailable:', err?.message || err);
    return null;
  }
}

/**
 * Ticket money per event, in dollars. Sponsorship invoice orders are excluded. Fees and refunds
 * are read per payment and split by each event's share of its order.
 */
export async function collectSquareFinances(env, range, deps = {}) {
  const { startMs, endMs } = fyInstants(range);
  const nowMs = deps.now ? new Date(deps.now).getTime() : Date.now();
  const { events, eventVariationMap } = await resolveEventsAndVariations(env, deps);
  const locationIds = ((await squareFetch(env, '/locations', null, deps)).locations || []).map((l) => l.id).filter(Boolean);
  if (!locationIds.length) throw new Error('No Square locations found');

  const since = new Date(startMs - ORDER_LEAD_DAYS * DAY_MS).toISOString();
  const orders = [];
  for (let i = 0; i < locationIds.length; i += 10) {
    let cursor;
    do {
      const res = await squareFetch(env, '/orders/search', {
        location_ids: locationIds.slice(i, i + 10),
        cursor,
        limit: 500,
        query: {
          filter: {
            // Square Online leaves paid event orders OPEN; isPaidTicketOrder drops the unpaid ones.
            state_filter: { states: ['OPEN', 'COMPLETED'] },
            date_time_filter: { created_at: { start_at: since, end_at: new Date(endMs).toISOString() } },
          },
          sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' },
        },
      }, deps);
      orders.push(...(res.orders || []));
      cursor = res.cursor;
    } while (cursor);
  }

  const paid = orders.filter((o) => !isSponsorInvoiceOrder(o) && isPaidTicketOrder(o, null));
  const baseMap = eventVariationMap instanceof Map ? eventVariationMap : new Map(Object.entries(eventVariationMap || {}));
  const knownIds = new Set([...events.map((e) => String(e.id)), ...(deps.knownEventIds || [])]);
  const { map, names } = await resolvePastVariations(env, paid, baseMap, knownIds, deps);

  const tailMs = Math.min(nowMs, endMs + REFUND_TAIL_DAYS * DAY_MS);
  const window = { begin_time: since, end_time: new Date(Math.max(tailMs, startMs)).toISOString() };
  const feeByOrder = new Map();
  const refundByOrder = new Map();
  const orderOfPayment = new Map();
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);

  if (paid.length) {
    for (const locationId of locationIds) {
      for (const p of await squarePages(env, '/payments', { ...window, location_id: locationId }, 'payments', deps)) {
        if (!p.order_id) continue;
        orderOfPayment.set(p.id, p.order_id);
        add(feeByOrder, p.order_id, sumFees(p.processing_fee));
      }
    }
    for (const r of await squarePages(env, '/refunds', window, 'refunds', deps)) {
      if (r.status === 'FAILED' || r.status === 'REJECTED') continue;
      const orderId = orderOfPayment.get(r.payment_id) || r.order_id;
      if (!orderId) continue;
      add(refundByOrder, orderId, Number(r.amount_money?.amount) || 0);
      add(feeByOrder, orderId, sumFees(r.processing_fee));
    }
  }

  const acc = new Map();
  for (const order of paid) {
    const returned = new Map();
    for (const ret of order.returns || []) {
      for (const rl of ret.return_line_items || []) add(returned, rl.source_line_item_uid, Number(rl.quantity) || 0);
    }
    const lines = order.line_items || [];
    const orderCents = Number(order.total_money?.amount)
      || lines.reduce((s, li) => s + (Number(li.total_money?.amount) || 0), 0);

    for (const li of lines) {
      const evId = map.get(li.catalog_object_id);
      if (!evId) continue;
      if (!acc.has(evId)) {
        acc.set(evId, { gross: 0, fees: 0, refunds: 0, ticketsSold: 0, members: 0, nonMembers: 0, lastOrder: '' });
      }
      const e = acc.get(evId);
      const cents = Number(li.total_money?.amount) || 0;
      const share = orderCents > 0 ? cents / orderCents : 0;
      e.gross += cents;
      e.fees += (feeByOrder.get(order.id) || 0) * share;
      e.refunds += (refundByOrder.get(order.id) || 0) * share;
      const seats = Math.max(0, (Number(li.quantity) || 1) - (returned.get(li.uid) || 0));
      e.ticketsSold += seats;
      if (/non[\s-]*member/i.test(li.variation_name || '')) e.nonMembers += seats;
      else if (/member/i.test(li.variation_name || '')) e.members += seats;
      if (String(order.created_at || '') > e.lastOrder) e.lastOrder = String(order.created_at || '');
    }
  }

  const byEvent = new Map();
  for (const [id, e] of acc) {
    const grossTickets = dollars(e.gross);
    const squareFees = dollars(e.fees);
    const refunds = dollars(e.refunds);
    byEvent.set(id, {
      name: names.get(id) || '',
      lastOrder: e.lastOrder,
      grossTickets,
      squareFees,
      refunds,
      netTickets: round2(grossTickets - squareFees - refunds),
      ticketsSold: e.ticketsSold,
      members: e.members,
      nonMembers: e.nonMembers,
    });
  }

  const payoutsTotal = await collectPayouts(env, locationIds, startMs, Math.max(startMs, Math.min(endMs, nowMs)), deps);
  return { byEvent, payoutsTotal };
}

// ---- Google Sheets ----

/** A tab that was never created reads as empty. Any other failure must surface, not become zeros. */
async function readTab(env, spreadsheetId, range, deps) {
  const sheets = deps.sheets || defaultSheets;
  try {
    return (await sheets.getValues(env, spreadsheetId, range, { fetchImpl: deps.fetchImpl })) || [];
  } catch (err) {
    if (/unable to parse range/i.test(err?.message || '')) return [];
    throw err;
  }
}

export async function collectSheetStats(env, range, deps = {}) {
  const ids = sheetIds(env);
  const [roster, checkins, snapshots, feedback, pdh, sponsors] = await Promise.all([
    readTab(env, ids.checkin, `${SHEET_ROSTER}!A:Q`, deps),
    readTab(env, ids.checkin, `${SHEET_CHECKINS}!A:H`, deps),
    readTab(env, ids.checkin, `${SHEET_EVENT_SNAPSHOTS}!A:H`, deps),
    readTab(env, ids.checkin, `${SHEET_FEEDBACK}!A:I`, deps),
    readTab(env, ids.checkin, `${SHEET_PDH_INDEX}!A:I`, deps),
    readTab(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, deps),
  ]);

  const events = new Map();
  const ev = (id) => {
    if (!events.has(id)) events.set(id, { name: '', date: '', live: 0, liveIn: 0, snap: null });
    return events.get(id);
  };
  for (const r of roster.slice(1)) {
    const id = strip(r[16]);
    if (!id) continue;
    const e = ev(id);
    e.live += Number(strip(r[5])) || 1;
    e.name = e.name || strip(r[1]);
    e.date = e.date || parseSheetDate(r[2]);
  }
  for (const r of checkins.slice(1)) {
    const id = strip(r[0]);
    if (!id || !parseBool(r[4])) continue;
    const e = ev(id);
    e.liveIn++;
    e.name = e.name || strip(r[1]);
  }
  for (const r of snapshots.slice(1)) {
    const id = strip(r[0]);
    if (!id) continue;
    const e = ev(id);
    e.snap = { registered: toNumber(r[3]), checkedIn: toNumber(r[4]) };
    e.name = strip(r[1]) || e.name;
    e.date = parseSheetDate(r[2]) || e.date;
  }
  for (const e of events.values()) {
    // Archived events use their snapshot, live ones the tabs: whichever is fuller, never the sum.
    const useSnap = Boolean(e.snap) && e.snap.registered >= e.live;
    e.registered = useSnap ? e.snap.registered : e.live;
    e.checkedIn = useSnap ? e.snap.checkedIn : e.liveIn;
  }

  const fbRows = feedback.slice(1)
    .map((r) => ({ id: strip(r[1]), name: strip(r[2]), overall: toNumber(r[3]), speaker: toNumber(r[4]) }))
    .filter((r) => (r.id || r.name) && r.overall > 0);
  const pdhRows = pdh.slice(1).map((r) => {
    const cert = /^NN-(\d{4})(\d{2})(\d{2})-/.exec(strip(r[PDH_C['Cert ID']]));
    return {
      name: strip(r[PDH_C.Event]),
      date: parseSheetDate(r[PDH_C.Date]) || (cert ? `${cert[1]}-${cert[2]}-${cert[3]}` : ''),
      hours: toNumber(r[PDH_C.PDH]),
    };
  }).filter((r) => r.hours > 0);
  const sponsorRows = sponsors.slice(1)
    .filter((r) => PAID_SPONSOR_STATUSES.has(strip(r[SP_C.Status]).toLowerCase()))
    .map((r) => ({
      id: strip(r[SP_C['Event ID']]),
      name: strip(r[SP_C.Luncheon]),
      received: parseSheetDate(r[SP_C.Received]),
      amount: toNumber(r[SP_C.Amount]),
    }));

  let listserv = { joins: null, leaves: null, bounced: null };
  try {
    const [signups, bounced] = await Promise.all([
      readTab(env, ids.members, `${SHEET_SIGNUPS}!A:H`, deps),
      readTab(env, ids.members, `${SHEET_BOUNCED}!A:E`, deps),
    ]);
    const done = (kind) => signups.slice(1).filter((r) => strip(r[SU_C.Status]) === 'Done'
      && strip(r[SU_C.Request]) === kind
      && inRange(parseSheetDate(r[SU_C.Done]), range)).length;
    listserv = {
      joins: done('Join'),
      leaves: done('Leave'),
      bounced: bounced.slice(1).filter((r) => inRange(parseSheetDate(r[4]), range)).length,
    };
  } catch (err) {
    console.warn('Stats: listserv counts unavailable:', err?.message || err);
  }

  return { events, fbRows, pdhRows, sponsorRows, listserv };
}

// ---- Optional web sources (null when unavailable) ----

async function fetchGoatViews(env, range, deps) {
  const token = String(env?.GOATCOUNTER_API_TOKEN || '').trim();
  if (!token) return null;
  const site = String(env?.GOATCOUNTER_SITE || 'apwann-chair').trim();
  try {
    const res = await (deps.fetchImpl || globalThis.fetch)(
      `https://${site}.goatcounter.com/api/v0/stats/total?start=${range.start}&end=${range.end}`,
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } },
    );
    if (!res.ok) return null;
    const total = (await res.json())?.total;
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

async function fetchJobsActive(env, deps) {
  try {
    const res = await (deps.fetchImpl || globalThis.fetch)(env?.JOBS_JSON_URL || DEFAULT_JOBS_JSON_URL, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json();
    const list = Array.isArray(data) ? data : data?.jobs;
    return Array.isArray(list) ? list.length : null;
  } catch {
    return null;
  }
}

// ---- Report ----

const average = (rows, key) => {
  const vals = rows.map((r) => r[key]).filter((n) => n > 0);
  return vals.length ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
};
const pct = (registered, checkedIn) => (registered ? round1(Math.max(0, registered - checkedIn) / registered * 100) : null);

export async function buildStats(env, fyLabel, deps = {}) {
  const range = fyRange(fyLabel);
  const now = deps.now ? new Date(deps.now) : new Date();
  const today = pacificNowParts(now).dateStr;

  const [merged, sheet, gcViews, jobsActive] = await Promise.all([
    loadMergedEvents(env, deps),
    collectSheetStats(env, range, deps),
    fetchGoatViews(env, range, deps),
    fetchJobsActive(env, deps),
  ]);
  const square = await collectSquareFinances(env, range, {
    ...deps,
    knownEventIds: [...merged.map((e) => String(e.id)), ...sheet.events.keys()],
  });

  // One entry per event, from every source that knows it.
  const meta = new Map();
  const learn = (id, name, date) => {
    if (!id) return;
    const m = meta.get(id) || { name: '', date: '' };
    meta.set(id, { name: m.name || name || '', date: m.date || date || '' });
  };
  for (const e of merged) learn(String(e.id), e.name, e.date);
  for (const [id, e] of sheet.events) learn(id, e.name, e.date);
  for (const [id, e] of square.byEvent) learn(id, e.name, '');
  for (const r of [...sheet.fbRows, ...sheet.sponsorRows]) learn(r.id, r.name, '');

  const mine = new Map();
  const idByName = new Map();
  for (const [id, m] of meta) {
    const date = m.date || monthFromName(m.name);
    if (m.name) idByName.set(nameKey(m.name), id);
    const lastOrder = square.byEvent.get(id)?.lastOrder;
    const fyDate = date || (lastOrder ? pacificNowParts(new Date(lastOrder)).dateStr : '');
    if (inRange(fyDate, range)) mine.set(id, { name: m.name, date });
  }
  const eventOf = (r) => r.id || idByName.get(nameKey(r.name)) || '';

  const luncheons = [];
  for (const [id, m] of mine) {
    const s = sheet.events.get(id);
    const q = square.byEvent.get(id);
    const registered = s?.registered || q?.ticketsSold || 0;
    const checkedIn = s?.checkedIn || 0;
    // No-shows mean something only once the luncheon was held and check-in was used.
    const counted = Boolean(m.date) && (m.date.length === 7 ? m.date < today.slice(0, 7) : m.date <= today) && checkedIn > 0;
    const fb = sheet.fbRows.filter((r) => eventOf(r) === id);
    const sponsorRevenue = round2(sheet.sponsorRows.filter((r) => eventOf(r) === id).reduce((a, r) => a + r.amount, 0));
    const pdhIssued = round2(sheet.pdhRows
      .filter((r) => (r.name ? nameKey(r.name) === nameKey(m.name) : r.date === m.date))
      .reduce((a, r) => a + r.hours, 0));
    const netTickets = q?.netTickets || 0;
    luncheons.push({
      eventId: id,
      name: m.name || id,
      date: m.date,
      registered,
      checkedIn,
      noShow: counted ? Math.max(0, registered - checkedIn) : null,
      noShowPct: counted ? pct(registered, checkedIn) : null,
      members: q?.members || 0,
      nonMembers: q?.nonMembers || 0,
      grossTickets: q?.grossTickets || 0,
      squareFees: q?.squareFees || 0,
      refunds: q?.refunds || 0,
      netTickets,
      sponsorRevenue,
      totalNet: round2(netTickets + sponsorRevenue),
      pdhIssued,
      feedbackCount: fb.length,
      avgOverall: average(fb, 'overall'),
      avgSpeaker: average(fb, 'speaker'),
    });
  }
  luncheons.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.name.localeCompare(b.name));

  // Paid sponsors with no known luncheon still count in the year they came in.
  const fySponsors = sheet.sponsorRows.filter((r) => {
    const id = eventOf(r);
    return meta.has(id) ? mine.has(id) : inRange(monthFromName(r.name) || r.received, range);
  });
  const unassignedSponsorRevenue = round2(fySponsors.filter((r) => !mine.has(eventOf(r))).reduce((a, r) => a + r.amount, 0));

  const sum = (key, rows = luncheons) => round2(rows.reduce((a, l) => a + (l[key] || 0), 0));
  const held = luncheons.filter((l) => l.date && (l.date.length === 7 ? l.date < today.slice(0, 7) : l.date <= today));
  const counted = held.filter((l) => l.noShowPct !== null);
  const fyFeedback = sheet.fbRows.filter((r) => mine.has(eventOf(r)));
  const { joins, leaves, bounced } = sheet.listserv;
  const netTickets = sum('netTickets');
  const sponsorRevenue = round2(sum('sponsorRevenue') + unassignedSponsorRevenue);

  return {
    ok: true,
    fy: fyLabel,
    fyOptions: fyOptions(now),
    generatedAt: now.toISOString(),
    payoutsTotal: square.payoutsTotal,
    unassignedSponsorRevenue,
    totals: {
      luncheons: held.length,
      registered: sum('registered', held),
      checkedIn: sum('checkedIn', held),
      noShowPct: pct(sum('registered', counted), sum('checkedIn', counted)),
      pdhHours: round2(sheet.pdhRows.filter((r) => inRange(r.date, range)).reduce((a, r) => a + r.hours, 0)),
      grossTickets: sum('grossTickets'),
      squareFees: sum('squareFees'),
      refunds: sum('refunds'),
      netTickets,
      sponsorRevenue,
      sponsorsPaid: fySponsors.length,
      totalNet: round2(netTickets + sponsorRevenue),
      avgOverall: average(fyFeedback, 'overall'),
      avgSpeaker: average(fyFeedback, 'speaker'),
      feedbackCount: fyFeedback.length,
      listservJoins: joins,
      listservLeaves: leaves,
      listservNet: joins === null ? null : joins - leaves,
      bounced,
      jobsActive,
      gcViews,
    },
    luncheons,
  };
}

/** Rows shared by the FY Summary tab and the CSV (FY_SUMMARY_HEAD order). */
function summaryRows(stats) {
  const cell = (v) => (v === null || v === undefined ? '' : v);
  const rows = stats.luncheons.map((l) => [
    stats.fy, l.eventId, l.name, l.date, l.registered, l.checkedIn, l.noShowPct,
    l.grossTickets, l.squareFees, l.refunds, l.netTickets, l.sponsorRevenue, l.totalNet,
    l.pdhIssued, l.feedbackCount, l.avgOverall, l.avgSpeaker, stats.generatedAt,
  ].map(cell));
  if (stats.unassignedSponsorRevenue) {
    const amt = stats.unassignedSponsorRevenue;
    rows.push([stats.fy, '', UNASSIGNED_LABEL, '', '', '', '', 0, 0, 0, 0, amt, amt, '', '', '', '', stats.generatedAt]);
  }
  return rows;
}

export async function writeFySummary(env, stats, deps = {}) {
  const res = await callRosterLock(env, 'fy-summary-write', {
    fy: stats.fy,
    rows: summaryRows(stats).map((r) => r.map(sheetText)),
  }, deps);
  if (!res || res.ok === false) throw new Error(res?.error || 'FY Summary write failed');
  return res;
}

function csvCell(v) {
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function statsToCsv(stats) {
  const t = stats.totals;
  const total = [
    stats.fy, '', 'TOTAL', '', t.registered, t.checkedIn, t.noShowPct, t.grossTickets, t.squareFees, t.refunds,
    t.netTickets, t.sponsorRevenue, t.totalNet, t.pdhHours, t.feedbackCount, t.avgOverall, t.avgSpeaker, stats.generatedAt,
  ];
  return `${[FY_SUMMARY_HEAD, ...summaryRows(stats), total].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

async function cacheStats(env, stats) {
  if (!env?.APWA_KV) return;
  await env.APWA_KV.put(`stats:${stats.fy}`, JSON.stringify(stats), { expirationTtl: STATS_TTL_SEC });
}

/** Drops this fiscal year's saved copy after a sponsor change, so the Stats tab shows it on the next visit. */
export async function forgetStats(env, deps = {}) {
  const fy = currentFy(deps.now ? new Date(deps.now) : new Date());
  await env?.APWA_KV?.delete(`stats:${fy}`).catch(() => {});
}

export async function getStats(env, fy, deps = {}, { refresh = false } = {}) {
  if (!refresh && env?.APWA_KV) {
    const cached = await env.APWA_KV.get(`stats:${fy}`, 'json').catch(() => null);
    if (cached?.ok) return cached;
  }
  const stats = await buildStats(env, fy, deps);
  await cacheStats(env, stats);
  return stats;
}

export async function refreshStats(env, fy, deps = {}) {
  const stats = await getStats(env, fy, deps, { refresh: true });
  await writeFySummary(env, stats, deps);
  return stats;
}

/** Runs once per Pacific day in the 3 AM hour; the paired PST/PDT cron calls it twice. */
export async function runNightlyStats(now, env, deps = {}) {
  const pt = pacificNowParts(now);
  if (pt.hour !== 3) return { ok: true, skipped: 'hour' };
  const key = `stats:nightly:${pt.dateStr}`;
  if (env?.APWA_KV && await env.APWA_KV.get(key).catch(() => null)) return { ok: true, skipped: 'idempotent' };
  const fy = fiscalYearOf(pt.dateStr);
  await refreshStats(env, fy, { ...deps, now });
  if (env?.APWA_KV) await env.APWA_KV.put(key, new Date(now).toISOString(), { expirationTtl: NIGHTLY_TTL_SEC });
  return { ok: true, fy };
}
