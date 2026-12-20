import assert from 'node:assert/strict';
import test from 'node:test';
import { BOUNCED_HEAD, MB_HEAD, SHEET_BOUNCED, SHEET_MEMBERS } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import {
  buildSnsStringToSign,
  clearSnsCertCache,
  extractSpkiFromX509Pem,
  isValidSnsCertUrl,
} from '../src/sns-webhook.js';
import { base64Encode, utf8Encode } from '../src/utils.js';
import { createMockSheets } from './helpers.mjs';

function derLen(len) {
  if (len < 0x80) return Uint8Array.from([len]);
  if (len <= 0xff) return Uint8Array.from([0x81, len]);
  return Uint8Array.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derTlv(tag, content) {
  const body = content instanceof Uint8Array ? content : new Uint8Array(content);
  const len = derLen(body.length);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}

function concatBytes(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Wraps a real WebCrypto RSA SPKI public key inside a valid ASN.1 DER X.509 certificate PEM
 * so tests exercise real `extractSpkiFromX509Pem` + real `crypto.subtle.verify`.
 */
async function makeTestX509CertPem(hash = 'SHA-256', includeV3Version = true) {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash,
    },
    true,
    ['sign', 'verify'],
  );
  const spkiBytes = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));

  // sha256WithRSAEncryption OID 1.2.840.113549.1.1.11 + NULL
  const algId = derTlv(0x30, Uint8Array.from([
    0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b,
    0x05, 0x00,
  ]));
  const version = derTlv(0xa0, derTlv(0x02, [0x02])); // v3
  const serial = derTlv(0x02, [0x01]);
  const rdnName = derTlv(0x30, derTlv(0x31, derTlv(0x30, concatBytes(
    derTlv(0x06, [0x55, 0x04, 0x03]),
    derTlv(0x0c, utf8Encode('sns.us-west-2.amazonaws.com')),
  ))));
  const utc = (s) => derTlv(0x17, utf8Encode(s));
  const validity = derTlv(0x30, concatBytes(utc('260101000000Z'), utc('300101000000Z')));

  const tbsChildren = [
    ...(includeV3Version ? [version] : []),
    serial,
    algId,
    rdnName,
    validity,
    rdnName,
    spkiBytes,
  ];
  const tbs = derTlv(0x30, concatBytes(...tbsChildren));
  const rawSig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, tbs));
  const sigBitString = derTlv(0x03, concatBytes(Uint8Array.from([0x00]), rawSig));
  const certDer = derTlv(0x30, concatBytes(tbs, algId, sigBitString));
  const pem = `-----BEGIN CERTIFICATE-----\n${base64Encode(certDer).match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`;

  return { pem, privateKey: kp.privateKey, spkiBytes };
}

test('isValidSnsCertUrl strictly validates AWS SNS SigningCertURLs and rejects SSRF variants', () => {
  assert.equal(
    isValidSnsCertUrl('https://sns.us-west-2.amazonaws.com/SimpleNotificationService-1234abcd.pem'),
    true,
  );
  assert.equal(isValidSnsCertUrl('https://evil.com/cert.pem'), false);
  assert.equal(isValidSnsCertUrl('http://sns.us-west-2.amazonaws.com/cert.pem'), false);
  assert.equal(isValidSnsCertUrl('https://sns.us-west-2.amazonaws.com.evil.com/cert.pem'), false);
  assert.equal(isValidSnsCertUrl('https://user@sns.us-west-2.amazonaws.com/cert.pem'), false);
  assert.equal(isValidSnsCertUrl('https://sns.us-west-2.amazonaws.com/a/../cert.pem'), false);
  assert.equal(isValidSnsCertUrl('https://sns.us-west-2.amazonaws.com/cert.txt'), false);
  assert.equal(isValidSnsCertUrl('https://sns.us-west-2.amazonaws.com/cert.pem?x=1'), false);
});

