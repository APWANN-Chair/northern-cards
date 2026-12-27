import {
  FB_HEAD,
  FB_TOPICS,
  SHEET_FEEDBACK,
  SHEET_MEMBERS,
  SHEET_SIGNUPS,
  SHEET_SPONSORS,
  SP_C,
  SP_HEAD,
  SU_C,
  sheetIds,
} from './constants.js';
import { callRosterLock, RosterLock } from './roster-lock.js';
import * as defaultSheets from './sheets.js';
import { createEmailer } from './gmail.js';
import { cleanText, jsonResponse, normalizeEmail } from './utils.js';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const FORM_MIN_MS = 2000;
const RESEND_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_IP_LIMIT = 10;
const DEFAULT_EMAIL_LIMIT = 4;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const SP_MAX_MONTHS = 2;

function sanitizeEventId(v) {
  return String(v || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 60);
}

function isHuman(body) {
  return !body?.website && Number(body?.el) >= FORM_MIN_MS;
}

function validRating(val, required) {
  if (val === '' || val === null || val === undefined) {
    return required ? null : '';
  }
  const n = Number(val);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'unknown';
}

export async function verifyTurnstile(token, env, opts = {}) {
  const secret = String(env?.TURNSTILE_SECRET || '').trim();
  if (!secret) return { ok: true, skipped: true };
  if (!token) return { ok: false, error: 'check' };

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  let res;
  try {
    res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret,
        response: String(token).slice(0, 2048),
      }).toString(),
    });
  } catch (err) {
    console.warn('Turnstile: Cloudflare unreachable, failing open:', err?.message || err);
    return { ok: true, failOpen: true };
  }

  if (res.status >= 500 || res.status !== 200) {
    console.warn(`Turnstile: HTTP ${res.status}, failing open`);
    return { ok: true, failOpen: true };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    console.warn('Turnstile: unreadable JSON response, failing open');
    return { ok: true, failOpen: true };
  }

  if (data && data.success === true) {
    return { ok: true };
  }
  return { ok: false, error: 'check' };
}

/**
 * KV sliding-window rate limiter.
 */
export async function checkRateLimit(kv, key, limit, windowMs = DEFAULT_WINDOW_MS, nowMs = Date.now()) {
  if (!kv || !key) return { allowed: true, remaining: limit };
  const raw = await kv.get(key, 'json').catch(() => null);
  const cutoff = nowMs - windowMs;
  const recent = Array.isArray(raw) ? raw.filter((ts) => typeof ts === 'number' && ts > cutoff) : [];
  if (recent.length >= limit) {
    return { allowed: false, remaining: 0, retryAfterSec: Math.ceil((recent[0] + windowMs - nowMs) / 1000) };
  }
  recent.push(nowMs);
  await kv.put(key, JSON.stringify(recent), { expirationTtl: Math.ceil(windowMs / 1000) + 60 });
  return { allowed: true, remaining: limit - recent.length };
}

export async function enforcePublicGuards(request, body, env, deps, routeTag) {
  if (!isHuman(body)) {
    return { shortCircuit: jsonResponse({ ok: true }, 200) };
  }
  const ts = await verifyTurnstile(body.ts, env, { fetchImpl: deps.fetchImpl });
  if (!ts.ok) {
    return { shortCircuit: jsonResponse({ ok: false, error: 'check' }, 403) };
  }

  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const windowMs = deps.rateWindowMs || DEFAULT_WINDOW_MS;
  const ipLimit = deps.ipLimit || DEFAULT_IP_LIMIT;
  const ip = clientIp(request);
  const ipCheck = await checkRateLimit(env?.APWA_KV, `rl:ip:${routeTag}:${ip}`, ipLimit, windowMs, nowMs);
  if (!ipCheck.allowed) {
    return { shortCircuit: jsonResponse({ ok: false, error: 'busy' }, 429) };
  }
  return { nowMs, windowMs };
}

