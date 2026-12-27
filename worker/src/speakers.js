import {
  SHEET_APPROVED_TOPICS,
  SHEET_FEEDBACK,
  SHEET_SPEAKERS,
  SPK_C,
  SPK_STATUSES,
  sheetIds,
} from './constants.js';
import { enforceEmailRateLimit, enforcePublicGuards, resolveSendEmail } from './public-forms.js';
import { createGmailDrafter } from './gmail.js';
import { callRosterLock, RosterLock } from './roster-lock.js';
import * as defaultSheets from './sheets.js';
import { findLuncheon, shortLuncheon } from './sponsor-loop.js';
import { resolveEventsAndVariations } from './square.js';
import {
  cleanText,
  decodeBase64Image,
  isJpegBytes,
  isPngBytes,
  jsonResponse,
  normalizeEmail,
} from './utils.js';

const MAX_HEADSHOT_BYTES = 200 * 1024;
const BOARD_HEADERS = { 'Cache-Control': 'private, no-store' };

function stripQuote(v) {
  return String(v ?? '').replace(/^'/, '');
}

function withFallbackRosterLock(env, deps) {
  if (deps?.rosterLock || env?.ROSTER_LOCK) return deps;
  return { ...deps, rosterLock: new RosterLock({}, env, deps) };
}

function rowToSpeaker(r) {
  return {
    speakerId: stripQuote(r[SPK_C['Speaker ID']]).trim(),
    received: String(r[SPK_C.Received] || ''),
    name: stripQuote(r[SPK_C.Name]).trim(),
    credentials: stripQuote(r[SPK_C.Credentials]).trim(),
    organization: stripQuote(r[SPK_C.Organization]).trim(),
    email: stripQuote(r[SPK_C.Email]).trim(),
    phone: stripQuote(r[SPK_C.Phone]).trim(),
    title: stripQuote(r[SPK_C.Title]).trim(),
    abstract: stripQuote(r[SPK_C.Abstract]).trim(),
    objectives: stripQuote(r[SPK_C.Objectives]).trim(),
    preferredMonths: stripQuote(r[SPK_C['Preferred Months']]).trim(),
    avNeeds: stripQuote(r[SPK_C['AV Needs']]).trim(),
    status: stripQuote(r[SPK_C.Status]).trim(),
    eventId: stripQuote(r[SPK_C['Event ID']]).trim(),
    eventName: stripQuote(r[SPK_C['Event Name']]).trim(),
    pdh: stripQuote(r[SPK_C.PDH]).trim(),
    headshotKey: stripQuote(r[SPK_C['Headshot Key']]).trim(),
    headshotApproved: stripQuote(r[SPK_C['Headshot Approved']]).trim(),
    notes: stripQuote(r[SPK_C.Notes]).trim(),
  };
}

/** The board's email to a speaker, worded for the proposal's status. No sign-off: the chapter Gmail adds its signature. */
export function speakerEmail(sp, event) {
  const first = sp.name.split(/\s+/)[0];
  const talk = sp.title ? `"${sp.title}"` : 'your presentation';
  const luncheon = shortLuncheon(sp.eventName || event?.name || '');
  const headshot = sp.headshotKey ? '' : 'Please reply with a headshot (PNG or JPG) that we can use to promote your talk.';
  const av = sp.avNeeds ? `AV needs you listed: ${sp.avNeeds}` : '';
  const about = `APWA Northern Nevada luncheon speaker${luncheon ? ` — ${luncheon}` : ''}`;
  let subject = about;
  let parts;
  if (sp.status === 'Declined') {
    subject = 'Your APWA Northern Nevada speaker proposal';
    parts = [`Thank you for offering to present ${talk} at an APWA Northern Nevada luncheon. We are not able to fit it into our schedule at this time, but we appreciate your interest.`];
  } else if (sp.status === 'Completed') {
    subject = `Thank you for speaking${luncheon ? ` — ${luncheon}` : ''}`;
    parts = [`Thank you for presenting ${talk} at ${luncheon ? `the ${luncheon}` : 'our luncheon'}. We appreciate you sharing your time and knowledge with our members.`];
  } else if (sp.status === 'Scheduled' || sp.status === 'Confirmed') {
    const details = [
      event?.when ? `When: ${event.when}` : '',
      event?.where ? `Where: ${event.where}` : '',
      av,
    ].filter(Boolean).join('\n');
    parts = [
      `Thank you for agreeing to present ${talk} at ${luncheon ? `the ${luncheon}` : 'an APWA Northern Nevada luncheon'}.`,
      details,
      event ? 'Please arrive by 11:15 AM so we can test your slides before lunch begins at 11:30 AM. Your lunch is complimentary.' : luncheon ? 'We will send the exact date and details once they are set.' : 'We will follow up to settle the date.',
      headshot,
    ];
  } else {
    subject = 'Your APWA Northern Nevada speaker proposal';
    parts = [
      `Thank you for offering to present ${talk} at an APWA Northern Nevada luncheon. We are reviewing your proposal.`,
      [sp.preferredMonths ? `Months you prefer: ${sp.preferredMonths}` : '', av].filter(Boolean).join('\n'),
      headshot,
    ];
  }
  return { subject, text: `${first ? `Hi ${first},` : 'Hello,'}\n\n${parts.filter(Boolean).join('\n\n')}\n\n` };
}

async function eventFinder(speakers, env, deps) {
  if (!speakers.some((sp) => sp.eventId)) return () => null;
  const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
  return (sp) => (sp.eventId ? findLuncheon(events, sp.eventId) : null);
}

/**
 * Speakers can be given a month before its Square event exists (m202703). Once it does, this moves them onto it,
 * which also adds a Scheduled speaker's seat to that luncheon's headcount. Runs with the 9 AM Pacific runbook.
 */
export async function moveSpeakersToEvents(events, env, deps = {}) {
  if (!sheetIds(env).speakers) return [];
  const sheets = deps.sheets || defaultSheets;
  const rows = await sheets.getValues(env, sheetIds(env).speakers, `${SHEET_SPEAKERS}!A:S`, { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs });
  const moved = [];
  for (const sp of rows.slice(1).map(rowToSpeaker)) {
    const event = /^m\d{6}$/.test(sp.eventId) ? findLuncheon(events, sp.eventId) : null;
    if (!event || !sp.speakerId) continue;
    const res = await callRosterLock(env, 'speaker-status', { speakerId: sp.speakerId, eventId: event.id, eventName: event.name || sp.eventName }, withFallbackRosterLock(env, deps));
    if (res?.ok !== false) moved.push(sp.speakerId);
  }
  return moved;
}

async function findSpeaker(speakerId, env, deps) {
  const sheets = deps.sheets || defaultSheets;
  const rows = await sheets.getValues(env, sheetIds(env).speakers, `${SHEET_SPEAKERS}!A:S`, { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs });
  return rows.slice(1).map(rowToSpeaker).find((sp) => sp.speakerId === speakerId) || null;
}

/** POST /api/board/speakers/draft: starts an email to a speaker as a draft in the chapter Gmail; nothing is sent. The address comes from the Sheet, not the request. */
export async function handlePostBoardSpeakerDraft(request, env, deps = {}) {
  const body = await request.json().catch(() => null);
  const speakerId = String(body?.row || '').trim();
  if (!speakerId) return jsonResponse({ ok: false, error: 'Missing speakerId' }, 400, BOARD_HEADERS);
  const draftEmail = deps.draftEmail || createGmailDrafter(env, deps);
  if (!draftEmail) return jsonResponse({ ok: false, error: 'draft_unconfigured' }, 503, BOARD_HEADERS);
  if (!sheetIds(env).speakers) return jsonResponse({ ok: false, error: 'speakers_unconfigured' }, 503, BOARD_HEADERS);
  try {
    const sp = await findSpeaker(speakerId, env, deps);
    const to = normalizeEmail(sp?.email);
    if (!to) return jsonResponse({ ok: false, error: sp ? 'no_email' : 'missing' }, sp ? 400 : 404, BOARD_HEADERS);
    const event = (await eventFinder([sp], env, deps))(sp);
    // An unsent draft is opened again as it is; a new status or luncheon starts a new one.
    const draftKey = ['speaker', speakerId, sp.status, sp.eventId].filter(Boolean).join('_');
    const draft = await draftEmail({ to, ...speakerEmail(sp, event), draftKey, keep: true });
    return jsonResponse({ ok: true, threadId: String(draft?.threadId || '') }, 200, BOARD_HEADERS);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || 'draft_failed' }, 502, BOARD_HEADERS);
  }
}

