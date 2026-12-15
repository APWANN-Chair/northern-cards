// Pulls registrations for upcoming events from Square (Orders API) and writes them ENCRYPTED
// for the Attendees tab. The plain list never touches the repo or the build logs.
//   node attendees.mjs --out <file>     needs SQUARE_TOKEN and ATTENDEES_PASSPHRASE
//   node attendees.mjs --inspect         prints only the structure (field labels and counts), no personal data
//   node attendees.mjs --sample --out <file>   writes made-up sample data (for testing the tab)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pickEmail } from './square-email.mjs';
import { splitSeats } from './seats.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const has = k => process.argv.includes(k);
const OUT = arg('--out');
const TOKEN = process.env.SQUARE_TOKEN || '';
const PASS = process.env.ATTENDEES_PASSPHRASE || '';
const events = JSON.parse(fs.readFileSync(path.join(ROOT, 'events.json'), 'utf8'));
const API = 'https://connect.squareup.com/v2';

async function sq(p, body) {
  const res = await fetch(API + p, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Square-Version': '2025-01-23', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Square ' + p.split('?')[0] + ' returned ' + res.status + ' ' + ((j.errors || [])[0]?.code || ''));
  return j;
}

// "Label: value" pairs from line item notes, modifiers and metadata.
function fields(li) {
  const out = [];
  const add = (label, value) => { label = String(label || '').trim(); value = String(value ?? '').trim(); if (label || value) out.push([label, value]); };
  for (const line of String(li.note || '').split(/\r?\n|;\s*(?=[A-Z][^:]{2,40}:)/)) {
    const m = /^\s*([^:]{2,60}):\s*(.*)$/.exec(line);
    if (m) add(m[1], m[2]); else if (line.trim()) add('', line);
  }
  for (const mod of li.modifiers || []) {
    const m = /^\s*([^:]{2,60}):\s*(.*)$/.exec(mod.name || '');
    if (m) add(m[1], m[2]); else add('Option', mod.name);
  }
  for (const [k, v] of Object.entries(li.metadata || {})) add(k, v);
  return out;
}
const pick = (f, re) => f.filter(([l]) => re.test(l)).map(([, v]) => v).filter(Boolean).join('; ');

async function collect() {
  const locs = (await sq('/locations')).locations?.map(l => l.id) || [];
  if (!locs.length) throw new Error('no Square locations');
  const byVariation = new Map();
  for (const e of events) {
    const obj = (await sq('/catalog/object/' + encodeURIComponent(e.id))).object;
    for (const v of obj?.item_data?.variations || []) byVariation.set(v.id, e.id);
  }
  const since = new Date(Date.now() - 200 * 86400e3).toISOString();
  const orders = [];
  for (let i = 0; i < locs.length; i += 10) {
    let cursor;
    do {
      const j = await sq('/orders/search', {
        location_ids: locs.slice(i, i + 10), cursor, limit: 500,
        query: { filter: { state_filter: { states: ['OPEN', 'COMPLETED'] }, date_time_filter: { created_at: { start_at: since } } }, sort: { sort_field: 'CREATED_AT', sort_order: 'ASC' } },
      });
      orders.push(...(j.orders || []));
      cursor = j.cursor;
    } while (cursor);
  }
  const customers = new Map();
  async function customer(id) {
    if (!id) return {};
    if (!customers.has(id)) customers.set(id, (await sq('/customers/' + encodeURIComponent(id)).catch(() => ({}))).customer || {});
    return customers.get(id);
  }
  // The buyer email on the order's payment, looked up only when nothing else has an address.
  const payments = new Map();
  async function payment(o) {
    if (!payments.has(o.id)) {
      let p = {};
      for (const t of o.tenders || []) {
        if (!t.payment_id) continue;
        p = (await sq('/payments/' + encodeURIComponent(t.payment_id)).catch(() => ({}))).payment || {};
        if (p.buyer_email_address) break;
      }
      payments.set(o.id, p);
    }
    return payments.get(o.id);
  }
  const rows = new Map(events.map(e => [e.id, []]));
  const shapes = { orders: 0, lines: 0, labels: {}, fulfillment: {}, hasCustomer: 0, returned: 0, emailFrom: {} };
  for (const o of orders) {
    const returned = new Map();
    for (const r of o.returns || []) for (const rl of r.return_line_items || []) returned.set(rl.source_line_item_uid, (returned.get(rl.source_line_item_uid) || 0) + Number(rl.quantity || 0));
    for (const li of o.line_items || []) {
      const ev = byVariation.get(li.catalog_object_id);
      if (!ev) continue;
      const qty = Number(li.quantity || 1) - (returned.get(li.uid) || 0);
      shapes.lines++; if (returned.get(li.uid)) shapes.returned++;
      if (qty <= 0) continue;
      const f = fields(li);
      for (const [l] of f) shapes.labels[l || '(no label)'] = (shapes.labels[l || '(no label)'] || 0) + 1;
      const ful = (o.fulfillments || [])[0] || {};
      shapes.fulfillment[ful.type || '(none)'] = (shapes.fulfillment[ful.type || '(none)'] || 0) + 1;
      const rec = (ful.pickup_details || ful.shipment_details || ful.delivery_details || ful.digital_details || {}).recipient || {};
      if (o.customer_id) shapes.hasCustomer++;
      const c = (!rec.email_address && o.customer_id) ? await customer(o.customer_id) : {};
      const buyer = rec.display_name || [c.given_name, c.family_name].filter(Boolean).join(' ');
      let em = pickEmail(f, rec, c);
      if (!em.email) em = pickEmail(f, rec, c, await payment(o));
      shapes.emailFrom[em.from] = (shapes.emailFrom[em.from] || 0) + 1;
      rows.get(ev).push(...splitSeats({
        id: o.id.slice(-8) + '-' + li.uid.slice(-4),
        name: pick(f, /attendee name/i) || buyer || '(no name)',
        extra: pick(f, /additional/i),
        qty,
        type: li.variation_name || '',
        dietary: pick(f, /diet/i),
        other: f.filter(([l]) => !/attendee name|additional|diet|e-?mail/i.test(l)).map(([l, v]) => (l ? l + ': ' : '') + v).join('; '),
        buyer: buyer && buyer !== pick(f, /attendee name/i) ? buyer : '',
        email: em.email,
        phone: rec.phone_number || c.phone_number || '',
        created: o.created_at,
        paid: (o.tenders || []).map(t => t.created_at).filter(Boolean).sort()[0] || '',
        state: o.state,
      }));
    }
    shapes.orders++;
  }
  return { rows, shapes };
}

