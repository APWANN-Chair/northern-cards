// Builds index.html, sw.js, events.json and events/*.ics from officers.yml and Square Online.
// Run: node build.mjs   (then node render.mjs for the backup card images)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import QRCode from 'qrcode';
import { parseDetails, parseStory } from './event-details.mjs';
import { placeText } from './place.mjs';
import { sponsorMonths } from './months.mjs';
import { boardSource } from './board-page.mjs';
import { calendar, icsDate, icsText, pastHtml, updateLog, saveTheDates } from './luncheons.mjs';
import { tsSitekey, withTurnstile } from './turnstile.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const writeIfChanged = (p, s) => {
  const f = path.join(ROOT, p);
  if (fs.existsSync(f) && fs.readFileSync(f, 'utf8') === s) return false;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
  console.log('wrote', p);
  return true;
};

const cfg = YAML.parse(read('officers.yml'));
const str = v => (v == null ? '' : String(v).trim());
const slugify = s => s.toLowerCase().normalize('NFKD').replace(/[\u{300}-\u{36f}]/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

if (!Array.isArray(cfg.officers) || !cfg.officers.length) throw new Error('officers.yml: no officers listed');

const vesc = s => s.replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;');
function vcard(o) {
  const parts = o.name.split(/\s+/);
  const last = parts.length > 1 ? parts.pop() : '';
  const L = ['BEGIN:VCARD', 'VERSION:3.0', 'N:' + vesc(last) + ';' + vesc(parts.join(' ')) + ';;;', 'FN:' + vesc(o.name)];
  if (o.org) L.push('ORG:' + vesc(o.org));
  L.push('TITLE:' + vesc('APWA Nevada Northern ' + o.role));
  if (o.tel) L.push('TEL;TYPE=WORK,VOICE:' + o.tel);
  L.push('EMAIL;TYPE=WORK:' + o.email);
  L.push('END:VCARD');
  return L.join('\r\n');
}

const seen = new Set();
const officers = [];
for (const [i, raw] of cfg.officers.entries()) {
  const o = {
    name: str(raw.name), cred: str(raw.credentials), role: str(raw.role), org: str(raw.company),
    addr: str(raw.address), tel: str(raw.phone), email: str(raw.email), photo: str(raw.photo),
  };
  for (const k of ['name', 'role', 'email']) if (!o[k]) throw new Error('officers.yml: officer #' + (i + 1) + ' is missing ' + k);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) throw new Error('officers.yml: ' + o.name + ' has an email that does not look right: ' + o.email);
  if (o.photo && !/^assets\/officers\/[a-z0-9-]+\.(?:png|jpg|webp)$/.test(o.photo)) throw new Error('officers.yml: ' + o.name + ' has a photo that should look like assets/officers/first-last.png: ' + o.photo);
  if (o.photo && !fs.existsSync(path.join(ROOT, o.photo))) throw new Error('officers.yml: the photo for ' + o.name + ' was not found: ' + o.photo);
  o.slug = slugify(o.name);
  if (seen.has(o.slug)) throw new Error('officers.yml: two officers have the same name: ' + o.name);
  seen.add(o.slug);
  o.vcard = vcard(o);
  const svg = await QRCode.toString(o.vcard, { type: 'svg', errorCorrectionLevel: 'M', margin: 0, color: { dark: '#1B3A6BFF', light: '#FFFFFFFF' } });
  o.vcf = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  officers.push(o);
}

// ---- events from Square Online ----
function parseTime(t) {
  const m = /^(\d{1,2}):(\d{2})\s*([AP]M)$/i.exec(str(t));
  if (!m) return null;
  let h = +m[1] % 12; if (m[3].toUpperCase() === 'PM') h += 12;
  return [h, +m[2]];
}
function zonedToUtc(date, [h, mi], tz) {
  const [Y, M, D] = date.split('-').map(Number);
  const want = Date.UTC(Y, M - 1, D, h, mi);
  let guess = want;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  for (let k = 0; k < 3; k++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(guess)).map(x => [x.type, x.value]));
    guess += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return new Date(guess);
}

