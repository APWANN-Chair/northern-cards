import { verifyAccessJwt } from './auth.js';
import {
  SHEET_CHECKINS,
  SHEET_FEEDBACK,
  SHEET_ROSTER,
  SHEET_SPONSORS,
  SP_C,
  SP_STATUSES,
  sheetIds,
  sponsorRowKey,
} from './constants.js';
import { callRosterLock } from './roster-lock.js';
import * as defaultSheets from './sheets.js';
import { jsonResponse } from './utils.js';

const BOARD_HEADERS = {
  'Cache-Control': 'private, no-store',
};

function boardJson(data, status = 200) {
  return jsonResponse(data, status, BOARD_HEADERS);
}

function stripQuote(v) {
  return String(v ?? '').replace(/^'/, '');
}

function parseBool(v) {
  return v === true || String(v).trim().toLowerCase() === 'true' || String(v).trim().toLowerCase() === 'yes';
}

function rowsToAttendees(roRows, filterEventId) {
  const eventsMap = new Map();
  for (let i = 1; i < roRows.length; i++) {
    const r = roRows[i];
    const evId = String(r[16] || '').trim();
    if (!evId || (filterEventId && evId !== filterEventId)) continue;
    if (!eventsMap.has(evId)) {
      eventsMap.set(evId, {
        id: evId,
        name: stripQuote(r[1]),
        when: stripQuote(r[2]),
        rows: [],
      });
    }
    eventsMap.get(evId).rows.push({
      n: Number(r[0]) || eventsMap.get(evId).rows.length + 1,
      name: stripQuote(r[3]),
      extra: stripQuote(r[4]),
      qty: Number(r[5]) || 1,
      type: stripQuote(r[6]),
      dietary: stripQuote(r[7]),
      buyer: stripQuote(r[8]),
      email: stripQuote(r[9]),
      phone: stripQuote(r[10]),
      created: String(r[11] || ''),
      id: String(r[15] || ''),
    });
  }
  return Array.from(eventsMap.values());
}

function rowsToChecks(ckRows, filterEventId) {
  const checks = {};
  for (let i = 1; i < ckRows.length; i++) {
    const r = ckRows[i];
    const evId = String(r[0] || '').trim();
    if (!evId || (filterEventId && evId !== filterEventId)) continue;
    checks[String(r[2] || '')] = {
      in: parseBool(r[4]),
      by: stripQuote(r[5]),
      at: String(r[6] || ''),
    };
  }
  return checks;
}

async function handleGetAttendees(url, env, deps) {
  const eventId = url.searchParams.get('eventId') || '';
  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);

  if (env?.APWA_KV && eventId) {
    const [roster, checks] = await Promise.all([
      env.APWA_KV.get(`roster:${eventId}`, 'json').catch(() => null),
      env.APWA_KV.get(`checkins:${eventId}`, 'json').catch(() => null),
    ]);
    if (roster) {
      let resolvedChecks = checks;
      if (!resolvedChecks) {
        const ckRows = await sheets.getValues(env, ids.checkin, `${SHEET_CHECKINS}!A:H`, opts).catch(() => []);
        resolvedChecks = rowsToChecks(ckRows, eventId);
      }
      return boardJson({
        ok: true,
        eventId,
        events: [roster],
        rows: roster.rows || [],
        checks: resolvedChecks || {},
        now: new Date().toISOString(),
      });
    }
  }

  const [roRows, ckRows] = await Promise.all([
    sheets.getValues(env, ids.checkin, `${SHEET_ROSTER}!A:Q`, opts).catch(() => []),
    sheets.getValues(env, ids.checkin, `${SHEET_CHECKINS}!A:H`, opts).catch(() => []),
  ]);
  const events = rowsToAttendees(roRows, eventId);
  const targetEventId = eventId || events[0]?.id || '';
  const checks = targetEventId ? rowsToChecks(ckRows, targetEventId) : {};

  return boardJson({
    ok: true,
    eventId: targetEventId,
    events,
    rows: events[0]?.rows || [],
    checks,
    now: new Date().toISOString(),
  });
}

async function handlePostCheckin(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const rawChanges = Array.isArray(body?.changes) ? body.changes : [body];
  const validChanges = rawChanges
    .filter((c) => c && (c.event || body.event) && c.id)
    .map((c) => ({
      event: String(c.event || body.event),
      eventName: String(c.eventName || body.eventName || ''),
      id: String(c.id),
      name: String(c.name || ''),
      in: !!c.in,
      by: auth.email,
      at: c.at || new Date().toISOString(),
    }));

  if (validChanges.length === 0) {
    return boardJson({ ok: false, error: 'Missing event or attendee id' }, 400);
  }

  const eventId = String(body.event || validChanges[0].event);
  const res = await callRosterLock(env, 'checkin-set', {
    event: eventId,
    changes: validChanges,
  }, deps);

  return boardJson({
    ...res,
    by: auth.email,
  }, res.ok === false ? (res.status || 400) : 200);
}