export async function enforceEmailRateLimit(email, env, deps, routeTag, nowMs, windowMs) {
  if (!email) return null;
  const emailLimit = deps.emailLimit || DEFAULT_EMAIL_LIMIT;
  const check = await checkRateLimit(env?.APWA_KV, `rl:email:${routeTag}:${email}`, emailLimit, windowMs, nowMs);
  if (!check.allowed) {
    return jsonResponse({ ok: false, error: 'busy' }, 429);
  }
  return null;
}

function makeHexToken() {
  return crypto.randomUUID().replace(/-/g, '').toLowerCase();
}

export function resolveSendEmail(env, deps) {
  if (typeof deps?.sendEmail === 'function') return deps.sendEmail;
  if (typeof env?.sendEmail === 'function') return env.sendEmail;
  return createEmailer(env, deps);
}

function withFallbackRosterLock(env, deps) {
  if (deps?.rosterLock || env?.ROSTER_LOCK) return deps;
  return { ...deps, rosterLock: new RosterLock({}, env, deps) };
}

async function handleListservConfirm(tokenRaw, kind, env, deps, nowMs) {
  const token = String(tokenRaw || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(token)) {
    return jsonResponse({ ok: false, error: 'link' }, 400);
  }
  const res = await callRosterLock(
    env,
    'member-confirm',
    { token, kind, nowMs },
    withFallbackRosterLock(env, deps),
  );
  if (res?.ok === false) {
    return jsonResponse({ ok: false, error: res.error || 'link' }, res.status || 400);
  }
  return jsonResponse({ ok: true, status: res?.status || (kind === 'Join' ? 'subscribed' : 'left') }, 200);
}

async function handleListservRequest(request, body, kind, env, deps) {
  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();

  if (kind === 'Join' && body.op === 'ls-confirm') {
    return handleListservConfirm(body.token, 'Join', env, deps, nowMs);
  }
  if (kind === 'Leave' && body.op === 'ls-bye') {
    return handleListservConfirm(body.token, 'Leave', env, deps, nowMs);
  }

  const routeTag = kind.toLowerCase();
  const guard = await enforcePublicGuards(request, body, env, deps, routeTag);
  if (guard.shortCircuit) return guard.shortCircuit;

  const email = normalizeEmail(body.email);
  if (!email) return jsonResponse({ ok: false, error: 'email' }, 400);

  const emailLimitResp = await enforceEmailRateLimit(email, env, deps, routeTag, guard.nowMs, guard.windowMs);
  if (emailLimitResp) return emailLimitResp;

  const name = kind === 'Join' ? cleanText(body.name, 100) : '';
  const org = kind === 'Join' ? cleanText(body.org, 120) : '';
  if (kind === 'Join' && !name) return jsonResponse({ ok: false, error: 'name' }, 400);

  const sendEmail = resolveSendEmail(env, deps);
  if (!sendEmail) {
    return jsonResponse({ ok: false, error: 'email_unconfigured' }, 503);
  }

  const ids = sheetIds(env);
  const [mbRows, suRows] = await Promise.all([
    sheets.getValues(env, ids.members, `${SHEET_MEMBERS}!A:B`, opts).catch(() => []),
    sheets.getValues(env, ids.members, `${SHEET_SIGNUPS}!A:H`, opts).catch(() => []),
  ]);

  const isMember = mbRows.slice(1).some((r) => normalizeEmail(r[1]) === email);
  if (kind === 'Leave' && !isMember) {
    return jsonResponse({ ok: true }, 200);
  }

  for (let i = suRows.length - 1; i >= 1; i--) {
    const rowEmail = normalizeEmail(suRows[i][SU_C.Email]);
    const st = suRows[i][SU_C.Status];
    if (rowEmail !== email || (st !== 'Pending' && st !== 'Already')) continue;
    const reqMs = Date.parse(String(suRows[i][SU_C.Requested] || ''));
    if (Number.isFinite(reqMs) && guard.nowMs - reqMs < RESEND_COOLDOWN_MS) {
      return jsonResponse({ ok: true }, 200);
    }
  }

  const nowIso = new Date(guard.nowMs).toISOString();
  if (kind === 'Join' && isMember) {
    await sheets.appendValues(
      env,
      ids.members,
      `${SHEET_SIGNUPS}!A:H`,
      [[email, name, org, kind, 'Already', nowIso, nowIso, '']],
      opts,
    );
    return jsonResponse({ ok: true }, 200);
  }

  // Mark prior Pending rows for this email as Replaced.
  for (let i = 1; i < suRows.length; i++) {
    if (normalizeEmail(suRows[i][SU_C.Email]) === email && suRows[i][SU_C.Status] === 'Pending') {
      await sheets.updateValues(
        env,
        ids.members,
        `${SHEET_SIGNUPS}!E${i + 1}:H${i + 1}`,
        [['Replaced', suRows[i][SU_C.Requested] || '', '', '']],
        opts,
      );
    }
  }

  const token = makeHexToken();
  await sheets.appendValues(
    env,
    ids.members,
    `${SHEET_SIGNUPS}!A:H`,
    [[email, name, org, kind, 'Pending', nowIso, '', token]],
    opts,
  );

  await sendEmail({ kind, email, name, token });

  return jsonResponse({ ok: true }, 200);
}