function sample() {
  const first = ['Alex', 'Jordan', 'Casey', 'Riley', 'Morgan', 'Taylor', 'Jamie', 'Drew', 'Quinn', 'Avery', 'Rowan', 'Skyler'];
  const types = ['Member', 'Member', 'Non-member', 'Member at the door'];
  const diet = ['', '', '', 'Vegetarian', '', 'Gluten free', '', ''];
  const rows = new Map();
  for (const [k, e] of events.entries()) rows.set(e.id, first.slice(0, 12 - k * 4).flatMap((n, i) => splitSeats({
    id: 'sample' + k + i, name: n + ' Sample', extra: i % 5 === 0 ? 'Pat Sample' : '', qty: i % 5 === 0 ? 2 : 1,
    type: types[i % types.length], dietary: diet[i % diet.length], other: '', buyer: '',
    email: n.toLowerCase() + '@example.com', phone: '', created: new Date(Date.now() - i * 86400e3).toISOString(), paid: new Date(Date.now() - i * 86400e3).toISOString(), state: 'COMPLETED',
  })));
  return { rows };
}

function encrypt(obj, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), iter = 1000000;   // slows down guessing
  const key = crypto.pbkdf2Sync(pass, salt, iter, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
  return { v: 1, kdf: 'PBKDF2-SHA256', iter, salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64') };
}

if (has('--sample')) {
  if (!OUT || !PASS) throw new Error('--sample needs --out and ATTENDEES_PASSPHRASE');
  const { rows } = sample();
  const payload = { updated: new Date().toISOString(), sample: true, events: events.map(e => ({ id: e.id, name: e.name, when: e.when, start: e.start, end: e.end, rows: rows.get(e.id) || [] })) };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(encrypt(payload, PASS)));
  console.log('wrote sample attendee file');
  process.exit(0);
}
if (!TOKEN) { console.log('SQUARE_TOKEN is not set; skipping the attendee list'); process.exit(0); }
const { rows, shapes } = await collect();
if (has('--inspect')) {
  // Structure only: safe for public build logs.
  console.log(JSON.stringify({ events: events.map(e => ({ name: e.name, registrations: (rows.get(e.id) || []).length })), ordersScanned: shapes.orders, matchingLines: shapes.lines, returnedLines: shapes.returned, fieldLabels: shapes.labels, fulfillmentTypes: shapes.fulfillment, ordersWithCustomer: shapes.hasCustomer, emailFrom: shapes.emailFrom }, null, 2));
  process.exit(0);
}
if (!PASS) { console.log('ATTENDEES_PASSPHRASE is not set; skipping the attendee list'); process.exit(0); }
if (PASS.length < 16) console.warn('WARNING: ATTENDEES_PASSPHRASE is shorter than 16 characters. The encrypted list is public, so a short passphrase is easier to guess.');
if (!OUT) throw new Error('--out is required');
const payload = { updated: new Date().toISOString(), events: events.map(e => ({ id: e.id, name: e.name, when: e.when, start: e.start, end: e.end, rows: rows.get(e.id) || [] })) };
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(encrypt(payload, PASS)));
// Copy the list into the chapter's check-in Google Sheet ("Attendees" tab), if one is set up.
const YAML = (await import('yaml')).default;
const checkinUrl = String(YAML.parse(fs.readFileSync(path.join(ROOT, 'officers.yml'), 'utf8')).checkin_url || '').trim();
if (checkinUrl) {
  const key = crypto.createHash('sha256').update('apwa-checkin:' + PASS, 'utf8').digest('hex');
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(checkinUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ op: 'roster', key, events: payload.events }), signal: AbortSignal.timeout(90000) });
      const text = await r.text();
      let j = {}; try { j = JSON.parse(text); } catch (_) {}
      if (j.ok) { console.log('Google Sheet updated'); break; }
      if (j.error === 'key') { console.log('WARNING: the Google Sheet rejected the passphrase. Make sure its ATTENDEES_PASSPHRASE script property matches the GitHub secret exactly.'); break; }
      console.log('Google Sheet attempt ' + attempt + ': HTTP ' + r.status + (j.error ? ' ' + j.error : ' (not JSON)'));
    } catch (e) { console.log('Google Sheet attempt ' + attempt + ': ' + e.message + (e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : '')); }
    if (attempt < 4) await new Promise(r => setTimeout(r, 10000));
    else console.log('WARNING: could not update the Google Sheet this time; will try again next hour');
  }
}
console.log('attendee list updated: ' + payload.events.map(e => e.rows.length + ' registrations').join(', '));
