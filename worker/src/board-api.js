import { verifyAccessJwt } from './auth.js';
import {
  DEFAULT_SPONSOR_FEE,
  SHEET_CHECKINS,
  SHEET_FEEDBACK,
  SHEET_ROSTER,
  SHEET_SPONSORS,
  SP_C,
  SP_STATUSES,
  sheetIds,
  sponsorRowKey,
} from './constants.js';
import { assembleNewsletter, composeAdHocEmail, markJobsAnnounced, MEMBER_LINE, resolveAudience } from './email-composer.js';
import { buildEmailEvent } from './email-event.js';
import { agendaRequest } from './agenda.js';
import { certificateRequest } from './certificates.js';
import { emailFiles } from './email-files.js';
import { listLstmpl } from './email-lstmpl.js';
import { changeSavedMessage, listSavedMessages } from './email-saved.js';
import {
  buildVenueEmail,
  getHeadcount,
  markHeadcountSent,
  saveHeadcount,
} from './headcount.js';
import { createLookKit, readLook, saveLook } from './email-look.js';
import { createGmailBulkDrafter, createGmailDrafter, createNewsletterKit, createTemplateReader } from './gmail.js';
import { handleLinkedIn } from './linkedin.js';
import { callRosterLock } from './roster-lock.js';
import { sendBulkEmail, sendSingleEmail } from './ses.js';
import * as defaultSheets from './sheets.js';
import { isCurrentOfficer } from './officers.js';
import { readTab } from './sheets.js';
import {
  handleGetBoardSpeakerHeadshot,
  handleGetBoardSpeakers,
  handlePostBoardSpeakerDraft,
  handlePostBoardSpeakerDescription,
  handlePostBoardSpeakerSquare,
  handlePostBoardSpeakerStatus,
} from './speakers.js';
import { cancelSquareInvoice, handleGetBoardSponsorInvoice, handleGetBoardSponsorLogo, handlePostBoardSponsorConfirm, logoUploadLink, shortLuncheon } from './sponsor-loop.js';
import { resolveEventsAndVariations } from './square.js';
import { currentFy, forgetStats, getStats, isValidFy, refreshStats, statsToCsv } from './stats.js';
import { signUnsubToken } from './unsubscribe.js';
import { base64Encode, cleanText, jsonResponse, normalizeEmail } from './utils.js';

