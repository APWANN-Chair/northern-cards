// The board meetings as a calendar to subscribe to. A calendar app cannot sign in, so each officer gets an address of their own
// that nobody can guess. It is worked out from their sign-in address, and only for people on the officer list (officers.yml):
// whoever leaves the list loses the calendar. The time, place and moved dates are set on the board's Agenda tab and kept in KV,
// because the place can be someone's home: it must not be in this public repository.
import { meetingIn, nextMonth, realDay } from './agenda.js';
import { fold, icsText, renoTime, stamp } from './email-event.js';
import { officerEmails } from './officers.js';
import { SITE } from './site.js';
import { base64UrlEncode, constantTimeEqual, jsonResponse, utf8Encode } from './utils.js';

const KEY = 'board-meeting';
const USUAL = { start: '12:00', end: '13:00', place: '', moved: {}, at: 0 };
const PATH = '/api/public/board-calendar/';
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PRIVATE = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };

const nowOf = (deps) => (typeof deps.nowMs === 'number' ? deps.nowMs : Date.now());
const today = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(ms));
const settings = async (env) => ({ ...USUAL, ...(await env.APWA_KV.get(KEY, 'json')) });
const dateIn = (set, ym) => set.moved[ym] || meetingIn(ym);

async function token(email, env) {
  const secret = String(env?.PDH_TOKEN_SECRET || '').trim();
  if (!secret) return '';
  const key = await crypto.subtle.importKey('raw', utf8Encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64UrlEncode(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8Encode('board-calendar:' + email))));
}

/** The month whose meeting comes next (today's counts). */
function comingMonth(set, ms) {
  const now = today(ms);
  let ym = now.slice(0, 7);
  while (dateIn(set, ym) < now) ym = nextMonth(ym);
  return ym;
}

/** Board only. body null: the officer's own address and the settings. Otherwise saves { month, date, start, end, place }. */
export async function boardCalendarRequest(body, email, env, deps = {}) {
  const no = (status, error) => ({ status, data: { ok: false, error } });
  const mine = await token(String(email || '').trim().toLowerCase(), env);
  if (!mine || !env?.APWA_KV) return no(503, 'The board calendar is not set up. Tell the branch chair.');
  const nowMs = nowOf(deps);
  let set = await settings(env);
  if (body) {
    const month = String(body.month || ''), date = String(body.date || ''), start = String(body.start || ''), end = String(body.end || '');
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || !realDay(date)) return no(400, 'Choose the meeting date.');
    if (Math.abs(Date.parse(date) - Date.parse(meetingIn(month))) > 27 * 86400e3) return no(400, 'That date is too far from the first Thursday of the month.');
    if (!HHMM.test(start) || !HHMM.test(end) || end <= start) return no(400, 'The end time must be after the start time.');
    const oldest = today(nowMs - 90 * 86400e3).slice(0, 7);
    const moved = Object.fromEntries(Object.entries({ ...set.moved, [month]: date }).filter(([ym, d]) => ym >= oldest && d !== meetingIn(ym)));
    set = { start, end, place: String(body.place ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 200), moved, at: nowMs };
    await env.APWA_KV.put(KEY, JSON.stringify(set));
  }
  const month = comingMonth(set, nowMs);
  return { status: 200, data: { ok: true, url: `${SITE}${PATH}${mine}.ics`, month, date: dateIn(set, month), start: set.start, end: set.end, place: set.place } };
}

/** From two months back to more than a year ahead. An app that checks in again gets the later ones. coming: only what is still ahead. */
export function meetingsIcs(set, nowMs, coming = false) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//APWA Northern Branch//Board meetings//EN', 'METHOD:PUBLISH',
    'NAME:APWA NN board meetings', 'X-WR-CALNAME:APWA NN board meetings', 'X-WR-TIMEZONE:America/Los_Angeles',
    'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H'];
  let ym = today(nowMs - 60 * 86400e3).slice(0, 7);
  for (let i = 0; i < 16; i++, ym = nextMonth(ym)) {
    const date = dateIn(set, ym);
    if (coming && date < today(nowMs)) continue;
    lines.push('BEGIN:VEVENT', `UID:board-${ym}@apwa-northern-nevada`, 'DTSTAMP:' + stamp(set.at), 'DTSTART:' + stamp(renoTime(date, set.start)), 'DTEND:' + stamp(renoTime(date, set.end)),
      'SUMMARY:APWA Northern Nevada board meeting', ...(set.place ? ['LOCATION:' + icsText(set.place)] : []),
      'DESCRIPTION:' + icsText(`Agenda: ${SITE}/board/#agenda`), 'END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR', ''].map(fold).join('\r\n');
}

/** GET /api/public/board-calendar/<an officer's own code>.ics */
export async function handleBoardCalendar(request, env, deps = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, PRIVATE);
  const code = /^([\w-]{43})\.ics$/.exec(new URL(request.url).pathname.slice(PATH.length))?.[1];
  if (!code) return jsonResponse({ ok: false, error: 'Not found' }, 404, PRIVATE);
  const officers = env?.APWA_KV && env.PDH_TOKEN_SECRET ? await officerEmails(env, deps) : null;
  if (!officers) return jsonResponse({ ok: false, error: 'Try again later' }, 503, PRIVATE);
  let known = false;
  for (const email of officers) if (constantTimeEqual(code, await token(email, env))) known = true;
  if (!known) return jsonResponse({ ok: false, error: 'Not found' }, 404, PRIVATE);
  // ?file: an Android phone cannot subscribe, but its calendar opens a downloaded file
  const file = new URL(request.url).searchParams.has('file');
  return new Response(request.method === 'HEAD' ? null : meetingsIcs(await settings(env), nowOf(deps), file), {
    headers: { ...(file ? { 'Content-Disposition': 'attachment; filename="board-meetings.ics"' } : {}), 'Content-Type': 'text/calendar; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...PRIVATE },
  });
}
