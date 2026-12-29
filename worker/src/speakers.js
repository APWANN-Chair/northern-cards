import {
  SHEET_SPEAKERS,
  SPK_C,
  SPK_STATUSES,
  sheetIds,
} from './constants.js';
import { enforceEmailRateLimit, enforcePublicGuards, resolveSendEmail } from './public-forms.js';
import { button, MUTED, NAVY, ORANGE, TEAL } from './email-composer.js';
import { buildEmailEvent } from './email-event.js';
import { createGmailDrafter } from './gmail.js';
import { callRosterLock, RosterLock } from './roster-lock.js';
import { readTab } from './sheets.js';
import { findLuncheon, shortLuncheon } from './sponsor-loop.js';
import { resolveEventsAndVariations, setSquarePicture, squareFetch } from './square.js';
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
    // Rows saved before the list was shortened: both meant "not scheduled yet".
    status: stripQuote(r[SPK_C.Status]).trim().replace(/^(Reviewing|Confirmed)$/, 'Proposed'),
    eventId: stripQuote(r[SPK_C['Event ID']]).trim(),
    eventName: stripQuote(r[SPK_C['Event Name']]).trim(),
    pdh: stripQuote(r[SPK_C.PDH]).trim(),
    headshotKey: stripQuote(r[SPK_C['Headshot Key']]).trim(),
    headshotApproved: stripQuote(r[SPK_C['Headshot Approved']]).trim(),
    notes: stripQuote(r[SPK_C.Notes]).trim(),
    bio: stripQuote(r[SPK_C.Bio]).trim(),
    description: stripQuote(r[SPK_C.Description]).trim(),
  };
}

/** The luncheon as a calendar file, and links that add it, for a Scheduled speaker; null without a Square event that is still to come. */
export function speakerInvite(sp, event, nowMs = Date.now()) {
  const from = Date.parse(event?.start), to = Date.parse(event?.end);
  if (sp.status !== 'Scheduled' || !(to > from) || to < nowMs) return null;
  const reno = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', dateStyle: 'short', timeStyle: 'short' }).format(ms).split(' ');
  const [date, start] = reno(from), [, end] = reno(to);
  const { attachment, links } = buildEmailEvent({
    title: `APWA Speaker: ${sp.title || 'Luncheon presentation'}`, date, start, end, place: event.where || '',
    details: [`${event.name || sp.eventName}`, `Speaker: ${[sp.name, sp.credentials, sp.organization].filter(Boolean).join(', ')}`, sp.avNeeds ? `AV needs: ${sp.avNeeds}` : ''].filter(Boolean).join('\n'),
  }, { uid: `speaker-${sp.speakerId.replace(/[^\w-]/g, '')}`, nowMs });
  return { file: { filename: attachment.filename, mimeType: 'text/calendar', data: attachment.data }, links };
}

/** The board's email to a speaker, worded for the proposal's status. No sign-off: the chapter Gmail adds its signature. */
export function speakerEmail(sp, event) {
  const { subject, hello, parts } = speakerParts(sp, event);
  return { subject, text: textOf(hello, parts) };
}

// A part is a paragraph, or { rows } for the facts, { invite } for the calendar, { needs } for what is still missing.
const textOf = (hello, parts) => `${hello}\n\n${parts.map((p) => (typeof p === 'string' ? p
  : p.rows ? p.rows.map(([k, v]) => `${k}: ${v}`).join('\n')
    : p.invite ? `A calendar invite is attached.\nAdd to Google Calendar: ${p.invite.google}` : p.needs)).filter(Boolean).join('\n\n')}\n\n`;

