// A calendar event for a message from the board's Email tab, worked the way List Sender does it: an .ics file plus "add to
// calendar" links. It is a published event, so recipients never see each other's addresses, unless RSVP is on.
const ZONE = 'America/Los_Angeles';
const REMINDERS = new Set([0, 15, 30, 60, 120, 1440, 2880, 10080]);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const oneLine = (s, max) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');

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
function fold(line) {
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

/**
 * Checks the form's entries (an Error's message is shown to the officer) and returns the text for the message and the
 * file to attach. `attendees` is used only with RSVP.
 */
export function buildEmailEvent(raw = {}, { subject = '', organizer = '', attendees = [], nowMs = Date.now() } = {}) {
  const title = oneLine(raw.title, 200) || oneLine(subject, 200);
  const place = oneLine(raw.place, 300);
  const details = String(raw.details ?? '').trim().slice(0, 3000);
  const date = String(raw.date || ''), start = String(raw.start || ''), end = String(raw.end || '');
  const day = Date.parse(`${date}T00:00:00Z`);
  if (!title) throw new Error('Give the calendar event a title.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) throw new Error('Choose a date for the calendar event.');
  if (![start, end].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) throw new Error('Choose start and end times for the calendar event.');
  const from = renoTime(date, start), to = renoTime(date, end);
  if (to <= from) throw new Error('The calendar event must end after it starts.');
  if (to < nowMs) throw new Error('The calendar event is in the past. Change its date.');
  let link = String(raw.link ?? '').trim();
  if (link && !/^https?:\/\//i.test(link)) link = `https://${link}`;
  if (link && !/^https?:\/\/[^\s"<>\\]+\.[^\s"<>\\]+$/i.test(link)) throw new Error('The meeting link does not look like a web address.');
  const rsvp = raw.rsvp === true;
  const reminder = raw.reminder === '' || raw.reminder == null ? null : Number(raw.reminder);

  const f = (ms, o) => new Intl.DateTimeFormat('en-US', { timeZone: ZONE, ...o }).format(ms).replace(/\s/g, ' ');
  const clock = { hour: 'numeric', minute: '2-digit' };
  const when = `${f(from, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}, ${f(from, clock)} – ${f(to, clock)} Pacific Time`;
  const notes = [details, link ? `Join online: ${link}` : ''].filter(Boolean).join('\n\n');

  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//APWA Northern Nevada Branch//Board//EN', 'CALSCALE:GREGORIAN',
    `METHOD:${rsvp ? 'REQUEST' : 'PUBLISH'}`,
    'BEGIN:VEVENT', `UID:${crypto.randomUUID()}@apwann.org`, `DTSTAMP:${stamp(nowMs)}`,
    `DTSTART:${stamp(from)}`, `DTEND:${stamp(to)}`, `SUMMARY:${icsText(title)}`,
    ...(place ? [`LOCATION:${icsText(place)}`] : []),
    ...(link ? [`URL:${link}`] : []),
    ...(notes ? [`DESCRIPTION:${icsText(notes)}`] : []),
    'SEQUENCE:0', 'STATUS:CONFIRMED', 'TRANSP:OPAQUE',
    ...(rsvp ? [
      `ORGANIZER;CN="APWA Northern Nevada Branch":mailto:${organizer}`,
      ...attendees.map((a) => `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a}`),
    ] : []),
    ...(REMINDERS.has(reminder) ? ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title)}`, `TRIGGER:${reminder ? `-PT${reminder}M` : 'PT0S'}`, 'END:VALARM'] : []),
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');

  const q = encodeURIComponent, short = q(notes.slice(0, 1000));
  const google = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${q(title)}&dates=${stamp(from)}/${stamp(to)}&details=${short}&location=${q(place)}`;
  const iso = (ms) => q(new Date(ms).toISOString().replace('.000', ''));
  const outlook = (host) => `https://${host}/calendar/0/deeplink/compose?path=%2Fcalendar%2Faction%2Fcompose&rru=addevent&subject=${q(title)}&startdt=${iso(from)}&enddt=${iso(to)}&body=${short}&location=${q(place)}`;
  const a = (url, label) => `<a href="${esc(url)}" style="color:#1b2a4a;">${label}</a>`;
  const map = place && !link ? ` (${a(`https://www.google.com/maps/search/?api=1&query=${q(place)}`, 'map')})` : '';
  const how = rsvp
    ? 'Please open the attached invitation (<b>.ics</b>) and choose Accept, Tentative or Decline.'
    : `Add to your calendar: ${a(google, 'Google')} | ${a(outlook('outlook.live.com'), 'Outlook.com')} | ${a(outlook('outlook.office.com'), 'Outlook (work or school)')}<br><span style="color:#64748b;font-size:13px;">Outlook desktop, Apple Calendar and others: open the attached <b>.ics</b> file.</span>`;

  return {
    html: `
      <div style="margin:0 0 24px;padding:14px 16px;background:#f5f7fa;border-left:4px solid #1b2a4a;border-radius:6px;font-size:14px;line-height:1.5;">
        <strong style="font-size:16px;">${esc(title)}</strong><br>${esc(when)}${place ? `<br>${esc(place)}${map}` : ''}${link ? `<br>Join online: ${a(link, esc(link))}` : ''}${details ? `<br>${esc(details).replace(/\n/g, '<br>')}` : ''}
        <div style="margin-top:8px;">${how}</div>
      </div>`,
    text: [title, when, place, notes, rsvp ? 'Please open the attached invitation (.ics) and choose Accept, Tentative or Decline.' : `Add to Google Calendar: ${google}\nOther calendars: open the attached .ics file.`].filter(Boolean).join('\n'),
    attachment: {
      filename: `${title.replace(/[^A-Za-z0-9 ()-]+/g, ' ').replace(/ +/g, ' ').trim().slice(0, 80) || 'Event'}.ics`,
      method: rsvp ? 'REQUEST' : 'PUBLISH',
      data: toBase64(ics),
    },
  };
}
