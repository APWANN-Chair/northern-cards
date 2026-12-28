import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { SHEET_SPONSORS, SP_C, SP_HEAD, sponsorRowKey } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { writeZip } from '../src/invoice.js';
import { RosterLock } from '../src/roster-lock.js';
import { createAndPublishSquareInvoice, handleGetBoardSponsorLogo, luncheonDueDate, shortLuncheon, signLogoToken, verifyLogoToken } from '../src/sponsor-loop.js';
import { companyKey, companyLogoUrl, fileLogos } from '../src/logo-library.js';
import { isPaidTicketOrder } from '../src/square.js';
import { base64Encode, utf8Encode } from '../src/utils.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-sponsors';

function createMemoryR2() {
  const objects = new Map();
  return {
    objects,
    async get(key) {
      if (!objects.has(key)) return null;
      const entry = objects.get(key);
      return {
        key,
        httpMetadata: entry.httpMetadata,
        async arrayBuffer() {
          return entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength);
        },
      };
    },
    async put(key, value, opts = {}) {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
      objects.set(key, { bytes, httpMetadata: opts.httpMetadata || {} });
    },
  };
}

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

test('SP_HEAD preserves first 12 columns and appends Sponsor ID & Invoice ID at end', () => {
  assert.deepEqual(SP_HEAD.slice(0, 12), [
    'Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon',
    'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked',
  ]);
  assert.equal(SP_C['Sponsor ID'], 12);
  assert.equal(SP_C['Invoice ID'], 13);
});

test('signLogoToken and verifyLogoToken verify HMAC signatures and 30-day post-luncheon expiry', async () => {
  const secret = 'logo-secret-123';
  const expMs = 1_780_000_000_000 + 30 * 86400 * 1000;
  const tok = await signLogoToken('SP-a1b2c3d4', 'Acme Civil', 'EVT_1', secret, expMs);

  const ok = await verifyLogoToken(tok, secret, expMs - 1000);
  assert.equal(ok.ok, true);
  assert.equal(ok.sponsorId, 'SP-a1b2c3d4');
  assert.equal(ok.company, 'Acme Civil');
  assert.equal(ok.eventId, 'EVT_1');

  const expired = await verifyLogoToken(tok, secret, expMs);
  assert.equal(expired.ok, false);
  assert.equal(expired.error, 'expired');

  const badSecret = await verifyLogoToken(tok, 'wrong-secret', expMs - 1000);
  assert.equal(badSecret.ok, false);
});

