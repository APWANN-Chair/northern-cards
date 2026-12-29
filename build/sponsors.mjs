// Writes sponsors.json: the Confirmed, Paid and Thanked sponsors for each luncheon (by Square event ID), read from the
// Sponsors tab of the Sponsors List Sheet through the check-in web app (op sp-list, board passphrase).
// Past luncheons' sponsors go into luncheons.json, for the Past luncheons page (names only).
// The table tents print them as "Thank you to our sponsors". Company names and the public address of an uploaded logo; nothing else leaves the Sheet.
//   node sponsors.mjs          needs ATTENDEES_PASSPHRASE; keeps the old sponsors.json if anything goes wrong
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { aliasFor } from './months.mjs';
import { creditSponsors } from './luncheons.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'sponsors.json');
const LOG = path.join(ROOT, 'luncheons.json');

export function checkinUrl(yml) {
  const m = /^checkin_url:\s*"?([^"\s#]+)"?/m.exec(yml);
  return m ? m[1] : '';
}
export const keyFor = pass => crypto.createHash('sha256').update('apwa-checkin:' + pass, 'utf8').digest('hex');

const cleanStr = (s, max = 80) => String(s == null ? '' : s).replace(/[\x00-\x1f<>]/g, '').trim().slice(0, max);
const cleanUrl = u => {
  if (typeof u !== 'string') return '';
  const s = u.replace(/[\x00-\x1f<>"']/g, '').trim();
  return /^https:\/\//i.test(s) ? s.slice(0, 2000) : '';
};

export function normalizeSponsorItem(item) {
  if (item && typeof item === 'object') {
    const name = cleanStr(item.name, 80);
    const logoUrl = cleanUrl(item.logoUrl || item.logo);
    if (!name && !logoUrl) return null;
    return logoUrl ? { name, logoUrl } : name;
  }
  const name = cleanStr(item, 80);
  return name || null;
}

// Only short, plain company names (or { name, logoUrl } objects) per event ID; anything odd is dropped.
// alias: { eventId: 'm202705' }, the id a sponsor signed up under before the Square event existed (months.mjs).
export function clean(sponsors, eventIds, alias = {}) {
  const out = {};
  for (const id of eventIds) {
    const get = k => (Array.isArray(sponsors?.[k]) ? sponsors[k] : []);
    const list = get(id).concat(alias[id] ? get(alias[id]) : []);
    const byKey = new Map();
    for (const raw of list) {
      const norm = normalizeSponsorItem(raw);
      if (!norm) continue;
      const key = typeof norm === 'string' ? norm : (norm.name || norm.logoUrl);
      const prev = byKey.get(key);
      if (!prev || (typeof prev === 'string' && typeof norm === 'object')) byKey.set(key, norm);
    }
    const items = [...byKey.values()];
    if (items.length) out[id] = items;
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
    const log = fs.existsSync(LOG) ? JSON.parse(fs.readFileSync(LOG, 'utf8')) : [];
    const all = await fetchSponsors(url, pass, [...new Set([...events, ...log].map(e => e.id))], fetch, { ...aliasFor(log), ...aliasFor(events) });
    const s = Object.fromEntries(events.filter(e => all[e.id]).map(e => [e.id, all[e.id]]));   // the tents' file: coming luncheons only
    const text = JSON.stringify(s, null, 2) + '\n';
    if (!fs.existsSync(OUT) || fs.readFileSync(OUT, 'utf8') !== text) fs.writeFileSync(OUT, text);
    const credited = JSON.stringify(creditSponsors(log, all), null, 2) + '\n';
    if (log.length && fs.readFileSync(LOG, 'utf8') !== credited) fs.writeFileSync(LOG, credited);
    console.log('sponsors:', Object.values(s).reduce((n, l) => n + l.length, 0), 'for', Object.keys(s).length, 'upcoming luncheon(s)');
  } catch (e) {
    console.log('sponsors: could not read the Sponsors tab (' + e.message + '); keeping the old sponsors.json');
  }
}
