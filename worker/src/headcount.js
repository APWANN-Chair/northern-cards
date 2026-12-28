import {
  HC_C,
  HC_HEAD,
  SHEET_HEADCOUNT,
  SHEET_ROSTER,
  sheetIds,
} from './constants.js';
import { callRosterLock, RosterLock } from './roster-lock.js';
import { readTab } from './sheets.js';
import {
  isPaidTicketOrder,
  orderToEventSeats,
  resolveEventsAndVariations,
  squareFetch,
} from './square.js';
import { normalizeEmail } from './utils.js';
import { SITE } from './site.js';

const HEADCOUNT_CACHE_TTL_SEC = 300;
const MAILTO_MAX_LEN = 1800;
const EMPTY_DIETARY_RE = /^(?:none|n\/?a|no|na|nil|-+)$/i;

const PT_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});

function formatPtParts(date) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = {};
  for (const p of PT_FORMATTER.formatToParts(d)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute,
    weekday: parts.weekday,
  };
}

function stripQuote(v) {
  return String(v ?? '').replace(/^'/, '');
}

function padYmd(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function addDaysYmd(dateStr, deltaDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function parseEventYmd(eventDateStr) {
  const raw = String(eventDateStr || '').trim();
  if (!raw) return '';
  const plain = /^(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (plain) return plain[1];
  const zoned = /^(\d{4}-\d{2}-\d{2})T.*(?:[+-]\d{2}:\d{2})$/.exec(raw);
  if (zoned) return zoned[1];
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return formatPtParts(parsed).dateStr;
}

function observedFixedHoliday(year, month, day) {
  const dt = new Date(Date.UTC(year, month - 1, day));
  const dow = dt.getUTCDay();
  if (dow === 6) {
    return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
  }
  if (dow === 0) {
    return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  }
  return padYmd(year, month, day);
}

function nthMondayOfMonth(year, month, n) {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const firstMon = 1 + ((1 - firstDow + 7) % 7);
  return padYmd(year, month, firstMon + (n - 1) * 7);
}

function lastMondayOfMonth(year, month) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(year, month - 1, lastDay)).getUTCDay();
  const offset = (lastDow - 1 + 7) % 7;
  return padYmd(year, month, lastDay - offset);
}

export function usFederalHolidaysForYear(year) {
  return new Set([
    observedFixedHoliday(year, 1, 1),     // New Year's Day
    observedFixedHoliday(year + 1, 1, 1), // Next New Year's Day if observed on Dec 31
    nthMondayOfMonth(year, 1, 3),         // MLK Day
    nthMondayOfMonth(year, 2, 3),         // Presidents Day
    lastMondayOfMonth(year, 5),           // Memorial Day
    observedFixedHoliday(year, 6, 19),    // Juneteenth
    observedFixedHoliday(year, 7, 4),     // Independence Day
    nthMondayOfMonth(year, 9, 1),         // Labor Day
    nthMondayOfMonth(year, 10, 2),        // Columbus / Indigenous Peoples Day
    observedFixedHoliday(year, 11, 11),   // Veterans Day
    observedFixedHoliday(year, 12, 25),   // Christmas Day
  ]);
}

export function isUsFederalHoliday(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return false;
  const year = Number(m[1]);
  return usFederalHolidaysForYear(year).has(dateStr);
}

function pacific5pmIso(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  // Probe assuming PST (-08:00): 17:00 PST == 01:00 UTC next day.
  const pstCandidate = Date.UTC(y, mo - 1, d, 17 + 8, 0, 0);
  const pt = formatPtParts(pstCandidate);
  const offset = pt.hour === 17 ? '-08:00' : '-07:00';
  return `${dateStr}T17:00:00${offset}`;
}

/**
 * Computes T-3 Monday 5:00 PM PT before a Thursday luncheon; shifts to Tuesday 5:00 PM PT
 * when that Monday is a US federal holiday (e.g., MLK Day 2027-01-18 -> 2027-01-19).
 */
export function defaultHeadcountDueAt(eventDateStr) {
  const ymd = parseEventYmd(eventDateStr);
  if (!ymd) return '';
  let dueYmd = addDaysYmd(ymd, -3);
  if (isUsFederalHoliday(dueYmd)) {
    dueYmd = addDaysYmd(dueYmd, 1);
  }
  return pacific5pmIso(dueYmd);
}

function extractEmailsFromAdjustment(adj) {
  const raw = [];
  if (adj?.email) raw.push(String(adj.email));
  if (Array.isArray(adj?.emails)) {
    raw.push(...adj.emails.map(String));
  } else if (typeof adj?.emails === 'string') {
    raw.push(adj.emails);
  }
  const seen = new Set();
  const out = [];
  for (const chunk of raw) {
    for (const part of chunk.split(/[,;\s]+/)) {
      const norm = normalizeEmail(part);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
  }
  return out;
}

function collectPaidEmails(paidAttendees = []) {
  const paidEmailSet = new Set();
  for (const att of paidAttendees || []) {
    if (!att || typeof att !== 'object') continue;
    const candidates = [att.email, att.buyerEmail, att.buyer_email, att.buyer];
    for (const c of candidates) {
      const norm = normalizeEmail(c);
      if (norm) paidEmailSet.add(norm);
    }
  }
  return paidEmailSet;
}

/**
 * Cross-checks comp adjustments containing `email`/`emails` against paid Square attendee emails
 * (`buyer`/`email`), flagging `duplicateEmails` and preventing double-counting while preserving
 * manual count rows without emails.
 */
export function dedupeComps(adjustments = [], paidAttendees = []) {
  const paidEmailSet = collectPaidEmails(paidAttendees);

  const allDupes = new Set();
  let effectiveCompCount = 0;
  let rawCompCount = 0;

  const annotated = (Array.isArray(adjustments) ? adjustments : []).map((adj) => {
    const row = adj && typeof adj === 'object' ? { ...adj } : { label: String(adj || ''), count: 0 };
    const emails = extractEmailsFromAdjustment(row);
    const hasExplicitCount = row.count !== undefined && row.count !== null && row.count !== '';
    const rawCount = hasExplicitCount
      ? Math.max(0, Number(row.count) || 0)
      : emails.length;

    const rowDupes = emails.filter((e) => paidEmailSet.has(e));
    for (const d of rowDupes) allDupes.add(d);

    const effectiveCount = emails.length > 0
      ? Math.max(0, rawCount - rowDupes.length)
      : rawCount;

    rawCompCount += rawCount;
    effectiveCompCount += effectiveCount;

    return {
      ...row,
      rawCount,
      effectiveCount,
      duplicateEmails: rowDupes,
    };
  });

  return {
    adjustments: annotated,
    effectiveCompCount,
    rawCompCount,
    duplicateEmails: Array.from(allDupes),
  };
}

function parseAdjustmentsJson(raw) {
  if (Array.isArray(raw)) return raw;
  const s = stripQuote(raw).trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function resolveEventMeta(eventId, env, deps = {}) {
  if (deps.event && String(deps.event.id) === String(eventId)) {
    return deps.event;
  }
  if (Array.isArray(deps.events)) {
    const found = deps.events.find((e) => String(e.id) === String(eventId));
    if (found) return found;
  }
  const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
  return (events || []).find((e) => String(e.id) === String(eventId)) || null;
}

async function fetchPaidSquareAttendees(eventId, env, deps = {}) {
  if (Array.isArray(deps.paidAttendees)) {
    return deps.paidAttendees;
  }

  if (Array.isArray(deps.squareOrders)) {
    const { eventVariationMap } = await resolveEventsAndVariations(env, deps);
    const caches = { customers: new Map(), payments: new Map() };
    const rows = [];
    for (const order of deps.squareOrders) {
      if (!isPaidTicketOrder(order, eventVariationMap)) continue;
      const byEv = await orderToEventSeats(order, eventVariationMap, env, deps, caches);
      rows.push(...(byEv.get(eventId) || []));
    }
    return rows;
  }

  // Square only knows the tickets of luncheons on sale. One that is over is read from the Attendees tab below.
  const live = env?.SQUARE_TOKEN && deps.fetchLiveSquare !== false ? await resolveEventsAndVariations(env, deps) : null;
  const tickets = live?.eventVariationMap || {};
  const onSale = [...(tickets instanceof Map ? tickets.values() : Object.values(tickets))].includes(eventId);
  if (onSale) {
    const { eventVariationMap } = live;
    const locRes = await squareFetch(env, '/locations', null, deps);
    const locationIds = (locRes.locations || []).map((l) => l.id).filter(Boolean);
    const since = new Date(Date.now() - 200 * 86400e3).toISOString();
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
              state_filter: { states: ['OPEN', 'COMPLETED'] },
              date_time_filter: { created_at: { start_at: since } },
            },
            sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' },
          },
        }, deps);
        orders.push(...(res.orders || []));
        cursor = res.cursor;
      } while (cursor);
    }
    const caches = { customers: new Map(), payments: new Map() };
    const rows = [];
    for (const order of orders) {
      if (!isPaidTicketOrder(order, eventVariationMap)) continue;
      const byEv = await orderToEventSeats(order, eventVariationMap, env, deps, caches);
      rows.push(...(byEv.get(eventId) || []));
    }
    return rows;
  }

  if (!deps.bypassCache && env?.APWA_KV) {
    const cachedRoster = await env.APWA_KV.get(`roster:${eventId}`, 'json').catch(() => null);
    if (cachedRoster && Array.isArray(cachedRoster.rows)) {
      return cachedRoster.rows;
    }
  }

  const ids = sheetIds(env);
  const roRows = await readTab(env, ids.checkin, `${SHEET_ROSTER}!A:Q`, deps);
  const out = [];
  for (let i = 1; i < roRows.length; i++) {
    const r = roRows[i];
    if (String(r[16] || '').trim() !== String(eventId)) continue;
    out.push({
      id: String(r[15] || ''),
      name: stripQuote(r[3]),
      extra: stripQuote(r[4]),
      qty: Number(r[5]) || 1,
      type: stripQuote(r[6]),
      dietary: stripQuote(r[7]),
      buyer: stripQuote(r[8]),
      email: stripQuote(r[9]),
      phone: stripQuote(r[10]),
      created: String(r[11] || ''),
    });
  }
  return out;
}

