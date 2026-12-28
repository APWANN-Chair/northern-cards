// Copies of the board's emails in the chapter's Drive, to read and reuse if the website is ever lost: each message kept with
// Save as... and each newsletter or announcement saved as a Gmail draft. Newsletters go by year and month, saved
// announcements in one folder of templates. Copied right away, and hourly for any that failed.
// Deleting a message on the board leaves its copy in Drive.
import { sanitizeEmailHtml } from './email-composer.js';
import { loadSaved } from './email-saved.js';
import { createEmailFiler } from './gmail.js';

const COPIED = 'email:copied';   // { name: at } of the saved messages already in Drive
const WAITING = 'email-copy:';   // drafts not in Drive yet, one KV value each
const KEEP_DAYS = 30;
const LATE_MS = 3 * 3600e3;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fileName = (s) => String(s || '').replace(/[/\\\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Message';

const MONTHS = ['jan(?:uary)?', 'feb(?:ruary)?', 'mar(?:ch)?', 'apr(?:il)?', 'may', 'june?', 'july?', 'aug(?:ust)?', 'sept?(?:ember)?', 'oct(?:ober)?', 'nov(?:ember)?', 'dec(?:ember)?'];
const renoDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(ms));

/** The month a newsletter is for, as 2027-01: the one its name or subject gives ("January 2027"), or the month of `ms`. */
export function editionMonth(texts, ms) {
  for (const text of texts) {
    const m = new RegExp(`\\b(?:${MONTHS.map((x) => `(${x})`).join('|')})\\.?,? +(20\\d\\d)\\b`, 'i').exec(String(text || ''));
    if (m) return `${m[13]}-${String(m.slice(1, 13).findIndex(Boolean) + 1).padStart(2, '0')}`;
  }
  return renoDay(ms).slice(0, 7);
}

/** Puts the cid: pictures into the page itself, so it shows them without the email around it. */
export const inlinePictures = (html, inline) => (inline || []).reduce((h, p) => h.replaceAll(`"cid:${p.cid}"`, () => `"data:${p.type};base64,${p.data}"`), html);

/** Notes a newsletter or announcement that was just saved in Gmail. The same subject on the same day replaces the copy. */
export async function noteDraft(env, m, nowMs) {
  if (!env?.APWA_KV) return;
  const day = renoDay(nowMs), news = m.mode !== 'adhoc';
  const where = `${news ? 'newsletter' : 'announcement'}/${news ? editionMonth([m.subject], nowMs) : day.slice(0, 7)}/`;   // a file name has no slash
  const files = (m.attachments || []).map((a) => a.filename).filter(Boolean);
  const html = inlinePictures(m.html, m.inline)
    .replace('</body>', () => `${files.length ? `<p>Attached to the email (not kept here): ${esc(files.join(', '))}</p>` : ''}</body>`);
  await env.APWA_KV.put(`${WAITING}${where}${fileName(`${day} ${m.subject}`)}`, html, { expirationTtl: KEEP_DAYS * 86400 });
}

/** A saved message as a page: what was typed, under plain headings. */
function savedPage(name, data = {}) {
  const f = data.fields || {}, cal = data.cal || {}, adhoc = data.mode === 'adhoc';
  const part = (title, html) => (String(html || '').replace(/<[^>]*>|&nbsp;/g, '').trim() ? `<h2>${title}</h2>${sanitizeEmailHtml(html)}` : '');
  const photos = (Array.isArray(f.photos) ? f.photos : []).map((p) => `<p><img src="data:${esc(p.type)};base64,${esc(p.data)}" alt="" width="500"><br>${esc(p.caption)}</p>`).join('');
  const time = cal.allDay ? 'all day' : [cal.start, cal.end].filter(Boolean).join(' to ');
  const event = cal.on ? [['What', cal.title], ['When', [cal.date, time].filter(Boolean).join(', ')], ['Where', cal.place], ['Link', cal.link], ['Details', cal.details]]
    .filter(([, v]) => v).map(([k, v]) => `<p><b>${k}:</b> ${esc(v).replace(/\n/g, '<br>')}</p>`).join('') : '';
  return '<!DOCTYPE html>'
    + `<html lang="en"><head><meta charset="utf-8"><title>${esc(name)}</title></head><body style="font-family:Arial,sans-serif">`
    + `<h1>${esc(name)}</h1><p><b>Subject:</b> ${esc(f.subject)}</p><p><b>Type:</b> ${adhoc ? 'Announcement' : 'Newsletter'}</p>`
    + (f.banner?.text ? `<p><b>Headline:</b> ${esc(f.banner.text)}</p><p><img src="data:image/gif;base64,${esc(f.banner.data)}" alt=""></p>` : '')
    + (adhoc ? part('Message', f.html) : part('Chair’s note', f.noteHtml) + part('Branch news', f.newsHtml))
    + (photos ? `<h2>Photos</h2>${photos}` : '')
    + (adhoc ? '' : part('Young Professionals: what happened', f.ypPastHtml) + part('Young Professionals: coming up', f.ypNextHtml))
    + (event ? `<h2>Calendar event</h2>${event}` : '')
    + '</body></html>';
}

/** Copies up to `max` emails that are not in Drive yet. One that fails does not hold up the others; it is tried again next hour. */
export async function copyEmails(env, deps = {}, max = 10) {
  const file = env?.APWA_KV ? createEmailFiler(env, deps) : null;
  if (!file) return 0;
  let copied = 0, tried = 0, problem = null;
  const go = async (work) => {
    tried++;
    try { await work(); copied++; } catch (err) { problem = err; }
  };
  for (const { name: key } of (await env.APWA_KV.list({ prefix: WAITING })).keys) {
    if (tried >= max) break;
    const html = await env.APWA_KV.get(key);
    if (html) await go(async () => {
      const [kind, month, name] = key.slice(WAITING.length).split('/');
      await file({ kind, month, name, html });
      await env.APWA_KV.delete(key);
    });
  }
  const all = await loadSaved(env), before = (await env.APWA_KV.get(COPIED, 'json')) || {};
  const done = Object.fromEntries(Object.entries(before).filter(([name]) => Object.hasOwn(all, name)));
  let changed = Object.keys(done).length !== Object.keys(before).length;
  for (const [name, m] of Object.entries(all)) {
    if (tried >= max) break;
    if (done[name] === m.at) continue;
    await go(async () => {
      const where = m.data?.mode === 'adhoc' ? { kind: 'template' } : { kind: 'newsletter', month: editionMonth([name, m.data?.fields?.subject], Date.parse(m.at)) };
      await file({ ...where, name: fileName(name), html: savedPage(name, m.data), data: JSON.stringify({ name, ...m }) });
      done[name] = m.at;
      changed = true;
    });
  }
  if (changed) await env.APWA_KV.put(COPIED, JSON.stringify(done));
  if (problem) throw problem;
  return copied;
}

/** How many saved messages have waited hours for their copy, so the board can say so. */
export async function countUncopied(env, nowMs) {
  const all = await loadSaved(env), done = (await env.APWA_KV.get(COPIED, 'json')) || {};
  return Object.entries(all).filter(([name, m]) => done[name] !== m.at && nowMs - Date.parse(m.at) > LATE_MS).length;
}
