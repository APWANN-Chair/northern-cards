// A calendar event for a message from the board's Email tab: an .ics file plus "add to
// calendar" links. It is a published event, so recipients never see each other's addresses, unless RSVP is on.
const ZONE = 'America/Los_Angeles';
const REMINDERS = new Set([0, 15, 30, 60, 120, 1440, 2880, 10080]);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const oneLine = (s, max) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
export const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
export const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');

/** Reno wall-clock time to a UTC timestamp, whatever the season. */
export function renoTime(date, time) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offset = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(ms).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - ms;
  };
  return wall - offset(wall - offset(wall));
}

/** RFC 5545: no line over 75 bytes, and no character split. */
export function fold(line) {
  const enc = new TextEncoder();
  let out = '', used = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (used + n > 75) { out += '\r\n '; used = 1; }
    out += ch;
    used += n;
  }
  return out;
}

function toBase64(s) {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

// ---- Repeating -----------------------------------------------------------------------------------
const DAY_MS = 86400_000;
const CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ORDINALS = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', '-1': 'last' };
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const compact = (s) => s.replace(/-/g, '');
const and = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
const words = (date, o) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(Date.parse(`${date}T00:00:00Z`));

/** Works out a repeat choice from the event's date: its rule, its dates, and the same in plain words. Null = no repeat. */
function buildRepeat(raw, start) {
  const kind = String(raw.repeat || '');
  if (!kind) return null;
  const first = new Date(`${start}T00:00:00Z`);
  const dow = first.getUTCDay(), dom = first.getUTCDate(), month = first.getUTCMonth() + 1;
  const nth = Math.ceil(dom / 7) > 4 ? -1 : Math.ceil(dom / 7);   // a fifth Thursday means the last one
  const months = [...new Set((Array.isArray(raw.months) ? raw.months : []).map(Number))].filter((m) => m >= 1 && m <= 12).sort((a, b) => a - b);
  if (kind.startsWith('month') && Array.isArray(raw.months) && !months.length) throw new Error('Choose at least one month for the event to repeat in.');
  const some = kind.startsWith('month') && months.length > 0 && months.length < 12;
  const only = some ? `;BYMONTH=${months.join(',')}` : '';
  const last = (d) => new Date(d.getTime() + 7 * DAY_MS).getUTCMonth() !== d.getUTCMonth();
  const since = (d) => Math.round((d - first) / DAY_MS);
  const kinds = {
    daily: ['FREQ=DAILY', 'daily', () => true],
    weekdays: ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'every weekday (Monday to Friday)', (d) => d.getUTCDay() % 6 !== 0],
    weekly: [`FREQ=WEEKLY;BYDAY=${CODES[dow]}`, `weekly on ${DAYS[dow]}s`, (d) => since(d) % 7 === 0],
    biweekly: [`FREQ=WEEKLY;INTERVAL=2;BYDAY=${CODES[dow]};WKST=SU`, `every 2 weeks on ${DAYS[dow]}s`, (d) => since(d) % 14 === 0],
    monthnth: [`FREQ=MONTHLY${only};BYDAY=${nth}${CODES[dow]}`, `monthly on the ${ORDINALS[nth]} ${DAYS[dow]}`,
      (d) => d.getUTCDay() === dow && (nth === -1 ? last(d) : Math.ceil(d.getUTCDate() / 7) === nth)],
    monthday: [`FREQ=MONTHLY${only};BYMONTHDAY=${dom}`, `monthly on day ${dom}`, (d) => d.getUTCDate() === dom],
    yearly: [`FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${dom}`, `yearly on ${MONTHS[month - 1]} ${dom}`, (d) => d.getUTCMonth() + 1 === month && d.getUTCDate() === dom],
  };
  if (!Object.hasOwn(kinds, kind)) throw new Error('Choose how the calendar event repeats.');
  const [rule, text, matches] = kinds[kind];

  const ends = String(raw.ends || 'never'), count = Number(raw.count), until = String(raw.until || '');
  if (ends === 'count' && !(Number.isInteger(count) && count >= 1 && count <= 100)) throw new Error('Choose how many times the event repeats, from 1 to 100.');
  if (ends === 'until' && (!isDay(until) || until < start)) throw new Error('The repeat must end on or after the event date.');

  const all = [];
  for (let i = 0; i < 40000; i++) {   // about a century: 100 yearly dates fit
    const d = new Date(first.getTime() + i * DAY_MS), s = ymd(d);
    if ((ends === 'until' && s > until) || all.length >= (ends === 'count' ? count : ends === 'never' ? 60 : 4000)) break;
    if (matches(d) && (!some || months.includes(d.getUTCMonth() + 1))) all.push(s);
  }
  if (!all.length) throw new Error('No dates match this repeat. Change the months or the end.');
  // The rule must begin on one of its own dates, so skipping the first one means choosing a later start.
  const long = { month: 'long', day: 'numeric', year: 'numeric' };
  const skip = [...new Set((Array.isArray(raw.skip) ? raw.skip : []).map(String))].filter(isDay).sort();
  const stray = skip.find((s) => !all.includes(s));
  if (stray) throw new Error(`${words(stray, long)} cannot be skipped: it is not one of the event's ${ends === 'never' ? 'next 60 ' : ''}dates.`);
  if (skip.includes(all[0])) throw new Error('The first date cannot be skipped. Choose a later event date instead.');
  return {
    first: all[0],
    last: ends === 'never' ? null : all.filter((s) => !skip.includes(s)).at(-1),
    dates: all.filter((s) => !skip.includes(s)),
    skip,
    rule: (untilValue) => rule + (ends === 'count' ? `;COUNT=${count}` : ends === 'until' ? `;UNTIL=${untilValue(until)}` : ''),
    text: `Repeats ${text}${some ? `, only in ${and(months.map((m) => MONTHS[m - 1]))}` : ''}${ends === 'count' ? `, ${count} time${count === 1 ? '' : 's'}` : ends === 'until' ? `, until ${words(until, long)}` : ''}${skip.length ? `; skipping ${and(skip.map((s) => words(s, long)))}` : ''}`,
  };
}

