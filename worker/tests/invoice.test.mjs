import assert from 'node:assert/strict';
import test from 'node:test';
import { SHEET_SPONSORS, SP_C, SP_HEAD } from '../src/constants.js';
import { convertInvoicePdf, fileInvoices, fillTemplate, invoiceNumber, invoiceYear, makeSponsorInvoice, pipe, readZip, savedInvoice, writeZip } from '../src/invoice.js';
import { RosterLock } from '../src/roster-lock.js';
import { base64Encode, base64UrlDecode, utf8Decode, utf8Encode } from '../src/utils.js';
import { createMemoryKV, createMockSheets } from './helpers.mjs';

const NOW = Date.parse('2026-12-26T19:00:00Z');
const t = (s) => `<w:r><w:t>${s}</w:t></w:r>`;
const XML = '<w:document><w:body>'
  + `<w:p>${t('{{Treasurer Name}}')}</w:p><w:p>${t('{{Treasurer Address 1}}')}</w:p><w:p>${t('{{Treasurer Address 2}}')}</w:p>`
  + `<w:p>${t('{{Sponsor')}${t(' Company}} here')}</w:p><w:p>${t('INVOICE # ')}${t('{{year}} + {{Cumulative Invoice Number}}')}</w:p>`
  + `<w:p>${t('{{Month Sponsored}}')}${t(' Luncheon ({{Luncheon Date}})')}</w:p><w:p>${t('$400.00')}</w:p><w:p>${t('{{Oops}}')}</w:p></w:body></w:document>`;
const template = () => writeZip([
  { name: 'word/document.xml', method: 0, crc: 0, fullSize: XML.length, data: utf8Encode(XML) },
  { name: 'word/other.xml', method: 0, crc: 7, fullSize: 4, data: utf8Encode('same') },
]);
const textOf = async (docx) => {
  const e = readZip(docx).find((x) => x.name === 'word/document.xml');
  return utf8Decode(await pipe(e.data, new DecompressionStream('deflate-raw'))).replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '');
};