const DEFAULT_PROMO_JSON_URL = 'https://apwann-chair.github.io/northern-cards/promo.json';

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
  const ids = sheetIds(env);

  if (env?.APWA_KV && eventId) {
    const [roster, checks] = await Promise.all([
      env.APWA_KV.get(`roster:${eventId}`, 'json').catch(() => null),
      env.APWA_KV.get(`checkins:${eventId}`, 'json').catch(() => null),
    ]);
    if (roster) {
      let resolvedChecks = checks;
      if (!resolvedChecks) {
        const ckRows = await readTab(env, ids.checkin, `${SHEET_CHECKINS}!A:H`, deps);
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
    readTab(env, ids.checkin, `${SHEET_ROSTER}!A:Q`, deps),
    readTab(env, ids.checkin, `${SHEET_CHECKINS}!A:H`, deps),
  ]);
  const events = rowsToAttendees(roRows, eventId);
  const targetEventId = eventId || events[0]?.id || '';
  const checks = targetEventId ? rowsToChecks(ckRows, targetEventId) : {};

  // When the registrations last came in from Square (the hourly job, worker/src/square.js).
  const synced = await env?.APWA_KV?.get('reconcile:last', 'json').catch(() => null);

  return boardJson({
    ok: true,
    squareAt: synced?.at || '',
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

/** The link where a confirmed sponsor's logo is uploaded or replaced; '' for anyone else. */
async function sponsorLogoLink(r, env, deps) {
  if (!['Confirmed', 'Paid', 'Thanked'].includes(stripQuote(r[SP_C.Status]))) return '';
  return logoUploadLink(env, deps, {
    sponsorId: stripQuote(r[SP_C['Sponsor ID']]).trim(),
    company: stripQuote(r[SP_C.Company]),
    eventId: stripQuote(r[SP_C['Event ID']]),
  });
}

async function handleGetSponsors(env, deps) {
  const ids = sheetIds(env);
  const rows = await readTab(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, deps);

  const sponsors = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const company = stripQuote(r[SP_C.Company]);
    if (!company) continue;
    sponsors.push({
      logoUploadUrl: await sponsorLogoLink(r, env, deps),
      key: sponsorRowKey(r),
      sponsorId: stripQuote(r[SP_C['Sponsor ID']]),
      invoiceId: stripQuote(r[SP_C['Invoice ID']]),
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

  return boardJson({
    ok: true,
    sponsors,
    statuses: SP_STATUSES,
    r2PublicBase: String(env?.R2_PUBLIC_BASE || '').trim(),
    flatFee: Number(env?.SPONSOR_FLAT_FEE || DEFAULT_SPONSOR_FEE),
    // The board's email links open in this account; only a Gmail address can.
    gmailAccount: /@gmail\.com$/i.test(String(env?.CHAIR_EMAIL || '').trim()) ? String(env.CHAIR_EMAIL).trim() : '',
  });
}

/** Starts an email to a sponsor as a draft in the chapter Gmail; nothing is sent. The address comes from the Sheet, not the request. */
async function handlePostSponsorDraft(request, env, deps) {
  const body = await request.json().catch(() => null);
  const key = String(body?.row || '').trim();
  if (!key) return boardJson({ ok: false, error: 'Missing sponsor identifier' }, 400);
  const draftEmail = deps.draftEmail || createGmailDrafter(env, deps);
  if (!draftEmail) return boardJson({ ok: false, error: 'draft_unconfigured' }, 503);

  const rows = await readTab(env, sheetIds(env).sponsors, `${SHEET_SPONSORS}!A:N`, deps);
  const r = rows.find((x, i) => i > 0 && sponsorRowKey(x) === key);
  const to = normalizeEmail(stripQuote(r?.[SP_C.Email]));
  if (!to) return boardJson({ ok: false, error: r ? 'no_email' : 'missing' }, r ? 400 : 404);

  const first = stripQuote(r[SP_C.Contact]).trim().split(/\s+/)[0];
  const luncheon = stripQuote(r[SP_C.Luncheon]).trim();
  const logoLink = stripQuote(r[SP_C.Logo]).trim() ? '' : await sponsorLogoLink(r, env, deps);
  const id = stripQuote(r[SP_C['Sponsor ID']]).trim() || String(r[SP_C.Received] || '').trim();
  try {
    const draft = await draftEmail({
      to,
      subject: `APWA Northern Nevada luncheon sponsorship${luncheon ? ` — ${shortLuncheon(luncheon)}` : ''}`,
      text: `${first ? `Hi ${first},` : 'Hello,'}\n\n${logoLink ? `Please upload your company logo here (PNG, JPG or SVG):\n${logoLink}\n` : ''}`,
      ...(id ? { draftKey: `sponsor_${id}`, keep: true } : {}),
    });
    return boardJson({ ok: true, threadId: String(draft?.threadId || '') });
  } catch (err) {
    return boardJson({ ok: false, error: err?.message || 'draft_failed' }, 502);
  }
}

async function handlePostSponsorDelete(request, auth, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body?.row) return boardJson({ ok: false, error: 'Missing sponsor identifier' }, 400);
  // An unpaid Square invoice is cancelled first, so nobody can pay for a sponsorship that is gone.
  const rows = await (deps.sheets || defaultSheets).getValues(env, sheetIds(env).sponsors, `${SHEET_SPONSORS}!A:N`, { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs });
  const matches = rows.slice(1).filter((r) => sponsorRowKey(r) === String(body.row).trim());
  const invoiceId = matches.length === 1 ? stripQuote(matches[0][SP_C['Invoice ID']]).trim() : '';
  let cancelledInvoiceId = '';
  if (invoiceId && ['Inquiry', 'Declined'].includes(String(matches[0][SP_C.Status] || '').trim())) {
    try {
      if (!(await cancelSquareInvoice(env, invoiceId, deps))) return boardJson({ ok: false, error: 'invoice_paid' }, 409);
    } catch (err) {
      console.warn('Square invoice not cancelled:', err?.message || err);
      return boardJson({ ok: false, error: 'invoice_cancel' }, 502);
    }
    cancelledInvoiceId = invoiceId;
  }
  const res = await callRosterLock(env, 'sponsor-delete', { row: body.row, cancelledInvoiceId, updatedBy: auth.email }, deps);
  if (res.ok !== false) await forgetStats(env, deps);
  return boardJson(res, res.ok === false ? res.status || 400 : 200);
}

const LOGO_BY_EMAIL = 'Received by email';

async function handlePostSponsorStatus(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  // Status, amount, luncheon: whichever is sent is saved. An empty eventId means "not sure yet".
  const hasAmount = body?.amount !== undefined && body?.amount !== null && body?.amount !== '';
  const amount = hasAmount ? Number(body.amount) : undefined;
  if (hasAmount && !(amount >= 0 && amount <= 100000)) {
    return boardJson({ ok: false, error: 'Invalid amount' }, 400);
  }
  const hasMove = body?.eventId !== undefined && body?.eventId !== null;
  const eventId = hasMove ? String(body.eventId).trim() : undefined;
  const luncheon = hasMove && eventId ? cleanText(body.luncheon, 160) : '';
  if (hasMove && (!/^[A-Za-z0-9]{0,60}$/.test(eventId) || Boolean(eventId) !== Boolean(luncheon))) {
    return boardJson({ ok: false, error: 'Invalid luncheon' }, 400);
  }
  // The logo came by email: a label only. An uploaded logo is saved by the upload page.
  const hasLogo = body?.logo === '' || body?.logo === LOGO_BY_EMAIL;
  if (body?.status ? !SP_STATUSES.includes(body.status) : !hasAmount && !hasMove && !hasLogo) {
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
    amount,
    ...(hasMove ? { eventId, luncheon } : {}),
    ...(hasLogo ? { logo: body.logo } : {}),
    notes: body.notes,
    updatedBy: auth.email,
  }, deps);
  if (res.ok !== false) await forgetStats(env, deps);

  return boardJson(res, res.ok === false ? (res.status || 400) : 200);
}

/** Names one response for the board without putting its email in the key. */
async function feedbackKey(r) {
  const id = [r[0], r[1], normalizeEmail(stripQuote(r[8]))].map((x) => String(x ?? '').trim()).join('|');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Feedback about the board, the website and so on, not a luncheon (FB_TOPICS). */
const isTopicRow = (r) => String(r[1] || '').startsWith('topic-');

/** The start of a reply to someone who left an email with their feedback. */
function feedbackReply(r) {
  const first = stripQuote(r[7]).trim().split(/\s+/)[0];
  const topic = isTopicRow(r);
  const luncheon = topic ? '' : shortLuncheon(stripQuote(r[2]));
  const comment = stripQuote(r[5]).trim();
  const topics = stripQuote(r[6]).trim();
  const wrote = [comment && `"${comment}"`, topics && `Topics you would like next: "${topics}"`].filter(Boolean);
  return {
    subject: topic ? `Your APWA feedback — ${stripQuote(r[2])}` : `Your APWA luncheon feedback${luncheon ? ` — ${luncheon}` : ''}`,
    text: `${first ? `Hi ${first},` : 'Hello,'}\n\nThank you for your feedback${luncheon ? ` on the ${luncheon}` : ''}.${wrote.length ? ` You wrote:\n\n${wrote.join('\n\n')}` : ''}\n\n`,
  };
}

/** Starts a reply to a feedback response as a draft in the chapter Gmail; nothing is sent. The address comes from the Sheet, not the request. */
async function handlePostFeedbackDraft(request, env, deps) {
  const body = await request.json().catch(() => null);
  const key = String(body?.row || '').trim();
  if (!key) return boardJson({ ok: false, error: 'Missing response identifier' }, 400);
  const draftEmail = deps.draftEmail || createGmailDrafter(env, deps);
  if (!draftEmail) return boardJson({ ok: false, error: 'draft_unconfigured' }, 503);

  const rows = await readTab(env, sheetIds(env).checkin, `${SHEET_FEEDBACK}!A:I`, deps);
  for (const r of rows.slice(1)) {
    const to = normalizeEmail(stripQuote(r[8]));
    if (!to || (await feedbackKey(r)) !== key) continue;
    try {
      const draft = await draftEmail({ to, ...feedbackReply(r), draftKey: `feedback_${key}`, keep: true });
      return boardJson({ ok: true, threadId: String(draft?.threadId || '') });
    } catch (err) {
      return boardJson({ ok: false, error: err?.message || 'draft_failed' }, 502);
    }
  }
  return boardJson({ ok: false, error: 'missing' }, 404);
}

async function handleGetFeedback(env, deps) {
  const ids = sheetIds(env);
  const rows = await readTab(env, ids.checkin, `${SHEET_FEEDBACK}!A:I`, deps);

  const byId = new Map();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const id = String(r[1] || '') || String(r[2] || '');
    const overall = Number(r[3]);
    const topic = isTopicRow(r);
    if (!id || (!overall && !topic)) continue;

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
    const topicText = stripQuote(r[6]).trim();
    if (topicText) entry.topics.push(topicText);
    // Someone who left an email may want a reply, so they are listed even without a comment.
    const email = normalizeEmail(stripQuote(r[8]));
    if (commentText || email) {
      entry.comments.push({
        at: when,
        overall: topic ? null : overall,
        text: commentText || (topicText ? `Topics wanted: ${topicText}` : ''),
        name: stripQuote(r[7]).trim(),
        ...(email ? { email, key: await feedbackKey(r), reply: feedbackReply(r) } : {}),
      });
    }
    if (when > entry.last) entry.last = when;
  }

  const round1 = (x) => Math.round(x * 10) / 10;
  const groups = Array.from(byId.values())
    .map((e) => ({
      id: e.id,
      name: e.name,
      responses: e.n,
      overall: e.overallSum ? round1(e.overallSum / e.n) : null,
      speaker: e.speakerCount ? round1(e.speakerSum / e.speakerCount) : null,
      comments: e.comments.slice(-50).reverse(),
      topics: e.topics.slice(-50).reverse(),
      last: e.last,
    }))
    .sort((a, b) => b.last.localeCompare(a.last));

  const isTopic = (g) => g.id.startsWith('topic-');
  return boardJson({ ok: true, luncheons: groups.filter((g) => !isTopic(g)), other: groups.filter(isTopic) });
}

async function handleGetHeadcount(url, auth, env, deps) {
  let eventId = String(url.searchParams.get('eventId') || '').trim();
  if (!eventId) {
    const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
    eventId = String(events?.[0]?.id || '').trim();
  }
  if (!eventId) {
    return boardJson({ ok: false, error: 'Missing eventId' }, 400);
  }
  const bypassCache = url.searchParams.get('fresh') === '1' || Boolean(deps.bypassCache);
  const hc = await getHeadcount(eventId, env, { ...deps, bypassCache });
  const email = buildVenueEmail(hc, env);
  // The venue email opens in the Gmail of whoever is signed in to the board (the treasurer), not the chair's.
  const mailAccount = /@gmail\.com$/i.test(String(auth?.email || '').trim()) ? String(auth.email).trim() : '';
  return boardJson({ ...hc, email, mailAccount });
}

async function handlePostHeadcount(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const eventId = String(body?.eventId || '').trim();
  if (!eventId) {
    return boardJson({ ok: false, error: 'Missing eventId' }, 400);
  }

  const res = await saveHeadcount(eventId, body, auth.email, env, deps);
  if (res.ok === false) {
    return boardJson(res, res.status || 400);
  }

  const hc = await getHeadcount(eventId, env, { ...deps, bypassCache: true });
  const email = buildVenueEmail(hc, env);
  return boardJson({ ...hc, email });
}

async function handlePostHeadcountSent(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const eventId = String(body?.eventId || '').trim();
  if (!eventId) {
    return boardJson({ ok: false, error: 'Missing eventId' }, 400);
  }

  const res = await markHeadcountSent(eventId, auth.email, env, {
    ...deps,
    expectedRevision: body.expectedRevision,
    eventName: body.eventName,
    eventDate: body.eventDate,
    headcountDueAt: body.headcountDueAt,
    sentTotal: Number.isInteger(body.sentTotal) && body.sentTotal >= 0 ? body.sentTotal : undefined,
  });
  return boardJson(res, res.ok === false ? (res.status || 400) : 200);
}

async function handleGetPromo(env, deps) {
  if (env?.APWA_R2) {
    const obj = await env.APWA_R2.get('promo.json').catch(() => null);
    if (obj) {
      try {
        const promo = typeof obj.json === 'function' ? await obj.json() : JSON.parse(await obj.text());
        return boardJson({ ok: true, promo });
      } catch {
        return boardJson({ ok: false, error: 'Invalid promo.json in R2' }, 502);
      }
    }
  }

  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const promoUrl = env?.PROMO_JSON_URL || DEFAULT_PROMO_JSON_URL;
  if (typeof fetchImpl === 'function') {
    const res = await fetchImpl(promoUrl, { headers: { Accept: 'application/json' } }).catch(() => null);
    if (res && res.ok) {
      const promo = await res.json().catch(() => null);
      if (promo) return boardJson({ ok: true, promo });
    }
  }

  return boardJson({ ok: true, promo: null });
}

function extractR2KeyFromUrl(rawUrl, r2PublicBase = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const base = String(r2PublicBase || '').trim().replace(/\/+$/, '');
  let rest = s;
  if (base && rest.startsWith(base)) {
    rest = rest.slice(base.length);
  } else if (/^https?:\/\//i.test(rest)) {
    try {
      rest = new URL(rest).pathname;
    } catch {
      return '';
    }
  }
  return rest.split(/[?#]/)[0].replace(/^\/+/, '').trim();
}

// The promo pictures are published with the site; without R2 they are read from there (GitHub's copy, like promo.json).
async function fetchSitePicture(key, env, deps) {
  if (!/^social\/[A-Za-z0-9_-]+\.png$/.test(key)) return null;
  const fetchImpl = deps?.fetchImpl || globalThis.fetch;
  const res = await fetchImpl(new URL(key, env?.PROMO_JSON_URL || DEFAULT_PROMO_JSON_URL).href).catch(() => null);
  return res?.ok ? res : null;
}

async function resolveDraftAttachments(body, env, deps) {
  const attachments = [];
  const rawList = [];
  if (Array.isArray(body.r2Keys) && body.r2Keys.length > 0) {
    rawList.push(...body.r2Keys);
  } else {
    const derived = [body.linkedinUrl, body.squareUrl]
      .map((u) => extractR2KeyFromUrl(u, env?.R2_PUBLIC_BASE))
      .filter(Boolean);
    for (const k of new Set(derived)) rawList.push(k);
  }
  if (Array.isArray(body.attachmentKeys)) rawList.push(...body.attachmentKeys);
  if (Array.isArray(body.attachments)) rawList.push(...body.attachments);

  for (const item of rawList) {
    if (typeof item === 'string') {
      const key = extractR2KeyFromUrl(item, env?.R2_PUBLIC_BASE);
      if (!key) continue;
      const obj = env?.APWA_R2
        ? await env.APWA_R2.get(key).catch(() => null)
        : await fetchSitePicture(key, env, deps);
      if (!obj) continue;
      const buf = await obj.arrayBuffer();
      const baseName = key.split('/').pop() || 'promo.png';
      const filename = /\.png$/i.test(baseName) ? baseName : `${baseName}.png`;
      attachments.push({ filename, mimeType: 'image/png', data: base64Encode(new Uint8Array(buf)) });
      continue;
    }

    if (item && typeof item === 'object') {
      const r2Key = String(item.r2Key || item.key || '').trim();
      if (r2Key && env?.APWA_R2) {
        const obj = await env.APWA_R2.get(r2Key).catch(() => null);
        if (!obj) continue;
        const buf = await obj.arrayBuffer();
        const baseName = String(item.filename || r2Key.split('/').pop() || 'promo.png').trim();
        const filename = /\.png$/i.test(baseName) ? baseName : `${baseName}.png`;
        attachments.push({ filename, mimeType: 'image/png', data: base64Encode(new Uint8Array(buf)) });
      } else if (item.data && item.filename) {
        attachments.push({
          filename: String(item.filename),
          mimeType: String(item.mimeType || 'image/png'),
          data: String(item.data),
        });
      }
    }
  }
  return attachments;
}

async function handlePostPromoDraft(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const checkinUrl = String(env?.CHECKIN_URL || env?.GAS_CHECKIN_URL || env?.checkin_url || '').trim();
  if (!checkinUrl) {
    return boardJson({ ok: false, error: 'checkin_url_unconfigured' }, 503);
  }
  const draftApiKey = String(env?.DRAFT_API_KEY || '').trim();
  if (!draftApiKey) {
    return boardJson({ ok: false, error: 'draft_key_unconfigured' }, 503);
  }
  const to = String(env?.CHAPTER_SOCIAL_EMAIL || body?.to || '').trim();
  // With no address set, the draft is still made, with To left blank to fill in.

  const subject = String(
    body?.subject || (body?.eventName ? `APWA NN Social Promo: ${body.eventName}` : ''),
  ).trim();
  if (!subject) {
    return boardJson({ ok: false, error: 'Missing subject' }, 400);
  }

  const textBody = String(body?.body ?? body?.text ?? body?.caption ?? '');
  const htmlBody = body?.htmlBody != null ? String(body.htmlBody) : undefined;
  const eventKey = String(body?.eventKey || body?.eventId || '').trim();
  const attachments = await resolveDraftAttachments(body || {}, env, deps);

  const gasPayload = {
    op: 'draft-email',
    key: draftApiKey,
    to,
    subject,
    body: textBody,
    ...(htmlBody ? { htmlBody } : {}),
    ...(eventKey ? { eventKey } : {}),
    ...(attachments.length ? { attachments } : {}),
    replyTo: String(body?.replyTo || auth.email || '').trim(),
  };

  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const upstream = await fetchImpl(checkinUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(gasPayload),
  });
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok || data?.ok === false) {
    return boardJson(
      { ok: false, error: data?.error || `GAS draft-email failed (${upstream.status})` },
      upstream.ok ? 400 : 502,
    );
  }

  return boardJson({
    ok: true,
    draftId: data.draftId || '',
    updated: Boolean(data.updated),
    ...(to ? {} : { needsTo: true }),
    ...(data.eventKey ? { eventKey: data.eventKey } : {}),
  });
}

const usesSes = (env) => Boolean(env?.SES_ACCESS_KEY && env?.SES_SECRET_KEY);
const LEAVE_URL = 'https://apwann.org/join/?leave';
const WHY = {
  registered: 'You are receiving this email because you registered for a luncheon of the APWA Northern Nevada Branch.',
  custom: 'You are receiving this email from the APWA Northern Nevada Branch. To stop, reply and ask us to take you off.',
};

/**
 * Builds the message. Through the chapter Gmail everyone gets the same copy, so it carries the chapter's signature and
 * pictures and the general "leave the listserv" link; Amazon SES fills in a personal link per recipient.
 */
async function composeBoardEmail(rawBody, env, deps, attendees = []) {
  // The test audience is the chapter's own address, so it can try what the board gets.
  const open = ['board', 'test'].includes(String(rawBody?.audience || 'all').trim().toLowerCase());
  if (!open && (rawBody?.sendTo === 'to' || rawBody?.event?.rsvp === true)) {
    throw new Error('Only a message to the board can show everyone\'s address.');
  }
  const event = rawBody?.event ? buildEmailEvent(rawBody.event, {
    subject: rawBody.subject, organizer: String(env?.CHAIR_EMAIL || '').trim(), attendees, nowMs: deps.nowMs ?? Date.now(),
  }) : null;
  const files = emailFiles(rawBody?.files);
  const m = await composeWithFooter({ ...rawBody, event }, env, deps);
  return { ...m, attachments: [...files, ...(event ? [event.attachment] : [])] };
}

async function composeWithFooter(body, env, deps) {
  if (usesSes(env)) return composeMessage(body, env, deps);
  const newsletterKit = deps.newsletterKit || createLookKit(env, createNewsletterKit(env, deps));
  const m = await composeMessage(body, env, { ...deps, newsletterKit });
  const why = WHY[String(body?.audience || '').trim().toLowerCase()] || MEMBER_LINE;
  return { ...m, html: m.html.replace(MEMBER_LINE, why).replaceAll('{{unsubUrl}}', LEAVE_URL), text: m.text.replaceAll('{{unsubUrl}}', LEAVE_URL) };
}

async function composeMessage(body, env, deps) {
  const mode = String(body?.mode || (body?.bodyHtml || body?.bodyText ? 'adhoc' : 'newsletter')).toLowerCase();
  if (mode === 'adhoc') {
    return {
      mode: 'adhoc',
      ...(await composeAdHocEmail({
        subject: body?.subject,
        bodyHtml: body?.bodyHtml,
        bodyText: body?.bodyText,
        event: body?.event,
        photos: body?.photos,
      }, deps)),
    };
  }
  const res = await assembleNewsletter(
    env,
    {
      chairNote: body?.chairNote || '',
      chairNoteHtml: body?.chairNoteHtml || '',
      subject: body?.subject || '',
      includeJobs: body?.includeJobs !== false,
      includeSpeaker: body?.includeSpeaker !== false,
      newsHtml: body?.newsHtml || '',
      photos: usesSes(env) ? [] : body?.photos,
      yp: body?.yp || null,
      now: deps?.now ?? deps?.nowMs,
      event: body?.event,
    },
    deps,
  );
  if (usesSes(env) && body?.photos?.length) res.notes.push('Photos are left out of email sent through Amazon SES.');
  return { mode: 'newsletter', ...res };
}

async function handlePostEmailPreview(request, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const audience = String(body?.audience || 'all').trim().toLowerCase();
  let recipients = [];
  try {
    recipients = await resolveAudience(audience, body?.eventId || '', env, deps, body?.recipients);
  } catch (err) {
    if (err?.sheetsRead) throw err;
    return boardJson({ ok: false, error: err?.message || 'Invalid audience' }, 400);
  }

  let composed;
  try {
    composed = await composeBoardEmail(body, env, deps);
  } catch (err) {
    return boardJson({ ok: false, error: err.message }, 400);
  }
  return boardJson({
    ok: true,
    mode: composed.mode,
    audience,
    audienceCount: recipients.length,
    listId: await listId(recipients),
    subject: composed.subject,
    // The preview frame cannot load cid: pictures, so they are written into the page.
    html: (composed.inline || []).reduce((h, p) => h.replaceAll(`"cid:${p.cid}"`, () => `"data:${p.type};base64,${p.data}"`), composed.html),
    text: composed.text,
    notes: composed.notes || [],
    ...(composed.meta ? { meta: composed.meta } : {}),
  });
}

/** A short fingerprint of who is on a list, whatever the order. */
async function listId(recipients) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(recipients.map((r) => r.email).sort().join('\n')));
  return Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The people of an audience, for the page's list to choose from and its Copy Addresses button. */
async function handlePostEmailPeople(request, env, deps) {
  const body = await request.json().catch(() => null);
  try {
    const people = await resolveAudience(body?.audience, body?.eventId || '', env, deps, body?.recipients);
    return boardJson({ ok: true, people: people.map(({ email, name }) => ({ email, name })) });
  } catch (err) {
    if (err?.sheetsRead) throw err;
    return boardJson({ ok: false, error: err?.message || 'Invalid audience' }, 400);
  }
}

/** Saves the message as one draft in the chapter Gmail with the audience in Bcc. Nothing is sent. */
async function handlePostEmailDraft(request, env, deps) {
  const body = await request.json().catch(() => null);
  if (!body) return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  if (!Number.isInteger(body.expectedCount)) return boardJson({ ok: false, error: 'expected_count_required' }, 400);
  const bulkDraft = deps.bulkDraft || createGmailBulkDrafter(env, deps);
  if (!bulkDraft) return boardJson({ ok: false, error: 'draft_unconfigured' }, 503);

  const audience = String(body.audience || 'all').trim().toLowerCase();
  let recipients;
  try {
    recipients = await resolveAudience(audience, body.eventId || '', env, deps, body.recipients);
  } catch (err) {
    if (err?.sheetsRead) throw err;
    return boardJson({ ok: false, error: err?.message || 'Invalid audience' }, 400);
  }
  if (!recipients.length) return boardJson({ ok: false, error: 'No recipients match this audience' }, 400);
  if (recipients.length !== body.expectedCount) {
    return boardJson({ ok: false, error: `the list changed to ${recipients.length} recipients; preview again` }, 409);
  }

  // One person for another keeps the count, so the list itself is compared with the previewed one.
  if (body.listId != null && body.listId !== await listId(recipients)) {
    return boardJson({ ok: false, error: 'the list changed; preview again' }, 409);
  }
  // A long list can go out as several drafts: the page asks for them one at a time. Sorted, so each part is the same every time.
  const size = body.part == null ? recipients.length : Number(body.part.size);
  const from = body.part == null ? 0 : Number(body.part.index) * size;
  if (!Number.isInteger(size) || size < 1 || !Number.isInteger(from) || from < 0 || from >= recipients.length) {
    return boardJson({ ok: false, error: 'invalid_part' }, 400);
  }
  const all = recipients.map((r) => r.email);
  const emails = body.part == null ? all : all.sort().slice(from, from + size);
  let m;
  try {
    m = await composeBoardEmail(body, env, deps, emails);
  } catch (err) {
    return boardJson({ ok: false, error: err.message }, 400);
  }
  const line = body.sendTo === 'to' ? 'to' : 'bcc';
  let draft;
  try {
    draft = await bulkDraft({
      line, recipients: emails, subject: m.subject, text: m.text, html: m.html, inline: m.inline, attachments: m.attachments,
    });
  } catch (err) {
    return boardJson({ ok: false, error: err?.message || 'draft_failed' }, 502);
  }
  // Only a newsletter to everyone counts as having announced its jobs. The draft exists either way.
  if (m.mode === 'newsletter' && audience === 'all' && m.jobIds?.length) {
    await markJobsAnnounced(env, m.jobIds, deps.nowMs ?? Date.now()).catch(() => {});
  }
  const account = String(env?.CHAIR_EMAIL || '').trim();
  return boardJson({
    ok: true,
    count: draft?.count ?? emails.length,
    line,
    threadId: String(draft?.threadId || ''),
    gmailAccount: /@gmail\.com$/i.test(account) ? account : '',
    notes: m.notes || [],
  });
}

async function handlePostEmailTest(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  let composed;
  try {
    composed = await composeBoardEmail(body, env, deps, [auth.email]);
  } catch (err) {
    return boardJson({ ok: false, error: err.message }, 400);
  }
  const siteOrigin = String(env?.SITE_ORIGIN || deps?.siteOrigin || 'https://apwann.org').replace(/\/+$/, '');
  const unsubSecret = String(env?.UNSUB_SECRET || deps?.unsubSecret || '').trim();
  let unsubUrl = `${siteOrigin}/api/public/unsubscribe?token=preview`;
  if (unsubSecret) {
    const tok = await signUnsubToken(auth.email, unsubSecret);
    unsubUrl = `${siteOrigin}/api/public/unsubscribe?token=${encodeURIComponent(tok)}`;
  }

  const html = composed.html.replace(/\{\{unsubUrl\}\}/g, unsubUrl);
  const text = composed.text.replace(/\{\{unsubUrl\}\}/g, unsubUrl);
  const subject = `[TEST] ${composed.subject}`;

  const sender = typeof deps.sendEmail === 'function'
    ? deps.sendEmail
    : (msg) => sendSingleEmail(env, msg, deps);

  if (typeof deps.sendEmail !== 'function' && (!env?.SES_ACCESS_KEY || !env?.SES_SECRET_KEY)) {
    return boardJson({ ok: false, error: 'email_unconfigured' }, 503);
  }

  let sendRes;
  try {
    sendRes = await sender({
      to: auth.email,
      replyTo: String(body?.replyTo || auth.email).trim(),
      subject,
      html,
      text,
      inline: composed.inline,
      attachments: composed.attachments,
    });
  } catch (err) {
    return boardJson({ ok: false, error: err?.message || 'email_send_failed' }, 502);
  }

  return boardJson({
    ok: true,
    to: auth.email,
    subject,
    messageId: sendRes?.messageId || '',
  });
}

async function handlePostEmailSend(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  if (body?.confirmed !== true) {
    return boardJson({ ok: false, error: 'confirmation_required' }, 400);
  }
  if (body?.expectedCount === undefined || body?.expectedCount === null || body?.expectedCount === '') {
    return boardJson({ ok: false, error: 'expected_count_required' }, 400);
  }

  const expectedCount = Number(body.expectedCount);
  if (!Number.isInteger(expectedCount) || expectedCount < 0) {
    return boardJson({ ok: false, error: 'invalid_expected_count' }, 400);
  }

  const audience = String(body?.audience || 'all').trim().toLowerCase();
  let recipients;
  try {
    recipients = await resolveAudience(audience, body?.eventId || '', env, deps, body?.recipients);
  } catch (err) {
    if (err?.sheetsRead) throw err;
    return boardJson({ ok: false, error: err?.message || 'Invalid audience' }, 400);
  }

  if (expectedCount !== recipients.length) {
    return boardJson({
      ok: false,
      error: 'count_mismatch',
      expectedCount,
      actualCount: recipients.length,
    }, 409);
  }

  const bulkSender = typeof deps.sendBulkEmail === 'function' ? deps.sendBulkEmail : sendBulkEmail;
  if (typeof deps.sendBulkEmail !== 'function' && (!env?.SES_ACCESS_KEY || !env?.SES_SECRET_KEY)) {
    return boardJson({ ok: false, error: 'email_unconfigured' }, 503);
  }

  let composed;
  try {
    composed = await composeBoardEmail(body, env, deps);
  } catch (err) {
    return boardJson({ ok: false, error: err.message }, 400);
  }
  let result;
  try {
    result = await bulkSender(
      env,
      {
        replyTo: String(body?.replyTo || auth.email).trim(),
        subject: composed.subject,
        textTemplate: composed.text,
        htmlTemplate: composed.html,
        recipients,
        batchId: body?.batchId,
      },
      deps,
    );
  } catch (err) {
    return boardJson({ ok: false, error: err?.message || 'email_send_failed' }, 502);
  }

  if (result?.ok === false) {
    return boardJson({
      ...result,
      error: result.error || 'email_send_failed',
      audience,
      sentBy: auth.email,
    }, 502);
  }

  return boardJson({
    ...result,
    audience,
    sentBy: auth.email,
  });
}

async function handlePostHeadcountSend(request, auth, env, deps) {
  let body;
  try {
    body = await request.json();
  } catch {
    return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const eventId = String(body?.eventId || '').trim();
  if (!eventId) {
    return boardJson({ ok: false, error: 'Missing eventId' }, 400);
  }

  const hc = await getHeadcount(eventId, env, { ...deps, bypassCache: true });
  if (body.expectedRevision !== undefined && body.expectedRevision !== null) {
    const expected = Number(body.expectedRevision);
    if (!Number.isInteger(expected) || expected !== hc.revision) {
      return boardJson({
        ok: false,
        status: 409,
        error: 'conflict',
        currentRevision: hc.revision,
        expectedRevision: expected,
      }, 409);
    }
  }

  const email = buildVenueEmail(hc, env);
  if (!email.to) {
    return boardJson({ ok: false, error: 'venue_email_unconfigured' }, 400);
  }

  const sender = typeof deps.sendEmail === 'function'
    ? deps.sendEmail
    : (msg) => sendSingleEmail(env, msg, deps);

  if (typeof deps.sendEmail !== 'function' && (!env?.SES_ACCESS_KEY || !env?.SES_SECRET_KEY)) {
    return boardJson({ ok: false, error: 'email_unconfigured' }, 503);
  }

  let sendRes;
  try {
    sendRes = await sender({
      to: email.to,
      cc: email.cc,
      replyTo: auth.email,
      subject: email.subject,
      text: email.fullText,
    });
  } catch (err) {
    return boardJson({ ok: false, error: err?.message || 'email_send_failed' }, 502);
  }

  const sentRes = await markHeadcountSent(eventId, auth.email, env, {
    ...deps,
    expectedRevision: body.expectedRevision ?? hc.revision,
    eventName: body.eventName,
    eventDate: body.eventDate,
    headcountDueAt: body.headcountDueAt,
    sentTotal: hc.finalTotal,
  });

  if (sentRes.ok === false) {
    return boardJson(sentRes, sentRes.status || 400);
  }

  return boardJson({
    ...sentRes,
    to: email.to,
    cc: email.cc,
    replyTo: auth.email,
    subject: email.subject,
    messageId: sendRes?.messageId || '',
  });
}

async function handleStats(request, url, env, deps) {
  const path = url.pathname;
  const isRefresh = path === '/api/board/stats/refresh';
  let requested = url.searchParams.get('fy');
  if (isRefresh) {
    const body = await request.json().catch(() => null);
    if (!body) return boardJson({ ok: false, error: 'Invalid JSON body' }, 400);
    requested = body.fy;
  }
  const fy = String(requested || currentFy(deps.now ? new Date(deps.now) : new Date()));
  if (!isValidFy(fy)) {
    return boardJson({ ok: false, error: 'Invalid fiscal year (use YYYY-YYYY)' }, 400);
  }

  try {
    if (isRefresh) return boardJson(await refreshStats(env, fy, deps));
    const stats = await getStats(env, fy, deps, { refresh: url.searchParams.get('refresh') === '1' });
    if (path === '/api/board/stats/export') {
      return new Response(statsToCsv(stats), {
        headers: {
          ...BOARD_HEADERS,
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="apwa-nn-fy-${fy}.csv"`,
        },
      });
    }
    return boardJson(stats);
  } catch (err) {
    console.error('Stats failed:', err?.message || err);
    return boardJson({ ok: false, error: err?.message || 'stats_failed' }, 502);
  }
}

export async function handleBoardApi(request, env, ctx, deps = {}) {
  try {
    return await routeBoardApi(request, env, ctx, deps);
  } catch (err) {
    if (!err?.sheetsRead) throw err;
    console.error('Google Sheets not read:', err.message);
    return boardJson({ ok: false, error: 'Google Sheets could not be read. Try again in a minute.', code: 'sheets_read' }, 502);
  }
}

async function routeBoardApi(request, env, ctx, deps) {
  // Browsers always send Origin with a change, so another website cannot use an officer's sign-in to make one.
  const origin = request.headers.get('Origin');
  if (request.method !== 'GET' && request.method !== 'HEAD' && origin !== null && origin !== new URL(request.url).origin) {
    return boardJson({ ok: false, error: 'origin' }, 403);
  }
  const auth = await verifyAccessJwt(request, env, {
    fetchImpl: deps.fetchImpl,
    nowMs: deps.nowMs,
  });
  if (!auth.ok) {
    return boardJson({ ok: false, error: auth.error || 'Unauthorized' }, 401);
  }
  if (!(await isCurrentOfficer(auth.email, env, deps))) {
    return boardJson({ ok: false, error: `${auth.email} is not on the officer list. Ask the branch chair to add it to officers.yml.`, code: 'not_an_officer' }, 403);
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
  if (path === '/api/board/sponsors/invoice' && request.method === 'GET') {
    return handleGetBoardSponsorInvoice(url, env);
  }
  if (path === '/api/board/sponsors/logo' && request.method === 'GET') {
    return handleGetBoardSponsorLogo(url, env);
  }
  if (path === '/api/board/sponsors/status' && request.method === 'POST') {
    return handlePostSponsorStatus(request, auth, env, deps);
  }
  if (path === '/api/board/sponsors/draft' && request.method === 'POST') {
    return handlePostSponsorDraft(request, env, deps);
  }
  if (path === '/api/board/sponsors/delete' && request.method === 'POST') {
    return handlePostSponsorDelete(request, auth, env, deps);
  }
  if (path === '/api/board/sponsors/confirm' && request.method === 'POST') {
    return handlePostBoardSponsorConfirm(request, auth, env, deps);
  }
  if (path === '/api/board/speakers' && request.method === 'GET') {
    return handleGetBoardSpeakers(env, deps);
  }
  if (path === '/api/board/speakers/headshot' && request.method === 'GET') {
    return handleGetBoardSpeakerHeadshot(url, env);
  }
  if (path === '/api/board/speakers/status' && request.method === 'POST') {
    return handlePostBoardSpeakerStatus(request, auth, env, deps);
  }
  if (path === '/api/board/speakers/draft' && request.method === 'POST') {
    return handlePostBoardSpeakerDraft(request, env, deps);
  }
  if (path === '/api/board/speakers/description' && request.method === 'POST') {
    return handlePostBoardSpeakerDescription(request, auth, env, deps);
  }
  if (path === '/api/board/speakers/square' && request.method === 'POST') {
    return handlePostBoardSpeakerSquare(request, auth, env, deps);
  }
  if (path === '/api/board/feedback' && request.method === 'GET') {
    return handleGetFeedback(env, deps);
  }
  if (path === '/api/board/feedback/draft' && request.method === 'POST') {
    return handlePostFeedbackDraft(request, env, deps);
  }
  if (path === '/api/board/headcount' && request.method === 'GET') {
    return handleGetHeadcount(url, auth, env, deps);
  }
  if (path === '/api/board/headcount' && request.method === 'POST') {
    return handlePostHeadcount(request, auth, env, deps);
  }
  if (path === '/api/board/headcount/sent' && request.method === 'POST') {
    return handlePostHeadcountSent(request, auth, env, deps);
  }
  if (path === '/api/board/headcount/send' && request.method === 'POST') {
    return handlePostHeadcountSend(request, auth, env, deps);
  }
  if (path === '/api/board/certificates' && request.method === 'POST') {
    const res = await certificateRequest(await request.json().catch(() => null), env, deps);
    return boardJson(res.data, res.status);
  }
  if (path === '/api/board/agenda' && request.method === 'POST') {
    const res = await agendaRequest(await request.json().catch(() => null), env, deps);
    return boardJson(res.data, res.status);
  }
  if (path === '/api/board/email/preview' && request.method === 'POST') {
    return handlePostEmailPreview(request, env, deps);
  }
  if (path === '/api/board/email/test' && request.method === 'POST') {
    return handlePostEmailTest(request, auth, env, deps);
  }
  if (path === '/api/board/email/saved' && request.method === 'GET') {
    return boardJson(await listSavedMessages(env));
  }
  if (path === '/api/board/email/saved' && request.method === 'POST') {
    const res = await changeSavedMessage(env, await request.json().catch(() => null), auth.email, deps.nowMs ?? Date.now());
    return boardJson(res, res.ok ? 200 : 400);
  }
  if (path === '/api/board/email/look' && request.method === 'GET') {
    try {
      return boardJson(await readLook(env, createNewsletterKit(env, deps)));
    } catch (err) {
      return boardJson({ ok: false, error: err?.message || 'not_read' }, 502);
    }
  }
  if (path === '/api/board/email/look' && request.method === 'POST') {
    const res = await saveLook(env, await request.json().catch(() => null), auth.email, deps.nowMs ?? Date.now());
    return boardJson(res, res.ok ? 200 : 400);
  }
  if (path === '/api/board/email/lstmpl' && request.method === 'GET') {
    const read = createTemplateReader(env, deps);
    if (!read) return boardJson({ ok: false, error: 'not_set_up' }, 503);
    try {
      return boardJson(await listLstmpl(read));
    } catch (err) {
      return boardJson({ ok: false, error: err?.message || 'not_read' }, 502);
    }
  }
  if (path === '/api/board/email/people' && request.method === 'POST') {
    return handlePostEmailPeople(request, env, deps);
  }
  if (path === '/api/board/email/draft' && request.method === 'POST') {
    return handlePostEmailDraft(request, env, deps);
  }
  if (path === '/api/board/email/send' && request.method === 'POST') {
    return handlePostEmailSend(request, auth, env, deps);
  }
  if ((path === '/api/board/stats' || path === '/api/board/stats/export') && request.method === 'GET') {
    return handleStats(request, url, env, deps);
  }
  if (path === '/api/board/stats/refresh' && request.method === 'POST') {
    return handleStats(request, url, env, deps);
  }
  if (path === '/api/board/linkedin' || path.startsWith('/api/board/linkedin/')) {
    return handleLinkedIn(request, url, auth, env, deps, async (link) => {
      const res = await fetchSitePicture(extractR2KeyFromUrl(link, env?.R2_PUBLIC_BASE), env, deps);
      return res ? res.arrayBuffer() : null;
    });
  }
  if (path === '/api/board/promo' && request.method === 'GET') {
    return handleGetPromo(env, deps);
  }
  if (path === '/api/board/promo/draft' && request.method === 'POST') {
    return handlePostPromoDraft(request, auth, env, deps);
  }

  return boardJson({ ok: false, error: 'Not found' }, 404);
}