async function readHeadcountSheetRecord(eventId, env, deps = {}) {
  const bypassCache = Boolean(deps?.bypassCache);
  const cacheKey = `headcount:${eventId}`;

  if (!bypassCache && env?.APWA_KV) {
    const cached = await env.APWA_KV.get(cacheKey, 'json').catch(() => null);
    if (cached && typeof cached === 'object') {
      return cached;
    }
  }

  const ids = sheetIds(env);
  const rows = await readTab(env, ids.checkin, `${SHEET_HEADCOUNT}!A:K`, deps);
  const startIdx = rows.length > 0 && String(rows[0][0] || '').trim() === HC_HEAD[0] ? 1 : 0;

  let record = {
    eventId: String(eventId),
    eventName: '',
    eventDate: '',
    headcountDueAt: '',
    revision: 0,
    adjustments: [],
    notes: '',
    sentAt: null,
    sentBy: null,
  };

  for (let i = startIdx; i < rows.length; i++) {
    const r = rows[i];
    if (String(r[HC_C['Event ID']] || '').trim() !== String(eventId)) continue;
    record = {
      eventId: String(eventId),
      eventName: stripQuote(r[HC_C['Event Name']]),
      eventDate: stripQuote(r[HC_C['Event Date']]),
      headcountDueAt: stripQuote(r[HC_C['Headcount Due At']]),
      revision: Number(r[HC_C.Revision]) || 0,
      adjustments: parseAdjustmentsJson(r[HC_C['Adjustments JSON']]),
      notes: stripQuote(r[HC_C.Notes]),
      sentAt: stripQuote(r[HC_C['Sent At']]).trim() || null,
      sentBy: stripQuote(r[HC_C['Sent By']]).trim() || null,
      sentTotal: stripQuote(r[HC_C['Sent Total']]).trim() === '' ? null : Number(r[HC_C['Sent Total']]),
      sentNotes: stripQuote(r[HC_C['Sent Notes']]),
    };
    break;
  }

  if (!bypassCache && env?.APWA_KV) {
    await env.APWA_KV.put(cacheKey, JSON.stringify(record), { expirationTtl: HEADCOUNT_CACHE_TTL_SEC });
  }

  return record;
}