test('extractSpkiFromX509Pem parses both X.509 v3 and v1 certificates cleanly', async () => {
  const v3 = await makeTestX509CertPem('SHA-256', true);
  assert.deepEqual(extractSpkiFromX509Pem(v3.pem), v3.spkiBytes);

  const v1 = await makeTestX509CertPem('SHA-256', false);
  assert.deepEqual(extractSpkiFromX509Pem(v1.pem), v1.spkiBytes);
});

test('POST /api/webhooks/ses rejects SSRF SigningCertURL with 403, verifies real RSA signatures, handles Permanent/Transient bounces and Complaints', async () => {
  clearSnsCertCache();
  const { pem: pemSha256, privateKey: keySha256 } = await makeTestX509CertPem('SHA-256', true);
  const { pem: pemSha1, privateKey: keySha1 } = await makeTestX509CertPem('SHA-1', true);

  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [
      MB_HEAD,
      ['Alice Perm', 'alice@nv.gov'],
      ['Bob Soft', 'bob@nv.gov'],
      ['Carol Complaint', 'carol@nv.gov'],
    ],
    [`members!${SHEET_BOUNCED}`]: [BOUNCED_HEAD],
  });
  const env = { MEMBERS_SHEET_ID: 'members' };
  const rosterLock = new RosterLock({}, env, { sheets });

  const certUrl256 = 'https://sns.us-west-2.amazonaws.com/SimpleNotificationService-sha256.pem';
  const certUrl1 = 'https://sns.us-west-2.amazonaws.com/SimpleNotificationService-sha1.pem';
  const fetchedUrls = [];
  const fetchImpl = async (url) => {
    fetchedUrls.push(url);
    if (url === certUrl256) return new Response(pemSha256, { status: 200 });
    if (url === certUrl1) return new Response(pemSha1, { status: 200 });
    if (url.startsWith('https://sns.us-west-2.amazonaws.com/?Action=ConfirmSubscription')) {
      return new Response('<ConfirmSubscriptionResponse/>', { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  const handler = createHandler({ sheets, rosterLock, fetchImpl });

  async function signSns(msg, privateKey) {
    const str = buildSnsStringToSign(msg);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, utf8Encode(str));
    return { ...msg, Signature: base64Encode(sig) };
  }

  // 1. SSRF SigningCertURL rejected with 403 and NEVER fetched
  const evilMsg = await signSns({
    Type: 'Notification',
    MessageId: 'm-evil',
    TopicArn: 'arn:aws:sns:us-west-2:123456789012:ses-bounces',
    Message: JSON.stringify({ notificationType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'alice@nv.gov' }] } }),
    Timestamp: '2027-02-01T00:00:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: 'https://evil.com/cert.pem',
  }, keySha256);
  const evilRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(evilMsg),
  }), env);
  assert.equal(evilRes.status, 403);
  assert.equal(fetchedUrls.includes('https://evil.com/cert.pem'), false);

  // 2. Bad RSA signature rejected with 403
  const badSigRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...evilMsg,
      SigningCertURL: certUrl256,
      Signature: base64Encode(new Uint8Array(256)),
    }),
  }), env);
  assert.equal(badSigRes.status, 403);

  // 3. SubscriptionConfirmation (SignatureVersion 1 / SHA-1) confirmed by fetching SubscribeURL
  const subUrl = 'https://sns.us-west-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=arn&Token=tok';
  const subMsg = await signSns({
    Type: 'SubscriptionConfirmation',
    MessageId: 'm-sub',
    Token: 'tok',
    TopicArn: 'arn:aws:sns:us-west-2:123456789012:ses-bounces',
    Message: 'You have chosen to subscribe',
    SubscribeURL: subUrl,
    Timestamp: '2027-02-01T00:01:00.000Z',
    SignatureVersion: '1',
    SigningCertURL: certUrl1,
  }, keySha1);
  const subRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(subMsg),
  }), env);
  assert.equal(subRes.status, 200);
  assert.equal(fetchedUrls.includes(subUrl), true);

  // 4. Transient bounce ignored (Bob stays in Members)
  const transientMsg = await signSns({
    Type: 'Notification',
    MessageId: 'm-soft',
    TopicArn: 'arn:aws:sns:us-west-2:123456789012:ses-bounces',
    Message: JSON.stringify({
      notificationType: 'Bounce',
      bounce: {
        bounceType: 'Transient',
        bounceSubType: 'MailboxFull',
        bouncedRecipients: [{ emailAddress: 'bob@nv.gov' }],
      },
    }),
    Timestamp: '2027-02-01T00:02:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: certUrl256,
  }, keySha256);
  const transientRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(transientMsg),
  }), env);
  assert.equal(transientRes.status, 200);
  assert.equal((await transientRes.json()).ignored, true);
  assert.equal(sheets.sheets.get(`members!${SHEET_MEMBERS}`).length, 4);
  assert.equal(sheets.sheets.get(`members!${SHEET_BOUNCED}`).length, 1);

  // 5. Permanent bounce moves Alice from Members to Bounced
  const permMsg = await signSns({
    Type: 'Notification',
    MessageId: 'm-perm',
    TopicArn: 'arn:aws:sns:us-west-2:123456789012:ses-bounces',
    Message: JSON.stringify({
      notificationType: 'Bounce',
      bounce: {
        bounceType: 'Permanent',
        bounceSubType: 'General',
        timestamp: '2027-02-01T00:03:00.000Z',
        bouncedRecipients: [{ emailAddress: 'alice@nv.gov', diagnosticCode: 'smtp; 550 5.1.1 User unknown' }],
      },
    }),
    Timestamp: '2027-02-01T00:03:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: certUrl256,
  }, keySha256);
  const permRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(permMsg),
  }), env);
  assert.equal(permRes.status, 200);

  // 6. Complaint moves Carol from Members to Bounced
  const complaintMsg = await signSns({
    Type: 'Notification',
    MessageId: 'm-comp',
    TopicArn: 'arn:aws:sns:us-west-2:123456789012:ses-complaints',
    Message: JSON.stringify({
      notificationType: 'Complaint',
      complaint: {
        complaintFeedbackType: 'abuse',
        timestamp: '2027-02-01T00:04:00.000Z',
        complainedRecipients: [{ emailAddress: 'carol@nv.gov' }],
      },
    }),
    Timestamp: '2027-02-01T00:04:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: certUrl256,
  }, keySha256);
  const complaintRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(complaintMsg),
  }), env);
  assert.equal(complaintRes.status, 200);

  // Verify Members only has Bob left, and Bounced has Alice + Carol
  assert.deepEqual(sheets.sheets.get(`members!${SHEET_MEMBERS}`), [
    MB_HEAD,
    ['Bob Soft', 'bob@nv.gov'],
  ]);
  assert.deepEqual(sheets.sheets.get(`members!${SHEET_BOUNCED}`), [
    BOUNCED_HEAD,
    ['alice@nv.gov', 'Alice Perm', 'smtp; 550 5.1.1 User unknown', 'Bounce', '2027-02-01T00:03:00.000Z'],
    ['carol@nv.gov', 'Carol Complaint', 'Complaint: abuse', 'Complaint', '2027-02-01T00:04:00.000Z'],
  ]);
});

