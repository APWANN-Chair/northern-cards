// The board page's Agenda tab. This works out what belongs in a board meeting agenda (dates, luncheons, when each monthly duty is due)
// and sends it to the APWA Check-In script (build/agenda.gs), which copies the last agenda and puts these in.
import { SHEET_SPONSORS, SP_C, sheetIds } from './constants.js';
import { createAgendaDesk } from './gmail.js';
import { defaultHeadcountDueAt, isUsFederalHoliday } from './headcount.js';
import { loadMergedEvents } from './runbook.js';
import * as defaultSheets from './sheets.js';
import { listSpeakers } from './speakers.js';

const TZ = 'America/Los_Angeles';
const YMD = /^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const PLAIN = {
  key: 'Agendas are not connected: the APWA Check-In script does not accept the website key.',
  op: 'The APWA Check-In script does not know about agendas yet. It needs its latest update.',
};
const clean = (v, max = 200) => String(v ?? '').replace(/^'/, '').replace(/\s+/g, ' ').trim().slice(0, max);
const at = (ymd) => new Date(ymd + 'T12:00:00Z');
export const realDay = (ymd) => YMD.test(ymd) && at(ymd).toISOString().slice(0, 10) === ymd;
const say = (ymd, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(at(ymd));
const day = (ymd) => say(ymd, { month: 'long', day: 'numeric' });
const full = (ymd) => say(ymd, { month: 'long', day: 'numeric', year: 'numeric' });
const monthName = (ym) => say(ym + '-01', { month: 'long', year: 'numeric' });
const plus = (ymd, days) => new Date(at(ymd).getTime() + days * 86400_000).toISOString().slice(0, 10);
export const nextMonth = (ym) => plus(ym + '-28', 7).slice(0, 7);

/** The nth given weekday (0 = Sunday) of a "YYYY-MM" month. */
export function nthWeekday(ym, weekday, n) {
  const first = at(ym + '-01').getUTCDay();
  return ym + '-' + String(1 + ((weekday - first + 7) % 7) + (n - 1) * 7).padStart(2, '0');
}

/** The same day, or the next one that is not a weekend or a federal holiday. */
export function workday(ymd) {
  let d = ymd;
  while ([0, 6].includes(at(d).getUTCDay()) || isUsFederalHoliday(d)) d = plus(d, 1);
  return d;
}

/** The board meets on the first Thursday; luncheons are on the third. */
export const meetingIn = (ym) => {
  const first = nthWeekday(ym, 4, 1);
  return isUsFederalHoliday(first) ? plus(first, 7) : first;
};
export const meetingAfter = (ymd) => meetingIn(nextMonth(ymd.slice(0, 7)));

/** One row per luncheon month. sure: from the Speakers tab, not only the Square listing. inquiry: nobody has confirmed, so an offer is shown. */
export function luncheonRows({ months, events, speakers, sponsors }) {
  const all = (list, by) => [...new Set(list.map((x) => x[by]).filter(Boolean))];
  return months.map((m) => {
    const ev = events.find((e) => e.id === m.id) || events.find((e) => String(e.date || '').slice(0, 7) === m.ym);
    const ids = new Set([m.id, 'm' + m.ym.replace('-', ''), ev?.id].filter(Boolean));
    const talks = speakers.filter((s) => ids.has(s.eventId) && /^(Scheduled|Completed)$/i.test(s.status));
    const det = ev?.details || {};
    const known = (v) => (/^(tbd|tba|n\/?a)\.?$/i.test(clean(v)) ? '' : clean(v));
    const mine = sponsors.filter((s) => ids.has(s.eventId)), yes = mine.filter((s) => /^(Confirmed|Paid|Thanked)$/i.test(s.status));
    const asked = yes.length ? [] : mine.filter((s) => /^Inquiry$/i.test(s.status)), show = yes.length ? yes : asked;
    return {
      month: monthName(m.ym),
      date: ev?.date || nthWeekday(m.ym, 4, 3),
      sure: talks.length > 0,
      name: talks.length ? talks.map((s) => [s.name, s.credentials].filter(Boolean).join(', ')).join(' and ') : known(det.speaker),
      company: all(talks, 'organization').join(', '),
      topic: all(talks, 'title').join('; ') || known(det.topic),
      inquiry: asked.length > 0,
      contact: all(show, 'contact').join(', '),
      sponsor: all(show, 'company').map((c) => c + (asked.length ? ' (inquiry)' : '')).join(', '),
    };
  });
}

/** When each monthly duty is due. The duties themselves are written in the agenda; find is how each one's words start, after its date. */
export function dutyDates({ meeting, luncheon, next }) {
  const L = luncheon, lunch = (days) => (L ? day(workday(plus(L, days))) : 'No luncheon this month');
  const monday = plus(meeting, -((at(meeting).getUTCDay() + 6) % 7));
  return [
    ['luncheon topic, speaker', lunch(-14)],
    ['send the newsletter', day(workday(plus(meeting, 1)))],
    ['review and send the sponsor thank-you', lunch(1)],
    ['make and send pdh certificates', lunch(7)],
    ['confirm the luncheon sponsor', lunch(-14)],
    ['upload the sponsor', lunch(-1)],
    ['balance and monthly report', day(meeting)],
    ['send the final headcount', L ? day(defaultHeadcountDueAt(L).slice(0, 10)) + ', 5:00 PM' : lunch(0)],
    ['confirm which sponsors have paid', lunch(-1)],
    ['share the minutes', day(workday(plus(meeting, 7)))],
    ['collect updates and send out', day(workday(plus(next, -7)))],
    ['take photos at the luncheon', lunch(0)],
    ['send photos to', lunch(7)],
    ['contact new members', lunch(-7)],
    ['recognize new members', lunch(0)],
    ['send upcoming events', day(workday(monday))],
  ].map(([find, when]) => ({ find, when }));
}

function cleanMonths(raw) {
  const out = [];
  for (const m of (Array.isArray(raw) ? raw : []).slice(0, 24)) {
    const id = clean(m?.id, 60), own = /^m(20\d{2})(0[1-9]|1[0-2])$/.exec(id), end = Date.parse(m?.end);
    if (!/^[A-Za-z0-9_-]+$/.test(id) || (!own && !Number.isFinite(end))) continue;
    const ym = own ? own[1] + '-' + own[2] : new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(end)).slice(0, 7);
    if (!out.some((x) => x.ym === ym)) out.push({ id, ym });
  }
  return out.sort((a, b) => a.ym.localeCompare(b.ym));
}

/** What the website knows about the coming luncheons. A list that cannot be read is an error: an agenda must not say a month is open when it is not. */
async function gather(body, env, deps) {
  const sheets = deps.sheets || defaultSheets, ids = sheetIds(env);
  const [events, speakers, raw] = await Promise.all([
    loadMergedEvents(env, deps),
    ids.speakers ? listSpeakers(env, deps) : [],
    sheets.getValues(env, ids.sponsors, `${SHEET_SPONSORS}!A:N`, { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs }),
  ]);
  const sponsors = raw.slice(1).map((r) => ({ company: clean(r[SP_C.Company]), contact: clean(r[SP_C.Contact], 80), eventId: clean(r[SP_C['Event ID']]), status: clean(r[SP_C.Status]) })).filter((s) => s.company);
  const from = String(body.date).slice(0, 7);
  const months = cleanMonths(body.months).filter((m) => m.ym >= from);
  const dated = events.filter((e) => e.date);
  const held = months.find((m) => m.ym === from), own = dated.find((e) => e.date.slice(0, 7) === from);
  return {
    rows: luncheonRows({ months, events: dated, speakers, sponsors }),
    luncheon: own?.date || (held ? nthWeekday(from, 4, 3) : ''),
    open: sponsors.filter((s) => !s.eventId && /^Inquiry$/i.test(s.status)).map((s) => s.company + (s.contact ? ' (' + s.contact + ')' : '')).join(', ').replace(/, ([^,]*)$/, ' and $1'),
  };
}

/** { status, data } for one request: { do: 'list' | 'make' | 'update', date, time, place, months }. */
export async function agendaRequest(body, env, deps = {}) {
  const what = String(body?.do || '');
  const no = (status, error) => ({ status, data: { ok: false, error } });
  if (!['list', 'make', 'update'].includes(what)) return no(400, 'Unknown request.');
  if (what !== 'list' && !realDay(String(body.date || ''))) return no(400, 'Choose the meeting date.');
  const ask = createAgendaDesk(env, deps);
  if (!ask) return no(503, PLAIN.key);
  try {
    if (what === 'list') return { status: 200, data: await ask('list', {}) };
    const date = String(body.date), known = await gather(body, env, deps);
    if (!known.rows.length) return no(400, 'There are no luncheon months to list. Reload the page and try again.');
    const plan = {
      rows: known.rows.map(({ date: _, ...r }) => r),
      luncheons: known.rows.filter((r) => r.date >= date).slice(0, 2).map((r) => ({ month: r.month, date: r.date, label: day(r.date) })),
      open: known.open,
    };
    if (what === 'update') return { status: 200, data: await ask('update', { date, plan }) };
    const next = meetingAfter(date);
    Object.assign(plan, {
      title: monthName(date.slice(0, 7)), day: say(date, { weekday: 'long' }) + ', ' + full(date), next: full(next),
      time: clean(body.time, 60), place: clean(body.place, 120), duties: dutyDates({ meeting: date, luncheon: known.luncheon, next }),
    });
    return { status: 200, data: await ask('make', { date, plan }) };
  } catch (err) {
    const said = String(err?.message || 'unknown').replace(/^Gmail \w+ failed: /, '');
    return no(502, PLAIN[said] || said);   // never plain "key": the board page would sign out
  }
}