/** The same message in the newsletter's look, for the Gmail draft. Inline styles and tables, because Outlook ignores the rest. */
function htmlOf(hello, parts) {
  const para = (s) => `<p style="margin:0 0 16px;">${escapeHtml(s)}</p>`;
  const link = (url, label) => `<a href="${escapeHtml(url)}" style="color:${NAVY};">${label}</a>`;
  const calendar = (l) => `<div style="padding:6px 0 0;">${[[l.google, 'Add to Google Calendar'], [l.office, 'Add to Outlook']].map(([url, label]) => `<div style="display:inline-block;vertical-align:top;margin:8px 10px 0 0;">${button(url, label)}</div>`).join('')}</div>
    <div style="padding:10px 0 0;font-size:13px;color:${MUTED};">The Outlook button is for a work or school account. ${link(l.outlook, 'Use a personal Outlook account')}, or open the attached invite for other calendars.</div>`;
  const card = (p) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 18px;"><tr><td bgcolor="#E8F4F8" style="background:#E8F4F8;border-left:5px solid ${TEAL};padding:16px 18px;">
    <div style="margin:0 0 8px;font-size:18px;font-weight:700;color:${NAVY};">${escapeHtml(p.title)}</div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0">${p.rows.map(([k, v]) => `<tr><td valign="top" style="padding:3px 14px 3px 0;font-size:14px;font-weight:700;color:${TEAL};white-space:nowrap;">${escapeHtml(k)}</td><td valign="top" style="padding:3px 0;font-size:15px;line-height:1.5;color:#14233F;">${escapeHtml(v)}</td></tr>`).join('')}</table>
    ${p.calendar ? calendar(p.calendar) : ''}</td></tr></table>`;
  const needs = (s) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 16px;"><tr><td style="border-left:5px solid ${ORANGE};padding:4px 0 4px 14px;font-size:15px;line-height:1.5;color:#14233F;"><strong style="color:${NAVY};">Still needed:</strong> ${escapeHtml(s)}</td></tr></table>`;
  // The calendar button sits on the card with the date.
  const calendarLinks = parts.find((p) => p.invite)?.invite;
  return `<div style="max-width:600px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#14233F;">${para(hello)}${
    parts.map((p) => (typeof p === 'string' ? (p ? para(p) : '') : p.rows ? (p.rows.length ? card({ ...p, calendar: calendarLinks }) : '') : p.needs ? needs(p.needs) : '')).join('')}</div>`;
}

function speakerParts(sp, event, invite = null) {
  const first = sp.name.split(/\s+/)[0];
  const talk = sp.title ? `"${sp.title}"` : 'your presentation';
  const luncheon = shortLuncheon(sp.eventName || event?.name || '');
  const needs = [sp.headshotKey ? '' : 'a headshot (PNG or JPG)', sp.bio ? '' : 'a short bio'].filter(Boolean).join(' and ');
  const missing = needs ? { needs: `Please reply with ${needs} that we can use to promote your talk.` } : '';
  const av = sp.avNeeds ? ['AV needs you listed', sp.avNeeds] : null;
  const about = `APWA Northern Nevada luncheon speaker${luncheon ? ` — ${luncheon}` : ''}`;
  let subject = about;
  let parts;
  if (sp.status === 'Declined') {
    subject = 'Your APWA Northern Nevada speaker proposal';
    parts = [`Thank you for offering to present ${talk} at an APWA Northern Nevada luncheon. We are not able to fit it into our schedule at this time, but we appreciate your interest.`];
  } else if (sp.status === 'Completed') {
    subject = `Thank you for speaking${luncheon ? ` — ${luncheon}` : ''}`;
    parts = [`Thank you for presenting ${talk} at ${luncheon ? `the ${luncheon}` : 'our luncheon'}. We appreciate you sharing your time and knowledge with our members.`];
  } else if (sp.status === 'Scheduled') {
    const details = { title: luncheon || 'APWA Northern Nevada luncheon', rows: [event?.when && ['When', event.when], event?.where && ['Where', event.where], av].filter(Boolean) };
    parts = [
      `Thank you for agreeing to present ${talk} at ${luncheon ? `the ${luncheon}` : 'an APWA Northern Nevada luncheon'}.`,
      details,
      event ? 'Please arrive around 11:30 AM, when guests arrive to mingle, so we can also test your slides. Your presentation starts at 12:00 PM. Your lunch is complimentary.' : luncheon ? 'We will send the exact date and details once they are set.' : 'We will follow up to settle the date.',
      invite ? { invite } : '',
      missing,
    ];
  } else {
    subject = 'Your APWA Northern Nevada speaker proposal';
    parts = [
      `Thank you for offering to present ${talk} at an APWA Northern Nevada luncheon. We are reviewing your proposal.`,
      { title: sp.title || 'Your proposal', rows: [sp.preferredMonths && ['Months you prefer', sp.preferredMonths], av].filter(Boolean) },
      missing,
    ];
  }
  return { subject, hello: first ? `Hi ${first},` : 'Hello,', parts };
}

