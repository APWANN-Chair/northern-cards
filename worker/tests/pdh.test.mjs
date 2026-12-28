import assert from 'node:assert/strict';
import test from 'node:test';
import { PDH_HEAD, SHEET_PDH_INDEX } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { signPdhToken, verifyPdhToken } from '../src/pdh.js';
import { clearTokenCache, fetchDriveFileBytes } from '../src/sheets.js';
import { base64UrlDecode, utf8Decode, utf8Encode } from '../src/utils.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair } from './helpers.mjs';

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

test('fetchDriveFileBytes requests drive.readonly scope and streams private Drive file bytes', async () => {
  clearTokenCache();
  const { publicKey, privatePem } = await generateRsaKeyPair('sa-drive-1');
  const env = {
    GOOGLE_SA_KEY: JSON.stringify({
      client_email: 'apwa-drive@apwa-nn.iam.gserviceaccount.com',
      private_key: privatePem,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
  };

  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, method: init?.method, headers: init?.headers });
    if (url === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(init.body);
      const [h, p, s] = params.get('assertion').split('.');
      const claims = JSON.parse(utf8Decode(base64UrlDecode(p)));
      assert.match(claims.scope, /https:\/\/www\.googleapis\.com\/auth\/spreadsheets/);
      assert.match(claims.scope, /https:\/\/www\.googleapis\.com\/auth\/drive\.readonly/);
      const okSig = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, base64UrlDecode(s), utf8Encode(`${h}.${p}`));
      assert.equal(okSig, true);
      return new Response(JSON.stringify({ access_token: 'drive-tok-1', expires_in: 3600 }), { status: 200 });
    }
    if (url === 'https://www.googleapis.com/drive/v3/files/drv_file_99%2F1?alt=media') {
      assert.equal(init.headers.Authorization, 'Bearer drive-tok-1');
      return new Response(pdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
    }
    return new Response('not found', { status: 404 });
  };

  const bytes = await fetchDriveFileBytes('drv_file_99/1', env, { fetchImpl, nowMs: 1_780_000_000_000 });
  assert.deepEqual(Array.from(bytes), Array.from(pdfBytes));
  assert.equal(seen.length, 2);

  await assert.rejects(
    () => fetchDriveFileBytes('missing-id', env, { fetchImpl, nowMs: 1_780_000_000_000 }),
    /Drive API error \(404\)/,
  );
});

test('signPdhToken and verifyPdhToken enforce HMAC integrity and 15-minute expiry', async () => {
  const secret = 'pdh-secret-xyz';
  const t0 = 1_780_000_000_000;
  const tok = await signPdhToken('  Alex.Eng@NV.GOV ', secret, t0);

  const ok = await verifyPdhToken(tok, secret, t0 + 14 * 60 * 1000);
  assert.equal(ok.ok, true);
  assert.equal(ok.email, 'alex.eng@nv.gov');

  const expired = await verifyPdhToken(tok, secret, t0 + 15 * 60 * 1000);
  assert.equal(expired.ok, false);
  assert.equal(expired.error, 'expired');

  const [payload, sig] = tok.split('.');
  const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
  const badSig = await verifyPdhToken(`${payload}.${tamperedSig}`, secret, t0 + 1000);
  assert.equal(badSig.ok, false);
  assert.equal(badSig.error, 'invalid_signature');

  const wrongSecret = await verifyPdhToken(tok, 'other-secret', t0 + 1000);
  assert.equal(wrongSecret.ok, false);
});