test('POST /api/board/sponsors/confirm supports Square Invoice (excluded from ticket P&L) and Check flows', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('sp-board-1');
  const nowSec = 1_780_000_000;
  const nowMs = nowSec * 1000;

  const acmeRow = [
    '2027-02-01T10:00:00Z', 'Acme Civil', 'Pat Lee', 'pat@acme.com', '+17755550100',
    'Mar Luncheon', 'EVT_MAR', 'Inquiry', '', '', '', '', '', '',
  ];
  const betaRow = [
    '2027-02-02T10:00:00Z', 'Beta Geo', 'Sam Kim', 'sam@beta.com', '',
    'Mar Luncheon', 'EVT_MAR', 'Inquiry', '', '', '', '', 'SP-existing1', '',
  ];

  const sheets = createMockSheets({
    [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD, acmeRow, betaRow],
  });
  const env = {
    APWA_KV: createMemoryKV(),
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    SPONSORS_SHEET_ID: 'sponsors',
    SQUARE_TOKEN: 'sq-tok-test',
    SQUARE_ENV: 'sandbox',
    SPONSOR_BENEFITS: 'Public acknowledgement; Publicity;',
    SPONSOR_FLAT_FEE: '250',
    SPONSOR_CC_EMAIL: 'admin@apwann.org',
    CHECK_MAILING_ADDRESS: 'APWA NN, PO Box 1234, Reno, NV 89501',
    LOGO_TOKEN_SECRET: 'logo-secret-xyz',
    TREASURER_EMAIL: 'treasurer@apwann.org',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const events = [
    { id: 'EVT_MAR', name: 'Mar Luncheon', start: '2027-03-18T11:30:00-07:00' },
  ];

  const squareCalls = [];
  let createdOrder = null;
  const sentEmails = [];
  const fetchImpl = async (url, init) => {
    if (url === `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url.startsWith('https://connect.squareupsandbox.com/v2/')) {
      const path = url.replace('https://connect.squareupsandbox.com/v2', '');
      const body = init?.body ? JSON.parse(init.body) : null;
      squareCalls.push({ path, method: init?.method || 'GET', body });

      if (path === '/locations') {
        return new Response(JSON.stringify({ locations: [{ id: 'LOC_MAIN' }] }), { status: 200 });
      }
      if (path === '/customers/search') {
        return new Response(JSON.stringify({ customers: [] }), { status: 200 });
      }
      if (path === '/customers') {
        return new Response(JSON.stringify({ customer: { id: 'CUST_1' } }), { status: 200 });
      }
      if (path === '/orders') {
        createdOrder = body.order;
        return new Response(JSON.stringify({
          order: { id: 'ORD_SP_1', ...body.order, state: 'OPEN' },
        }), { status: 200 });
      }
      if (path === '/invoices') {
        assert.equal(body.invoice.custom_fields, undefined, 'custom fields need a paid Square plan');
        assert.match(body.invoice.description, /^Monthly APWA Northern Nevada Branch Professional Luncheon Sponsorship\n.*\n\nYour sponsorship includes:\n- Public acknowledgement\n- Publicity\n\n/);
        assert.match(body.invoice.description, /\nPaying by check\? Make it payable to APWA Northern Nevada and mail it to: APWA NN, PO Box 1234/);
        assert.match(body.invoice.description, /\nSponsor ID: SP-[a-f0-9]{8}$/);
        return new Response(JSON.stringify({
          invoice: { id: 'INV_SP_1', version: 0, ...body.invoice },
        }), { status: 200 });
      }
      if (path === '/invoices/INV_SP_1/publish') {
        return new Response(JSON.stringify({
          invoice: {
            id: 'INV_SP_1',
            version: 1,
            status: 'UNPAID',
            public_url: 'https://squareup.com/pay-invoice/INV_SP_1',
          },
        }), { status: 200 });
      }
    }
    return new Response('{}', { status: 404 });
  };

  const handler = createHandler({
    sheets,
    rosterLock,
    fetchImpl,
    events,
    nowMs,
    sendEmail: async (msg) => { sentEmails.push(msg); },
  });

  // Unauthenticated -> 401
  const unauth = await handler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST',
    body: JSON.stringify({}),
  }), env);
  assert.equal(unauth.status, 401);

  const jwt = await signRs256Jwt({
    aud: [AUD],
    iss: `https://${TEAM_DOMAIN}`,
    email: 'chair@apwann.org',
    exp: nowSec + 3600,
  }, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'sp-board-1' });
  const authHeaders = {
    'Cf-Access-Jwt-Assertion': jwt,
    'Content-Type': 'application/json',
  };

  // 1. Square invoicing flow (assigns immutable SP-<8-hex> when missing)
  const sqRes = await handler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      rowKey: sponsorRowKey(acmeRow),
      paymentMethod: 'square',
      dueDate: '2027-03-01',
    }),
  }), env);
  assert.equal(sqRes.status, 200);
  const sqData = await sqRes.json();
  assert.equal(sqData.ok, true);
  assert.match(sqData.sponsorId, /^SP-[a-f0-9]{8}$/);
  assert.equal(sqData.amount, 250);
  assert.equal(sqData.status, 'Confirmed');
  assert.equal(sqData.invoiceId, 'INV_SP_1');
  assert.equal(sqData.publicUrl, 'https://squareup.com/pay-invoice/INV_SP_1');
  assert.match(sqData.logoUploadUrl, /^https:\/\/apwann\.org\/sponsor\/logo\/\?token=/);

  // Verify Square Order carries apwa_sponsor_id + apwa_kind metadata & is excluded from ticket P&L
  assert.equal(createdOrder.metadata.apwa_sponsor_id, sqData.sponsorId);
  assert.equal(createdOrder.metadata.apwa_kind, 'sponsor_invoice');
  assert.equal(createdOrder.line_items[0].base_price_money.amount, 25000);
  assert.equal(isPaidTicketOrder({ ...createdOrder, state: 'COMPLETED' }, new Map()), false);

  // Verify Sheet updated via RosterLock
  const updatedAcme = sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[1];
  assert.equal(updatedAcme[SP_C.Status], 'Confirmed');
  assert.equal(updatedAcme[SP_C.Amount], 250);
  assert.equal(updatedAcme[SP_C['Sponsor ID']], sqData.sponsorId);
  assert.equal(updatedAcme[SP_C['Invoice ID']], 'INV_SP_1');

  // Verify sponsor confirmation email contains Square Invoice link + Logo Upload link
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'pat@acme.com');
  assert.equal(sentEmails[0].replyTo, 'treasurer@apwann.org');
  assert.equal(sentEmails[0].cc, 'admin@apwann.org');
  assert.match(sentEmails[0].text, /https:\/\/squareup\.com\/pay-invoice\/INV_SP_1/);
  assert.match(sentEmails[0].text, /https:\/\/apwann\.org\/sponsor\/logo\/\?token=/);

  // Trying again the same day (the Sheet did not save, say) uses the same Square keys, so no second invoice is made
  const keysOf = (calls) => calls.filter((c) => c.body?.idempotency_key).map((c) => [c.path, c.body.idempotency_key]);
  const firstKeys = keysOf(squareCalls);
  assert.equal(firstKeys.length, 4);
  sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[1] = acmeRow.slice();
  squareCalls.length = 0;
  const retry = await (await handler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ rowKey: sponsorRowKey(acmeRow), paymentMethod: 'square', dueDate: '2027-03-01' }),
  }), env)).json();
  assert.equal(retry.sponsorId, sqData.sponsorId);
  assert.deepEqual(keysOf(squareCalls), firstKeys);
  assert.ok(firstKeys.every(([, k]) => k.length <= 45));
  sentEmails.length = 1;

  // 2. Check flow (preserves existing Sponsor ID, emails CHECK_MAILING_ADDRESS + Logo Upload link)
  const chkRes = await handler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sponsorId: 'SP-existing1',
      paymentMethod: 'check',
      amount: 300,
    }),
  }), env);
  assert.equal(chkRes.status, 200);
  const chkData = await chkRes.json();
  assert.equal(chkData.sponsorId, 'SP-existing1');
  assert.equal(chkData.amount, 300);
  assert.equal(chkData.status, 'Confirmed');

  const updatedBeta = sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[2];
  assert.equal(updatedBeta[SP_C.Status], 'Confirmed');
  assert.equal(updatedBeta[SP_C.Amount], 300);
  assert.equal(updatedBeta[SP_C.Notes], 'Paying by check');
  assert.equal(sentEmails.length, 2);
  assert.match(sentEmails[1].text, /PO Box 1234, Reno, NV 89501/);
  assert.match(sentEmails[1].text, /payable to "APWA Northern Nevada" and mail/);
  assert.equal(sentEmails[1].cc, 'admin@apwann.org');
  assert.match(sentEmails[1].text, /https:\/\/apwann\.org\/sponsor\/logo\/\?token=/);

  // 2b. With the invoice template set up, the filled-in invoice is attached and can be downloaded again
  const invEnv = { ...env, APWA_KV: createMemoryKV(), INVOICE_TEMPLATE_ID: 'TPL' };
  const doc = utf8Encode('<w:p><w:t>{{Sponsor Company}}</w:t></w:p>');
  await invEnv.APWA_KV.put('invoice-template', writeZip([{ name: 'word/document.xml', method: 0, crc: 0, fullSize: doc.length, data: doc }]));
  const invMails = [];
  const invHandler = createHandler({ sheets, fetchImpl, events, nowMs, rosterLock: new RosterLock({}, invEnv, { sheets }), sendEmail: async (m) => { invMails.push(m); } });
  const invRes = await (await invHandler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ sponsorId: 'SP-existing1', paymentMethod: 'check', amount: 300 }),
  }), invEnv)).json();
  assert.match(invRes.invoiceNumber, /^\d\d\/\d\d-\d\d$/);
  assert.match(invMails[0].text, /Your invoice \(\d\d\/\d\d-\d\d\) is attached\./);
  assert.equal(invMails[0].attachments.length, 1);
  const invFile = (n, headers) => invHandler.fetch(new Request('https://apwann.org/api/board/sponsors/invoice?number=' + encodeURIComponent(n), { headers }), invEnv);
  assert.equal((await invFile(invRes.invoiceNumber, {})).status, 401);
  assert.equal((await invFile('26/27-99', authHeaders)).status, 404);
  assert.match((await invFile(invRes.invoiceNumber, authHeaders)).headers.get('Content-Disposition'), /^attachment; filename="APWA Invoice .*Beta Geo\.docx"$/);

  // 2c. Square: the same number and PDF go on the Square invoice; a number Square already has gets -2
  sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[1][SP_C['Invoice ID']] = ''; // the mock reuses INV_SP_1, real invoice IDs are unique
  const numbers = [];
  const attached = [];
  const pdfLock = { async dispatch(op, p) { return op === 'invoice-pdf' ? { ok: true, pdf: 'JVBERg==' } : new RosterLock({}, invEnv, { sheets }).dispatch(op, p); } };
  let attachFails = false;
  const sqHandler = createHandler({ sheets, events, nowMs, rosterLock: pdfLock, sendEmail: async (m) => { invMails.push(m); }, fetchImpl: async (url, init) => {
    if (String(url).endsWith('/attachments')) { attached.push([String(url).split('/v2')[1], init.body.get('file').name, init.body.get('file').type]); return Response.json({}, { status: attachFails ? 500 : 200 }); }
    if (String(url).endsWith('/v2/invoices')) { const n = JSON.parse(init.body).invoice.invoice_number; numbers.push(n); return numbers.length === 1 ? Response.json({ errors: [{ code: 'BAD_REQUEST' }] }, { status: 400 }) : Response.json({ invoice: { id: 'INV_SP_1', version: 0 } }); }
    return fetchImpl(url, init);
  } });
  const sendSquare = async () => (await sqHandler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ sponsorId: 'SP-existing1', paymentMethod: 'square', amount: 300 }),
  }), invEnv)).json();
  const squared = await sendSquare();
  assert.equal(squared.invoiceNumber, invRes.invoiceNumber, 'the sponsor keeps its number');
  assert.deepEqual(numbers, [squared.invoiceNumber, `${squared.invoiceNumber}-2`]);
  assert.equal(attached[0][0], '/invoices/INV_SP_1/attachments');
  assert.match(attached[0][1], /^APWA Invoice .*\.pdf$/);
  assert.equal(attached[0][2], 'application/pdf');
  assert.equal(invMails.at(-1).attachments[0].mimeType, 'application/pdf');
  assert.match(invMails.at(-1).text, /is attached\.[\s\S]*Pay online via Square Invoice: https/);
  attachFails = true;
  // One invoice per sponsor: a second is refused until the Invoice ID is cleared
  const made = numbers.length;  const second = await sendSquare();
  assert.deepEqual([second.ok, second.error, numbers.length], [false, 'already_invoiced', made]);
  sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[2][SP_C['Invoice ID']] = '';
  assert.equal((await sendSquare()).ok, true, 'still sent when Square refuses the PDF');
  sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[2][SP_C['Invoice ID']] = '';

  // A company that sponsored before is told its logo is on file, and can still send another
  await env.APWA_KV.put('logo:beta-geo-sp-old', VALID_PNG, { metadata: { company: 'Beta Geo, Inc.', at: 5 } });
  const mailsBefore = sentEmails.length;
  const again = await (await handler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ sponsorId: 'SP-existing1', paymentMethod: 'check', amount: 425 }),
  }), env)).json();
  assert.equal(again.logo, 'https://apwann.org/api/public/logos/beta-geo-sp-old.png?v=5');
  assert.match(sentEmails.at(-1).text, /logo we have on file:\nhttps:\/\/apwann\.org\/api\/public\/logos\/beta-geo-sp-old\.png\?v=5\n\nTo use a different one, upload it here[^\n]*\nhttps:.*token=/);
  sentEmails.length = mailsBefore;
  await env.APWA_KV.delete('logo:beta-geo-sp-old');
  sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[2][SP_C.Logo] = '';

  // 3. No logo storage set up: still confirms and saves the amount, and asks for the logo by email
  const noLogo = await handler.fetch(new Request('https://apwann.org/api/board/sponsors/confirm', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ sponsorId: 'SP-existing1', paymentMethod: 'check', amount: 425 }),
  }), { ...env, LOGO_TOKEN_SECRET: '' });
  assert.equal(noLogo.status, 200);
  assert.equal((await noLogo.json()).logoUploadUrl, '');
  assert.equal(sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[2][SP_C.Amount], 425);
  assert.match(sentEmails[2].text, /reply to this email with your company logo/);
  assert.match(sentEmails[2].text, /\nThank you to Beta Geo for sponsoring the APWA Northern Nevada Mar Luncheon!\n/);
  assert.equal(shortLuncheon('APWA Northern Nevada January 2027 Luncheon (Thu, Jan 21)'), 'January 2027 Luncheon (Thu, Jan 21)');
  assert.equal(sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[2][SP_C.Notes].match(/Paying by check/g).length, 1, 'confirming again does not repeat the note');
  assert.doesNotMatch(sentEmails[2].text, /token=/);
});

