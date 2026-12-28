// Messages saved on the board's Email tab, shared by the officers. One KV value; saving a name again replaces it.
import { cleanPhotos, sanitizeEmailHtml } from './email-composer.js';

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
    for (const k of ['noteHtml', 'html', 'newsHtml', 'ypPastHtml', 'ypNextHtml']) if (fields[k] != null) fields[k] = sanitizeEmailHtml(fields[k]);
    if (fields.photos != null) {
      try { fields.photos = cleanPhotos(fields.photos); } catch (err) { return { ok: false, error: err.message }; }
    }
    if (JSON.stringify({ ...body.data, fields: { ...fields, photos: [] } }).length > MAX_SIZE) return { ok: false, error: 'This message is too long to save.' };
    if (!Object.hasOwn(all, name) && Object.keys(all).length >= MAX_MESSAGES) return { ok: false, error: `Only ${MAX_MESSAGES} messages can be saved. Delete one first.` };
    all[name] = { data: body.data, by, at: new Date(nowMs).toISOString() };
  }
  const value = JSON.stringify(all);
  if (value.length > MAX_ALL) return { ok: false, error: 'The saved messages hold too many photos. Delete an old one first.' };
  await env.APWA_KV.put(KEY, value);
  return { ok: true, name, messages: list(all) };
}