/**
 * Reads the authoritative `Headcount` Sheet row (with optional 5-min KV cache bypass),
 * joins live paid Square attendees, dedupes comps, and computes totals & venue metadata.
 */
export async function getHeadcount(eventId, env, deps = {}) {
  const id = String(eventId || '').trim();
  if (!id) throw new Error('Missing eventId');

  const [sheetRec, eventMeta, paidAttendees] = await Promise.all([
    readHeadcountSheetRecord(id, env, deps),
    resolveEventMeta(id, env, deps),
    fetchPaidSquareAttendees(id, env, deps),
  ]);

  const eventName = sheetRec.eventName || eventMeta?.name || '';
  const eventDate = sheetRec.eventDate || parseEventYmd(eventMeta?.date || eventMeta?.start || '');
  const headcountDueAt = sheetRec.headcountDueAt
    || eventMeta?.headcountDueAt
    || defaultHeadcountDueAt(eventDate);

  let paidSeats = 0;
  const ticketBreakdown = {};
  const dietaryList = [];

  for (const att of paidAttendees) {
    const seats = Math.max(0, att.qty === undefined || att.qty === null ? 1 : (Number(att.qty) || 0));
    paidSeats += seats;
    const ticketType = String(att.type || '').trim() || 'General';
    ticketBreakdown[ticketType] = (ticketBreakdown[ticketType] || 0) + seats;

    const diet = String(att.dietary || '').trim();
    if (diet && !EMPTY_DIETARY_RE.test(diet)) {
      dietaryList.push({
        source: 'square',
        name: String(att.name || att.buyer || '').trim(),
        note: diet,
      });
    }
  }

  const deduped = dedupeComps(sheetRec.adjustments, paidAttendees);
  for (const adj of deduped.adjustments) {
    const diet = String(adj.dietary || '').trim();
    if (adj.effectiveCount > 0 && diet && !EMPTY_DIETARY_RE.test(diet)) {
      dietaryList.push({
        source: 'comp',
        name: String(adj.label || adj.id || 'Comp').trim(),
        note: diet,
      });
    }
  }

  const finalTotal = paidSeats + deduped.effectiveCompCount;
  const paidEmails = Array.from(collectPaidEmails(paidAttendees));
  const officers = Array.isArray(deps.officers) ? deps.officers : [];
  const officerChair = officers.find((o) => /^(?:branch\s+)?chair$/i.test(String(o?.role || '').trim()) && String(o?.email || '').trim())?.email || '';
  const chairEmail = String(deps.chairEmail || '').trim()
    || String(env?.CHAIR_EMAIL || '').trim()
    || String(officerChair).trim()
    || 'apwann.chair@gmail.com';

  return {
    ok: true,
    eventId: id,
    eventName,
    eventDate,
    headcountDueAt,
    revision: sheetRec.revision,
    paidSeats,
    effectiveCompCount: deduped.effectiveCompCount,
    rawCompCount: deduped.rawCompCount,
    finalTotal,
    ticketBreakdown,
    dietaryList,
    adjustments: deduped.adjustments,
    paidEmails,
    duplicateEmails: deduped.duplicateEmails,
    notes: sheetRec.notes,
    sentAt: sheetRec.sentAt,
    sentBy: sheetRec.sentBy,
    sentTotal: sheetRec.sentTotal ?? null,
    sentNotes: sheetRec.sentNotes || '',
    chairEmail,
    venue: {
      name: String(env?.VENUE_NAME || ''),
      email: String(env?.VENUE_EMAIL || ''),
      contact: String(env?.VENUE_CONTACT || ''),
      notes: String(env?.VENUE_NOTES || ''),
    },
    paidAttendeesCount: paidAttendees.length,
  };
}