test('a Square invoice is due on the luncheon date once it is known', () => {
  const events = [{ id: 'JAN', start: '2027-01-21T19:30:00Z' }, { id: 'MAR', start: '2027-03-18T17:30:00-07:00' }, { id: 'X' }];
  const now = Date.parse('2027-01-02T18:00:00Z');
  assert.equal(luncheonDueDate(events, 'JAN', now), '2027-01-21');
  assert.equal(luncheonDueDate(events, 'MAR', now), '2027-03-18', 'Pacific date, not UTC');
  assert.equal(luncheonDueDate(events, 'm202703', now), '2027-03-18');
  assert.equal(luncheonDueDate(events, 'm202705', now), '');
  assert.equal(luncheonDueDate(events, '', now), '');
  assert.equal(luncheonDueDate(events, 'JAN', Date.parse('2027-01-23T18:00:00Z')), '', 'over');
});

test('GET & POST /api/public/sponsor/logo validate token & PNG magic bytes <=200KB, store in KV, serve publicly, and update Sheet via RosterLock', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`sponsors!${SHEET_SPONSORS}`]: [
      SP_HEAD,
      [
        '2027-02-01T10:00:00Z', 'Acme Civil & Eng', 'Pat Lee', 'pat@acme.com', '',
        'Mar Luncheon', 'EVT_MAR', 'Confirmed', 250, '', '', '', 'SP-logo99', 'INV_1',
      ],
    ],
  });
  const env = {
    APWA_KV: kv,
    SPONSORS_SHEET_ID: 'sponsors',
    LOGO_TOKEN_SECRET: 'logo-secret-upload',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const nowMs = 1_780_000_000_000;
  const handler = createHandler({ sheets, rosterLock, nowMs });

  const token = await signLogoToken('SP-logo99', 'Acme Civil & Eng', 'EVT_MAR', env.LOGO_TOKEN_SECRET, nowMs + 86400_000);

  // GET returns sponsor metadata
  const getRes = await handler.fetch(
    new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`),
    env,
  );
  assert.equal(getRes.status, 200);
  assert.deepEqual(await getRes.json(), {
    ok: true,
    company: 'Acme Civil & Eng',
    eventId: 'EVT_MAR',
    sponsorId: 'SP-logo99',
  });

  // Reject SVG payload with 400
  const svgRes = await handler.fetch(new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/svg+xml' },
    body: utf8Encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  }), env);
  assert.equal(svgRes.status, 400);
  assert.equal(kv.store.size, 0);

  // Reject JPEG payload with 400 (strictly PNG only!)
  const jpgRes = await handler.fetch(new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: VALID_JPEG,
  }), env);
  assert.equal(jpgRes.status, 400);
  assert.equal(kv.store.size, 0);

  // Reject > 200 KB PNG with 400
  const bigPng = new Uint8Array(200 * 1024 + 1);
  bigPng.set(VALID_PNG, 0);
  const bigRes = await handler.fetch(new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: bigPng,
  }), env);
  assert.equal(bigRes.status, 400);
  assert.equal(kv.store.size, 0);

  // Valid raw ArrayBuffer PNG <= 200 KB -> stored, Sheet Logo column updated
  const okRawRes = await handler.fetch(new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: VALID_PNG,
  }), env);
  assert.equal(okRawRes.status, 200);
  const okRaw = await okRawRes.json();
  assert.equal(okRaw.ok, true);
  assert.equal(okRaw.logoUrl, 'https://apwann.org/api/public/logos/acme-civil-eng-sp-logo99.png?v=' + nowMs.toString(36));
  assert.equal(sheets.sheets.get(`sponsors!${SHEET_SPONSORS}`)[1][SP_C.Logo], okRaw.logoUrl);
  assert.equal(await companyLogoUrl(env, 'Acme Civil & Eng, LLC'), okRaw.logoUrl, 'found again for the next sponsorship');

  // The saved address shows the picture, without signing in; other names are not found
  const img = await handler.fetch(new Request(okRaw.logoUrl), env);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Array.from(new Uint8Array(await img.arrayBuffer())), Array.from(VALID_PNG));
  for (const p of ['nope.png', 'a%2Fb.png', 'acme-civil-eng-sp-logo99']) {
    assert.equal((await handler.fetch(new Request('https://apwann.org/api/public/logos/' + p), env)).status, 404, p);
  }

  // The original is kept for the board to download; without one the board's copy is given
  const slug = 'acme-civil-eng-sp-logo99';
  const got = async () => { const r = await handleGetBoardSponsorLogo(new URL('https://x.test/?slug=' + slug), env); return [r.headers.get('Content-Disposition'), r.headers.get('Content-Type'), new Uint8Array(await r.arrayBuffer()).length]; };
  assert.deepEqual(await got(), [`attachment; filename="${slug}.png"`, 'application/octet-stream', VALID_PNG.length]);
  const original = (name, body, t = token) => handler.fetch(new Request(`https://apwann.org/api/public/sponsor/logo/original?token=${encodeURIComponent(t)}&name=${name}`, { method: 'POST', body }), env);
  assert.equal((await original('Big%20Logo.SVG', '<svg/>', 'bad.token')).status, 401);
  assert.equal((await original('run.html', '<b>')).status, 400);
  assert.equal((await original('big.png', new Uint8Array(10_000_001))).status, 400);
  assert.equal((await original('Big%20Logo.SVG', '<svg/>')).status, 200);
  assert.deepEqual(await got(), [`attachment; filename="${slug}.svg"`, 'application/octet-stream', 6]);
  assert.equal((await handleGetBoardSponsorLogo(new URL('https://x.test/?slug=nope'), env)).status, 404);

  // Valid base64 JSON PNG also accepted
  const okJsonRes = await handler.fetch(new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pngBase64: `data:image/png;base64,${base64Encode(VALID_PNG)}` }),
  }), env);
  assert.equal(okJsonRes.status, 200);

  // Expired token -> 401
  const expiredHandler = createHandler({ sheets, rosterLock, nowMs: nowMs + 86400_000 });
  const expRes = await expiredHandler.fetch(
    new Request(`https://apwann.org/api/public/sponsor/logo?token=${encodeURIComponent(token)}`),
    env,
  );
  assert.equal(expRes.status, 401);
});