function parseApprovedTopics(rows) {
  const out = [];
  const seen = new Set();
  for (let i = 1; i < rows.length; i++) {
    const topic = stripQuote(rows[i][0]).trim();
    if (!topic) continue;
    const key = topic.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      topic,
      approvedBy: stripQuote(rows[i][1]).trim(),
      approvedAt: String(rows[i][2] || '').trim(),
    });
  }
  return out;
}

/**
 * GET /api/public/speak/topics: returns ONLY the Board-approved opt-in topic list.
 * Never reads or exposes the raw Feedback tab.
 */
export async function handlePublicSpeakTopics(request, env, deps = {}) {
  if (request.method !== 'GET') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }
  const ids = sheetIds(env);
  if (!ids.speakers) {
    return jsonResponse({ ok: true, topics: [] }, 200);
  }
  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs };
  const rows = await sheets.getValues(env, ids.speakers, `${SHEET_APPROVED_TOPICS}!A:C`, opts).catch(() => []);
  const approved = parseApprovedTopics(rows);
  return jsonResponse({
    ok: true,
    topics: approved.map((t) => t.topic),
  }, 200);
}

/**
 * POST /api/public/speak: validates speaker proposal + optional <=200KB PNG/JPEG headshot,
 * stores headshot in KV under `speakers/${speakerId}.png`, records proposal via RosterLock,
 * and emails Chair (Reply-To speaker) when SES emailer is configured.
 */
