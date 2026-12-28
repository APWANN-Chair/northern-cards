// Messages saved on the board's Email tab, shared by the officers. One KV value; saving a name again replaces it.
import { cleanBanner, cleanPhotos, sanitizeEmailHtml } from './email-composer.js';

const KEY = 'email:saved';
const MAX_MESSAGES = 50;
const MAX_SIZE = 100_000;   // of one message, without its photos
const MAX_ALL = 20_000_000;   // KV holds 25 MB in one value

export async function loadSaved(env) {
  return (await env.APWA_KV.get(KEY, 'json')) || {};
}
const list = (all) => Object.entries(all)
  .map(([name, m]) => ({ name, ...m }))
  .sort((a, b) => a.name.localeCompare(b.name));

export async function listSavedMessages(env) {
  return { ok: true, messages: list(await loadSaved(env)) };
}

const FIELD_TEXT = ['subject', 'noteHtml', 'html', 'newsHtml', 'ypPastHtml', 'ypNextHtml', 'audience', 'eventId'];
const CAL_TEXT = ['title', 'date', 'start', 'end', 'endDate', 'place', 'link', 'details', 'repeat', 'ends', 'count', 'until', 'reminder'];
const FORMATTED = ['noteHtml', 'html', 'newsHtml', 'ypPastHtml', 'ypNextHtml'];
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

/** A message from a copy in Drive, for the editor. Anyone who can add to that folder can write one, so only what the board itself keeps is taken. */
export function readMessageCopy(body) {
  const d = body?.data;
  if (!isObject(d) || !['newsletter', 'adhoc'].includes(d.mode) || !isObject(d.fields)) return { ok: false, error: 'this file has no saved message in it.' };
  const take = (from, texts, flags) => Object.fromEntries([
    ...texts.filter((k) => typeof from[k] === 'string' || typeof from[k] === 'number').map((k) => [k, String(from[k])]),
    ...flags.filter((k) => typeof from[k] === 'boolean').map((k) => [k, from[k]]),
  ]);
  const listOf = (v, ok) => v.filter(ok).slice(0, 100);
  const fields = take(d.fields, FIELD_TEXT, ['includeJobs', 'includeSpeaker']);
  for (const k of FORMATTED) if (fields[k] != null) fields[k] = sanitizeEmailHtml(fields[k]);
  try { fields.banner = cleanBanner(d.fields.banner); fields.photos = cleanPhotos(d.fields.photos || []); } catch (err) { return { ok: false, error: err.message }; }
  const data = { mode: d.mode, fields, sendTo: d.sendTo === 'to' ? 'to' : 'bcc' };
  if (isObject(d.cal)) {
    data.cal = take(d.cal, CAL_TEXT, ['on', 'allDay', 'rsvp']);
    if (Array.isArray(d.cal.reminders)) data.cal.reminders = listOf(d.cal.reminders, (r) => /^\d{1,6}$/.test(r)).map(String);
    if (Array.isArray(d.cal.months)) data.cal.months = listOf(d.cal.months, (m) => Number.isInteger(m) && m >= 1 && m <= 12);
    if (Array.isArray(d.cal.skip)) data.cal.skip = listOf(d.cal.skip, (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)));
  }
  return { ok: true, name: typeof body.name === 'string' ? body.name.slice(0, 80) : '', data };
}

export async function changeSavedMessage(env, body, by, nowMs) {
  const name = String(body?.name || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 80);
  if (!name || name === '__proto__') return { ok: false, error: 'Give the saved message a name.' };
  const all = await loadSaved(env);
  if (body.remove === true) {
    delete all[name];
  } else {
    if (!body.data || typeof body.data !== 'object' || Array.isArray(body.data)) return { ok: false, error: 'Nothing to save.' };
    const type = (m) => (m?.data?.mode === 'adhoc' ? 'announcement' : 'newsletter');
    if (Object.hasOwn(all, name) && type(all[name]) !== type(body)) return { ok: false, error: `a saved ${type(all[name])} already has that name. Choose another one.` };
    // Loaded into another officer's editor later, so nothing but plain formatting is kept.
    const fields = body.data.fields || {};
    for (const k of FORMATTED) if (fields[k] != null) fields[k] = sanitizeEmailHtml(fields[k]);
    if (fields.banner != null) {
      try { fields.banner = cleanBanner(fields.banner); } catch (err) { return { ok: false, error: err.message }; }
    }
    if (fields.photos != null) {
      try { fields.photos = cleanPhotos(fields.photos); } catch (err) { return { ok: false, error: err.message }; }
    }
    if (JSON.stringify({ ...body.data, fields: { ...fields, photos: [], banner: null } }).length > MAX_SIZE) return { ok: false, error: 'This message is too long to save.' };
    if (!Object.hasOwn(all, name) && Object.keys(all).length >= MAX_MESSAGES) return { ok: false, error: `Only ${MAX_MESSAGES} messages can be saved. Delete one first.` };
    all[name] = { data: body.data, by, at: new Date(nowMs).toISOString() };
  }
  const value = JSON.stringify(all);
  if (value.length > MAX_ALL) return { ok: false, error: 'The saved messages hold too many photos. Delete an old one first.' };
  await env.APWA_KV.put(KEY, value);
  return { ok: true, name, messages: list(all) };
}