test('GET /api/board/sponsors includes r2PublicBase and flatFee with defaults', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('sp-get-1');
  const nowSec = 1_780_000_000;
  const sheets = createMockSheets({
    [`sponsors!${SHEET_SPONSORS}`]: [
      SP_HEAD,
      [
        '2027-02-01T10:00:00Z', 'Acme Civil', 'Pat Lee', 'pat@acme.com', '',
        'Mar Luncheon', 'EVT_MAR', 'Confirmed', 500, 'logos/acme-sp-1.png', '', '', 'SP-1', 'INV-1',
      ],
    ],
  });
  const fetchImpl = async (url) => {
    if (url === `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const handler = createHandler({ sheets, fetchImpl, nowMs: nowSec * 1000 });
  const jwt = await signRs256Jwt({
    aud: [AUD],
    iss: `https://${TEAM_DOMAIN}`,
    email: 'chair@apwann.org',
    exp: nowSec + 3600,
  }, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'sp-get-1' });

  const configuredRes = await handler.fetch(
    new Request('https://apwann.org/api/board/sponsors', {
      headers: { 'Cf-Access-Jwt-Assertion': jwt },
    }),
    {
      ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      ACCESS_AUD: AUD,
      SPONSORS_SHEET_ID: 'sponsors',
      R2_PUBLIC_BASE: ' https://assets.apwann.org ',
      SPONSOR_FLAT_FEE: '500',
    },
  );
  assert.equal(configuredRes.status, 200);
  const configured = await configuredRes.json();
  assert.equal(configured.r2PublicBase, 'https://assets.apwann.org');
  assert.equal(configured.flatFee, 500);
  assert.equal(configured.sponsors.length, 1);

  const defaultRes = await handler.fetch(
    new Request('https://apwann.org/api/board/sponsors', {
      headers: { 'Cf-Access-Jwt-Assertion': jwt },
    }),
    {
      ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      ACCESS_AUD: AUD,
      SPONSORS_SHEET_ID: 'sponsors',
    },
  );
  assert.equal(defaultRes.status, 200);
  const defaults = await defaultRes.json();
  assert.equal(defaults.r2PublicBase, '');
  assert.equal(defaults.flatFee, 400);
});