test('fills the blanks, also when Word split one, and leaves the other parts alone', async () => {
  const out = await fillTemplate(template(), { '{{Sponsor Company}}': 'A&B <Civil>', '$400.00': '$1,250.00' });
  const text = await textOf(out);
  assert.match(text, /\nA&amp;B &lt;Civil&gt; here\n/);
  assert.match(text, /\n\$1,250\.00\n/);
  assert.doesNotMatch(text, /\{\{/);
  assert.equal(utf8Decode(readZip(out)[1].data), 'same');
  await assert.rejects(fillTemplate(utf8Encode('not a zip, but long enough to look at'), {}), /not a Word file/);
});

test('numbers go up within the fiscal year, and a sponsor keeps its number', async () => {
  const env = { APWA_KV: createMemoryKV() };
  assert.equal(await invoiceNumber(env, '', NOW), '26/27-04');
  assert.equal(await invoiceNumber(env, 'Paying by check', NOW), '26/27-05');
  assert.equal(await invoiceNumber(env, 'Paying by check; Invoice 26/27-04', NOW), '26/27-04');
  assert.equal(invoiceYear(Date.parse('2027-07-01T06:00:00Z')), '26/27', 'still June 30 in Reno');
  assert.equal(await invoiceNumber(env, '', Date.parse('2027-07-02T19:00:00Z')), '27/28-01');
});

const ENV = () => ({
  APWA_KV: createMemoryKV(), INVOICE_TEMPLATE_ID: 'TPL', INVOICE_PDF_DOC_ID: 'DOC', TREASURER_EMAIL: 't@x.test',
  CHECK_MAILING_ADDRESS: 'Kelly Dustin, Branch Treasurer, 5301 Longley Lane, Bldg H, Suite 116, Reno, NV 89511',
});
const order = { notes: '', contact: 'Pat', company: 'A/B & Co', amount: 1250, nowMs: NOW };

test('uses the saved template and attaches the Word file when Google cannot be reached; the file is kept', async () => {
  const env = ENV();
  const deps = { rosterLock: new RosterLock({}, env, {}), fetchImpl: async () => { throw new Error('offline'); } };
  await assert.rejects(makeSponsorInvoice(env, deps, order), /No invoice template/);
  await env.APWA_KV.put('invoice-template', template());
  const { number, attachment, problem } = await makeSponsorInvoice(env, deps, { ...order, luncheonStart: new Date('2027-01-21T19:30:00Z') });
  assert.equal(number, '26/27-04', 'the failed try used no number');
  assert.ok(problem, 'the board is told why there is no PDF');
  assert.equal(attachment.filename, 'APWA Invoice 2026-12-26-04 - A B & Co.docx');
  const text = await textOf(base64UrlDecode(attachment.data));
  assert.match(text, /^Kelly Dustin\n5301 Longley Lane, Bldg H, Suite 116\nReno, NV 89511\n/);
  assert.match(text, /INVOICE # 26\/27-04\nJanuary 2027 Luncheon \(Thursday, January 21, 2027\)\n\$1,250\.00\n/);
  assert.equal((await savedInvoice(env, number)).filename, attachment.filename);
  assert.equal(await savedInvoice(env, '26/27-99'), null);
  assert.equal(await savedInvoice(env, '../x'), null);

  const month = await makeSponsorInvoice(env, deps, { ...order, eventId: 'm202703' });
  assert.match(await textOf(base64UrlDecode(month.attachment.data)), /March 2027 Luncheon \(date to be announced\)/);
});

test('the PDF comes from the scratch document, only when it holds this invoice', async () => {
  const { privateKeyPem } = await pem();
  const env = { ...ENV(), GOOGLE_SA_KEY: JSON.stringify({ client_email: 'sa@x.test', private_key: privateKeyPem }) };
  const calls = [];
  let inDoc = 'INVOICE # 26/27-04';
  const fetchImpl = async (url, init = {}) => {
    calls.push([init.method || 'GET', String(url)]);
    if (/token/.test(url)) return Response.json({ access_token: 'tok', expires_in: 3600 });
    if (/text%2Fplain/.test(url)) return new Response(inDoc);
    if (/application%2Fpdf/.test(url)) return new Response('%PDF');
    return Response.json({ id: 'DOC' });
  };
  const payload = { docx: base64Encode(template()), number: '26/27-04' };
  assert.deepEqual(await convertInvoicePdf(payload, env, { fetchImpl }), { ok: true, pdf: base64Encode(utf8Encode('%PDF')) });
  assert.ok(calls.some(([m, u]) => m === 'PATCH' && u.includes('/upload/drive/v3/files/DOC?')));
  inDoc = 'INVOICE # 26/27-03';
  await assert.rejects(convertInvoicePdf(payload, env, { fetchImpl }), /not of this invoice/);
});

test('each kept invoice is filed in Drive once, and tried again after a failure', async () => {
  const env = { APWA_KV: createMemoryKV(), CHECKIN_URL: 'https://x.test', DRAFT_API_KEY: 'k', SPONSORS_FOLDER_ID: 'F' };
  await env.APWA_KV.put('invoice:26/27-04', utf8Encode('%PDF'), { metadata: { filename: 'a.pdf' } });
  const posts = [];
  let ok = false;
  const deps = { fetchImpl: async (_, init) => { posts.push(JSON.parse(init.body)); return Response.json(ok ? { ok } : { ok, error: 'drive' }); } };
  await assert.rejects(fileInvoices(env, deps), /drive/);
  ok = true;
  assert.equal(await fileInvoices(env, deps), 1);
  assert.deepEqual(posts[1], { op: 'file-invoice', key: 'k', folderId: 'F', year: '2026-27', filename: 'a.pdf', data: 'JVBERg==' });
  assert.equal(await fileInvoices(env, deps), 0);
  assert.equal(utf8Decode((await savedInvoice(env, '26/27-04')).bytes), '%PDF');
  assert.equal(await fileInvoices({ ...env, SPONSORS_FOLDER_ID: '' }, deps), 0);
});

test('the invoice number is added to notes that already say paying by check', async () => {
  const row = SP_HEAD.map(() => '');
  row[SP_C.Company] = 'Acme'; row[SP_C.Status] = 'Confirmed'; row[SP_C.Notes] = 'Paying by check'; row[SP_C['Sponsor ID']] = 'SP-1';
  const env = { SPONSORS_SHEET_ID: 'sponsors' };
  const sheets = createMockSheets({ [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD, row] });
  const lock = new RosterLock({}, env, { sheets });
  for (let i = 0; i < 2; i++) await lock.dispatch('sponsor-status', { sponsorId: 'SP-1', status: 'Confirmed', noteAppend: 'Paying by check; Invoice 26/27-04' });
  assert.equal(sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[1][SP_C.Notes], 'Paying by check; Invoice 26/27-04');
});

async function pem() {
  const { privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
  return { privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${base64Encode(der)}\n-----END PRIVATE KEY-----` };
}