function withFallbackRosterLock(env, deps) {
  if (deps?.rosterLock || env?.ROSTER_LOCK) return deps;
  return { ...deps, rosterLock: new RosterLock({}, env, deps) };
}

/**
 * Saves headcount adjustments/notes/headcountDueAt via RosterLock with optimistic revision check (409 on conflict)
 * and invalidates the short-TTL KV cache.
 */
export async function saveHeadcount(eventId, patch = {}, officerEmail = '', env = {}, deps = {}) {
  const id = String(eventId || '').trim();
  if (!id) return { ok: false, status: 400, error: 'Missing eventId' };

  const eventMeta = await resolveEventMeta(id, env, deps);
  const payload = {
    eventId: id,
    officerEmail: String(officerEmail || '').trim(),
    expectedRevision: patch.expectedRevision,
    eventName: patch.eventName !== undefined ? patch.eventName : eventMeta?.name,
    eventDate: patch.eventDate !== undefined
      ? patch.eventDate
      : (eventMeta ? parseEventYmd(eventMeta.date || eventMeta.start) : undefined),
    headcountDueAt: patch.headcountDueAt,
    adjustments: patch.adjustments,
    notes: patch.notes,
  };

  const result = await callRosterLock(env, 'headcount-save', payload, withFallbackRosterLock(env, deps));
  if (result?.ok && env?.APWA_KV) {
    await env.APWA_KV.delete(`headcount:${id}`);
  }
  return result;
}