/** The luncheon description, laid out for its Square listing. The site reads the Topic, Speaker and PDH lines back (build/event-details.mjs). */
export function defaultDescription(sp, env) {
  const who = [sp.name, sp.credentials].filter(Boolean).join(', ') + (sp.organization ? ` (${sp.organization})` : '');
  const cost = String(env?.LUNCHEON_COST || '').trim();
  return [
    'Check-in and networking start at 11:30 AM\nThe presentation starts at 12:00 PM',
    [`Topic: ${sp.title || 'TBD'}`, sp.abstract].filter(Boolean).join('\n'),
    [`Speaker: ${who}`, sp.bio].filter(Boolean).join('\n'),
    `PDH: ${sp.pdh || '1.0'}`,
    cost,
  ].filter(Boolean).join('\n\n');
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
  const rows = await readTab(env, sheetIds(env).speakers, `${SHEET_SPEAKERS}!A:U`, deps);
  const moved = [];
  for (const sp of rows.slice(1).map(rowToSpeaker)) {
    const event = /^m\d{6}$/.test(sp.eventId) ? findLuncheon(events, sp.eventId) : null;
    if (!event || !sp.speakerId) continue;
    const res = await callRosterLock(env, 'speaker-status', { speakerId: sp.speakerId, eventId: event.id, eventName: event.name || sp.eventName }, withFallbackRosterLock(env, deps));
    if (res?.ok !== false) moved.push(sp.speakerId);
  }
  return moved;
}

/** Every speaker on the Speakers Sheet. Throws when it cannot be read. */
export async function listSpeakers(env, deps = {}) {
  const rows = await readTab(env, sheetIds(env).speakers, `${SHEET_SPEAKERS}!A:U`, deps);
  return rows.slice(1).map(rowToSpeaker);
}

async function findSpeaker(speakerId, env, deps) {
  return (await listSpeakers(env, deps)).find((sp) => sp.speakerId === speakerId) || null;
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
    const invite = speakerInvite(sp, event, deps.nowMs);
    // An unsent draft is opened again as it is; a new status, luncheon or luncheon time starts a new one.
    const draftKey = ['speaker', speakerId, sp.status, sp.eventId, invite && event.start.replace(/\D/g, '').slice(0, 12)].filter(Boolean).join('_');
    const { subject, hello, parts } = speakerParts(sp, event, invite?.links);   // links too, for a mail program that does not show the file
    const draft = await draftEmail({
      to, subject, text: textOf(hello, parts), html: htmlOf(hello, parts), ...(invite ? { attachments: [invite.file] } : {}), draftKey, keep: true,
    });
    return jsonResponse({ ok: true, threadId: String(draft?.threadId || '') }, 200, BOARD_HEADERS);
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || 'draft_failed' }, 502, BOARD_HEADERS);
  }
}

/**
 * POST /api/public/speak: validates speaker proposal + optional <=200KB PNG/JPEG headshot,
 * stores headshot in KV under `speakers/${speakerId}.png`, records proposal via RosterLock,
 * and emails Chair (Reply-To speaker) when email is set up.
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
  const bio = cleanText(body.bio, 2000);
  if (!name) return jsonResponse({ ok: false, error: 'name' }, 400);
  if (!bio) return jsonResponse({ ok: false, error: 'bio' }, 400);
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
    bio,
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
          ...(payload.bio ? ['', 'Bio:', plain(payload.bio)] : []),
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
 * GET /api/board/speakers: returns the speakers, luncheons and settings for the Speakers tab.
 */
