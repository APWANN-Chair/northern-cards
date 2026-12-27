import { createInvoiceFiler } from './gmail.js';
import { callRosterLock } from './roster-lock.js';
import { fetchDriveFileBytes, getGoogleAccessToken } from './sheets.js';
import { base64Encode, base64UrlDecode } from './utils.js';

// The invoice a sponsor paying by check gets: the chapter's Word template with its {{blanks}} filled in, as a PDF.
export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF_TYPE = 'application/pdf';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const TEMPLATE_KEY = 'invoice-template';   // KV: the last copy read from Drive
const FIRST_NUMBER = '26/27-04';           // the treasurer's paper invoices ended at 26/27-03

// ---- .docx is a zip; only word/document.xml changes, every other part is copied as it is ----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export function readZip(zip) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('The invoice template is not a Word file');
  const entries = [];
  let p = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const nameLen = v.getUint16(p + 28, true);
    const at = v.getUint32(p + 42, true);
    const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    const size = v.getUint32(p + 20, true);
    entries.push({
      name: new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen)),
      method: v.getUint16(p + 10, true),
      crc: v.getUint32(p + 16, true),
      fullSize: v.getUint32(p + 24, true),
      data: zip.subarray(start, start + size),
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return entries;
}
export function writeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  const record = (sig, len) => { const b = new Uint8Array(len); const v = new DataView(b.buffer); v.setUint32(0, sig, true); return [b, v]; };
  for (const e of entries) {
    const name = new TextEncoder().encode(e.name);
    const [local, l] = record(0x04034b50, 30);
    const [dir, c] = record(0x02014b50, 46);
    c.setUint16(4, 20, true);
    for (const [view, at] of [[l, 4], [c, 6]]) {
      view.setUint16(at, 20, true);
      view.setUint16(at + 2, 0x0800, true);
      view.setUint16(at + 4, e.method, true);
      view.setUint16(at + 8, 0x21, true);   // 1980-01-01
      view.setUint32(at + 10, e.crc, true);
      view.setUint32(at + 14, e.data.length, true);
      view.setUint32(at + 18, e.fullSize, true);
      view.setUint16(at + 22, name.length, true);
    }
    c.setUint32(42, offset, true);
    parts.push(local, name, e.data);
    central.push(dir, name);
    offset += local.length + name.length + e.data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const [tail, t] = record(0x06054b50, 22);
  t.setUint16(8, entries.length, true);
  t.setUint16(10, entries.length, true);
  t.setUint32(12, centralSize, true);
  t.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const b of [...parts, ...central, tail]) { out.set(b, at); at += b.length; }
  return out;
}

const xmlEscape = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** Fills one paragraph. Word may split a {{blank}} over several pieces of text, so they are read together. */
function fillParagraph(xml, swaps) {
  const pieces = [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => ({ at: m.index, len: m[0].length, text: m[1] }));
  const joined = pieces.map((p) => p.text).join('');
  const found = [...joined.matchAll(/\{\{year\}\} \+ \{\{Cumulative Invoice Number\}\}|\{\{[^{}]*\}\}|\$400\.00/g)];
  if (!found.length) return xml;
  for (const m of found.reverse()) {
    let pos = 0;
    let put = false;
    const end = m.index + m[0].length;
    for (const p of pieces) {
      const len = p.original ?? (p.original = p.text.length);
      const from = Math.max(m.index, pos) - pos;
      const to = Math.min(end, pos + len) - pos;
      if (from < to) {
        p.text = p.text.slice(0, from) + (put ? '' : xmlEscape(swaps[m[0]] ?? '')) + p.text.slice(to);
        put = true;
      }
      pos += len;
    }
  }
  let out = xml;
  for (const p of pieces.reverse()) out = `${out.slice(0, p.at)}<w:t xml:space="preserve">${p.text}</w:t>${out.slice(p.at + p.len)}`;
  return out;
}

/** The template with every {{blank}} (and its $400.00) replaced; a blank with no value is left empty. */
export async function fillTemplate(docx, swaps) {
  const entries = readZip(docx);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) throw new Error('The invoice template is not a Word file');
  const raw = doc.method === 8 ? await pipe(doc.data, new DecompressionStream('deflate-raw')) : doc.data;
  const xml = new TextDecoder().decode(raw).replace(/<w:p[ >](?:(?!<w:p[ >]).)*?<\/w:p>/gs, (p) => fillParagraph(p, swaps));
  const bytes = new TextEncoder().encode(xml);
  Object.assign(doc, { method: 8, crc: crc32(bytes), fullSize: bytes.length, data: await pipe(bytes, new CompressionStream('deflate-raw')) });
  return writeZip(entries);
}