/**
 * Marks the luncheon headcount as sent by `officerEmail` via RosterLock and invalidates KV cache.
 */
export async function markHeadcountSent(eventId, officerEmail = '', env = {}, deps = {}) {
  const id = String(eventId || '').trim();
  if (!id) return { ok: false, status: 400, error: 'Missing eventId' };

  const eventMeta = await resolveEventMeta(id, env, deps);
  const sentAt = deps.sentAt || new Date().toISOString();
  const payload = {
    eventId: id,
    officerEmail: String(officerEmail || '').trim(),
    sentBy: String(officerEmail || '').trim(),
    sentAt,
    expectedRevision: deps.expectedRevision,
    eventName: deps.eventName !== undefined ? deps.eventName : eventMeta?.name,
    eventDate: deps.eventDate !== undefined
      ? deps.eventDate
      : (eventMeta ? parseEventYmd(eventMeta.date || eventMeta.start) : undefined),
    headcountDueAt: deps.headcountDueAt,
    sentTotal: deps.sentTotal,
  };

  const result = await callRosterLock(env, 'headcount-sent', payload, withFallbackRosterLock(env, deps));
  if (result?.ok && env?.APWA_KV) {
    await env.APWA_KV.delete(`headcount:${id}`);
  }
  return result;
}

function formatDietaryLine(item) {
  if (typeof item === 'string') return item;
  const who = item?.name ? `${item.name}: ` : '';
  return `${who}${item?.note || ''}`.trim();
}