// Reno's clock changes, sent along with a repeating event so it keeps its local time all year.
const VTIMEZONE = [
  'BEGIN:VTIMEZONE', `TZID:${ZONE}`,
  'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'TZOFFSETFROM:-0800', 'TZOFFSETTO:-0700', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'TZOFFSETFROM:-0700', 'TZOFFSETTO:-0800', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE',
];

/**
 * Checks the form's entries (an Error's message is shown to the officer) and returns the text for the message and the
 * file to attach. `attendees` is used only with RSVP. The same `uid` makes a later file update the event instead of adding a second one.
 */
export function buildEmailEvent(raw = {}, { subject = '', organizer = '', attendees = [], uid = crypto.randomUUID(), nowMs = Date.now() } = {}) {
  const title = oneLine(raw.title, 200) || oneLine(subject, 200);
  const place = oneLine(raw.place, 300);
  const details = String(raw.details ?? '').trim().slice(0, 3000);
  const allDay = raw.allDay === true;
  const start = allDay ? '00:00' : String(raw.start || ''), end = allDay ? '00:00' : String(raw.end || '');
  if (!title) throw new Error('Give the calendar event a title.');
  if (!isDay(String(raw.date || ''))) throw new Error('Choose a date for the calendar event.');
  if (![start, end].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new Error('Choose start and end times for the calendar event.');
  const lastDay = allDay && raw.endDate ? String(raw.endDate) : raw.date;   // an all-day event can cover several days
  if (!isDay(lastDay) || lastDay < raw.date) throw new Error('The event\'s last day must not be before its first day.');
  const span = Math.round((Date.parse(lastDay) - Date.parse(raw.date)) / DAY_MS) + (allDay ? 1 : 0);   // all-day events end on the morning after
  const repeat = buildRepeat(raw, raw.date);
  const date = repeat ? repeat.first : raw.date;
  const after = (s) => ymd(Date.parse(s) + span * DAY_MS);
  const from = renoTime(date, start), to = renoTime(after(date), end);
  if (to <= from) throw new Error('The calendar event must end after it starts.');
  if ((repeat ? repeat.last && renoTime(after(repeat.last), end) : to) < nowMs && !(repeat && !repeat.last)) throw new Error('The calendar event is in the past. Change its date.');
  let link = String(raw.link ?? '').trim();
  if (link && !/^https?:\/\//i.test(link)) link = `https://${link}`;
  if (link && !/^https?:\/\/[^\s"<>\\]+\.[^\s"<>\\]+$/i.test(link)) throw new Error('The meeting link does not look like a web address.');
  const rsvp = raw.rsvp === true;
  // Several, soonest first; `reminder` is the single one older saved messages kept.
  const picked = (Array.isArray(raw.reminders) ? raw.reminders : [raw.reminder]).filter((r) => r != null && r !== '').map(Number);
  const reminders = [...new Set(picked)].filter((r) => REMINDERS.has(r)).sort((a, b) => a - b);

  const f = (ms, o) => new Intl.DateTimeFormat('en-US', { timeZone: ZONE, ...o }).format(ms).replace(/\s/g, ' ');
  const clock = { hour: 'numeric', minute: '2-digit' };
  const full = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' };
  const when = !allDay ? `${f(from, full)}, ${f(from, clock)} – ${f(to, clock)} Pacific Time`
    : `${words(date, full)}${span > 1 ? ` to ${words(ymd(Date.parse(date) + (span - 1) * DAY_MS), full)}` : ''} (all day)`;
  const upcoming = repeat ? `Dates: ${repeat.dates.slice(0, 5).map((s) => words(s, { month: 'short', day: 'numeric', year: 'numeric' })).join(' · ')}${repeat.dates.length > 5 ? ' · …' : ''}` : '';
  const local = (s, t) => `${compact(s)}T${t.replace(':', '')}00`;
  const rule = repeat ? repeat.rule((s) => (allDay ? compact(s) : stamp(renoTime(s, '23:59')))) : '';
  const exdate = repeat?.skip.length
    ? (allDay ? `EXDATE;VALUE=DATE:${repeat.skip.map(compact).join(',')}` : `EXDATE;TZID=${ZONE}:${repeat.skip.map((s) => local(s, start)).join(',')}`) : '';
  // A repeating event is written in Reno time; a single one in UTC, which every calendar reads.
  const times = allDay ? [`DTSTART;VALUE=DATE:${compact(date)}`, `DTEND;VALUE=DATE:${compact(after(date))}`]
    : repeat ? [`DTSTART;TZID=${ZONE}:${local(date, start)}`, `DTEND;TZID=${ZONE}:${local(date, end)}`]
      : [`DTSTART:${stamp(from)}`, `DTEND:${stamp(to)}`];
  const notes = [details, link ? `Join online: ${link}` : ''].filter(Boolean).join('\n\n');

  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//APWA Northern Nevada Branch//Board//EN', 'CALSCALE:GREGORIAN',
    `METHOD:${rsvp ? 'REQUEST' : 'PUBLISH'}`,
    ...(repeat && !allDay ? VTIMEZONE : []),
    'BEGIN:VEVENT', `UID:${uid}@apwann.org`, `DTSTAMP:${stamp(nowMs)}`,
    ...times, ...(rule ? [`RRULE:${rule}`] : []), ...(exdate ? [exdate] : []),
    `SUMMARY:${icsText(title)}`,
    ...(place ? [`LOCATION:${icsText(place)}`] : []),
    ...(link ? [`URL:${link}`] : []),
    ...(notes ? [`DESCRIPTION:${icsText(notes)}`] : []),
    'SEQUENCE:0', 'STATUS:CONFIRMED', 'TRANSP:OPAQUE', ...(allDay ? ['X-MICROSOFT-CDO-ALLDAYEVENT:TRUE'] : []),
    ...(rsvp ? [
      `ORGANIZER;CN="APWA Northern Nevada Branch":mailto:${organizer}`,
      ...attendees.map((a) => `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a}`),
    ] : []),
    ...reminders.flatMap((r) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title)}`, `TRIGGER:${r ? `-PT${r}M` : 'PT0S'}`, 'END:VALARM']),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');

  const q = encodeURIComponent, short = q(notes.slice(0, 1000));
  const gDates = allDay ? `${compact(date)}/${compact(after(date))}` : repeat ? `${local(date, start)}/${local(date, end)}` : `${stamp(from)}/${stamp(to)}`;
  const google = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${q(title)}&dates=${gDates}&details=${short}&location=${q(place)}${repeat ? `${allDay ? '' : `&ctz=${q(ZONE)}`}&recur=${q(`RRULE:${rule}${exdate ? `\n${exdate}` : ''}`)}` : ''}`;
  const iso = (ms) => q(new Date(ms).toISOString().replace('.000', ''));
  const outlook = (host) => `https://${host}/calendar/0/deeplink/compose?path=%2Fcalendar%2Faction%2Fcompose&rru=addevent&subject=${q(title)}${allDay ? `&startdt=${date}&enddt=${after(date)}&allday=true` : `&startdt=${iso(from)}&enddt=${iso(to)}`}&body=${short}&location=${q(place)}`;
  const a = (url, label) => `<a href="${esc(url)}" style="color:#1B3A6B;">${label}</a>`;
  const map = place && !link ? ` (${a(`https://www.google.com/maps/search/?api=1&query=${q(place)}`, 'map')})` : '';
  const how = rsvp
    ? 'Please open the attached invitation (<b>.ics</b>) and choose Accept, Tentative or Decline.'
    : `Add to your calendar: ${a(google, 'Google')} | ${a(outlook('outlook.live.com'), 'Outlook.com')} | ${a(outlook('outlook.office.com'), 'Outlook (work or school)')}<br><span style="color:#5A6882;font-size:13px;">Outlook desktop, Apple Calendar and others: open the attached <b>.ics</b> file.${repeat ? ' The Outlook links add only the first date; the <b>.ics</b> file and the Google link add them all.' : ''}</span>`;

  return {
    html: `
      <div style="margin:0 0 24px;padding:14px 16px;background:#E8F4F8;border-left:5px solid #0E8FB0;border-radius:6px;font-size:14px;line-height:1.5;">
        <strong style="font-size:16px;">${esc(title)}</strong><br>${esc(when)}${repeat ? `<br>${esc(repeat.text)}<br><span style="color:#5A6882;">${esc(upcoming)}</span>` : ''}${place ? `<br>${esc(place)}${map}` : ''}${link ? `<br>Join online: ${a(link, esc(link))}` : ''}${details ? `<br>${esc(details).replace(/\n/g, '<br>')}` : ''}
        <div style="margin-top:8px;">${how}</div>
      </div>`,
    text: [title, when, repeat?.text, upcoming, place, notes, rsvp ? 'Please open the attached invitation (.ics) and choose Accept, Tentative or Decline.' : `Add to Google Calendar: ${google}\nOther calendars: open the attached .ics file.`].filter(Boolean).join('\n'),
    links: { google, outlook: outlook('outlook.live.com'), office: outlook('outlook.office.com') },
    attachment: {
      filename: `${title.replace(/[^A-Za-z0-9 ()-]+/g, ' ').replace(/ +/g, ' ').trim().slice(0, 80) || 'Event'}.ics`,
      method: rsvp ? 'REQUEST' : 'PUBLISH',
      data: toBase64(ics),
    },
  };
}