// ---- numbers and dates ----
const inPacific = (ms, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', ...opts }).format(ms);
const LONG = { year: 'numeric', month: 'long', day: 'numeric' };

/** The fiscal year (from July) as the treasurer writes it: 26/27. */
export function invoiceYear(nowMs) {
  const [m, y] = inPacific(nowMs, { month: 'numeric', year: 'numeric' }).split('/').map(Number);
  const start = m >= 7 ? y : y - 1;
  return `${String(start).slice(-2)}/${String(start + 1).slice(-2)}`;
}

/**
 * A sponsor invoiced before keeps its number (KV invoice-for:<Sponsor ID>); otherwise the next one of this fiscal year.
 * The notes are read only without a Sponsor ID: they start with the sponsor's own message, which could name any number.
 */
export async function invoiceNumber(env, notes, nowMs, sponsorId = '') {
  const own = sponsorId ? `invoice-for:${sponsorId}` : '';
  const had = own ? await env.APWA_KV.get(own) : /Invoice (\d\d\/\d\d-\d{2,})/.exec(String(notes || ''))?.[1];
  if (had) return had;
  const year = invoiceYear(nowMs);
  const key = `invoice-next:${year}`;
  const first = FIRST_NUMBER.startsWith(`${year}-`) ? Number(FIRST_NUMBER.slice(6)) : 1;
  const n = Number(await env.APWA_KV.get(key)) || first;
  await env.APWA_KV.put(key, String(n + 1));
  const number = `${year}-${String(n).padStart(2, '0')}`;
  if (own) await env.APWA_KV.put(own, number);
  return number;
}

/** Name and address lines from CHECK_MAILING_ADDRESS: "Name, Branch Treasurer, street..., city, state zip". */
function treasurerLines(address) {
  const [name = '', ...rest] = String(address || '').split(',').map((s) => s.trim()).filter(Boolean);
  const place = rest.filter((s) => !/treasurer/i.test(s));
  return { name, street: place.slice(0, -2).join(', '), city: place.slice(-2).join(', ') };
}

async function templateBytes(env, deps) {
  try {
    const bytes = await fetchDriveFileBytes(env.INVOICE_TEMPLATE_ID, env, deps);
    readZip(bytes);
    await env.APWA_KV.put(TEMPLATE_KEY, bytes);
    return bytes;
  } catch (err) {
    console.warn('Invoice template not read from Drive, using the saved copy:', err?.message || err);
    const saved = await env.APWA_KV.get(TEMPLATE_KEY, 'arrayBuffer');
    if (!saved) throw new Error('No invoice template');
    return new Uint8Array(saved);
  }
}

/**
 * Turns the Word file into a PDF: Google converts it inside one scratch document (INVOICE_PDF_DOC_ID), which is then
 * exported. Runs in RosterLock, one at a time, so two sponsors' invoices cannot mix; the number is checked as well.
 */
export async function convertInvoicePdf(payload, env, deps = {}) {
  const id = String(env?.INVOICE_PDF_DOC_ID || '').trim();
  if (!id) throw new Error('INVOICE_PDF_DOC_ID is not set');
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const Authorization = `Bearer ${await getGoogleAccessToken(env, { fetchImpl, nowMs: deps.nowMs, scope: DRIVE_SCOPE })}`;
  const ask = async (url, init = {}) => {
    const res = await fetchImpl(url, { ...init, headers: { ...init.headers, Authorization } });
    if (!res.ok) throw new Error(`Drive ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    return res;
  };
  await ask(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`, {
    method: 'PATCH', headers: { 'Content-Type': DOCX_TYPE }, body: base64UrlDecode(payload.docx),
  });
  const save = (type) => ask(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(type)}`);
  if (!(await (await save('text/plain')).text()).includes(payload.number)) throw new Error('The PDF is not of this invoice');
  return { ok: true, pdf: base64Encode(new Uint8Array(await (await save(PDF_TYPE)).arrayBuffer())) };
}

/**
 * Makes the invoice and keeps the file in KV (invoice:<number>) as the chapter's record.
 * Returns { number, attachment: { filename, mimeType, data }, problem: why there is no PDF, or '' }.
 */
export async function makeSponsorInvoice(env, deps, { notes, sponsorId, contact, company, amount, eventId, luncheonStart, nowMs }) {
  const template = await templateBytes(env, deps);   // before a number is used up
  // Its own lock object: a conversion takes seconds and must not hold up check-ins.
  const lock = { ...deps, lockName: 'invoice-lock' };
  const { number, error } = await callRosterLock(env, 'invoice-number', { notes, nowMs, sponsorId }, lock);
  if (!number) throw new Error(error || 'No invoice number');
  const treasurer = treasurerLines(env.CHECK_MAILING_ADDRESS);
  const placeholder = /^m(\d{4})(\d{2})$/.exec(eventId || '');
  const day = luncheonStart ? Date.parse(luncheonStart) : placeholder ? Date.UTC(+placeholder[1], +placeholder[2] - 1, 15, 20) : NaN;
  const money = `$${Number(amount).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',')}`;
  const docx = await fillTemplate(template, {
    '{{Treasurer Name}}': treasurer.name,
    '{{Treasurer Email}}': env.TREASURER_EMAIL || '',
    '{{Treasurer Address 1}}': treasurer.street,
    '{{Treasurer Address 2}}': treasurer.city,
    '{{Sponsor Name}}': contact,
    '{{Sponsor Company}}': company,
    '{{year}} + {{Cumulative Invoice Number}}': number,
    '{{year}}': number.split('-')[0],
    '{{Cumulative Invoice Number}}': number.split('-')[1],
    '{{Date}}': inPacific(nowMs, LONG),
    '{{Month Sponsored}}': Number.isNaN(day) ? 'Monthly' : inPacific(day, { month: 'long', year: 'numeric' }),
    '{{Luncheon Date}}': luncheonStart ? inPacific(day, { weekday: 'long', ...LONG }) : 'date to be announced',
    '$400.00': money,
  });

  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(nowMs);
  const name = `APWA Invoice ${date}-${number.split('-')[1]} - ${String(company || 'Sponsor').replace(/[^A-Za-z0-9 .&()-]+/g, ' ').trim().slice(0, 60)}`;
  const data = base64Encode(docx);
  let problem = '';
  let attachment = { filename: `${name}.docx`, mimeType: DOCX_TYPE, data };
  try {
    const res = await callRosterLock(env, 'invoice-pdf', { docx: data, number }, lock);
    if (!res?.pdf) throw new Error(res?.error || 'no PDF');
    attachment = { filename: `${name}.pdf`, mimeType: PDF_TYPE, data: res.pdf };
  } catch (err) {
    problem = String(err?.message || err).slice(0, 300);
    console.warn('Invoice PDF not made, attaching the Word file:', problem);
  }
  await env.APWA_KV.put(`invoice:${number}`, base64UrlDecode(attachment.data), { metadata: { filename: attachment.filename, ...(problem ? { problem } : {}) } });
  return { number, attachment, problem };
}

/** Hourly: copies each kept invoice that is not in the chapter's Drive yet to Sponsors > Invoices 2026-27. A failure is tried again next hour. */
export async function fileInvoices(env, deps = {}) {
  const file = createInvoiceFiler(env, deps);
  if (!file) return 0;
  let filed = 0;
  const { keys } = await env.APWA_KV.list({ prefix: 'invoice:' });
  for (const { name, metadata } of keys) {
    if (metadata?.filed) continue;
    const saved = await savedInvoice(env, name.slice(8));
    if (!saved) continue;
    const data = new Uint8Array(saved.bytes);
    await file({ year: `20${name.slice(8, 13).replace('/', '-')}`, filename: saved.filename, data: base64Encode(data) });
    await env.APWA_KV.put(name, data, { metadata: { ...metadata, filename: saved.filename, filed: true } });
    filed++;
  }
  return filed;
}

/** The kept file of an invoice: { bytes, filename }, or null. */
export async function savedInvoice(env, number) {
  if (!/^\d\d\/\d\d-\d{2,}$/.test(number || '')) return null;
  const { value, metadata } = await env.APWA_KV.getWithMetadata(`invoice:${number}`, 'arrayBuffer');
  return value ? { bytes: value, filename: metadata?.filename || 'invoice.pdf' } : null;
}