export async function handlePublicSpeak(request, env, deps = {}) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const guard = await enforcePublicGuards(request, body, env, deps, 'speak');
  if (guard.shortCircuit) return guard.shortCircuit;

  const email = normalizeEmail(body.email);
  if (!email) {
    return jsonResponse({ ok: false, error: 'email' }, 400);
  }

  const emailLimitResp = await enforceEmailRateLimit(email, env, deps, 'speak', guard.nowMs, guard.windowMs);
  if (emailLimitResp) return emailLimitResp;

  const name = cleanText(body.name, 120);
  const title = cleanText(body.title, 200);
  const abstract = cleanText(body.abstract, 3000);
  if (!name) return jsonResponse({ ok: false, error: 'name' }, 400);
  if (!title) return jsonResponse({ ok: false, error: 'title' }, 400);
  if (!abstract) return jsonResponse({ ok: false, error: 'abstract' }, 400);

  const ids = sheetIds(env);
  if (!ids.speakers) {
    return jsonResponse({ ok: false, error: 'speakers_unconfigured' }, 503);
  }

  const rawHeadshot = body.headshot ?? body.headshotBase64 ?? '';
  let headshotBytes = null;
  let headshotMime = 'image/png';
  if (String(rawHeadshot || '').trim()) {
    const decoded = decodeBase64Image(rawHeadshot, MAX_HEADSHOT_BYTES);
    if (!decoded.ok) {
      return jsonResponse({ ok: false, error: decoded.error || 'invalid_headshot' }, 400);
    }
    const isPng = isPngBytes(decoded.bytes);
    const isJpeg = isJpegBytes(decoded.bytes);
    if (!isPng && !isJpeg) {
      return jsonResponse({ ok: false, error: 'invalid_headshot_format' }, 400);
    }
    if (!env?.APWA_KV) {
      return jsonResponse({ ok: false, error: 'headshot_unconfigured' }, 503);
    }
    headshotBytes = decoded.bytes;
    headshotMime = isPng ? 'image/png' : 'image/jpeg';
  }

  const speakerId = `SPK-${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  let headshotKey = '';
  if (headshotBytes) {
    headshotKey = `speakers/${speakerId}.png`;
    await env.APWA_KV.put(headshotKey, headshotBytes, { metadata: { type: headshotMime } });
  }

  const preferredMonthsRaw = Array.isArray(body.preferredMonths)
    ? body.preferredMonths.join(', ')
    : body.preferredMonths;

  const receivedIso = new Date(guard.nowMs).toISOString();
  const payload = {
    speakerId,
    received: receivedIso,
    name,
    credentials: cleanText(body.credentials, 120),
    organization: cleanText(body.organization || body.org, 160),
    email,
    phone: cleanText(body.phone, 40),
    title,
    abstract,
    objectives: cleanText(body.objectives, 1000),
    preferredMonths: cleanText(preferredMonthsRaw, 200),
    avNeeds: cleanText(body.avNeeds, 500),
    headshotKey,
    headshotApproved: 'No',
    notes: '',
  };

  const lockRes = await callRosterLock(env, 'speaker-submit', payload, withFallbackRosterLock(env, deps));
  if (lockRes?.ok === false) {
    return jsonResponse(lockRes, lockRes.status || 500);
  }

  const sendEmail = resolveSendEmail(env, deps);
  const chairEmail = String(env?.CHAIR_EMAIL || deps?.chairEmail || 'apwann.chair@gmail.com').trim();
  if (sendEmail && chairEmail) {
    const plain = (s) => String(s || '').replace(/^'/, '');
    try {
      await sendEmail({
        to: chairEmail,
        replyTo: email,
        subject: `New APWA NN Speaker Proposal: ${plain(title)} (${plain(name)})`,
        text: [
          `Speaker ID: ${speakerId}`,
          `Speaker: ${plain(name)}${payload.credentials ? `, ${plain(payload.credentials)}` : ''}`,
          `Organization: ${plain(payload.organization) || 'N/A'}`,
          `Email: ${email}`,
          `Phone: ${plain(payload.phone) || 'N/A'}`,
          `Title: ${plain(title)}`,
          `Preferred Months: ${plain(payload.preferredMonths) || 'Flexible'}`,
          `AV Needs: ${plain(payload.avNeeds) || 'Standard'}`,
          headshotKey ? `Headshot: ${headshotKey} (pending approval)` : 'Headshot: Not provided',
          '',
          'Abstract:',
          plain(abstract),
          ...(payload.objectives ? ['', 'Learning Objectives:', plain(payload.objectives)] : []),
        ].join('\n'),
      });
    } catch (err) {
      console.warn('Speaker proposal Chair notification failed:', err?.message || err);
    }
  }

  return jsonResponse({ ok: true, speakerId, status: 'Proposed', headshotKey }, 200);
}

/**
 * GET /api/board/speakers: returns speakers, approved topics, and raw Feedback topic
 * candidates for opt-in moderation.
 */
export async function handleGetBoardSpeakers(env, deps = {}) {
  const ids = sheetIds(env);
  if (!ids.speakers) {
    return jsonResponse({ ok: false, error: 'speakers_unconfigured' }, 503, BOARD_HEADERS);
  }

  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs };

  const [spkRows, topicRows, fbRows] = await Promise.all([
    sheets.getValues(env, ids.speakers, `${SHEET_SPEAKERS}!A:S`, opts).catch(() => []),
    sheets.getValues(env, ids.speakers, `${SHEET_APPROVED_TOPICS}!A:C`, opts).catch(() => []),
    sheets.getValues(env, ids.checkin, `${SHEET_FEEDBACK}!A:I`, opts).catch(() => []),
  ]);

  const speakers = [];
  for (let i = 1; i < spkRows.length; i++) {
    const sp = rowToSpeaker(spkRows[i]);
    if (!sp.speakerId && !sp.name) continue;
    if (sp.headshotKey) sp.headshotUrl = `/api/board/speakers/headshot?id=${encodeURIComponent(sp.speakerId)}`;
    speakers.push(sp);
  }

  const eventOf = await eventFinder(speakers, env, deps);
  for (const sp of speakers) sp.reply = speakerEmail(sp, eventOf(sp));

  const approvedTopics = parseApprovedTopics(topicRows);
  const approvedSet = new Set(approvedTopics.map((t) => t.topic.toLowerCase()));

  const fbCounts = new Map();
  for (let i = 1; i < fbRows.length; i++) {
    const raw = stripQuote(fbRows[i][6]).trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    const cur = fbCounts.get(key) || { topic: raw, count: 0, approved: approvedSet.has(key) };
    cur.count += 1;
    fbCounts.set(key, cur);
  }

  const feedbackTopics = Array.from(fbCounts.values()).sort((a, b) => b.count - a.count);

  return jsonResponse({
    ok: true,
    speakers,
    approvedTopics,
    feedbackTopics,
    statuses: SPK_STATUSES,
    // The board's email links open in this account; only a Gmail address can.
    gmailAccount: /@gmail\.com$/i.test(String(env?.CHAIR_EMAIL || '').trim()) ? String(env.CHAIR_EMAIL).trim() : '',
    r2PublicBase: String(env?.R2_PUBLIC_BASE || '').trim(),
  }, 200, BOARD_HEADERS);
}

/** GET /api/board/speakers/headshot?id=SPK-...: the uploaded headshot. Board only. */
export async function handleGetBoardSpeakerHeadshot(url, env) {
  const id = /^SPK-[a-z0-9]{1,40}$/i.exec(url.searchParams.get('id') || '')?.[0];
  const saved = id ? await env?.APWA_KV?.getWithMetadata(`speakers/${id}.png`, 'arrayBuffer') : null;
  if (!saved?.value) return jsonResponse({ ok: false, error: 'missing' }, 404, BOARD_HEADERS);
  const type = saved.metadata?.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
  return new Response(saved.value, {
    headers: { ...BOARD_HEADERS, 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' },
  });
}

/**
 * POST /api/board/speakers/status: updates speaker scheduling/approval fields via RosterLock
 * (automatically syncing into Headcount comps when Status === 'Scheduled' and Event ID is set).
 */
export async function handlePostBoardSpeakerStatus(request, auth, env, deps = {}) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, BOARD_HEADERS);
  }

  const speakerId = String(body?.speakerId || '').trim();
  if (!speakerId) {
    return jsonResponse({ ok: false, error: 'Missing speakerId' }, 400, BOARD_HEADERS);
  }
  if (body.status !== undefined && body.status !== null && !SPK_STATUSES.includes(body.status)) {
    return jsonResponse({ ok: false, error: 'Invalid speaker status' }, 400, BOARD_HEADERS);
  }

  let eventName = body.eventName;
  if (body.eventId !== undefined && body.eventName === undefined) {
    const eventId = String(body.eventId || '').trim();
    if (!eventId) {
      eventName = '';
    } else {
      const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
      const matched = (events || []).find((e) => String(e?.id || '').trim() === eventId);
      eventName = matched ? String(matched.name || '') : '';
    }
  }

  const res = await callRosterLock(
    env,
    'speaker-status',
    {
      speakerId,
      status: body.status,
      eventId: body.eventId,
      eventName,
      pdh: body.pdh,
      headshotApproved: body.headshotApproved,
      notes: body.notes,
      updatedBy: auth.email,
    },
    withFallbackRosterLock(env, deps),
  );
  if (res?.ok !== false) {
    // The email's wording follows the status and luncheon just saved.
    const sp = await findSpeaker(speakerId, env, deps).catch(() => null);
    if (sp) return jsonResponse({ ...res, reply: speakerEmail(sp, (await eventFinder([sp], env, deps))(sp)) }, 200, BOARD_HEADERS);
  }

  return jsonResponse(res, res?.ok === false ? (res.status || 400) : 200, BOARD_HEADERS);
}

/**
 * POST /api/board/speakers/topics: approves or removes a topic from the opt-in allowlist.
 */
export async function handlePostBoardSpeakerTopics(request, auth, env, deps = {}) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, BOARD_HEADERS);
  }

  const action = String(body?.action || '').trim().toLowerCase();
  const topic = String(body?.topic || '').trim();
  if ((action !== 'approve' && action !== 'remove') || !topic) {
    return jsonResponse({ ok: false, error: 'Invalid action or topic' }, 400, BOARD_HEADERS);
  }

  const nowIso = typeof deps.nowMs === 'number'
    ? new Date(deps.nowMs).toISOString()
    : new Date().toISOString();

  const res = await callRosterLock(
    env,
    'speaker-topics',
    {
      action,
      topic,
      approvedBy: auth.email,
      approvedAt: nowIso,
    },
    withFallbackRosterLock(env, deps),
  );

  return jsonResponse(res, res?.ok === false ? (res.status || 400) : 200, BOARD_HEADERS);
}

function escapeIcsText(val) {
  return String(val ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsUtc(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function resolveEventTimes(eventMeta, body, nowMs) {
  const startRaw = body?.eventStart || eventMeta?.start || body?.eventDate || eventMeta?.date || '';
  const endRaw = body?.eventEnd || eventMeta?.end || '';
  let startMs = Date.parse(String(startRaw));
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(startRaw).trim())) {
    // Default luncheon start: 11:30 AM PT (19:30 UTC)
    startMs = Date.parse(`${String(startRaw).trim()}T11:30:00-08:00`);
  }
  if (!Number.isFinite(startMs)) {
    startMs = nowMs + 7 * 86400 * 1000;
  }
  let endMs = Date.parse(String(endRaw));
  if (!Number.isFinite(endMs) || endMs <= startMs) {
    endMs = startMs + 90 * 60 * 1000;
  }
  return { startMs, endMs };
}

/**
 * POST /api/board/speakers/kit: generates a copyable Square Online description,
 * speaker logistics email draft, and RFC 5545 `.ics` calendar invite.
 */
export async function handlePostBoardSpeakerKit(request, env, deps = {}) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400, BOARD_HEADERS);
  }

  const ids = sheetIds(env);
  if (!ids.speakers) {
    return jsonResponse({ ok: false, error: 'speakers_unconfigured' }, 503, BOARD_HEADERS);
  }

  const speakerId = String(body?.speakerId || '').trim();
  if (!speakerId) {
    return jsonResponse({ ok: false, error: 'Missing speakerId' }, 400, BOARD_HEADERS);
  }

  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs };
  const rows = await sheets.getValues(env, ids.speakers, `${SHEET_SPEAKERS}!A:S`, opts).catch(() => []);
  let speaker = null;
  for (let i = 1; i < rows.length; i++) {
    const sp = rowToSpeaker(rows[i]);
    if (sp.speakerId === speakerId) {
      speaker = sp;
      break;
    }
  }
  if (!speaker) {
    return jsonResponse({ ok: false, error: 'speaker_not_found' }, 404, BOARD_HEADERS);
  }

  const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
  const eventMeta = speaker.eventId ? findLuncheon(events, speaker.eventId) : null;
  const eventName = speaker.eventName || eventMeta?.name || body?.eventName || 'APWA Northern Nevada Luncheon';
  const eventWhen = body?.eventWhen || eventMeta?.when || body?.eventDate || eventMeta?.date || '';
  const location = String(body?.location || eventMeta?.where || env?.VENUE_NAME || 'APWA Northern Nevada Luncheon Venue').trim();

  const speakerLine = [
    speaker.name,
    speaker.credentials ? speaker.credentials : '',
  ].filter(Boolean).join(', ') + (speaker.organization ? ` (${speaker.organization})` : '');
  const pdhValue = speaker.pdh || body?.pdh || '1.0';

  const squareDescription = [
    `Topic: ${speaker.title}`,
    `Speaker: ${speakerLine}`,
    `PDH: ${pdhValue}`,
    ...(speaker.abstract ? ['', speaker.abstract] : []),
  ].join('\n');

  const logisticsSubject = `APWA Northern Nevada Luncheon Speaker Details — ${eventName}`;
  const logisticsBody = [
    `Hello ${speaker.name},`,
    '',
    `Thank you for speaking at ${eventName}${eventWhen ? ` (${eventWhen})` : ''}!`,
    '',
    `Presentation Title: ${speaker.title}`,
    `PDH Credit: ${pdhValue}`,
    `Location: ${location}`,
    `AV Notes: ${speaker.avNeeds || 'Projector and wireless microphone provided'}`,
    '',
    'Please plan to arrive by 11:15 AM so we can test your slides before lunch begins at 11:30 AM. Your registration is complimentary.',
    ...(speaker.headshotApproved !== 'Yes'
      ? ['', 'If you have not already shared an approved headshot, please reply with a PNG/JPEG photo for our event flyer.']
      : []),
    '',
    'Best regards,',
    'APWA Northern Nevada Branch',
  ].join('\n');

  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const { startMs, endMs } = resolveEventTimes(eventMeta, body, nowMs);

  const icsLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//APWA Northern Nevada//Speaker Kit//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(speaker.speakerId)}@apwann.org`,
    `DTSTAMP:${formatIcsUtc(nowMs)}`,
    `DTSTART:${formatIcsUtc(startMs)}`,
    `DTEND:${formatIcsUtc(endMs)}`,
    `SUMMARY:${escapeIcsText(`APWA NN Speaker: ${speaker.title}`)}`,
    `DESCRIPTION:${escapeIcsText(`${speakerLine}\nPDH: ${pdhValue}\n${speaker.abstract}`)}`,
    `LOCATION:${escapeIcsText(location)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const ics = `${icsLines.join('\r\n')}\r\n`;

  return jsonResponse({
    ok: true,
    speakerId: speaker.speakerId,
    squareDescription,
    logisticsEmail: {
      to: speaker.email,
      subject: logisticsSubject,
      body: logisticsBody,
    },
    // No invite until the luncheon has a date.
    ics: eventMeta || body?.eventStart || body?.eventDate ? ics : '',
  }, 200, BOARD_HEADERS);
}