function buildMailtoHref(to, cc, subject, body) {
  const parts = [];
  if (cc) parts.push(`cc=${encodeURIComponent(cc)}`);
  if (subject) parts.push(`subject=${encodeURIComponent(subject)}`);
  if (body) parts.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${to}${parts.length ? `?${parts.join('&')}` : ''}`;
}

function tablesText(total) {
  const tables = Math.ceil((Number(total) || 0) / 8);
  const open = tables * 8 - (Number(total) || 0);
  return `${tables} table${tables === 1 ? '' : 's'} of 8${open ? ` (${tables * 8} seats, ${open} open)` : ''}`;
}

/**
 * Builds venue headcount email `{ to, cc, subject, fullText, mailtoUrl }`.
 * Guarantees `mailtoUrl.length < 1800` so Outlook's ~2 KB mailto limit is never exceeded.
 */
export function buildVenueEmail(headcount = {}, env = {}) {
  const to = String(headcount?.venue?.email || env?.VENUE_EMAIL || '').trim();
  const cc = String(headcount?.chairEmail || env?.CHAIR_EMAIL || 'apwann.chair@gmail.com').trim();
  const eventName = String(headcount.eventName || headcount.eventId || 'APWA Luncheon').trim();
  const eventDate = String(headcount.eventDate || '').trim();
  const venueName = String(headcount?.venue?.name || env?.VENUE_NAME || '').trim();
  const contact = String(headcount?.venue?.contact || env?.VENUE_CONTACT || '').trim().split(/\s+/)[0];
  const hello = contact ? `Hello ${contact},` : venueName ? `Hello ${venueName} team,` : 'Hello,';

  const subjectBase = `APWA Northern Nevada Headcount - ${eventName}${eventDate ? ` (${eventDate})` : ''}`;
  const subject = subjectBase.slice(0, 160);

  const ticketLines = Object.entries(headcount.ticketBreakdown || {})
    .map(([type, count]) => `  - ${type}: ${count}`);
  const compLines = (headcount.adjustments || [])
    .filter((a) => (a.effectiveCount ?? a.count ?? 0) > 0)
    .map((a) => `  - ${a.label || a.id || 'Adjustment'}: ${a.effectiveCount ?? a.count}`);
  const dietaryItems = (headcount.dietaryList || []).map(formatDietaryLine).filter(Boolean);

  const fullLines = [
    hello,
    '',
    `Please find our final guaranteed headcount for ${eventName}${eventDate ? ` on ${eventDate}` : ''}:`,
    '',
    `FINAL GUARANTEED HEADCOUNT: ${headcount.finalTotal ?? 0}`,
    ...(headcount.finalTotal ? [`Tables: ${tablesText(headcount.finalTotal)}`] : []),
    `- Paid registrations: ${headcount.paidSeats ?? 0}`,
    ...ticketLines,
    `- Comps / adjustments: ${headcount.effectiveCompCount ?? 0}`,
    ...compLines,
    '',
    `Dietary notes (${dietaryItems.length}):`,
    ...(dietaryItems.length ? dietaryItems.map((d) => `  - ${d}`) : ['  - None reported']),
  ];

  const venueNotes = String(headcount?.venue?.notes || env?.VENUE_NOTES || '').trim();
  const customNotes = String(headcount.notes || '').trim();
  if (customNotes || venueNotes) {
    fullLines.push('', 'Setup / AV / Venue notes:');
    if (customNotes) fullLines.push(`  ${customNotes}`);
    if (venueNotes) fullLines.push(`  ${venueNotes}`);
  }
  fullLines.push('', 'Thank you,', 'APWA Northern Nevada Branch');
  const fullText = fullLines.join('\n');

  let mailtoUrl = buildMailtoHref(to, cc, subject, fullText);
  if (mailtoUrl.length < MAILTO_MAX_LEN) {
    return { to, cc, subject, fullText, mailtoUrl };
  }

  // Graceful summary fallback when long dietary/AV lists would exceed 1800 chars.
  const summaryLines = [
    hello,
    '',
    `Event: ${eventName}${eventDate ? ` (${eventDate})` : ''}`,
    `FINAL GUARANTEED HEADCOUNT: ${headcount.finalTotal ?? 0}`,
    ...(headcount.finalTotal ? [`Tables: ${tablesText(headcount.finalTotal)}`] : []),
    `Paid: ${headcount.paidSeats ?? 0} | Comps/Adj: ${headcount.effectiveCompCount ?? 0}`,
    `Dietary notes: ${dietaryItems.length} item(s).`,
  ];

  const headerAndFooter = (dietSlice, truncatedCount, noteSlice) => {
    const bodyParts = [...summaryLines];
    for (const d of dietSlice) bodyParts.push(`- ${d}`);
    if (truncatedCount > 0) {
      bodyParts.push(`... (+${truncatedCount} more dietary notes; please use Copy Full Text on ${SITE}/board/#headcount)`);
    }
    if (noteSlice) bodyParts.push('', `Notes: ${noteSlice}`);
    bodyParts.push('', 'Thank you, APWA Northern Nevada Branch');
    return bodyParts.join('\n');
  };

  const noteSummary = [customNotes, venueNotes].filter(Boolean).join('; ').slice(0, 180);
  const includedDiet = [];
  for (let i = 0; i < dietaryItems.length; i++) {
    const item = dietaryItems[i].slice(0, 90);
    const candidateBody = headerAndFooter([...includedDiet, item], dietaryItems.length - (i + 1), noteSummary);
    if (buildMailtoHref(to, cc, subject, candidateBody).length < MAILTO_MAX_LEN) {
      includedDiet.push(item);
    } else {
      break;
    }
  }

  let body = headerAndFooter(includedDiet, dietaryItems.length - includedDiet.length, noteSummary);
  mailtoUrl = buildMailtoHref(to, cc, subject, body);

  if (mailtoUrl.length >= MAILTO_MAX_LEN) {
    body = headerAndFooter([], dietaryItems.length, '');
    mailtoUrl = buildMailtoHref(to, cc, subject, body);
  }

  while (mailtoUrl.length >= MAILTO_MAX_LEN && body.length > 0) {
    body = body.slice(0, Math.max(0, body.length - 40));
    mailtoUrl = buildMailtoHref(to, cc, subject, body);
  }

  if (mailtoUrl.length >= MAILTO_MAX_LEN) {
    mailtoUrl = buildMailtoHref(to, cc, subject.slice(0, 80), '').slice(0, MAILTO_MAX_LEN - 1);
  }

  return { to, cc, subject, fullText, mailtoUrl };
}