async function handleSponsorInquiry(request, body, env, deps) {
  const guard = await enforcePublicGuards(request, body, env, deps, 'sponsor');
  if (guard.shortCircuit) return guard.shortCircuit;

  const email = normalizeEmail(body.email);
  if (!email) return jsonResponse({ ok: false, error: 'email' }, 400);

  const emailLimitResp = await enforceEmailRateLimit(email, env, deps, 'sponsor', guard.nowMs, guard.windowMs);
  if (emailLimitResp) return emailLimitResp;

  const name = cleanText(body.name, 100);
  const company = cleanText(body.company, 120);
  if (!name) return jsonResponse({ ok: false, error: 'name' }, 400);
  if (!company) return jsonResponse({ ok: false, error: 'company' }, 400);

  const phone = cleanText(body.phone, 40);
  const rawIds = Array.isArray(body.eventIds) ? body.eventIds : [body.eventId];
  const rawNames = Array.isArray(body.eventIds)
    ? (Array.isArray(body.eventNames) ? body.eventNames : [])
    : [body.eventName];

  const eventIds = rawIds.map(sanitizeEventId).filter(Boolean);
  if (eventIds.length > SP_MAX_MONTHS) {
    return jsonResponse({ ok: false, error: 'months' }, 400);
  }

  const picks = eventIds.length
    ? eventIds.map((id, i) => ({ id, name: cleanText(rawNames[i], 120) }))
    : [{ id: '', name: '' }];
  const message = cleanText(body.message, 1000);

  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);
  const existing = await sheets.getValues(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, opts).catch(() => []);

  for (let i = existing.length - 1; i >= 1; i--) {
    if (normalizeEmail(existing[i][SP_C.Email]) === email) {
      const recMs = Date.parse(String(existing[i][SP_C.Received] || ''));
      if (Number.isFinite(recMs) && guard.nowMs - recMs < RESEND_COOLDOWN_MS) {
        return jsonResponse({ ok: true }, 200);
      }
    }
  }

  const nowIso = new Date(guard.nowMs).toISOString();
  const newRows = picks.map((pick) => {
    const row = SP_HEAD.map(() => '');
    row[SP_C.Received] = nowIso;
    row[SP_C.Company] = company;
    row[SP_C.Contact] = name;
    row[SP_C.Email] = email;
    row[SP_C.Phone] = phone;
    row[SP_C.Luncheon] = pick.name;
    row[SP_C['Event ID']] = pick.id;
    row[SP_C.Status] = 'Inquiry';
    row[SP_C.Notes] = message;
    row[SP_C['Sponsor ID']] = `sp_${crypto.randomUUID().slice(0, 12)}`;
    return row;
  });

  await sheets.appendValues(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, newRows, opts);
  return jsonResponse({ ok: true }, 200);
}