async function handleGetSponsors(env, deps) {
  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);
  const rows = await sheets.getValues(env, ids.sponsors, `${SHEET_SPONSORS}!A:M`, opts).catch(() => []);

  const sponsors = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const company = stripQuote(r[SP_C.Company]);
    if (!company) continue;
    sponsors.push({
      key: sponsorRowKey(r),
      sponsorId: stripQuote(r[SP_C['Sponsor ID']]),
      company,
      contact: stripQuote(r[SP_C.Contact]),
      email: stripQuote(r[SP_C.Email]),
      phone: stripQuote(r[SP_C.Phone]),
      luncheon: stripQuote(r[SP_C.Luncheon]),
      eventId: stripQuote(r[SP_C['Event ID']]),
      status: stripQuote(r[SP_C.Status]),
      amount: stripQuote(r[SP_C.Amount]),
      logo: stripQuote(r[SP_C.Logo]),
      notes: stripQuote(r[SP_C.Notes]),
      received: String(r[SP_C.Received] || ''),
    });
  }

  return boardJson({ ok: true, sponsors, statuses: SP_STATUSES });
}

async function handlePostSponsorStatus(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  if (!body?.status || !SP_STATUSES.includes(body.status)) {
    return boardJson({ ok: false, error: 'Invalid sponsor status' }, 400);
  }
  if (!body.row && !body.sponsorId && !body.invoiceId) {
    return boardJson({ ok: false, error: 'Missing sponsor identifier' }, 400);
  }

  const res = await callRosterLock(env, 'sponsor-status', {
    row: body.row,
    sponsorId: body.sponsorId,
    invoiceId: body.invoiceId,
    status: body.status,
    amount: body.amount,
    notes: body.notes,
    updatedBy: auth.email,
  }, deps);

  return boardJson(res, res.ok === false ? (res.status || 400) : 200);
}

async function handleGetFeedback(env, deps) {
  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);
  const rows = await sheets.getValues(env, ids.checkin, `${SHEET_FEEDBACK}!A:I`, opts).catch(() => []);

  const byId = new Map();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const id = String(r[1] || '') || String(r[2] || '');
    const overall = Number(r[3]);
    if (!id || !overall) continue;

    if (!byId.has(id)) {
      byId.set(id, {
        id,
        name: stripQuote(r[2]),
        n: 0,
        overallSum: 0,
        speakerSum: 0,
        speakerCount: 0,
        comments: [],
        topics: [],
        last: '',
      });
    }
    const entry = byId.get(id);
    entry.n++;
    entry.overallSum += overall;
    if (r[4] !== '' && r[4] !== null && r[4] !== undefined) {
      const sp = Number(r[4]);
      if (Number.isFinite(sp) && sp > 0) {
        entry.speakerSum += sp;
        entry.speakerCount++;
      }
    }
    const when = String(r[0] || '');
    const commentText = stripQuote(r[5]).trim();
    if (commentText) entry.comments.push({ at: when, overall, text: commentText });
    const topicText = stripQuote(r[6]).trim();
    if (topicText) entry.topics.push(topicText);
    if (when > entry.last) entry.last = when;
  }

  const round1 = (x) => Math.round(x * 10) / 10;
  const luncheons = Array.from(byId.values())
    .map((e) => ({
      id: e.id,
      name: e.name,
      responses: e.n,
      overall: round1(e.overallSum / e.n),
      speaker: e.speakerCount ? round1(e.speakerSum / e.speakerCount) : null,
      comments: e.comments.slice(-50).reverse(),
      topics: e.topics.slice(-50).reverse(),
      last: e.last,
    }))
    .sort((a, b) => b.last.localeCompare(a.last));

  return boardJson({ ok: true, luncheons });
}

export async function handleBoardApi(request, env, ctx, deps = {}) {
  const auth = await verifyAccessJwt(request, env, {
    fetchImpl: deps.fetchImpl,
    nowMs: deps.nowMs,
  });
  if (!auth.ok) {
    return boardJson({ ok: false, error: auth.error || 'Unauthorized' }, 401);
  }

  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/board/attendees' && request.method === 'GET') {
    return handleGetAttendees(url, env, deps);
  }
  if (path === '/api/board/checkin' && request.method === 'POST') {
    return handlePostCheckin(request, auth, env, deps);
  }
  if (path === '/api/board/sponsors' && request.method === 'GET') {
    return handleGetSponsors(env, deps);
  }
  if (path === '/api/board/sponsors/status' && request.method === 'POST') {
    return handlePostSponsorStatus(request, auth, env, deps);
  }
  if (path === '/api/board/feedback' && request.method === 'GET') {
    return handleGetFeedback(env, deps);
  }

  return boardJson({ ok: false, error: 'Not found' }, 404);
}
