// The board page's Agenda tab. This decides what goes in a board meeting agenda (dates, luncheons, monthly duties) and sends it to
// the APWA Check-In script (build/agenda.gs), which makes the Google Doc in the chapter's agendas folder.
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
const realDay = (ymd) => YMD.test(ymd) && at(ymd).toISOString().slice(0, 10) === ymd;
const say = (ymd, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(at(ymd));
const short = (ymd) => say(ymd, { weekday: 'short', month: 'short', day: 'numeric' });
const monthName = (ym) => say(ym + '-01', { month: 'long', year: 'numeric' });
const NBSP = String.fromCharCode(160);   // keeps a box on the line with its name
const plus = (ymd, days) => new Date(at(ymd).getTime() + days * 86400_000).toISOString().slice(0, 10);
const nextMonth = (ym) => plus(ym + '-28', 7).slice(0, 7);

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
export const meetingAfter = (ymd) => {
  const first = nthWeekday(nextMonth(ymd.slice(0, 7)), 4, 1);
  return isUsFederalHoliday(first) ? plus(first, 7) : first;
};

/** One row per luncheon month: who is approved, and what the month still has to find. */
export function luncheonRows({ months, events, speakers, sponsors }) {
  return months.map((m) => {
    const ev = events.find((e) => e.id === m.id) || events.find((e) => String(e.date || '').slice(0, 7) === m.ym);
    const ids = new Set([m.id, 'm' + m.ym.replace('-', ''), ev?.id].filter(Boolean));
    const talks = speakers.filter((s) => ids.has(s.eventId) && /^(Scheduled|Completed)$/i.test(s.status));
    const det = ev?.details || {};
    const known = (v) => (/^(tbd|tba|n\/?a)\.?$/i.test(clean(v)) ? '' : clean(v));
    const mine = sponsors.filter((s) => ids.has(s.eventId));
    return {
      month: monthName(m.ym),
      date: ev?.date || '',
      speaker: talks.length ? talks.map((s) => [[s.name, s.credentials].filter(Boolean).join(', '), s.organization].filter(Boolean).join(', ')).join('\n') : known(det.speaker),
      topic: talks.map((s) => s.title).filter(Boolean).join('\n') || known(det.topic),
      sponsor: mine.filter((s) => /^(Confirmed|Paid|Thanked)$/i.test(s.status)).map((s) => s.company).join('\n'),
      asked: mine.filter((s) => /^Inquiry$/i.test(s.status)).map((s) => s.company),
    };
  });
}

/** Each officer's duties for the month, with due dates worked out from the meeting and the luncheon. */
export function monthlyDuties({ meeting, luncheon, next }) {
  const by = (ymd, what) => ({ due: ymd, text: what });
  const L = luncheon;
  const list = (...rows) => rows.filter(Boolean).sort((a, b) => a.due.localeCompare(b.due)).map((r) => short(r.due) + ': ' + r.text);
  const monday = plus(meeting, -((at(meeting).getUTCDay() + 6) % 7));
  return {
    chair: list(
      L && by(workday(plus(L, -14)), 'Luncheon listing on Square is complete (topic, speaker, PDH hours)'),
      by(workday(plus(meeting, 1)), 'Send the newsletter'),
      L && by(workday(plus(L, 1)), 'Send the sponsor thank-you drafts'),
      L && by(workday(plus(L, 7)), 'Send PDH certificates and review the feedback'),
      by(next, 'Speakers confirmed for the next two luncheons'),
    ),
    sponsors: list(
      L && by(workday(plus(L, -14)), 'Luncheon sponsor confirmed'),
      L && by(workday(plus(L, -1)), 'Sponsor logo received and payment marked Paid'),
      L && by(L, 'Take photos at the luncheon'),
      L && by(workday(plus(L, 7)), 'Send the luncheon photos to the chapter Gmail'),
      by(next, 'Sponsors lined up for the next two luncheons'),
      by(next, 'One outreach update'),
    ),
    treasurer: list(
      by(meeting, 'Account balance and monthly report'),
      L && by(defaultHeadcountDueAt(L).slice(0, 10), 'Final headcount to the venue by 5 PM, then Mark Sent on the board page'),
      L && by(workday(plus(L, -1)), 'Sponsor payments checked'),
    ),
    secretary: list(
      by(workday(plus(meeting, 7)), 'Send the minutes'),
      by(workday(plus(next, -7)), 'Make and share the next agenda (board page, Agenda tab)'),
    ),
    members: list(
      by(meeting, 'Member count'),
      L && by(workday(plus(L, -7)), 'Contact new and renewing members'),
      L && by(L, 'Recognize new members at the luncheon'),
    ),
    yp: list(
      by(workday(monday), 'Send event results, plans and photos to the chapter Gmail for the newsletter'),
      by(meeting, 'Budget and upcoming events'),
      { due: next, text: 'LinkedIn post for each event, within a week of it' },
    ),
  };
}

const SECTIONS = [
  ['chair', 'Chair', /^(?:branch\s+)?chair$/i],
  ['sponsors', 'Sponsorship and outreach', /vice[\s-]*chair|2nd year trustee/i],
  ['treasurer', 'Treasurer', /treasurer/i],
  ['secretary', 'Secretary', /secretary/i],
  ['members', 'Membership', /1st year trustee/i],
  ['yp', 'Young Professionals', /young professional|\byp\b/i],
];

/** The whole agenda as plain blocks, in the order they appear. build/agenda.gs draws each kind. */
export function agendaBlocks({ meeting, time, place, officers, rows, luncheon, open, minutesOf }) {
  const next = meetingAfter(meeting), duties = monthlyDuties({ meeting, luncheon, next });
  const long = (d) => say(d, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const blocks = [
    { t: 'title', text: 'APWA Northern Nevada Branch' },
    { t: 'sub', text: monthName(meeting.slice(0, 7)) + ' Board Meeting' },
    { t: 'p', text: [long(meeting), time, place].filter(Boolean).join(' · ') },
    { t: 'p', text: 'Attending: ' + officers.map((o) => ('☐ ' + o.name).replace(/ /g, NBSP)).concat('Guests: ').join('   ') },
    { t: 'p', text: 'Minutes from ' + (minutesOf ? say(minutesOf, { month: 'long', day: 'numeric' }) : 'the last meeting') + ':  motion ____________   second ____________' },
    { t: 'h1', text: 'Save the date' },
    { t: 'ul', items: [luncheon && short(luncheon) + ': ' + monthName(luncheon.slice(0, 7)) + ' luncheon', short(next) + ': Next board meeting'].filter(Boolean) },
    { t: 'h1', text: 'Decisions and action items' },
    { t: 'table', name: 'actions', head: ['Action item', 'Owner', 'Due', 'Done'], rows: [], widths: [270, 90, 70, 38] },
    { t: 'h1', text: 'Luncheons' },
    { t: 'table', name: 'luncheons', head: ['Month', 'Speaker', 'Topic', 'Sponsor', 'Still needed'], luncheons: rows, widths: [76, 108, 118, 86, 80] },
    { t: 'h1', text: 'Reports' },
  ];
  for (const [id, title, role] of SECTIONS) {
    const who = officers.filter((o) => role.test(o.role)).map((o) => o.name);
    blocks.push({ t: 'h2', text: title + (who.length ? ': ' + who.join(', ') : '') });
    blocks.push({ t: 'ul', label: 'Monthly duties', items: duties[id] });
    if (id === 'sponsors' && open.length) blocks.push({ t: 'ul', label: 'Sponsor inquiries with no month yet', items: open });
    blocks.push({ t: 'ul', label: 'Updates', items: [''] }, { t: 'p', text: 'Decisions needed: ' });
  }
  blocks.push({ t: 'h1', text: 'Future ideas' }, { t: 'ul', name: 'ideas', items: [] });
  return blocks;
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
  const sponsors = raw.slice(1).map((r) => ({ company: clean(r[SP_C.Company]), eventId: clean(r[SP_C['Event ID']]), status: clean(r[SP_C.Status]) })).filter((s) => s.company);
  const from = String(body.date).slice(0, 7);
  const months = cleanMonths(body.months).filter((m) => m.ym >= from);
  const dated = events.filter((e) => e.date);
  const held = months.find((m) => m.ym === from), own = dated.find((e) => e.date.slice(0, 7) === from);
  return {
    rows: luncheonRows({ months, events: dated, speakers, sponsors }),
    luncheon: own?.date || (held ? nthWeekday(from, 4, 3) : ''),
    open: sponsors.filter((s) => !s.eventId && /^Inquiry$/i.test(s.status)).map((s) => s.company),
  };
}

/** { status, data } for one request: { do: 'list' | 'make' | 'update', date, time, place, months, officers }. */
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
    if (what === 'update') return { status: 200, data: await ask('update', { date, rows: known.rows }) };
    const officers = (Array.isArray(body.officers) ? body.officers : []).slice(0, 20).map((o) => ({ name: clean(o?.name, 80), role: clean(o?.role, 80) })).filter((o) => o.name);
    const before = await ask('list', {});
    const minutesOf = (before.agendas || []).map((a) => String(a.date)).filter((d) => realDay(d) && d < date).sort().pop() || '';
    const blocks = agendaBlocks({ meeting: date, time: clean(body.time, 60), place: clean(body.place, 120), officers, minutesOf, ...known });
    return { status: 200, data: await ask('make', { date, blocks }) };
  } catch (err) {
    const said = String(err?.message || 'unknown').replace(/^Gmail \w+ failed: /, '');
    return no(502, PLAIN[said] || said);   // never plain "key": the board page would sign out
  }
}
