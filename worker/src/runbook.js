import {
  SHEET_CHECKINS,
  SHEET_FEEDBACK,
  SHEET_ROSTER,
  SHEET_SPONSORS,
  SP_C,
  sheetIds,
} from './constants.js';
import { defaultHeadcountDueAt, getHeadcount } from './headcount.js';
import { createEmailer } from './gmail.js';
import { readTab } from './sheets.js';
import { moveSpeakersToEvents } from './speakers.js';
import { runSponsorThanks } from './sponsor-thanks.js';

const DEFAULT_EVENTS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/events.json';
const DEFAULT_EVENT_DETAILS_JSON_URL = 'https://apwann-chair.github.io/northern-cards/event-details.json';
const CONFIRMED_SPONSOR_STATUSES = new Set(['confirmed', 'paid', 'thanked']);
const IDEM_TTL_SEC = 60 * 86400;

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

/**
 * Returns exact local Pacific (`America/Los_Angeles`) parts for `date`.
 */
export function pacificNowParts(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = {};
  for (const p of PT_FORMATTER.formatToParts(d)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: parts.weekday,
  };
}

function toPacificDateStr(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T.*(?:[+-]\d{2}:\d{2})$/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return pacificNowParts(d).dateStr;
}

function diffDaysYmd(fromDateStr, toDateStr) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDateStr || '');
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toDateStr || '');
  if (!a || !b) return NaN;
  const msA = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const msB = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((msB - msA) / 86400_000);
}

function parseBool(v) {
  return v === true || String(v).trim().toLowerCase() === 'true' || String(v).trim().toLowerCase() === 'yes';
}

function resolveSendEmail(env, deps) {
  if (typeof deps?.sendEmail === 'function') return deps.sendEmail;
  if (typeof env?.sendEmail === 'function') return env.sendEmail;
  return createEmailer(env, deps);
}

export function resolveOfficerEmails(env = {}, deps = {}) {
  const clean = (v) => String(v ?? '').trim();
  const officers = deps.officers;
  const findByRole = (re) => {
    if (!Array.isArray(officers)) return '';
    const match = officers.find((o) => re.test(clean(o?.role)) && clean(o?.email));
    return clean(match?.email);
  };
  const objChair = !Array.isArray(officers) && officers && typeof officers === 'object'
    ? clean(officers.chair || officers.chairEmail)
    : '';
  const objTreasurer = !Array.isArray(officers) && officers && typeof officers === 'object'
    ? clean(officers.treasurer || officers.treasurerEmail)
    : '';

  const chairEmail = clean(deps.chairEmail)
    || clean(env?.CHAIR_EMAIL)
    || objChair
    || findByRole(/^(?:branch\s+)?chair$/i)
    || 'apwann.chair@gmail.com';
  const treasurerEmail = clean(deps.treasurerEmail)
    || clean(env?.TREASURER_EMAIL)
    || objTreasurer
    || findByRole(/\btreasurer\b/i)
    || chairEmail;
  return { chairEmail, treasurerEmail };
}

async function fetchJsonSafe(url, fetchImpl) {
  if (!url || typeof fetchImpl !== 'function') return null;
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!res || !res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

export async function loadMergedEvents(env, deps) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;

  let eventsList = Array.isArray(deps.events) ? deps.events : null;
  if (!eventsList) {
    const raw = await fetchJsonSafe(env?.EVENTS_JSON_URL || DEFAULT_EVENTS_JSON_URL, fetchImpl);
    eventsList = Array.isArray(raw) ? raw : (Array.isArray(raw?.events) ? raw.events : null);
  }
  if (!eventsList && env?.APWA_KV) {
    const cached = await env.APWA_KV.get('roster:events', 'json').catch(() => null);
    if (Array.isArray(cached)) eventsList = cached;
  }
  eventsList = eventsList || [];

  let detailsList = Array.isArray(deps.eventDetails) ? deps.eventDetails : null;
  if (!detailsList) {
    const raw = await fetchJsonSafe(env?.EVENT_DETAILS_JSON_URL || DEFAULT_EVENT_DETAILS_JSON_URL, fetchImpl);
    detailsList = Array.isArray(raw) ? raw : [];
  }

  const byId = new Map();
  for (const det of detailsList) {
    if (!det?.id) continue;
    byId.set(String(det.id), {
      id: String(det.id),
      name: det.name || '',
      date: toPacificDateStr(det.date),
      headcountDueAt: det.headcountDueAt || '',
      details: det,
    });
  }

  for (const ev of eventsList) {
    if (!ev?.id) continue;
    const id = String(ev.id);
    const prev = byId.get(id);
    byId.set(id, {
      ...ev,
      id,
      name: ev.name || prev?.name || '',
      date: toPacificDateStr(ev.date || prev?.date || ev.start),
      headcountDueAt: ev.headcountDueAt || prev?.headcountDueAt || '',
      details: prev?.details || ev.details || null,
    });
  }

  return Array.from(byId.values());
}