export async function handleGetBoardSpeakers(env, deps = {}) {
  const ids = sheetIds(env);
  if (!ids.speakers) {
    return jsonResponse({ ok: false, error: 'speakers_unconfigured' }, 503, BOARD_HEADERS);
  }


  const spkRows = await readTab(env, ids.speakers, `${SHEET_SPEAKERS}!A:U`, deps);

  const speakers = [];
  for (let i = 1; i < spkRows.length; i++) {
    const sp = rowToSpeaker(spkRows[i]);
    if (!sp.speakerId && !sp.name) continue;
    if (sp.headshotKey) sp.headshotUrl = `/api/board/speakers/headshot?id=${encodeURIComponent(sp.speakerId)}`;
    speakers.push(sp);
  }

  const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
  for (const sp of speakers) {
    sp.reply = speakerEmail(sp, sp.eventId ? findLuncheon(events, sp.eventId) : null);
    sp.description ||= defaultDescription(sp, env);
  }

  return jsonResponse({
    ok: true,
    speakers,
    statuses: SPK_STATUSES,
    events: (events || []).map((e) => ({ id: e.id, name: e.name, when: e.when || '', start: e.start || '', end: e.end || '' })),
    squareSend: squareSendMode(env),
    squareTemplate: String(env?.SQUARE_TEMPLATE_EVENT || '').trim(),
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

const MAX_DESCRIPTION = 10000;

/** POST /api/board/speakers/description: saves the edited luncheon description. Empty, or the same as the default, goes back to the default. */
export async function handlePostBoardSpeakerDescription(request, auth, env, deps = {}) {
  const body = await request.json().catch(() => null);
  const speakerId = String(body?.speakerId || '').trim();
  if (!speakerId || typeof body?.description !== 'string') return jsonResponse({ ok: false, error: 'Missing speakerId or description' }, 400, BOARD_HEADERS);
  const text = body.description.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ').trim();
  if (text.length > MAX_DESCRIPTION) return jsonResponse({ ok: false, error: 'The description is too long' }, 400, BOARD_HEADERS);
  const sp = await findSpeaker(speakerId, env, deps);
  if (!sp) return jsonResponse({ ok: false, error: 'missing' }, 404, BOARD_HEADERS);
  const standard = defaultDescription(sp, env);
  const description = text === standard ? '' : text;
  const res = await callRosterLock(env, 'speaker-status', { speakerId, description, updatedBy: auth.email }, withFallbackRosterLock(env, deps));
  if (res?.ok === false) return jsonResponse(res, res.status || 400, BOARD_HEADERS);
  return jsonResponse({ ok: true, description: description || standard }, 200, BOARD_HEADERS);
}

// What the speaker sent in, which the board can correct. The limits are the form's (handlePublicSpeak).
const EDITABLE = {
  name: { col: 'Name', label: 'name', max: 120, required: true },
  credentials: { col: 'Credentials', label: 'credentials', max: 120 },
  organization: { col: 'Organization', label: 'organization', max: 160 },
  email: { col: 'Email', label: 'email address', max: 254, required: true },
  phone: { col: 'Phone', label: 'phone number', max: 40 },
  title: { col: 'Title', label: 'title', max: 200, required: true },
  abstract: { col: 'Abstract', label: 'abstract', max: 3000, required: true },
  bio: { col: 'Bio', label: 'bio', max: 2000, required: true },
  objectives: { col: 'Objectives', label: 'learning objectives', max: 1000 },
  preferredMonths: { col: 'Preferred Months', label: 'preferred months', max: 200 },
  avNeeds: { col: 'AV Needs', label: 'AV needs', max: 500 },
};

/** POST /api/board/speakers/edit: { speakerId, changes: { field: { was, now } } } corrects what the speaker sent in. Only the changed fields are sent. */
export async function handlePostBoardSpeakerEdit(request, auth, env, deps = {}) {
  const body = await request.json().catch(() => null);
  const bad = (error) => jsonResponse({ ok: false, error }, 400, BOARD_HEADERS);
  const speakerId = String(body?.speakerId || '').trim();
  if (!speakerId) return bad('Missing speakerId');
  const details = {};
  for (const [field, { col, label, max, required }] of Object.entries(EDITABLE)) {
    const change = body.changes?.[field];
    if (!change) continue;
    if (typeof change.was !== 'string' || typeof change.now !== 'string') return bad('Invalid change');
    if (change.now.replace(/\s+/g, ' ').trim().length > max) return bad(`The ${label} is too long. The limit is ${max} characters.`);
    const now = field === 'email' ? normalizeEmail(change.now) : cleanText(change.now, max);
    if (!now && field === 'email') return bad('The email address is not valid.');
    if (!now && required) return bad(`The ${label} cannot be empty.`);
    details[col] = { was: change.was, now };
  }
  if (!Object.keys(details).length) return bad('Nothing was changed.');
  const res = await callRosterLock(env, 'speaker-status', { speakerId, details, updatedBy: auth.email }, withFallbackRosterLock(env, deps));
  if (res?.ok === false) return jsonResponse(res, res.status || 400, BOARD_HEADERS);
  // The email's wording and the standard description follow the corrected text. The save stands even if this read fails.
  const sp = await findSpeaker(speakerId, env, deps).catch(() => null);
  if (!sp) return jsonResponse({ ok: true }, 200, BOARD_HEADERS);
  const reply = speakerEmail(sp, (await eventFinder([sp], env, deps))(sp));
  const ownDescription = Boolean(sp.description);
  return jsonResponse({ ok: true, ownDescription, speaker: { ...sp, reply, description: sp.description || defaultDescription(sp, env) } }, 200, BOARD_HEADERS);
}

/**
 * SQUARE_DESCRIPTION_SEND: empty = off; "on" = the speaker's own luncheon; a Square item ID = every send goes to
 * that one item instead, for trying it on a hidden test event.
 */
function squareSendMode(env) {
  const v = String(env?.SQUARE_DESCRIPTION_SEND || '').trim();
  return !v || v === 'off' ? 'off' : v === 'on' ? 'on' : 'test';
}

const escapeHtml = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Same shape as the listings written in Square: a paragraph per line, with the topic and speaker lines in bold. */
export function descriptionHtml(text) {
  return String(text).split('\n').map((line) => {
    const t = line.trim();
    if (!t) return '<p><br></p>';
    return /^(Topic|Speakers?):/i.test(t) ? `<p><strong>${escapeHtml(t)}</strong></p>` : `<p>${escapeHtml(t)}</p>`;
  }).join('');
}

const squareProblem = (err) => (/returned 40[13]\b/.test(err?.message)
  ? 'Square did not allow it. The Square token needs the ITEMS_READ and ITEMS_WRITE permissions.'
  : /VERSION_MISMATCH|returned 409\b/.test(err?.message) ? 'The Square listing changed. Please try again.' : err?.message || 'Square is not available');

// What a send is meant to change, and what Square stamps on every save.
const EXPECTED = new Set(['version', 'updated_at', 'description', 'description_html', 'description_plaintext']);

// These follow the main picture.
const PICTURE = new Set(['image_ids', 'image_id', 'image_url', 'ecom_image_uris']);

/** Every other field that differs between two copies of a Square item, as "path (before → after)". */
export function squareChanges(before, after, path = '', withPicture = false) {
  if (Array.isArray(before) || Array.isArray(after)) {
    const byKey = (list) => Object.fromEntries((list || []).map((v) => (v && typeof v === 'object' ? [v.id || JSON.stringify(v), v] : [v, v])));
    return squareChanges(byKey(before), byKey(after), path, withPicture);
  }
  if ((before && typeof before === 'object') || (after && typeof after === 'object')) {
    return [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
      .filter((k) => !EXPECTED.has(k) && !(withPicture && path === 'item_data' && PICTURE.has(k)))
      .flatMap((k) => squareChanges(before?.[k], after?.[k], path ? `${path}.${k}` : k, withPicture));
  }
  return before === after ? [] : [`${path.replace(/^item_data\./, '')} (${before ?? 'none'} → ${after ?? 'none'})`];
}

/**
 * POST /api/board/speakers/square: without "version", returns the Square listing's text now and the text it would get.
 * With the version from that answer, replaces the description (and, with "headshot", the main picture) and nothing
 * else, then reads the item back to check.
 */
export async function handlePostBoardSpeakerSquare(request, auth, env, deps = {}) {
  const fail = (error, status) => jsonResponse({ ok: false, error }, status, BOARD_HEADERS);
  const mode = squareSendMode(env);
  if (mode === 'off') return fail('Sending to Square is not turned on yet', 503);
  const body = await request.json().catch(() => null);
  const sp = await findSpeaker(String(body?.speakerId || '').trim(), env, deps);
  if (!sp) return fail('missing', 404);
  if (sp.status !== 'Scheduled') return fail('Set the speaker to Scheduled first', 400);

  let itemId = String(env.SQUARE_DESCRIPTION_SEND).trim();
  // A month whose event is still hidden is not in the events list, so the board gives the event's Dashboard link.
  let month = '';
  if (mode === 'on') {
    const { events } = await resolveEventsAndVariations(env, deps).catch(() => ({ events: [] }));
    itemId = sp.eventId ? findLuncheon(events, sp.eventId)?.id || '' : '';
    if (!itemId && /^m\d{6}$/.test(sp.eventId || '')) {
      month = sp.eventId;
      const link = String(body.link || '').trim();
      itemId = link ? /\b[A-Z0-9]{24}\b/.exec(link)?.[0] || '' : (await env.APWA_KV.get(`square-event:${month}`)) || '';
      if (!itemId) return fail(link ? 'That is not a link to a Square item' : 'Paste the link of the new Square event first', 400);
    }
    if (!itemId) return fail('This luncheon is not in Square yet', 400);
  }
  const path = `/catalog/object/${encodeURIComponent(itemId)}`;
  const text = sp.description || defaultDescription(sp, env);
  // The same headshot is not offered twice for one luncheon.
  const sentKey = `square-headshot:${itemId}`;
  const canPicture = Boolean(sp.headshotKey) && sp.headshotApproved === 'Yes';
  if (body.headshot === true && !canPicture) return fail(sp.headshotKey ? 'The headshot is not approved' : 'There is no headshot', 400);
  try {
    const { object } = await squareFetch(env, path, null, deps);
    if (object?.type !== 'ITEM' || !object.item_data) return fail('That is not a Square event', 400);
    if (month) {
      const start = object.item_data.event?.start_at;
      if (!start) return fail('That Square item has no event date', 400);
      if (!findLuncheon([{ start }], month)) return fail(`"${object.item_data.name}" is in a different month than this speaker's luncheon. Check its date in Square, or the link.`, 400);
    }
    const was = object.item_data.description_html || object.item_data.description || '';
    if (body.version === undefined) {
      return jsonResponse({
        ok: true, headshot: canPicture, headshotSent: canPicture && (await env.APWA_KV.get(sentKey)) === sp.headshotKey, hasPicture: Boolean(object.item_data.image_ids?.length),
        test: mode === 'test', name: object.item_data.name || '', visibility: object.item_data.ecom_visibility || '', version: String(object.version),
        current: object.item_data.description_plaintext || was.replace(/<br\s*\/?>/gi, '').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, ''), next: text,
      }, 200, BOARD_HEADERS);
    }
    if (String(object.version) !== String(body.version)) return fail('The Square listing changed. Please try again.', 409);

    // Square replaces the whole item, so everything it sent goes back; a copy is kept in case it has to be restored.
    await env.APWA_KV.put(`square-backup:${itemId}:${object.version}`, JSON.stringify(object), { expirationTtl: 180 * 86400 });
    const { description, description_plaintext, ...itemData } = object.item_data;
    await squareFetch(env, '/catalog/object', {
      idempotency_key: crypto.randomUUID(),
      object: { ...object, item_data: { ...itemData, description_html: descriptionHtml(text) } },
    }, deps);
    if (month) await env.APWA_KV.put(`square-event:${month}`, itemId);
    let pictureProblem = '';
    if (body.headshot === true) {
      try {
        const saved = await env.APWA_KV.getWithMetadata(sp.headshotKey, 'arrayBuffer');
        if (!saved?.value) throw new Error('the picture is not on file');
        await setSquarePicture(env, itemId, { bytes: saved.value, type: saved.metadata?.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', name: sp.name }, deps);
        await env.APWA_KV.put(sentKey, sp.headshotKey);
      } catch (err) {
        pictureProblem = squareProblem(err);
      }
    }
    const { object: after } = await squareFetch(env, path, null, deps);
    const changed = squareChanges(object, after, '', body.headshot === true);
    if (changed.length) {
      console.error(`Square item ${itemId} changed beyond its description: ${changed.join('; ')}; backup square-backup:${itemId}:${object.version}`);
      return fail(`The description was sent, but Square also changed: ${changed.slice(0, 5).join('; ')}. Check the event in Square now.`, 502);
    }
    if (pictureProblem) return fail(`The description was sent, but the headshot was not: ${pictureProblem}`, 502);
    console.log(`Square description of ${itemId} updated by ${auth.email}`);
    return jsonResponse({ ok: true, name: object.item_data.name || '' }, 200, BOARD_HEADERS);
  } catch (err) {
    return fail(squareProblem(err), 502);
  }
}
