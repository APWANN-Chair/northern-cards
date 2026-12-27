// Opens List Sender's saved messages (.lstmpl) on the board's Email tab. The file: "Key: value" lines, a "---" line, the body.
// Format: Templates.cs in the ListSender repository.
import { sanitizeEmailHtml } from './email-composer.js';

const REPEATS = ['', 'daily', 'weekdays', 'weekly', 'biweekly', 'monthday', 'yearly', 'monthnth'];   // List Sender's order; 8 = custom
const ENDS = ['never', 'count', 'until'];
const REMINDERS = new Set(['0', '15', '30', '60', '120', '1440', '2880', '10080']);   // the ones the board offers
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unline = (s = '') => s.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c));
const listOf = (s = '') => s.split(',').map((x) => x.trim()).filter(Boolean);

/** One file as the board's saved-message data, plus notes on what could not be carried over. */
export function parseLstmpl(text) {
  const raw = String(text || '');
  const lines = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n?/g, '\n').split('\n');
  const end = lines.indexOf('---');
  const h = {}, attached = [], notes = [];
  for (const l of lines.slice(0, end < 0 ? lines.length : end)) {
    const m = /^([A-Za-z]+): ?(.*)$/.exec(l);
    if (!m) continue;
    if (m[1] === 'Attach') attached.push(m[2].split(/[\\/]/).pop());
    else h[m[1]] = m[2];
  }
  const body = end < 0 ? '' : lines.slice(end + 1).join('\n').trim();
  const html = h.BodyFormat === 'html' ? body
    : body.split(/\n{2,}/).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  if (attached.length) notes.push(`Attach again: ${attached.join(', ')}.`);

  const on = h.Event === '1', cal = { on };
  if (h.Event != null) {
    cal.title = unline(h.EventTitle);
    if (isDay(h.EventDate)) cal.date = h.EventDate;
    if (/^\d{2}:\d{2}$/.test(h.EventStart || '')) cal.start = h.EventStart;
    if (/^\d{2}:\d{2}$/.test(h.EventEnd || '')) cal.end = h.EventEnd;
    cal.allDay = h.EventAllDay === '1';
    if (cal.allDay && isDay(h.EventEndDate) && h.EventEndDate !== h.EventDate) cal.endDate = h.EventEndDate;
    cal.place = [unline(h.EventLocation), unline(h.EventAddress)].filter(Boolean).join(', ');
    cal.link = unline(h.EventUrl);
    cal.details = unline(h.EventDesc);
    const wanted = listOf(h.EventReminders ?? (Number(h.EventReminder) >= 0 ? h.EventReminder : ''));
    cal.reminders = wanted.filter((r) => REMINDERS.has(r));
    cal.rsvp = h.EventRsvp === '1';
    cal.repeat = REPEATS[Number(h.EventRepeat) || 0] || '';
    if (cal.repeat) {
      cal.ends = ENDS[Number(h.EventRepeatEnd) || 0] || 'never';
      if (Number(h.EventRepeatCount) > 0) cal.count = String(Number(h.EventRepeatCount));
      if (isDay(h.EventRepeatUntil)) cal.until = h.EventRepeatUntil;
      cal.skip = listOf(h.EventExcept).filter(isDay);
    }
    if (on) {
      if (cal.reminders.length < wanted.length) notes.push('A reminder the board does not offer was left out.');
      if (h.EventRepeat === '8') notes.push('Its custom repeat was not carried over: set the repeat again.');
      if (h.EventZone && h.EventZone !== 'Pacific Standard Time') notes.push('It was set for another time zone: check the times.');
    }
  }
  // Only a message to the board can ask for an RSVP. Otherwise the audience already chosen stays.
  const fields = { subject: h.Subject || '', html: sanitizeEmailHtml(html), ...(on && cal.rsvp ? { audience: 'board' } : {}) };
  return { data: { mode: 'adhoc', fields, cal }, notes };
}

/** Every List Sender message in the chapter's Drive folder, ready for the board. */
export async function listLstmpl(readTemplates) {
  const files = (await readTemplates())?.files || [];
  return {
    ok: true,
    files: files.map((f) => ({ name: String(f.name || '').replace(/\.lstmpl$/i, ''), ...parseLstmpl(f.text) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