async function isIdempotentDone(kv, key) {
  if (!kv) return false;
  const val = await kv.get(key).catch(() => null);
  return Boolean(val);
}

async function markIdempotentDone(kv, key, value = new Date().toISOString()) {
  if (!kv) return;
  await kv.put(key, String(value), { expirationTtl: IDEM_TTL_SEC });
}

async function runT14Audit(ev, env, deps, chairEmail, sendEmail) {
  const missing = [];
  const det = ev.details || {};
  const isBlank = (v) => {
    const s = String(v ?? '').trim();
    return !s || /^(?:tbd|tba|n\/?a)\.?$/i.test(s);
  };
  if (isBlank(det.topic)) missing.push('topic');
  if (isBlank(det.speaker)) missing.push('speaker');
  if (det.pdh === null || det.pdh === undefined || det.pdh === '') missing.push('pdh');

  const ids = sheetIds(env);
  const spRows = await readTab(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, deps);
  // A sponsor may have picked the month before the Square event existed (m202701).
  const eventIds = [ev.id, `m${ev.date.slice(0, 7).replace('-', '')}`];
  const hasConfirmedSponsor = spRows.slice(1).some((r) => (
    eventIds.includes(String(r[SP_C['Event ID']] || '').replace(/^'/, '').trim())
    && CONFIRMED_SPONSOR_STATUSES.has(String(r[SP_C.Status] || '').trim().toLowerCase())
  ));
  if (!hasConfirmedSponsor) missing.push('unconfirmed sponsor');

  if (missing.length === 0) {
    return { sent: false, status: 'complete', missing: [] };
  }

  if (!sendEmail) {
    console.warn(`runbook t14_audit skipped for ${ev.id}: sendEmail not configured`);
    return { sent: false, status: 'no-emailer', missing };
  }

  await sendEmail({
    to: chairEmail,
    subject: `T-14 Luncheon Audit: ${ev.name || ev.id} (${ev.date})`,
    text: [
      `14-day pre-luncheon audit for ${ev.name || ev.id} on ${ev.date}:`,
      '',
      `Missing items: ${missing.join(', ')}`,
      '',
      'Please update Square event details (Topic:, Speaker:, PDH:) and/or confirm a sponsor:',
      'https://apwann.org/board/#sponsors',
    ].join('\n'),
    nudgeType: 't14_audit',
    eventId: ev.id,
    missing,
  });

  return { sent: true, status: 'sent', missing };
}

function formatDietarySummary(dietaryList = []) {
  if (!dietaryList.length) return 'None reported';
  return dietaryList
    .map((d) => (typeof d === 'string' ? d : `${d.name ? `${d.name}: ` : ''}${d.note || ''}`))
    .join('; ');
}

/** Sent instead of a total that could be too low, when the numbers cannot be read. */
function headcountUnreadEmail(ev, chairEmail, treasurerEmail, nudgeType) {
  return {
    to: Array.from(new Set([treasurerEmail, chairEmail].filter(Boolean))).join(', '),
    subject: `Headcount Due Today 5 PM PT: open the board for ${ev.name || ev.id}`,
    text: [
      `The venue headcount for ${ev.name || ev.id} (${ev.date}) is due today at 5:00 PM PT, but the numbers could not be read just now, so none are given here.`,
      '',
      'Open the Headcount tab for the current total, then send it and mark it sent:',
      'https://apwann.org/board/#headcount',
    ].join('\n'),
    nudgeType,
    eventId: ev.id,
  };
}

async function runDue3pm(ev, hc, env, chairEmail, treasurerEmail, sendEmail) {
  if (!sendEmail) {
    console.warn(`runbook due_3pm skipped for ${ev.id}: sendEmail not configured`);
    return { sent: false, status: 'no-emailer' };
  }

  const recipients = Array.from(new Set([treasurerEmail, chairEmail].filter(Boolean))).join(', ');
  const ticketSummary = Object.entries(hc.ticketBreakdown || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');

  await sendEmail({
    to: recipients,
    subject: `Headcount Due Today 5 PM PT: ${hc.eventName || ev.id} (${hc.eventDate})`,
    text: [
      `Final venue headcount is due today at 5:00 PM PT for ${hc.eventName || ev.id} (${hc.eventDate}).`,
      '',
      `Paid registrations: ${hc.paidSeats}${ticketSummary ? ` (${ticketSummary})` : ''}`,
      `Comps / adjustments: ${hc.effectiveCompCount}`,
      `FINAL GUARANTEED TOTAL: ${hc.finalTotal}`,
      `Revision: ${hc.revision}`,
      `Dietary summary (${hc.dietaryList.length}): ${formatDietarySummary(hc.dietaryList)}`,
      '',
      'Review, adjust, and mark sent at:',
      'https://apwann.org/board/#headcount',
    ].join('\n'),
    nudgeType: 'due_3pm',
    eventId: ev.id,
    revision: hc.revision,
    finalTotal: hc.finalTotal,
  });

  return { sent: true, status: 'sent', revision: hc.revision, finalTotal: hc.finalTotal };
}

async function runDue430pm(ev, hc, chairEmail, treasurerEmail, sendEmail) {
  const changed = hc.sentAt && hc.sentTotal !== null
    && (hc.sentTotal !== hc.finalTotal || String(hc.notes || '').trim() !== String(hc.sentNotes || '').trim());
  if (hc.sentAt && !changed) {
    return { sent: false, status: 'already-sent', sentAt: hc.sentAt, sentBy: hc.sentBy };
  }

  if (!sendEmail) {
    console.warn(`runbook due_430pm skipped for ${ev.id}: sendEmail not configured`);
    return { sent: false, status: 'no-emailer' };
  }

  await sendEmail({
    to: treasurerEmail,
    cc: chairEmail !== treasurerEmail ? chairEmail : '',
    subject: changed
      ? `30-Min Reminder: Headcount Changed After It Was Sent for ${hc.eventName || ev.id}`
      : `30-Min Reminder: Headcount Not Marked Sent for ${hc.eventName || ev.id}`,
    text: [
      changed
        ? `Reminder: The headcount for ${hc.eventName || ev.id} (${hc.eventDate}) changed after it was sent to the venue. ${hc.sentTotal !== hc.finalTotal ? `The venue was told ${hc.sentTotal}.` : 'The venue notes are different now.'} It is due in 30 minutes (5:00 PM PT).`
        : `Reminder: Headcount for ${hc.eventName || ev.id} (${hc.eventDate}) is due in 30 minutes (5:00 PM PT) and has not been marked sent yet.`,
      '',
      `Current Final Guaranteed Total: ${hc.finalTotal} (Paid: ${hc.paidSeats}, Comps/Adj: ${hc.effectiveCompCount})`,
      '',
      'Send to venue and click "Mark Sent to Venue" here:',
      'https://apwann.org/board/#headcount',
    ].join('\n'),
    nudgeType: 'due_430pm',
    eventId: ev.id,
    revision: hc.revision,
    finalTotal: hc.finalTotal,
  });

  return { sent: true, status: 'sent', revision: hc.revision };
}

async function runT1Wrapup(ev, env, deps, chairEmail, sendEmail) {
  if (!sendEmail) {
    console.warn(`runbook t1_wrapup skipped for ${ev.id}: sendEmail not configured`);
    return { sent: false, status: 'no-emailer' };
  }

  const ids = sheetIds(env);
  const [roRows, ckRows, fbRows] = await Promise.all([
    readTab(env, ids.checkin, `${SHEET_ROSTER}!A:Q`, deps),
    readTab(env, ids.checkin, `${SHEET_CHECKINS}!A:H`, deps),
    readTab(env, ids.checkin, `${SHEET_FEEDBACK}!A:I`, deps),
  ]);

  let registered = 0;
  for (let i = 1; i < roRows.length; i++) {
    if (String(roRows[i][16] || '').trim() === ev.id) {
      registered += Number(roRows[i][5]) || 1;
    }
  }
  if (registered === 0 && env?.APWA_KV) {
    const cachedRoster = await env.APWA_KV.get(`roster:${ev.id}`, 'json').catch(() => null);
    if (Array.isArray(cachedRoster?.rows)) {
      registered = cachedRoster.rows.reduce((sum, r) => sum + (Number(r.qty) || 1), 0);
    }
  }

  let checkedIn = 0;
  for (let i = 1; i < ckRows.length; i++) {
    if (String(ckRows[i][0] || '').trim() === ev.id && parseBool(ckRows[i][4])) {
      checkedIn++;
    }
  }
  if (checkedIn === 0 && env?.APWA_KV) {
    const cachedCk = await env.APWA_KV.get(`checkins:${ev.id}`, 'json').catch(() => null);
    if (cachedCk && typeof cachedCk === 'object') {
      checkedIn = Object.values(cachedCk).filter((c) => c && c.in).length;
    }
  }

  let feedbackCount = 0;
  for (let i = 1; i < fbRows.length; i++) {
    if (String(fbRows[i][1] || '').trim() === ev.id) {
      feedbackCount++;
    }
  }

  await sendEmail({
    to: chairEmail,
    subject: `Post-Luncheon Wrap-Up: ${ev.name || ev.id} (${ev.date})`,
    text: [
      `Post-luncheon wrap-up digest for ${ev.name || ev.id} (${ev.date}):`,
      '',
      `Registered: ${registered}`,
      `Checked in: ${checkedIn}`,
      `Feedback responses so far: ${feedbackCount}`,
      '',
      'Next steps:',
      '- PDH certificates: https://apwann.org/board/#certificates',
      '- Sponsor thank-yous: review the drafts in the chapter Gmail, send them, then mark each sponsor Thanked',
      '- Review feedback: https://apwann.org/board/#feedback',
      '- Update sponsors: https://apwann.org/board/#sponsors',
    ].join('\n'),
    nudgeType: 't1_wrapup',
    eventId: ev.id,
    registered,
    checkedIn,
    feedbackCount,
  });

  return { sent: true, status: 'sent', registered, checkedIn, feedbackCount };
}

const JOB_NAMES = {
  t14_audit: 'The 14-day check',
  t1_wrapup: 'The day-after summary',
  due_3pm: 'The headcount email',
  due_430pm: 'The headcount reminder',
  due_3pm_unread: 'The headcount email',
  due_430pm_unread: 'The headcount reminder',
};

/** Tells the chair, at most once a day per job, that something automatic did not run. Never throws. */
export async function tellChair(env, deps, job, now = new Date(), advice = 'Nothing was changed. Open the board and check it by hand:') {
  const sendEmail = resolveSendEmail(env, deps);
  const day = pacificNowParts(now).dateStr;
  const key = `runbook:failed:${day}:${job}`;
  if (!sendEmail || await isIdempotentDone(env?.APWA_KV, key)) return false;
  try {
    await sendEmail({
      to: resolveOfficerEmails(env, deps).chairEmail,
      subject: `Did not run: ${job}`,
      text: [`${job} could not be completed on ${day}.`, '', advice, 'https://apwann.org/board/'].join('\n'),
      nudgeType: 'job_failed',
    });
    await markIdempotentDone(env?.APWA_KV, key);
    return true;
  } catch (err) {
    console.error('Failure notice not sent:', err?.message || err);
    return false;
  }
}

/** The email has gone out: noting that is tried a few times, and never makes the job count as failed. */
async function noteSent(kv, key, at) {
  for (let i = 0; i < 3; i++) {
    try { return await markIdempotentDone(kv, key, at); } catch (err) { console.error(`${key} sent but not noted:`, err?.message || err); }
  }
}

/**
 * DST-safe event-driven runbook cron runner.
 * Evaluates all nudges against `America/Los_Angeles` local time and KV idempotency keys.
 */
export async function runRunbookCrons(now = new Date(), env = {}, deps = {}) {
  const pt = pacificNowParts(now);
  const events = await loadMergedEvents(env, deps);
  const sendEmail = resolveSendEmail(env, deps);
  const { chairEmail, treasurerEmail } = resolveOfficerEmails(env, deps);
  const kv = env?.APWA_KV;

  const triggered = [];
  const skipped = [];

  // One email per luncheon and kind. A failure is logged and left for the next run that day; it does not stop the other luncheons.
  const once = async (ev, nudgeType, send, { lastTry = true } = {}) => {
    const key = `runbook:${ev.id}:${nudgeType}`;
    if (await isIdempotentDone(kv, key)) {
      skipped.push({ eventId: ev.id, nudgeType, reason: 'idempotent' });
      return;
    }
    try {
      const res = await send();
      if (res.status !== 'no-emailer') await noteSent(kv, key, new Date(now).toISOString());
      triggered.push({ eventId: ev.id, nudgeType, ...res });
    } catch (err) {
      console.error(`runbook ${nudgeType} failed for ${ev.id}:`, err?.message || err);
      triggered.push({ eventId: ev.id, nudgeType, sent: false, status: 'failed' });
      if (lastTry) await tellChair(env, deps, `${JOB_NAMES[nudgeType]} for ${ev.name || ev.id}`, now);
    }
  };
  // The 9 AM emails get more tries when the afternoon jobs run; the chair hears about it if those fail too.
  const lateInTheDay = { lastTry: pt.hour >= 16 };

  for (const ev of events) {
    if (!ev.id || !ev.date) continue;
    const daysUntil = diffDaysYmd(pt.dateStr, ev.date);
    if (!Number.isFinite(daysUntil)) continue;

    // 1. T-14 Audit from 9:00 AM PT
    if (daysUntil === 14 && pt.hour >= 9) {
      await once(ev, 't14_audit', () => runT14Audit(ev, env, deps, chairEmail, sendEmail), lateInTheDay);
    }

    // 2 & 3. Due-date 3:00 PM PT and 4:30 PM PT nudges (only check Sheet for near-term events)
    const isDueHour3pm = pt.hour === 15;
    const isDueHour430pm = pt.hour === 16 && pt.minute >= 30;
    if ((isDueHour3pm || isDueHour430pm) && daysUntil >= -1 && daysUntil <= 7) {
      const defaultDueDate = toPacificDateStr(ev.headcountDueAt || defaultHeadcountDueAt(ev.date));
      // Fetch authoritative Sheet row (bypassing cache) to honor Sheet overrides & get live revision/sentAt.
      let hc;
      try {
        hc = await getHeadcount(ev.id, env, { ...deps, events, bypassCache: true });
      } catch (err) {
        console.error(`Headcount for ${ev.id} not read:`, err?.message || err);
        if (defaultDueDate === pt.dateStr) {
          const nudgeType = isDueHour3pm ? 'due_3pm_unread' : 'due_430pm_unread';
          await once(ev, nudgeType, async () => {
            if (!sendEmail) return { sent: false, status: 'no-emailer' };
            await sendEmail(headcountUnreadEmail(ev, chairEmail, treasurerEmail, nudgeType));
            return { sent: true, status: 'unread' };
          });
        }
      }
      const actualDueDate = toPacificDateStr(hc?.headcountDueAt) || defaultDueDate;

      if (hc && actualDueDate === pt.dateStr) {
        if (isDueHour3pm) {
          await once(ev, 'due_3pm', () => runDue3pm(ev, hc, env, chairEmail, treasurerEmail, sendEmail));
        }
        if (isDueHour430pm) {
          await once(ev, 'due_430pm', () => runDue430pm(ev, hc, chairEmail, treasurerEmail, sendEmail));
        }
      }
    }

    // 4. T+1 Wrap-up Digest from 9:00 AM PT
    if (daysUntil === -1 && pt.hour >= 9) {
      await once(ev, 't1_wrapup', () => runT1Wrapup(ev, env, deps, chairEmail, sendEmail), lateInTheDay);
    }
  }

  // 5. Sponsor thank-yous at 9:00 AM PT, from the morning after the luncheon
  let sponsorThanks = [];
  if (pt.hour === 9) {
    await moveSpeakersToEvents(events, env, deps).catch((err) => console.error('Speakers not moved to their events:', err?.message || err));
    sponsorThanks = await runSponsorThanks({
      today: pt.dateStr, events, env, deps, sendEmail, replyTo: chairEmail, now: new Date(now),
    }).catch((err) => {
      console.error('Sponsor thank-yous failed:', err?.message || err);
      return [];
    });
  }

  return { ok: true, now: pt, triggered, skipped, sponsorThanks };
}
