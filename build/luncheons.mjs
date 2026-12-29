// The record of luncheons (luncheons.json), its page (luncheons/) and the calendar people can subscribe to (calendar.ics).
// Square lists a luncheon only until someone deletes or reuses its listing; the record keeps it.
const TZ = 'America/Los_Angeles';
export const day = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The record after a build. listed: every event on Square now. A past luncheon stays for good; a coming one that left Square was called off. */
export function updateLog(log, listed, now = new Date()) {
  const key = e => e.id + ' ' + e.date, today = day(now);
  const all = new Map(log.filter(e => e.date < today).map(e => [key(e), e]));
  for (const { id, name, date, start, end, where, url, topic, speaker, abstract } of listed) {
    const old = all.get(id + ' ' + date);
    all.set(id + ' ' + date, {
      id, name, date, start, end, where, url,
      topic: topic || old?.topic || '', speaker: speaker || old?.speaker || '', abstract: abstract?.length ? abstract : old?.abstract || [],
      ...(old?.sponsors ? { sponsors: old.sponsors } : {}),
    });
  }
  return [...all.values()].sort((a, b) => b.start.localeCompare(a.start));
}

/** Puts the sponsors of past luncheons ({ eventId: [name or { name, logoUrl }] }) in the record. One with none in the Sheet keeps what it had. */
export function creditSponsors(log, sponsors, now = new Date()) {
  const seen = new Set();
  return log.map(e => {   // newest first: a listing used twice credits only its last date
    const names = e.date < day(now) && !seen.has(e.id) ? (sponsors[e.id] || []).map(s => (typeof s === 'string' ? s : s.name)).filter(Boolean) : [];
    seen.add(e.id);
    return names.length ? { ...e, sponsors: names } : e;
  });
}

export function pastHtml(log, now = new Date()) {
  const past = log.filter(e => e.date < day(now));
  if (!past.length) return '<p class="msg">Luncheons will show here after they take place.</p>';
  const when = e => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(e.start));
  return past.map(e => '<article><p class="d"><time datetime="' + esc(e.date) + '">' + esc(when(e)) + '</time></p><h2>' + esc(e.topic || e.name) + '</h2>'
    + (e.topic ? '<p class="n">' + esc(e.name) + '</p>' : '')
    + (e.speaker ? '<p><b>Speaker:</b> ' + esc(e.speaker) + '</p>' : '')
    + (e.sponsors?.length ? '<p><b>Sponsored by:</b> ' + esc(e.sponsors.join(', ')) + '</p>' : '')
    + (e.abstract?.length ? '<details><summary>About the talk</summary>' + e.abstract.map(p => '<p>' + esc(p) + '</p>').join('') + '</details>' : '')
    + '</article>').join('\n');
}

// ---- calendar ----
export const icsDate = d => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
export const icsText = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Calendar lines hold 75 bytes; longer ones go on after a line break and a space. */
function fold(line) {
  let out = '', n = 0;
  for (const c of line) {
    const b = Buffer.byteLength(c);
    if (n + b > 75) { out += '\r\n '; n = 1; }
    out += c; n += b;
  }
  return out;
}
/** Tentative dates for the months with nothing on Square yet (sponsorMonths, months.mjs): the third Thursday, at the time and place of the newest luncheon. */
export function saveTheDates(months, log) {
  const last = log[0];
  if (!last) return [];
  const clock = d => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(d));
  const at = (ymd, hm) => ['-07:00', '-08:00'].map(o => new Date(ymd + 'T' + hm + ':00' + o)).find(d => clock(d) === hm).toISOString();
  return months.filter(m => /^m\d{6}$/.test(m.id)).map(m => {
    const ym = m.id.slice(1, 5) + '-' + m.id.slice(5), first = new Date(ym + '-01T12:00:00Z').getUTCDay();
    const date = ym + '-' + (15 + (4 - first + 7) % 7);
    return { id: m.id, name: 'APWA Northern Nevada luncheon (save the date)', date, start: at(date, clock(last.start)), end: at(date, clock(last.end)), where: last.where, tentative: true };
  });
}

/** Every luncheon in the record, and the tentative ones (ahead) until Square has them. The UIDs are the ones in events/*.ics, so an event added by hand is not doubled on import. */
export function calendar(log, now = new Date(), ahead = []) {
  const last = new Map();   // one entry per listing: calendars drop a repeated UID
  for (const e of log) if (!last.has(e.id)) last.set(e.id, e);
  const events = [...[...last.values()].reverse(), ...ahead].flatMap(e => ['BEGIN:VEVENT',
    'UID:' + e.id + '@apwa-northern-nevada', 'DTSTAMP:' + icsDate(e.start), 'DTSTART:' + icsDate(e.start), 'DTEND:' + icsDate(e.end),
    'SUMMARY:' + icsText(e.name), 'LOCATION:' + icsText(e.where),
    'DESCRIPTION:' + icsText([e.topic && 'Topic: ' + e.topic, e.speaker && 'Speaker: ' + e.speaker, e.tentative ? 'The date may change. Topic, speaker and registration to come: https://apwann.org' : e.date >= day(now) && 'Register: ' + e.url].filter(Boolean).join('\n')),
    'END:VEVENT']);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//APWA Northern Branch//Luncheons//EN', 'METHOD:PUBLISH',
    'NAME:APWA Northern Nevada luncheons', 'X-WR-CALNAME:APWA Northern Nevada luncheons', 'X-WR-TIMEZONE:' + TZ,
    'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H', ...events, 'END:VCALENDAR', ''].map(fold).join('\r\n');
}