async function handleFeedback(request, body, env, deps) {
  const guard = await enforcePublicGuards(request, body, env, deps, 'feedback');
  if (guard.shortCircuit) return guard.shortCircuit;

  const about = String(body.about || '');
  const topic = Object.hasOwn(FB_TOPICS, about) ? FB_TOPICS[about] : '';   // anything else is a luncheon
  const overall = topic ? '' : validRating(body.overall, true);
  const speaker = topic ? '' : validRating(body.speaker, false);
  if (overall === null || speaker === null) {
    return jsonResponse({ ok: false, error: 'rating' }, 400);
  }
  if (topic && !cleanText(body.comment, 1000)) return jsonResponse({ ok: false, error: 'comment' }, 400);

  let email = '';
  if (String(body.email || '').trim()) {
    email = normalizeEmail(body.email);
    if (!email) return jsonResponse({ ok: false, error: 'email' }, 400);
    const emailLimitResp = await enforceEmailRateLimit(email, env, deps, 'feedback', guard.nowMs, guard.windowMs);
    if (emailLimitResp) return emailLimitResp;
  }

  const sheets = deps.sheets || defaultSheets;
  const opts = { fetchImpl: deps.fetchImpl };
  const ids = sheetIds(env);
  const nowIso = new Date(guard.nowMs).toISOString();

  const row = [
    nowIso,
    topic ? `topic-${about}` : sanitizeEventId(body.eventId),
    topic || cleanText(body.eventName, 120),
    overall,
    speaker,
    cleanText(body.comment, 1000),
    topic ? '' : cleanText(body.topics, 300),
    cleanText(body.name, 100),
    email,
  ];

  // Ensure Feedback header exists if empty
  const existing = await sheets.getValues(env, ids.checkin, `${SHEET_FEEDBACK}!A1:I1`, opts).catch(() => []);
  if (!existing.length) {
    await sheets.updateValues(env, ids.checkin, `${SHEET_FEEDBACK}!A1:I1`, [FB_HEAD], opts);
  }
  await sheets.appendValues(env, ids.checkin, `${SHEET_FEEDBACK}!A:I`, [row], opts);

  // Someone who left an email may want a reply, so tell the chair (same as fbSend_ in build/checkin.gs).
  const chair = normalizeEmail(env?.CHAIR_EMAIL);
  const sendEmail = email && chair ? resolveSendEmail(env, deps) : null;
  if (sendEmail) {
    const plain = (s) => String(s || '').replace(/^'/, '');
    try {
      await sendEmail({
        to: chair,
        cc: String(env?.FEEDBACK_CC_EMAIL || '').trim(),
        replyTo: email,
        subject: `${topic ? `Feedback (${topic})` : 'Luncheon feedback'} from ${plain(row[7]) || email}`,
        text: [
          `Someone left their email with their ${topic ? '' : 'luncheon '}feedback, so they may want a reply:`,
          `Name: ${plain(row[7]) || '(not given)'}`,
          `Email: ${email}`,
          topic ? `About: ${topic}` : `Luncheon: ${plain(row[2]) || '(not given)'}`,
          topic ? '' : `Overall: ${overall}/5`,
          `Comment: ${plain(row[5]) || '(none)'}`,
          topic ? '' : `Topics wanted: ${plain(row[6]) || '(none)'}`,
          'To answer, press Reply on the board page: https://apwann.org/board/#feedback',
        ].filter(Boolean).join('\n'),
      });
    } catch (err) {
      console.warn('Feedback notice not sent:', err?.message || err);   // the response is already saved
    }
  }

  return jsonResponse({ ok: true }, 200);
}

export async function handlePublicForm(request, env, ctx, deps = {}) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const pathname = new URL(request.url).pathname;
  if (pathname === '/api/public/join') {
    return handleListservRequest(request, body, 'Join', env, deps);
  }
  if (pathname === '/api/public/leave') {
    return handleListservRequest(request, body, 'Leave', env, deps);
  }
  if (pathname === '/api/public/sponsor') {
    return handleSponsorInquiry(request, body, env, deps);
  }
  if (pathname === '/api/public/feedback') {
    return handleFeedback(request, body, env, deps);
  }
  return jsonResponse({ ok: false, error: 'Not found' }, 404);
}