test('POST /api/public/pdh enforces guards, never enumerates emails, and sends 15-min magic link when certs exist', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`checkin!${SHEET_PDH_INDEX}`]: [
      PDH_HEAD,
      ['CERT-2027-01', 'alex@nv.gov', 'Alex Engineer', 'Jan Luncheon', '2027-01-21', 'Pavement Rehab', '1.0', 'drv-01', '2027-01-22T10:00:00Z'],
    ],
  });
  const env = {
    APWA_KV: kv,
    CHECKIN_SHEET_ID: 'checkin',
    PDH_TOKEN_SECRET: 'pdh-secret-123',
    TURNSTILE_SECRET: 'ts-secret',
  };

  let tsPass = true;
  const fetchImpl = async (url) => {
    if (url.includes('turnstile')) {
      return new Response(JSON.stringify({ success: tsPass }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const sentEmails = [];
  const handler = createHandler({
    sheets,
    fetchImpl,
    ipLimit: 4,
    emailLimit: 3,
    nowMs: 1_780_000_000_000,
    sendEmail: async (msg) => { sentEmails.push(msg); },
  });

  // Honeypot -> silent 200, no email
  const botRes = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.1.1.1' },
    body: JSON.stringify({ email: 'alex@nv.gov', website: 'spam', el: 5000, ts: 'tok' }),
  }), env);
  assert.equal(botRes.status, 200);
  assert.equal(sentEmails.length, 0);

  // Too fast -> silent 200, no email
  const fastRes = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.1.1.1' },
    body: JSON.stringify({ email: 'alex@nv.gov', el: 1000, ts: 'tok' }),
  }), env);
  assert.equal(fastRes.status, 200);
  assert.equal(sentEmails.length, 0);

  // Turnstile fail -> 403
  tsPass = false;
  const failTs = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.1.1.1' },
    body: JSON.stringify({ email: 'alex@nv.gov', el: 3000, ts: 'bad' }),
  }), env);
  assert.equal(failTs.status, 403);
  tsPass = true;

  // Non-matching email -> still 200 { ok: true }, NO email sent (anti-enumeration)
  const missRes = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '2.2.2.2' },
    body: JSON.stringify({ email: 'nobody@nv.gov', el: 3000, ts: 'ok' }),
  }), env);
  assert.equal(missRes.status, 200);
  assert.deepEqual(await missRes.json(), { ok: true });
  assert.equal(sentEmails.length, 0);

  // Matching email -> 200 { ok: true } AND magic link email sent
  const hitRes = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '3.3.3.3' },
    body: JSON.stringify({ email: 'Alex@NV.gov', el: 3500, ts: 'ok' }),
  }), env);
  assert.equal(hitRes.status, 200);
  assert.deepEqual(await hitRes.json(), { ok: true });
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'alex@nv.gov');
  const linkMatch = /https:\/\/apwann\.org\/pdh\/\?token=([^\s]+)/.exec(sentEmails[0].text);
  assert.ok(linkMatch, 'expected magic link in email body');
  const verified = await verifyPdhToken(decodeURIComponent(linkMatch[1]), env.PDH_TOKEN_SECRET, 1_780_000_010_000);
  assert.equal(verified.ok, true);
  assert.equal(verified.email, 'alex@nv.gov');

  // Rate limit exceeded -> 429
  for (let i = 0; i < 4; i++) {
    await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '4.4.4.4' },
      body: JSON.stringify({ email: `u${i}@nv.gov`, el: 3000, ts: 'ok' }),
    }), env);
  }
  const limited = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '4.4.4.4' },
    body: JSON.stringify({ email: 'u5@nv.gov', el: 3000, ts: 'ok' }),
  }), env);
  assert.equal(limited.status, 429);
});

test('POST /api/public/pdh says so, for every address, when the secret or email sending is missing', async () => {
  const sheets = createMockSheets({
    [`checkin!${SHEET_PDH_INDEX}`]: [
      PDH_HEAD,
      ['CERT-2027-01', 'alex@nv.gov', 'Alex Engineer', 'Jan Luncheon', '2027-01-21', 'Pavement Rehab', '1.0', 'drv-01', '2027-01-22T10:00:00Z'],
    ],
  });
  const fetchImpl = async () => new Response(JSON.stringify({ success: true }), { status: 200 });
  const sent = [];
  const ask = (email, env, deps) => createHandler({ sheets, fetchImpl, nowMs: 1_780_000_000_000, ...deps })
    .fetch(new Request('https://apwann.org/api/public/pdh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.5.5.5' },
      body: JSON.stringify({ email, el: 3000, ts: 'ok' }),
    }), { APWA_KV: createMemoryKV(), CHECKIN_SHEET_ID: 'checkin', TURNSTILE_SECRET: 'ts-secret', ...env });

  for (const email of ['alex@nv.gov', 'nobody@nv.gov']) {
    const noSecret = await ask(email, {}, { sendEmail: async (msg) => { sent.push(msg); } });
    assert.equal(noSecret.status, 503);
    assert.deepEqual(await noSecret.json(), { ok: false, error: 'pdh_unconfigured' });

    const noSender = await ask(email, { PDH_TOKEN_SECRET: 'pdh-secret-123' });
    assert.equal(noSender.status, 503);
    assert.deepEqual(await noSender.json(), { ok: false, error: 'pdh_unconfigured' });
  }
  assert.equal(sent.length, 0);
});