test('a returning company gets its newest logo when confirmed; a new company and a typed label are left alone', async () => {
  assert.equal(companyKey('Acme Civil, Inc.'), companyKey("'ACME civil"));
  assert.equal(companyKey('Smith & Co.'), companyKey('Smith and Company'));
  assert.notEqual(companyKey('Acme Civil'), companyKey('Acme'));
  assert.equal(companyKey('Inc'), 'inc');

  const row = (company, id, logo = '') => ['2027-05-01', company, '', 'x@y.test', '', 'May', 'EVT_MAY', 'Inquiry', '', logo, '', '', id, ''];
  const sheets = createMockSheets({ [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD, row('Acme Civil Inc', 'S1'), row('Newcomer', 'S2'), row('Acme Civil', 'S3', 'Received by email'), row('Acme Civil', 'S4')] });
  const env = { APWA_KV: createMemoryKV(), SPONSORS_SHEET_ID: 'sponsors' };
  assert.equal(await companyLogoUrl(env, 'Acme Civil'), '');
  await env.APWA_KV.put('logo:acme-old', VALID_PNG, { metadata: { company: 'Acme Civil', at: 1000 } });
  await env.APWA_KV.put('logo:acme-new', VALID_PNG, { metadata: { company: 'ACME Civil', at: 2000 } });
  await env.APWA_KV.put('logo:nobody', VALID_PNG);
  const lock = new RosterLock({}, env, { sheets });
  const set = (sponsorId, o) => lock.dispatch('sponsor-status', { sponsorId, ...o });
  const url = 'https://apwann.org/api/public/logos/acme-new.png?v=' + (2000).toString(36);
  assert.equal((await set('S1', { amount: 400 })).logo, '', 'not before it is confirmed');
  assert.equal((await set('S1', { status: 'Confirmed' })).logo, url);
  assert.equal((await set('S2', { status: 'Confirmed' })).logo, '');
  assert.equal((await set('S3', { status: 'Paid' })).logo, 'Received by email');
  assert.equal((await set('S4', { status: 'Confirmed', logo: '' })).logo, '', 'a cleared logo stays cleared');
});

