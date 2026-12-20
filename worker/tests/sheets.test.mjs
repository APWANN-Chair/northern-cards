import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendValues,
  batchClearAndWrite,
  clearTokenCache,
  ensureSheetExists,
  getGoogleAccessToken,
  getValues,
  sheetText,
  updateValues,
} from '../src/sheets.js';
import { base64UrlDecode, utf8Decode, utf8Encode } from '../src/utils.js';
import { generateRsaKeyPair } from './helpers.mjs';

test('sheetText guards formula prefixes while preserving plain text and primitives', () => {
  assert.equal(sheetText('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(sheetText('+17752003912'), "'+17752003912");
  assert.equal(sheetText('-cmd|calc'), "'-cmd|calc");
  assert.equal(sheetText('@import'), "'@import");
  assert.equal(sheetText('Jane Doe'), 'Jane Doe');
  assert.equal(sheetText(42), 42);
  assert.equal(sheetText(true), true);
  assert.equal(sheetText(null), '');
});

test('getGoogleAccessToken mints verifiable RS256 JWT and caches token until expiry', async () => {
  clearTokenCache();
  const { publicKey, privatePem } = await generateRsaKeyPair('sa-1');
  const env = {
    GOOGLE_SA_KEY: JSON.stringify({
      client_email: 'apwa-worker@apwa-nn.iam.gserviceaccount.com',
      private_key: privatePem,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
  };

  let oauthCalls = 0;
  const fetchImpl = async (url, init) => {
    oauthCalls++;
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    const params = new URLSearchParams(init.body);
    assert.equal(params.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const assertion = params.get('assertion');
    const [h, p, s] = assertion.split('.');
    const header = JSON.parse(utf8Decode(base64UrlDecode(h)));
    const claims = JSON.parse(utf8Decode(base64UrlDecode(p)));
    assert.equal(header.alg, 'RS256');
    assert.equal(claims.iss, 'apwa-worker@apwa-nn.iam.gserviceaccount.com');
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets');

    const verified = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      base64UrlDecode(s),
      utf8Encode(`${h}.${p}`),
    );
    assert.equal(verified, true);

    return new Response(JSON.stringify({
      access_token: `ya29.token-${oauthCalls}`,
      expires_in: 3600,
    }), { status: 200 });
  };

  const t0 = 1_780_000_000_000;
  const tok1 = await getGoogleAccessToken(env, { fetchImpl, nowMs: t0 });
  const tok2 = await getGoogleAccessToken(env, { fetchImpl, nowMs: t0 + 120_000 });
  assert.equal(tok1, 'ya29.token-1');
  assert.equal(tok2, 'ya29.token-1');
  assert.equal(oauthCalls, 1);

  // Near expiry (within 60s buffer): mints fresh token
  const tok3 = await getGoogleAccessToken(env, { fetchImpl, nowMs: t0 + 3_550_000 });
  assert.equal(tok3, 'ya29.token-2');
  assert.equal(oauthCalls, 2);
});

test('Sheets v4 helpers authenticate and apply sheetText formula guard on writes', async () => {
  clearTokenCache();
  const { privatePem } = await generateRsaKeyPair('sa-2');
  const env = {
    GOOGLE_SA_KEY: {
      client_email: 'apwa-worker@apwa-nn.iam.gserviceaccount.com',
      private_key: privatePem,
    },
  };

  const requests = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-sheets', expires_in: 3600 }), { status: 200 });
    }
    requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'GET') {
      return new Response(JSON.stringify({ values: [['A', 'B'], ['1', '2']] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const vals = await getValues(env, 'sheet-123', 'Attendees!A:B', { fetchImpl });
  assert.deepEqual(vals, [['A', 'B'], ['1', '2']]);

  await updateValues(env, 'sheet-123', 'Attendees!A2:B2', [['=HYPERLINK("bad")', '+17755551212']], { fetchImpl });
  assert.deepEqual(requests.at(-1).body.values, [["'=HYPERLINK(\"bad\")", "'+17755551212"]]);

  await appendValues(env, 'sheet-123', 'Feedback!A:C', [['-evil', '@test', 'Clean']], { fetchImpl });
  assert.deepEqual(requests.at(-1).body.values, [["'-evil", "'@test", 'Clean']]);

  await batchClearAndWrite(env, 'sheet-123', 'Attendees!A:B', 'Attendees!A1', [['Header'], ['=1+1']], { fetchImpl });
  assert.equal(requests.at(-2).url.endsWith(':clear'), true);
  assert.deepEqual(requests.at(-1).body.values, [['Header'], ["'=1+1"]]);
});

test('ensureSheetExists creates missing sheet via batchUpdate addSheet and writes headerRow once', async () => {
  clearTokenCache();
  const { privatePem } = await generateRsaKeyPair('sa-3');
  const env = {
    GOOGLE_SA_KEY: {
      client_email: 'apwa-worker@apwa-nn.iam.gserviceaccount.com',
      private_key: privatePem,
    },
  };

  let sheetExists = false;
  let headerRows = [];
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-ensure', expires_in: 3600 }), { status: 200 });
    }
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.includes('?fields=sheets.properties')) {
      return new Response(JSON.stringify({
        sheets: sheetExists ? [{ properties: { title: 'Bounced' } }] : [{ properties: { title: 'Members' } }],
      }), { status: 200 });
    }
    if (url.includes(':batchUpdate')) {
      sheetExists = true;
      return new Response(JSON.stringify({ replies: [{}] }), { status: 200 });
    }
    if (init.method === 'PUT' && url.includes('Bounced!A1')) {
      headerRows = JSON.parse(init.body).values;
      return new Response(JSON.stringify({ updatedRows: 1 }), { status: 200 });
    }
    if (init.method === 'GET' && url.includes('Bounced!1%3A1')) {
      return new Response(JSON.stringify({ values: headerRows }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };

  const first = await ensureSheetExists('members', 'Bounced', ['Email', 'Name'], env, { fetchImpl });
  assert.equal(first.created, true);
  assert.equal(calls.some((c) => c.url.includes(':batchUpdate') && c.body.requests[0].addSheet.properties.title === 'Bounced'), true);
  assert.deepEqual(headerRows, [['Email', 'Name']]);

  const countBeforeSecond = calls.length;
  const second = await ensureSheetExists('members', 'Bounced', ['Email', 'Name'], env, { fetchImpl });
  assert.equal(second.created, false);
  assert.equal(calls.slice(countBeforeSecond).some((c) => c.url.includes(':batchUpdate')), false);
  assert.equal(calls.slice(countBeforeSecond).some((c) => c.method === 'PUT'), false);
});
