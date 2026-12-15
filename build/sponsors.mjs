// Writes sponsors.json: the Confirmed, Paid and Thanked sponsors for each luncheon (by Square event ID), read from the
// Sponsors tab of the Sponsors List Sheet through the check-in web app (op sp-list, board passphrase).
// The table tents print them as "Thank you to our sponsors". Company names only; nothing else leaves the Sheet.
//   node sponsors.mjs          needs ATTENDEES_PASSPHRASE; keeps the old sponsors.json if anything goes wrong
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { aliasFor } from './months.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'sponsors.json');

export function checkinUrl(yml) {
  const m = /^checkin_url:\s*"?([^"\s#]+)"?/m.exec(yml);
  return m ? m[1] : '';
}
export const keyFor = pass => crypto.createHash('sha256').update('apwa-checkin:' + pass, 'utf8').digest('hex');

// Only short, plain company names per event ID; anything odd is dropped.
// alias: { eventId: 'm202705' }, the id a sponsor signed up under before the Square event existed (months.mjs).
export function clean(sponsors, eventIds, alias = {}) {
  const out = {};
  for (const id of eventIds) {
    const get = k => (Array.isArray(sponsors?.[k]) ? sponsors[k] : []);
    const list = get(id).concat(alias[id] ? get(alias[id]) : []);
    const names = [...new Set(list.map(s => String(s).replace(/[\x00-\x1f<>]/g, '').trim().slice(0, 80)).filter(Boolean))];
    if (names.length) out[id] = names;
  }
  return out;
}

export async function fetchSponsors(url, pass, eventIds, fetchImpl = fetch, alias = {}) {
  const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ op: 'sp-list', key: keyFor(pass) }), redirect: 'follow' });
  const j = await r.json();
  if (!j || !j.ok) throw new Error('the check-in web app said: ' + ((j && j.error) || r.status));
  return clean(j.sponsors, eventIds, alias);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pass = process.env.ATTENDEES_PASSPHRASE || '';
  const url = checkinUrl(fs.readFileSync(path.join(ROOT, 'officers.yml'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'events.json'), 'utf8'));
  if (!pass || !url) { console.log('sponsors: no passphrase or check-in URL; keeping the old sponsors.json'); process.exit(0); }
  try {
    const s = await fetchSponsors(url, pass, events.map(e => e.id), fetch, aliasFor(events));
    const text = JSON.stringify(s, null, 2) + '\n';
    if (!fs.existsSync(OUT) || fs.readFileSync(OUT, 'utf8') !== text) fs.writeFileSync(OUT, text);
    console.log('sponsors:', Object.values(s).reduce((n, l) => n + l.length, 0), 'for', Object.keys(s).length, 'upcoming luncheon(s)');
  } catch (e) {
    console.log('sponsors: could not read the Sponsors tab (' + e.message + '); keeping the old sponsors.json');
  }
}
