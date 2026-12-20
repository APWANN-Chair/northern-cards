import assert from 'node:assert/strict';
import test from 'node:test';
import { MB_HEAD, SHEET_MEMBERS, SHEET_SIGNUPS, SU_HEAD } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { signUnsubToken, verifyUnsubToken } from '../src/unsubscribe.js';
import { createMockSheets } from './helpers.mjs';

test('signUnsubToken and verifyUnsubToken validate HMAC-SHA256 signatures and reject tampering', async () => {
  const secret = 'test-unsub-secret-key';
  const token = await signUnsubToken('  Alice.Member@NV.gov ', secret);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

  const ok = await verifyUnsubToken(token, secret);
  assert.deepEqual(ok, { ok: true, email: 'alice.member@nv.gov' });

  // Tamper signature
  const [payloadPart, sigPart] = token.split('.');
  const flipped = (sigPart[0] === 'A' ? 'B' : 'A') + sigPart.slice(1);
  const badSig = await verifyUnsubToken(`${payloadPart}.${flipped}`, secret);
  assert.equal(badSig.ok, false);

  // Wrong secret
  const wrongSecret = await verifyUnsubToken(token, 'other-secret');
  assert.equal(wrongSecret.ok, false);

  // Malformed token
  assert.equal((await verifyUnsubToken('not-a-token', secret)).ok, false);
});

test('GET /api/public/unsubscribe leaves Members untouched (scanner-safe) and POST removes member & logs Leave/Done', async () => {
  const secret = 'unsub-secret-123';
  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [
      MB_HEAD,
      ['Alice Engineer', 'alice@nv.gov'],
      ['Bob Builder', 'bob@city.gov'],
    ],
    [`members!${SHEET_SIGNUPS}`]: [SU_HEAD],
  });
  const env = {
    MEMBERS_SHEET_ID: 'members',
    UNSUB_SECRET: secret,
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const handler = createHandler({ sheets, rosterLock, nowMs: Date.parse('2027-02-01T18:00:00Z') });

  const token = await signUnsubToken('alice@nv.gov', secret);

  // 1. GET link-scanner prefetch -> returns 200 HTML form, NEVER removes anyone!
  const getRes = await handler.fetch(
    new Request(`https://apwann.org/api/public/unsubscribe?token=${encodeURIComponent(token)}`),
    env,
  );
  assert.equal(getRes.status, 200);
  assert.match(getRes.headers.get('Content-Type'), /text\/html/i);
  const html = await getRes.text();
  assert.equal(html.includes('<form method="POST"'), true);
  assert.equal(html.includes('alice@nv.gov'), true);
  assert.equal(sheets.sheets.get(`members!${SHEET_MEMBERS}`).length, 3);
  assert.equal(sheets.sheets.get(`members!${SHEET_SIGNUPS}`).length, 1);

  // 2. Tampered token rejected with 400 on GET and POST
  const badGet = await handler.fetch(
    new Request('https://apwann.org/api/public/unsubscribe?token=ZmFrZQ.YmFk'),
    env,
  );
  assert.equal(badGet.status, 400);

  const badPost = await handler.fetch(
    new Request('https://apwann.org/api/public/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'token=ZmFrZQ.YmFk',
    }),
    env,
  );
  assert.equal(badPost.status, 400);
  assert.equal(sheets.sheets.get(`members!${SHEET_MEMBERS}`).length, 3);

  // 3. POST form submission removes Alice from Members and logs Leave / Done to Sign-ups
  const postFormRes = await handler.fetch(
    new Request('https://apwann.org/api/public/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    }),
    env,
  );
  assert.equal(postFormRes.status, 200);
  const postJson = await postFormRes.json();
  assert.equal(postJson.ok, true);
  assert.equal(postJson.email, 'alice@nv.gov');
  assert.equal(postJson.removed, 1);

  const remainingMembers = sheets.sheets.get(`members!${SHEET_MEMBERS}`);
  assert.deepEqual(remainingMembers, [
    MB_HEAD,
    ['Bob Builder', 'bob@city.gov'],
  ]);

  const suRows = sheets.sheets.get(`members!${SHEET_SIGNUPS}`);
  assert.equal(suRows.length, 2);
  assert.deepEqual(suRows[1], [
    'alice@nv.gov',
    'Alice Engineer',
    '',
    'Leave',
    'Done',
    '2027-02-01T18:00:00.000Z',
    '2027-02-01T18:00:00.000Z',
    '',
  ]);

  // 4. RFC 8058 One-Click POST (token in query, body List-Unsubscribe=One-Click)
  const bobToken = await signUnsubToken('bob@city.gov', secret);
  const oneClickRes = await handler.fetch(
    new Request(`https://apwann.org/api/public/unsubscribe?token=${encodeURIComponent(bobToken)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    }),
    env,
  );
  assert.equal(oneClickRes.status, 200);
  assert.equal(sheets.sheets.get(`members!${SHEET_MEMBERS}`).length, 1);
  assert.equal(sheets.sheets.get(`members!${SHEET_SIGNUPS}`).length, 3);
  assert.equal(sheets.sheets.get(`members!${SHEET_SIGNUPS}`)[2][0], 'bob@city.gov');
  assert.equal(sheets.sheets.get(`members!${SHEET_SIGNUPS}`)[2][3], 'Leave');
  assert.equal(sheets.sheets.get(`members!${SHEET_SIGNUPS}`)[2][4], 'Done');
});