test('POST /api/webhooks/ses enforces SNS_TOPIC_ARN (403 on mismatch or unconfigured production) and auto-creates missing Bounced tab', async () => {
  clearSnsCertCache();
  const { pem, privateKey } = await makeTestX509CertPem('SHA-256', true);
  const certUrl = 'https://sns.us-west-2.amazonaws.com/SimpleNotificationService-topic-test.pem';
  const expectedArn = 'arn:aws:sns:us-west-2:123456789012:apwa-ses-events';

  // Start WITHOUT members!Bounced tab to test ensureSheetExists auto-creation
  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [
      MB_HEAD,
      ['Dave Bounce', 'dave@nv.gov'],
    ],
  });

  const fetchedUrls = [];
  const fetchImpl = async (url) => {
    fetchedUrls.push(url);
    if (url === certUrl) return new Response(pem, { status: 200 });
    if (url.startsWith('https://sns.us-west-2.amazonaws.com/?Action=ConfirmSubscription')) {
      return new Response('<ConfirmSubscriptionResponse/>', { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  async function signSns(msg) {
    const str = buildSnsStringToSign(msg);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, utf8Encode(str));
    return { ...msg, Signature: base64Encode(sig) };
  }

  const prodEnv = {
    MEMBERS_SHEET_ID: 'members',
    SQUARE_ENV: 'production',
    SNS_TOPIC_ARN: expectedArn,
  };
  const rosterLock = new RosterLock({}, prodEnv, { sheets });
  const handler = createHandler({ sheets, rosterLock, fetchImpl });

  // 1. Mismatched TopicArn on SubscriptionConfirmation -> 403 before confirming SubscribeURL
  const wrongSubUrl = 'https://sns.us-west-2.amazonaws.com/?Action=ConfirmSubscription&TopicArn=wrong&Token=t1';
  const wrongSub = await signSns({
    Type: 'SubscriptionConfirmation',
    MessageId: 'm-wrong-sub',
    Token: 't1',
    TopicArn: 'arn:aws:sns:us-west-2:999999999999:attacker-topic',
    Message: 'You have chosen to subscribe',
    SubscribeURL: wrongSubUrl,
    Timestamp: '2027-02-01T01:00:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: certUrl,
  });
  const wrongSubRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(wrongSub),
  }), prodEnv);
  assert.equal(wrongSubRes.status, 403);
  assert.equal(fetchedUrls.includes(wrongSubUrl), false);

  // 2. Mismatched TopicArn on Notification -> 403 and Members untouched
  const wrongNotif = await signSns({
    Type: 'Notification',
    MessageId: 'm-wrong-notif',
    TopicArn: 'arn:aws:sns:us-west-2:999999999999:attacker-topic',
    Message: JSON.stringify({
      notificationType: 'Bounce',
      bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'dave@nv.gov' }] },
    }),
    Timestamp: '2027-02-01T01:01:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: certUrl,
  });
  const wrongNotifRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(wrongNotif),
  }), prodEnv);
  assert.equal(wrongNotifRes.status, 403);
  assert.equal(sheets.sheets.get(`members!${SHEET_MEMBERS}`).length, 2);
  assert.equal(sheets.sheets.has(`members!${SHEET_BOUNCED}`), false);

  // 3. Production env with empty/unset SNS_TOPIC_ARN -> fails closed with 403 unless bypassed
  const validBounce = await signSns({
    Type: 'Notification',
    MessageId: 'm-valid-bounce',
    TopicArn: expectedArn,
    Message: JSON.stringify({
      notificationType: 'Bounce',
      bounce: {
        bounceType: 'Permanent',
        bounceSubType: 'General',
        timestamp: '2027-02-01T01:02:00.000Z',
        bouncedRecipients: [{ emailAddress: 'dave@nv.gov', diagnosticCode: '550 5.1.1' }],
      },
    }),
    Timestamp: '2027-02-01T01:02:00.000Z',
    SignatureVersion: '2',
    SigningCertURL: certUrl,
  });
  const unconfRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validBounce),
  }), { MEMBERS_SHEET_ID: 'members', SQUARE_ENV: 'production', SNS_TOPIC_ARN: '' });
  assert.equal(unconfRes.status, 403);

  // 4. Matching TopicArn processes bounce and auto-creates missing Bounced tab with header
  const okRes = await handler.fetch(new Request('https://apwann.org/api/webhooks/ses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validBounce),
  }), prodEnv);
  assert.equal(okRes.status, 200);
  assert.equal(sheets.calls.some((c) => c.op === 'batchUpdateSpreadsheet'), true);
  assert.deepEqual(sheets.sheets.get(`members!${SHEET_MEMBERS}`), [MB_HEAD]);
  assert.deepEqual(sheets.sheets.get(`members!${SHEET_BOUNCED}`), [
    BOUNCED_HEAD,
    ['dave@nv.gov', 'Dave Bounce', '550 5.1.1', 'Bounce', '2027-02-01T01:02:00.000Z'],
  ]);
});