test('uploads are copied to Drive once: the original when there is one, again after a replacement, and after a failure', async () => {
  const env = { APWA_KV: createMemoryKV(), CHECKIN_URL: 'https://x.test', DRAFT_API_KEY: 'k', SPONSORS_FOLDER_ID: 'F' };
  const at = Date.parse('2027-01-05T20:00:00Z');
  await env.APWA_KV.put('logo:a-1', VALID_PNG, { metadata: { company: 'A/B "Eng" & Co.', at } });
  await env.APWA_KV.put('logo-original:a-1', utf8Encode('<svg/>'), { metadata: { ext: 'svg', company: 'A/B "Eng" & Co.', at } });
  await env.APWA_KV.put('logo:b-1', VALID_PNG, { metadata: { company: 'Beta', at } });
  await env.APWA_KV.put('logo:old-test', VALID_PNG);
  const posts = [];
  let ok = false;
  const deps = { fetchImpl: async (_, init) => { posts.push(JSON.parse(init.body)); return Response.json(ok ? { ok } : { ok, error: 'drive' }); } };
  await assert.rejects(fileLogos(env, deps), /drive/);
  ok = true;
  posts.length = 0;
  assert.deepEqual([await fileLogos(env, deps), await fileLogos(env, deps), await fileLogos(env, deps)], [1, 1, 0]);
  assert.deepEqual(posts[0], { op: 'file-logo', key: 'k', folderId: 'F', filename: 'A B Eng & Co. 2027-01-05.svg', data: base64Encode(utf8Encode('<svg/>')) });
  assert.equal(posts[1].filename, 'Beta 2027-01-05.png');
  await env.APWA_KV.put('logo:b-1', VALID_PNG, { metadata: { company: 'Beta', at: at + 86400_000 } });
  assert.equal(await fileLogos(env, deps), 1);
  assert.equal(posts[2].filename, 'Beta 2027-01-06.png');
  assert.equal(await fileLogos({ ...env, DRAFT_API_KEY: '' }, deps), 0);
});