async function fetchEvents(site) {
  const ua = { headers: { 'user-agent': 'Mozilla/5.0 (APWA Northern Branch cards builder)' } };
  const home = await (await fetch(site, ua)).text();
  const uid = (/user_id:\s*'(\d+)'/.exec(home) || [])[1];
  const sid = (/site_id:\s*'(\d+)'/.exec(home) || [])[1];
  if (!uid || !sid) throw new Error('could not find the Square site ids on ' + site);
  const api = 'https://cdn5.editmysite.com/app/store/api/v28/editor/users/' + uid + '/sites/' + sid + '/products?page=1&per_page=100&include=event';
  const res = await fetch(api, ua);
  if (!res.ok) throw new Error('Square products API returned ' + res.status);
  const j = await res.json();
  const out = [];
  for (const p of j.data || []) {
    const ev = p.product_type_details || p.event;
    if (p.product_type !== 'event' || p.visibility !== 'visible' || !ev || !ev.start_date) continue;
    const tz = ev.timezone || 'America/Los_Angeles';
    const st = parseTime(ev.start_time) || [0, 0];
    const start = zonedToUtc(ev.start_date, st, tz);
    const et = ev.has_no_end_time === '1' ? null : parseTime(ev.end_time);
    const end = et ? zonedToUtc(ev.end_date || ev.start_date, et, tz) : new Date(start.getTime() + 3600e3);
    const a = ev.address || {};
    const where = [str(ev.location_name), str(a.street), str(a.city), [str(a.region_code), str(a.postal_code)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    const link = str(p.site_link);
    const url = /^https:\/\//.test(link) ? link : site.replace(/\/$/, '') + '/' + link.replace(/^\//, '');
    const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' }).format(start);
    const t = d => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(d);
    const id = str(p.id).replace(/[^A-Za-z0-9]/g, '');
    if (!id) continue;
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(start);
    out.push({ id, name: str(p.name), start: start.toISOString(), end: end.toISOString(), when: day + ' · ' + t(start) + (et ? ' – ' + t(end) : ''), where: placeText(where), url, ics: 'events/' + id + '.ics',
      details: { id, name: str(p.name), date, where, ...parseDetails(p.short_description), ...parseStory(p.short_description) } });
  }
  return out.sort((x, y) => x.start.localeCompare(y.start));
}

let events;
let log = fs.existsSync(path.join(ROOT, 'luncheons.json')) ? JSON.parse(read('luncheons.json')) : [];   // not caught: a broken record must not be replaced by an empty one
try {
  const all = await fetchEvents(str(cfg.events_site) || 'https://apwa-northern-nevada.square.site');
  // event-details.json: topic, speaker, date and place of every listed event, past ones too, for the PDH
  // certificates in the check-in Google Sheet; the talk's description and speaker bios, for the newsletter. Public information already on the Square site.
  writeIfChanged('event-details.json', JSON.stringify(all.map(e => e.details).reverse(), null, 2) + '\n');
  log = updateLog(log, all.map(({ details, ...e }) => ({ ...details, ...e })));
  events = all.map(({ details, ...e }) => e).filter(e => Date.parse(e.end) > Date.now() - 86400e3).slice(0, 6);
  console.log('events:', events.map(e => e.name).join(' | ') || '(none upcoming)');
} catch (e) {
  console.warn('WARNING: could not read events from Square, keeping the previous list:', e.message);
  events = fs.existsSync(path.join(ROOT, 'events.json')) ? JSON.parse(read('events.json')) : [];
}
writeIfChanged('luncheons.json', JSON.stringify(log, null, 2) + '\n');
writeIfChanged('events.json', JSON.stringify(events, null, 2) + '\n');
const keepIcs = new Set(events.map(e => e.id + '.ics'));
for (const e of events) {
  writeIfChanged('events/' + e.id + '.ics', [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//APWA Northern Branch//Cards//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    'UID:' + e.id + '@apwa-northern-nevada', 'DTSTAMP:' + icsDate(new Date(e.start)),
    'DTSTART:' + icsDate(new Date(e.start)), 'DTEND:' + icsDate(new Date(e.end)),
    'SUMMARY:' + icsText(e.name), 'LOCATION:' + icsText(e.where), 'URL:' + e.url,
    'DESCRIPTION:' + icsText('Register: ' + e.url), 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
}
if (fs.existsSync(path.join(ROOT, 'events')))
  for (const f of fs.readdirSync(path.join(ROOT, 'events'))) if (!keepIcs.has(f)) { fs.unlinkSync(path.join(ROOT, 'events', f)); console.log('removed events/' + f); }

// ---- page ----
const gc = str(cfg.goatcounter).toLowerCase();
if (gc && !/^[a-z0-9-]+$/.test(gc)) throw new Error('officers.yml: goatcounter should be just the site code, like apwann-chair');
const analytics = gc
  ? '<script>window.goatcounter={no_onload:true};window.GC_ON=1;window.GC_CODE="' + gc + '"</script>\n<script data-goatcounter="https://' + gc + '.goatcounter.com/count" async src="https://gc.zgo.at/count.v5.js" crossorigin="anonymous" integrity="sha384-atnOLvQb9t+jTSipvd75X2yginT4PjVbqDdlJAmxMm+wYElFmeR6EmLP5bYeoRVQ"></script>'
  : '';
const json = v => JSON.stringify(v).replace(/</g, '\\x3c');
const checkin = str(cfg.checkin_url);
if (checkin && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(checkin)) throw new Error('officers.yml: checkin_url should look like https://script.google.com/macros/s/.../exec');
const boardApi = str(cfg.board_api_url);
if (boardApi !== '/api/board') throw new Error('officers.yml: board_api_url should be /api/board');
const ts = tsSitekey(cfg.turnstile_sitekey);   // Cloudflare Turnstile site key for the public forms; "" = off
const pub = officers.map(({ vcard, ...o }) => o);
const detailMap = new Map((fs.existsSync(path.join(ROOT, 'event-details.json')) ? JSON.parse(read('event-details.json')) : []).filter(d => d && d.id).map(d => [d.id, d]));
const pageEvents = events.map(e => {
  const d = detailMap.get(e.id);
  return d ? { ...e, topic: d.topic || '', speaker: d.speaker || '' } : e;
});
const page = read('build/template.html')
  .replace('{{ANALYTICS}}', () => analytics)
  .replaceAll('{{TERM}}', () => str(cfg.term).replace(/[<&]/g, ''))
  .replace('/*OFFICERS*/[]', () => json(pub))
  .replace('/*EVENTS*/[]', () => json(pageEvents));
writeIfChanged('index.html', page);
writeIfChanged('build/card-image.out.html', read('build/card-image.html').replace('/*OFFICERS*/[]', () => json(pub.map(({ photo, ...o }) => o))));   // no photos on the card images
writeIfChanged('build/officers.out.json', JSON.stringify(officers.map(o => ({ slug: o.slug, name: o.name, vcard: o.vcard })), null, 2) + '\n');

// contacts/<officer>.vcf : the Save contact button on each card (the same contact as its QR code)
for (const o of officers) writeIfChanged('contacts/' + o.slug + '.vcf', o.vcard + '\r\n');
for (const f of fs.readdirSync(path.join(ROOT, 'contacts'))) if (!officers.some(o => o.slug + '.vcf' === f)) { fs.unlinkSync(path.join(ROOT, 'contacts', f)); console.log('removed contacts/' + f); }

// ---- register/ : the green Register QR code points here; it forwards to the next event ----
const site = (str(cfg.events_site) || 'https://apwa-northern-nevada.square.site').replace(/\/$/, '');
if (!/^https:\/\//.test(site)) throw new Error('officers.yml: events_site should start with https://');
writeIfChanged('register/index.html', read('build/register.html')
  .replace('{{SITE}}', () => site.replace(/["<>&]/g, ''))
  .replace('/*EVENTS*/[]', () => json(events))
  .replace('/*SITE*/""', () => json(site))
  .replace('/*GC*/""', () => json(gc)));

// ---- luncheons/ : past luncheons, and the calendar people can subscribe to (luncheons.mjs) ----
writeIfChanged('calendar.ics', calendar(log, new Date(), saveTheDates(sponsorMonths(events, cfg), log)));
writeIfChanged('luncheons/index.html', read('build/luncheons.html')
  .replace('<!--PAST-->', () => pastHtml(log))
  .replace('/*GC*/""', () => json(gc)));

// ---- join/ : the navy Join the listserv QR code points here (sign-up confirmed by email, see checkin.gs) ----
writeIfChanged('join/index.html', withTurnstile(read('build/join.html'), ts)
  .replace('/*CHECKIN*/""', () => json(checkin))
  .replace('/*GC*/""', () => json(gc)));

// ---- sponsor/ : the red Sponsor a luncheon QR code points here (inquiry form, see checkin.gs) ----
writeIfChanged('sponsor/index.html', withTurnstile(read('build/sponsor.html'), ts)
  .replace('/*CHECKIN*/""', () => json(checkin))
  .replace('/*GC*/""', () => json(gc))
  .replace('/*EVENTS*/[]', () => json(sponsorMonths(events, cfg))));

// ---- board/ : board-only Sponsors, Feedback and Attendees tabs (board_api_url: the Worker behind Cloudflare Access) ----
const icons = JSON.parse(read('build/icons.json'));
const boardPage = boardSource().replace('/*CHECKIN*/""', () => json(boardApi))
  .replace('/*ICONS*/[]', () => json(icons))
  .replace('/*SPONSOR_MONTHS*/[]', () => json(sponsorMonths(events, cfg)));   // the same luncheons as the sponsor form
writeIfChanged('board/index.html', boardPage);
const fancyPage = read('build/fancy.html').replace('/*ICONS*/[]', () => json(icons));
writeIfChanged('board/fancy/index.html', fancyPage);   // the Email tab's headline maker

// ---- feedback/ : the Feedback QR code on the tents and the PDH certificate email point here (see checkin.gs) ----
const feedbackEvents = JSON.parse(read('event-details.json')).filter(e => e.id && e.date).map(e => ({ id: e.id, name: e.name, date: e.date }));
writeIfChanged('feedback/index.html', withTurnstile(read('build/feedback.html'), ts)
  .replace('/*CHECKIN*/""', () => json(checkin))
  .replace('/*GC*/""', () => json(gc))
  .replace('/*EVENTS*/[]', () => json(feedbackEvents)));

// ---- pdh/ : self-service PDH certificate lookup and printable attendance summary ----
writeIfChanged('pdh/index.html', withTurnstile(read('build/pdh.html'), ts)
  .replace('/*GC*/""', () => json(gc)));

// ---- speak/ : speaker proposals ----
writeIfChanged('speak/index.html', withTurnstile(read('build/speak.html'), ts)
  .replace('/*GC*/""', () => json(gc)));

// ---- sponsor/logo/ : tokenized sponsor logo upload ----
writeIfChanged('sponsor/logo/index.html', withTurnstile(read('build/sponsor-logo.html'), ts)
  .replace('/*GC*/""', () => json(gc)));

// ---- offline service worker ----
// board/ is cached non-fatally on install when reachable (so public visitors behind Cloudflare Access never fail SW install).
const core = ['./', 'index.html', 'APWA_Northern_Nevada_QR.png', 'Sponsor_QR_NorthernBranch.png', 'Register_QR_NorthernBranch.png', 'assets/logo.png', 'assets/icon-180.png', 'assets/icon-board-180.png', ...officers.map(o => o.photo).filter(Boolean), ...officers.map(o => 'contacts/' + o.slug + '.vcf')];
// The images are served cache-first, so their contents go into the version too: a new QR or logo reaches returning visitors.
const hash = crypto.createHash('sha256').update(page).update(boardPage).update(fancyPage).update(read('build/sw.template.js'));
for (const f of core) if (f !== './' && f !== 'index.html' && fs.existsSync(path.join(ROOT, f))) hash.update(fs.readFileSync(path.join(ROOT, f)));
const version = hash.digest('hex').slice(0, 12);
writeIfChanged('sw.js', read('build/sw.template.js').replace('__VERSION__', version).replace('/*CORE*/[]', JSON.stringify(core)));
console.log('build done:', officers.length, 'officers,', events.length, 'events');