test('GET /api/public/pdh/lookup & /pdf group by year, block IDOR (403), and cache PDF strictly by driveFileId in R2', async () => {
  const r2 = createMemoryR2();
  const sheets = createMockSheets({
    [`checkin!${SHEET_PDH_INDEX}`]: [
      PDH_HEAD,
      ['CERT-2026-01', 'alex@nv.gov', 'Alex Engineer', 'Nov Luncheon', '2026-11-19', 'Stormwater', '1.0', 'drv-2026-a', '2026-11-20T10:00:00Z'],
      ['CERT-2027-01', 'alex@nv.gov', 'Alex Engineer', 'Jan Luncheon', '2027-01-21', 'Pavement Rehab', '1.5', 'drv-shared-pdf', '2027-01-22T10:00:00Z'],
      ['CERT-2027-02', 'other@nv.gov', 'Other Person', 'Jan Luncheon', '2027-01-21', 'Pavement Rehab', '1.5', 'drv-other-pdf', '2027-01-22T10:00:00Z'],
    ],
  });
  const env = {
    APWA_R2: r2,
    CHECKIN_SHEET_ID: 'checkin',
    PDH_TOKEN_SECRET: 'pdh-secret-lookup',
  };

  let driveCalls = 0;
  const fakePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const nowMs = 1_780_000_000_000;
  const handler = createHandler({
    sheets,
    nowMs,
    fetchDriveFileBytes: async (fileId) => {
      driveCalls++;
      assert.equal(fileId, 'drv-shared-pdf');
      return fakePdf;
    },
  });

  const alexToken = await signPdhToken('alex@nv.gov', env.PDH_TOKEN_SECRET, nowMs);

  // Lookup groups years descending and includes pdfUrl links
  const lookupRes = await handler.fetch(
    new Request(`https://apwann.org/api/public/pdh/lookup?token=${encodeURIComponent(alexToken)}`),
    env,
  );
  assert.equal(lookupRes.status, 200);
  assert.equal(lookupRes.headers.get('Cache-Control'), 'private, no-store');
  const lookup = await lookupRes.json();
  assert.equal(lookup.ok, true);
  assert.equal(lookup.email, 'alex@nv.gov');
  assert.equal(lookup.totalPdh, 2.5);
  assert.equal(lookup.years.length, 2);
  assert.equal(lookup.years[0].year, '2027');
  assert.equal(lookup.years[0].totalPdh, 1.5);
  assert.equal(lookup.years[1].year, '2026');
  assert.equal(lookup.years[1].totalPdh, 1);
  assert.equal(lookup.years[0].certificates[0].certId, 'CERT-2027-01');
  assert.match(lookup.years[0].certificates[0].pdfUrl, /^\/api\/public\/pdh\/pdf\?token=.*&cert=CERT-2027-01$/);

  // Strict IDOR block: Alex requesting Other Person's CERT-2027-02 -> 403, 0 Drive calls, 0 R2 writes
  const idorRes = await handler.fetch(
    new Request(`https://apwann.org/api/public/pdh/pdf?token=${encodeURIComponent(alexToken)}&cert=CERT-2027-02`),
    env,
  );
  assert.equal(idorRes.status, 403);
  assert.equal(driveCalls, 0);
  assert.equal(r2.objects.size, 0);

  // Unknown cert -> 404
  const missingRes = await handler.fetch(
    new Request(`https://apwann.org/api/public/pdh/pdf?token=${encodeURIComponent(alexToken)}&cert=CERT-NOPE`),
    env,
  );
  assert.equal(missingRes.status, 404);

  // Cache miss: streams from Drive and caches in R2 strictly under pdh-pdf/${driveFileId}.pdf
  const pdfRes1 = await handler.fetch(
    new Request(`https://apwann.org${lookup.years[0].certificates[0].pdfUrl}`),
    env,
  );
  assert.equal(pdfRes1.status, 200);
  assert.equal(pdfRes1.headers.get('Content-Type'), 'application/pdf');
  assert.equal(pdfRes1.headers.get('Content-Disposition'), 'attachment; filename="CERT-2027-01.pdf"');
  assert.equal(pdfRes1.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(new Uint8Array(await pdfRes1.arrayBuffer()), fakePdf);
  assert.equal(driveCalls, 1);
  assert.equal(r2.objects.has('pdh-pdf/drv-shared-pdf.pdf'), true);
  assert.equal(r2.objects.has('pdh-pdf/CERT-2027-01.pdf'), false);

  // Cache hit: serves from R2 without hitting Drive again
  const pdfRes2 = await handler.fetch(
    new Request(`https://apwann.org${lookup.years[0].certificates[0].pdfUrl}`),
    env,
  );
  assert.equal(pdfRes2.status, 200);
  assert.deepEqual(new Uint8Array(await pdfRes2.arrayBuffer()), fakePdf);
  assert.equal(driveCalls, 1);

  // Expired token -> 401
  const expiredHandler = createHandler({ sheets, nowMs: nowMs + 16 * 60 * 1000 });
  const expRes = await expiredHandler.fetch(
    new Request(`https://apwann.org/api/public/pdh/lookup?token=${encodeURIComponent(alexToken)}`),
    env,
  );
  assert.equal(expRes.status, 401);
});

test('PDF link problems are a readable page in a browser, and JSON otherwise, with the same status codes', async () => {
  const secret = 'pdh-secret-for-tests';
  const now = Date.now();
  const rows = [PDH_HEAD, ['C1', 'ann@x.test', 'Ann', 'Lunch', '2027-01-21', 'Topic', '1', 'drv1', '']];
  const get = async (token, cert, { html = true, drive } = {}) => {
    const sheets = createMockSheets({ [`checkin!${SHEET_PDH_INDEX}`]: rows });
    const handler = createHandler({ nowMs: now, sheets, fetchDriveFileBytes: drive || (async () => new Uint8Array([1])) });
    return handler.fetch(new Request(`https://apwann.org/api/public/pdh/pdf?token=${encodeURIComponent(token)}&cert=${cert}`, { headers: { Accept: html ? 'text/html,*/*' : '*/*' } }), { PDH_TOKEN_SECRET: secret, CHECKIN_SHEET_ID: 'checkin' }, { waitUntil() {} });
  };
  const good = await signPdhToken('ann@x.test', secret, now);
  const old = await signPdhToken('ann@x.test', secret, now - 20 * 60000);
  const other = await signPdhToken('bo@x.test', secret, now);
  const cases = [
    [old, 'C1', {}, 401, /has expired/], ['junk', 'C1', {}, 401, /not valid/], [good, 'C9', {}, 404, /could not find/],
    [other, 'C1', {}, 403, /not valid/], [good, 'C1', { drive: async () => { throw new Error('secret detail'); } }, 502, /could not open/],
    [good, 'C1', { drive: async () => null }, 502, /could not open/],
  ];
  for (const [t, c, o, status, says] of cases) {
    const res = await get(t, c, o), text = await res.text();
    assert.equal(res.status, status);
    assert.match(res.headers.get('Content-Type'), /text\/html/);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.match(text, says);
    assert.match(text, /href="\/pdh\/"/);
    assert.doesNotMatch(text, /secret detail|x\.test/);
    const plain = await get(t, c, { ...o, html: false });
    assert.equal(plain.status, status);
    assert.equal((await plain.json()).ok, false);
  }
  assert.equal((await get(good, 'C1')).headers.get('Content-Type'), 'application/pdf');
});