test('invoicing again the same day after the first invoice was cancelled in Square makes a new one; a plain retry does not', async () => {
  const replay = new Map(), status = new Map();
  let made = 0;
  const fetchImpl = async (url, init) => {
    const path = url.split('/v2')[1], body = init?.body ? JSON.parse(init.body) : null, ok = (x) => new Response(JSON.stringify(x), { status: 200 });
    if (path === '/locations') return ok({ locations: [{ id: 'L' }] });
    if (path === '/customers/search') return ok({ customers: [{ id: 'C' }] });
    if (!body) return ok({ invoice: { id: path.split('/')[2], status: status.get(path.split('/')[2]) } });
    if (!replay.has(body.idempotency_key)) {
      if (path === '/orders') replay.set(body.idempotency_key, { order: { id: 'O' + ++made } });
      else if (path === '/invoices') { const id = 'I_' + body.invoice.order_id; status.set(id, 'DRAFT'); replay.set(body.idempotency_key, { invoice: { id, version: 0, status: 'DRAFT' } }); }
      else { const id = path.split('/')[2]; status.set(id, 'UNPAID'); replay.set(body.idempotency_key, { invoice: { id, status: 'UNPAID', public_url: 'https://pay.test/' + id } }); }
    }
    return ok(replay.get(body.idempotency_key));
  };
  const send = () => createAndPublishSquareInvoice({ SQUARE_TOKEN: 't' }, { sponsorId: 'SP-1', company: 'Acme', contact: 'Pat', email: 'p@example.test', luncheon: 'Mar Luncheon', amountDollars: 250, dueDate: '2027-03-01', day: '2027-02-01' }, { fetchImpl });
  assert.equal((await send()).invoiceId, 'I_O1');
  assert.equal((await send()).invoiceId, 'I_O1');
  status.set('I_O1', 'CANCELED');
  assert.deepEqual([(await send()).publicUrl, (await send()).publicUrl], ['https://pay.test/I_O2', 'https://pay.test/I_O2']);
  assert.equal(made, 2);
});
