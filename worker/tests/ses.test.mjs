import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { HC_HEAD, SHEET_HEADCOUNT, SHEET_MEMBERS, SHEET_SPONSORS, SP_HEAD } from '../src/constants.js';
import { assembleNewsletter, buildAdHocEmail, resolveAudience, sanitizeEmailHtml } from '../src/email-composer.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { createSesEmailer, sendBulkEmail, sendSingleEmail, signAwsV4 } from '../src/ses.js';
import { verifyUnsubToken } from '../src/unsubscribe.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-email';

test('signAwsV4 generates deterministic AWS SigV4 Authorization and canonical headers', async () => {
  const fixedNow = new Date('2027-01-15T18:30:00.000Z');
  const signed = await signAwsV4({
    method: 'POST',
    url: 'https://email.us-west-2.amazonaws.com/v2/email/outbound-emails',
    headers: { 'Content-Type': 'application/json' },
    body: '{"hello":"world"}',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-west-2',
    service: 'ses',
    now: fixedNow,
  });

  assert.equal(signed.amzDate, '20270115T183000Z');
  assert.equal(signed.dateStamp, '20270115');
  assert.equal(signed.signedHeaders, 'content-type;host;x-amz-content-sha256;x-amz-date');
  assert.match(
    signed.authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20270115\/us-west-2\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/,
  );

  // Deterministic across repeated invocations
  const signed2 = await signAwsV4({
    method: 'POST',
    url: 'https://email.us-west-2.amazonaws.com/v2/email/outbound-emails',
    headers: { 'content-type': 'application/json' },
    body: '{"hello":"world"}',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-west-2',
    service: 'ses',
    now: fixedNow,
  });
  assert.equal(signed2.signature, signed.signature);
});

test('createSesEmailer returns null when unconfigured and sends via SESv2 without tracking ConfigurationSetName when configured', async () => {
  assert.equal(createSesEmailer({}), null);
  assert.equal(createSesEmailer({ SES_ACCESS_KEY: 'only-key' }), null);

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ MessageId: 'ses-msg-1' }), { status: 200 });
  };
  const env = {
    SES_ACCESS_KEY: 'AKIA_TEST',
    SES_SECRET_KEY: 'SECRET_TEST',
    SES_REGION: 'us-west-2',
    SES_FROM_EMAIL: 'news@apwann.org',
  };

  const emailer = createSesEmailer(env, { fetchImpl });
  assert.equal(typeof emailer, 'function');

  // Listserv Join confirmation shape from public-forms.js
  const joinRes = await emailer({ kind: 'Join', email: 'alex@nv.gov', name: 'Alex', token: 'a'.repeat(32) });
  assert.equal(joinRes.messageId, 'ses-msg-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://email.us-west-2.amazonaws.com/v2/email/outbound-emails');
  assert.equal(calls[0].body.ConfigurationSetName, undefined);
  assert.equal(calls[0].body.FromEmailAddress, 'news@apwann.org');
  assert.deepEqual(calls[0].body.Destination.ToAddresses, ['alex@nv.gov']);
  assert.equal(calls[0].body.Content.Simple.Body.Text.Data.includes('#ls-confirm='), true);

  // Direct sendSingleEmail with replyTo & cc
  await sendSingleEmail(env, {
    to: 'venue@example.com',
    cc: 'chair@apwann.org',
    replyTo: 'treasurer@apwann.org',
    subject: 'Headcount',
    text: 'Final count: 40',
  }, { fetchImpl });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.Destination.CcAddresses, ['chair@apwann.org']);
  assert.deepEqual(calls[1].body.ReplyToAddresses, ['treasurer@apwann.org']);
  assert.equal(calls[1].body.ConfigurationSetName, undefined);
});

test('sendBulkEmail chunks 125 recipients into 50, 50, 25 with RFC 8058 HMAC unsubscribe headers and KV batch idempotency', async () => {
  const kv = createMemoryKV();
  const env = {
    APWA_KV: kv,
    SES_ACCESS_KEY: 'AKIA_TEST',
    SES_SECRET_KEY: 'SECRET_TEST',
    SES_REGION: 'us-west-2',
    SES_FROM_EMAIL: 'news@apwann.org',
    UNSUB_SECRET: 'unsub-secret-xyz',
    SITE_ORIGIN: 'https://apwann.org',
  };

  const recipients = Array.from({ length: 125 }, (_, i) => ({
    email: `member${i + 1}@nv.gov`,
    name: `Member ${i + 1}`,
  }));

  const bulkCalls = [];
  const fetchImpl = async (url, init) => {
    const parsed = JSON.parse(init.body);
    bulkCalls.push({ url, body: parsed });
    return new Response(JSON.stringify({
      BulkEmailEntryResults: parsed.BulkEmailEntries.map((_, idx) => ({
        Status: 'SUCCESS',
        MessageId: `msg-${bulkCalls.length}-${idx}`,
      })),
    }), { status: 200 });
  };

  const res = await sendBulkEmail(env, {
    replyTo: 'chair@apwann.org',
    subject: 'Monthly Update',
    textTemplate: 'Hello {{name}} — Unsubscribe: {{unsubUrl}}',
    htmlTemplate: '<p>Hello {{name}}</p><a href="{{unsubUrl}}">Unsubscribe</a>',
    recipients,
    batchId: 'batch-125',
  }, { fetchImpl });

  assert.equal(res.ok, true);
  assert.equal(res.batchId, 'batch-125');
  assert.equal(res.total, 125);
  assert.equal(res.chunks, 3);
  assert.equal(res.sent, 125);
  assert.equal(res.failed, 0);

  // 3 calls: 50, 50, 25
  assert.equal(bulkCalls.length, 3);
  assert.equal(bulkCalls[0].url, 'https://email.us-west-2.amazonaws.com/v2/email/outbound-bulk-emails');
  assert.deepEqual(
    bulkCalls.map((c) => c.body.BulkEmailEntries.length),
    [50, 50, 25],
  );
  assert.equal(bulkCalls[0].body.ConfigurationSetName, undefined);

  // Verify RFC 8058 headers & signed per-recipient unsubUrl
  const defaultHeaders = bulkCalls[0].body.DefaultContent.Template.Headers;
  assert.deepEqual(defaultHeaders, [
    { Name: 'List-Unsubscribe', Value: '<{{unsubUrl}}>' },
    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
  ]);

  const firstEntry = bulkCalls[0].body.BulkEmailEntries[0];
  const repData = JSON.parse(firstEntry.ReplacementEmailContent.ReplacementTemplate.ReplacementTemplateData);
  assert.equal(repData.email, 'member1@nv.gov');
  const unsubUrl = new URL(repData.unsubUrl);
  assert.equal(unsubUrl.pathname, '/api/public/unsubscribe');
  const verified = await verifyUnsubToken(unsubUrl.searchParams.get('token'), env.UNSUB_SECRET);
  assert.deepEqual(verified, { ok: true, email: 'member1@nv.gov' });
  assert.deepEqual(firstEntry.ReplacementHeaders, [
    { Name: 'List-Unsubscribe', Value: `<${repData.unsubUrl}>` },
    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
  ]);

  // KV batch progress stored & re-invoking same batchId is idempotent
  const kvState = await kv.get('email:batch:batch-125', 'json');
  assert.equal(kvState.status, 'completed');
  assert.equal(kvState.sent, 125);

  const replay = await sendBulkEmail(env, {
    subject: 'Monthly Update',
    textTemplate: 'Hi',
    recipients,
    batchId: 'batch-125',
  }, { fetchImpl });
  assert.equal(replay.idempotent, true);
  assert.equal(bulkCalls.length, 3);
});

test('resolveAudience("unregistered") subtracts paid Square attendees and newsletter/ad-hoc have zero tracking pixels', async () => {
  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [
      ['Name', 'E-mail Address'],
      ['Alice Paid', 'alice@nv.gov'],
      ['Bob Unregistered', 'bob@nv.gov'],
      ['Carol PaidBuyer', 'carol@washoe.gov'],
    ],
    [`sponsors!${SHEET_SPONSORS}`]: [
      SP_HEAD,
      ['2026-12-01', 'Wilson Eng', 'Frankie', 'f@wilson.com', '', 'Dec Luncheon', 'EVT_PAST', 'Paid', '$500', 'logos/wilson.png', '', '', 'sp_1'],
      ['2026-12-02', 'Inquiry Only', 'Pat', 'p@inq.com', '', 'Dec Luncheon', 'EVT_PAST', 'Inquiry', '', '', '', '', 'sp_2'],
    ],
  });
  const env = {
    MEMBERS_SHEET_ID: 'members',
    SPONSORS_SHEET_ID: 'sponsors',
    R2_PUBLIC_BASE: 'https://cdn.apwann.org/assets',
  };

  const paidAttendees = [
    { name: 'Alice Paid', email: 'ALICE@nv.gov', buyer: '', qty: 1 },
    { name: 'Guest', email: '', buyer: 'carol@washoe.gov', qty: 1 },
  ];

  const unreg = await resolveAudience('unregistered', 'EVT_PAST', env, {
    sheets,
    events: [{ id: 'EVT_PAST', name: 'Dec Luncheon', date: '2026-12-17' }],
    paidAttendees,
  });
  assert.deepEqual(unreg, [{ email: 'bob@nv.gov', name: 'Bob Unregistered' }]);

  const newsletter = await assembleNewsletter(env, {
    chairNote: 'See you at our next meeting!',
    now: new Date('2027-01-05T12:00:00Z'),
  }, {
    sheets,
    events: [
      { id: 'EVT_PAST', name: 'Dec Luncheon', date: '2026-12-17' },
      { id: 'EVT_NEXT', name: 'Jan Luncheon', date: '2027-01-21', url: 'https://apwann.org/' },
    ],
    eventDetails: [
      { id: 'EVT_NEXT', topic: 'Pavement Preservation', speaker: 'Jane Doe, PE', pdh: 1 },
    ],
    jobs: [
      { title: 'Civil Engineer II', agency: 'City of Reno', url: 'https://apwann.org/jobs#1' },
    ],
  });

  assert.equal(newsletter.ok, true);
  assert.equal(newsletter.html.includes('{{unsubUrl}}'), true);
  assert.equal(newsletter.text.includes('{{unsubUrl}}'), true);
  assert.equal(newsletter.html.includes('Wilson Eng'), true);
  assert.equal(newsletter.html.includes('Inquiry Only'), false);
  assert.equal(newsletter.html.includes('https://cdn.apwann.org/assets/logos/wilson.png'), true);
  assert.equal(newsletter.html.includes('Civil Engineer II'), true);
  assert.equal(/width\s*=\s*["']?1["']?/i.test(newsletter.html), false);

  const adhoc = buildAdHocEmail({ subject: 'Special Notice', bodyText: 'Board meeting moved to Room B.' });
  assert.equal(adhoc.html.includes('{{unsubUrl}}'), true);
  assert.equal(adhoc.text.includes('{{unsubUrl}}'), true);
  assert.equal(adhoc.html.includes('Board meeting moved to Room B.'), true);
});

test('/api/board/email/* and /api/board/headcount/send enforce Access auth, test-to-self, confirmed+expectedCount, and venue send', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('email-k1');
  const nowSec = 1_780_000_000;
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [
      ['Name', 'E-mail Address'],
      ['Member One', 'm1@nv.gov'],
      ['Member Two', 'm2@nv.gov'],
    ],
    [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD],
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
    'checkin!Attendees': [['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID']],
  });
  const env = {
    APWA_KV: kv,
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    MEMBERS_SHEET_ID: 'members',
    SPONSORS_SHEET_ID: 'sponsors',
    CHECKIN_SHEET_ID: 'checkin',
    SES_ACCESS_KEY: 'AKIA_TEST',
    SES_SECRET_KEY: 'SECRET_TEST',
    SES_REGION: 'us-west-2',
    SES_FROM_EMAIL: 'news@apwann.org',
    UNSUB_SECRET: 'unsub-secret-test',
    CHAIR_EMAIL: 'chair@apwann.org',
    VENUE_NAME: 'Atlantis',
    VENUE_EMAIL: 'catering@atlantis.example',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const sesCalls = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url.includes('amazonaws.com')) {
      const body = JSON.parse(init.body);
      sesCalls.push({ url, body });
      if (url.endsWith('/outbound-bulk-emails')) {
        return new Response(JSON.stringify({
          BulkEmailEntryResults: body.BulkEmailEntries.map(() => ({ Status: 'SUCCESS' })),
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ MessageId: 'msg-single-1' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const handler = createHandler({
    sheets,
    rosterLock,
    fetchImpl,
    nowMs: nowSec * 1000,
    events: [{ id: 'EVT1', name: 'Jan Luncheon', date: '2027-01-21' }],
    eventDetails: [],
    jobs: [],
  });

  const jwt = await signRs256Jwt({
    aud: AUD,
    iss: `https://${TEAM_DOMAIN}`,
    email: 'Kelly.Dustin@ges-west.com',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'email-k1' });
  const authHeaders = { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' };

  // Unauthenticated blocked
  const unauth = await handler.fetch(new Request('https://apwann.org/api/board/email/preview', {
    method: 'POST',
    body: JSON.stringify({ mode: 'adhoc', subject: 'Hi', bodyText: 'Test' }),
  }), env);
  assert.equal(unauth.status, 401);

  // Preview
  const previewRes = await handler.fetch(new Request('https://apwann.org/api/board/email/preview', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ mode: 'adhoc', audience: 'all', subject: 'Update', bodyText: 'Hello branch!' }),
  }), env);
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json();
  assert.equal(preview.audienceCount, 2);
  assert.equal(preview.html.includes('Hello branch!'), true);

  // /api/board/email/test sends ONLY to authenticated JWT officer email, ignoring any spoofed `to`
  const testRes = await handler.fetch(new Request('https://apwann.org/api/board/email/test', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      mode: 'adhoc',
      to: 'everyone@nv.gov',
      recipients: ['m1@nv.gov', 'm2@nv.gov'],
      subject: 'Update',
      bodyText: 'Hello branch!',
    }),
  }), env);
  assert.equal(testRes.status, 200);
  const testJson = await testRes.json();
  assert.equal(testJson.to, 'kelly.dustin@ges-west.com');
  assert.equal(sesCalls.length, 1);
  assert.deepEqual(sesCalls[0].body.Destination.ToAddresses, ['kelly.dustin@ges-west.com']);

  // /api/board/email/send without confirmed: true -> 400
  const noConfirmRes = await handler.fetch(new Request('https://apwann.org/api/board/email/send', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      mode: 'adhoc',
      audience: 'all',
      expectedCount: 2,
      confirmed: false,
      subject: 'Update',
      bodyText: 'Hello branch!',
    }),
  }), env);
  assert.equal(noConfirmRes.status, 400);

  // /api/board/email/send with mismatched expectedCount -> 409
  const mismatchRes = await handler.fetch(new Request('https://apwann.org/api/board/email/send', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      mode: 'adhoc',
      audience: 'all',
      expectedCount: 99,
      confirmed: true,
      subject: 'Update',
      bodyText: 'Hello branch!',
    }),
  }), env);
  assert.equal(mismatchRes.status, 409);
  assert.equal(sesCalls.length, 1);

  // /api/board/email/send with confirmed: true AND matching expectedCount -> 200 bulk send
  const sendRes = await handler.fetch(new Request('https://apwann.org/api/board/email/send', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      mode: 'adhoc',
      audience: 'all',
      expectedCount: 2,
      confirmed: true,
      batchId: 'board-batch-1',
      subject: 'Update',
      bodyText: 'Hello branch!',
    }),
  }), env);
  assert.equal(sendRes.status, 200);
  const sendJson = await sendRes.json();
  assert.equal(sendJson.sent, 2);
  assert.equal(sesCalls.length, 2);
  assert.equal(sesCalls[1].url.endsWith('/outbound-bulk-emails'), true);

  // /api/board/headcount/send sends venue email & marks headcount sent
  const hcSendRes = await handler.fetch(new Request('https://apwann.org/api/board/headcount/send', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ eventId: 'EVT1', expectedRevision: 0 }),
  }), env);
  assert.equal(hcSendRes.status, 200);
  const hcSendJson = await hcSendRes.json();
  assert.equal(hcSendJson.to, 'catering@atlantis.example');
  assert.equal(hcSendJson.cc, 'chair@apwann.org');
  assert.equal(hcSendJson.replyTo, 'kelly.dustin@ges-west.com');
  assert.equal(hcSendJson.sentBy, 'kelly.dustin@ges-west.com');
  assert.equal(sesCalls.length, 3);
  assert.deepEqual(sesCalls[2].body.ReplyToAddresses, ['kelly.dustin@ges-west.com']);
  assert.equal(sheets.sheets.get(`checkin!${SHEET_HEADCOUNT}`)[1][8], 'kelly.dustin@ges-west.com');
});

test('sanitizeEmailHtml strips scripts, iframes, styles, on* handlers, and javascript:/data: URLs while preserving safe formatting', () => {
  const dirty = [
    '<h2 onclick="alert(1)">Branch Update</h2>',
    '<p style="color:red">Hello <strong>Members</strong> &amp; <em>Friends</em>!</p>',
    '<script>evil()</script>',
    '<scr<script>ipt>nestedEvil()</script>',
    '<iframe src="https://evil.test"></iframe>',
    '<style>body{display:none}</style>',
    '<img src="x" onerror="alert(2)">',
    '<a href="javascript:alert(3)" onclick="steal()">Bad JS</a>',
    '<a href="&#106;&#97;vascript:alert(4)">Encoded JS</a>',
    '<a href="data:text/html,<script>alert(5)</script>">Data URL</a>',
    '<a href="https://apwann.org/register" target="_blank" onmouseover="x()">Register</a>',
    '<a href="mailto:chair@apwann.org">Email Chair</a>',
    '<ul><li>One</li><li>Two</li></ul><hr><blockquote>Note</blockquote>',
  ].join('');

  const clean = sanitizeEmailHtml(dirty);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('evil()'), false);
  assert.equal(clean.includes('<iframe'), false);
  assert.equal(clean.includes('<style'), false);
  assert.equal(clean.includes('display:none'), false);
  assert.equal(clean.includes('<img'), false);
  assert.equal(clean.includes('onerror'), false);
  assert.equal(clean.includes('onclick'), false);
  assert.equal(clean.includes('onmouseover'), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.equal(clean.includes('data:text/html'), false);
  assert.equal(clean.includes('<h2>Branch Update</h2>'), true);
  assert.equal(clean.includes('<p>Hello <strong>Members</strong> &amp; <em>Friends</em>!</p>'), true);
  assert.equal(clean.includes('<a href="https://apwann.org/register">Register</a>'), true);
  assert.equal(clean.includes('<a href="mailto:chair@apwann.org">Email Chair</a>'), true);
  assert.equal(clean.includes('<ul><li>One</li><li>Two</li></ul><hr><blockquote>Note</blockquote>'), true);

  const adhoc = buildAdHocEmail({
    subject: 'Safe Test',
    bodyHtml: '<p>Hi</p><script>alert(1)</script><a href="javascript:void(0)">bad</a>',
  });
  assert.equal(adhoc.html.includes('<script>'), false);
  assert.equal(adhoc.html.includes('javascript:'), false);
  assert.equal(adhoc.html.includes('<p>Hi</p>'), true);
});

test('assembleNewsletter renders upcomingEvent.where when upcomingEvent.venue is absent', async () => {
  const sheets = createMockSheets({ [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD] });
  const res = await assembleNewsletter(
    { SPONSORS_SHEET_ID: 'sponsors' },
    { now: new Date('2027-01-05T12:00:00Z') },
    {
      sheets,
      events: [{
        id: 'EVT_WHERE',
        name: 'January 2027 Luncheon',
        start: '2027-01-21T19:30:00.000Z',
        when: 'Thu, Jan 21 · 11:30 AM',
        where: '3800 South Virginia Street, Reno, NV 89502',
        url: 'https://apwann.org/',
      }],
      eventDetails: [],
      jobs: [],
    },
  );
  assert.equal(res.html.includes('Location: 3800 South Virginia Street, Reno, NV 89502'), true);
  assert.equal(res.text.includes('Location: 3800 South Virginia Street, Reno, NV 89502'), true);
});

test('sendBulkEmail returns ok: false without poisoning KV on failure and records status: partial on partial chunk failure', async () => {
  const kv = createMemoryKV();
  const env = {
    APWA_KV: kv,
    SES_ACCESS_KEY: 'AKIA_TEST',
    SES_SECRET_KEY: 'SECRET_TEST',
    SES_REGION: 'us-west-2',
    SES_FROM_EMAIL: 'news@apwann.org',
    UNSUB_SECRET: 'unsub-secret-xyz',
  };

  // 1. Full failure (!res.ok) on chunk 0 -> ok: false, KV not poisoned, retry succeeds
  let attempt = 0;
  const failThenPassFetch = async (_url, init) => {
    attempt++;
    const body = JSON.parse(init.body);
    if (attempt === 1) {
      return new Response(JSON.stringify({ message: 'SES throttled' }), { status: 500 });
    }
    return new Response(JSON.stringify({
      BulkEmailEntryResults: body.BulkEmailEntries.map(() => ({ Status: 'SUCCESS' })),
    }), { status: 200 });
  };

  const twoRecipients = [{ email: 'a@nv.gov' }, { email: 'b@nv.gov' }];
  const failRes = await sendBulkEmail(env, {
    subject: 'Retryable',
    textTemplate: 'Hi {{unsubUrl}}',
    recipients: twoRecipients,
    batchId: 'batch-fail-retry',
  }, { fetchImpl: failThenPassFetch });

  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, 500);
  assert.equal(failRes.sent, 0);
  assert.equal(failRes.failed, 2);
  assert.match(failRes.error, /SES throttled/);
  assert.equal(await kv.get('email:batch:batch-fail-retry'), null);

  const retryRes = await sendBulkEmail(env, {
    subject: 'Retryable',
    textTemplate: 'Hi {{unsubUrl}}',
    recipients: twoRecipients,
    batchId: 'batch-fail-retry',
  }, { fetchImpl: failThenPassFetch });
  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.sent, 2);
  assert.equal((await kv.get('email:batch:batch-fail-retry', 'json')).status, 'completed');

  // 2. Partial chunk failure (75 recipients: chunk 0 passes 50, chunk 1 returns 503) -> ok: false, status: 'partial', retry resumes chunk 1
  const manyRecipients = Array.from({ length: 75 }, (_, i) => ({ email: `u${i}@nv.gov` }));
  let callNum = 0;
  const partialFetch = async (_url, init) => {
    callNum++;
    const body = JSON.parse(init.body);
    if (callNum === 2) {
      return new Response(JSON.stringify({ message: 'Transient 503' }), { status: 503 });
    }
    return new Response(JSON.stringify({
      BulkEmailEntryResults: body.BulkEmailEntries.map(() => ({ Status: 'SUCCESS' })),
    }), { status: 200 });
  };

  const partialRes = await sendBulkEmail(env, {
    subject: 'Partial Test',
    textTemplate: 'Hi {{unsubUrl}}',
    recipients: manyRecipients,
    batchId: 'batch-partial-1',
  }, { fetchImpl: partialFetch });
  assert.equal(partialRes.ok, false);
  assert.equal(partialRes.status, 503);
  assert.equal(partialRes.sent, 50);
  assert.equal(partialRes.failed, 25);
  const partialKv = await kv.get('email:batch:batch-partial-1', 'json');
  assert.equal(partialKv.status, 'partial');
  assert.equal(partialKv.completedChunks, 1);

  const resumedRes = await sendBulkEmail(env, {
    subject: 'Partial Test',
    textTemplate: 'Hi {{unsubUrl}}',
    recipients: manyRecipients,
    batchId: 'batch-partial-1',
  }, { fetchImpl: partialFetch });
  assert.equal(resumedRes.ok, true);
  assert.equal(resumedRes.sent, 75);
  assert.equal(callNum, 3, 'resumed only chunk 1 without re-sending chunk 0');

  // 3. All BulkEmailEntryResults FAILED (sent === 0 && failed > 0) -> ok: false and KV not marked completed
  const allEntryFailFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({
      BulkEmailEntryResults: body.BulkEmailEntries.map(() => ({ Status: 'FAILED', Error: 'Rejected' })),
    }), { status: 200 });
  };
  const allEntryFail = await sendBulkEmail(env, {
    subject: 'All Entry Fail',
    textTemplate: 'Hi {{unsubUrl}}',
    recipients: twoRecipients,
    batchId: 'batch-all-entry-fail',
  }, { fetchImpl: allEntryFailFetch });
  assert.equal(allEntryFail.ok, false);
  assert.equal(allEntryFail.sent, 0);
  assert.equal(allEntryFail.failed, 2);
  assert.equal(await kv.get('email:batch:batch-all-entry-fail'), null);
});

test('board-api.js returns HTTP 502 JSON when SES throws on email/test, email/send, or headcount/send', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('err-k1');
  const nowSec = 1_780_000_000;
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    [`members!${SHEET_MEMBERS}`]: [['Name', 'E-mail Address'], ['Member One', 'm1@nv.gov']],
    [`sponsors!${SHEET_SPONSORS}`]: [SP_HEAD],
    [`checkin!${SHEET_HEADCOUNT}`]: [HC_HEAD],
    'checkin!Attendees': [['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID']],
  });
  const env = {
    APWA_KV: kv,
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    MEMBERS_SHEET_ID: 'members',
    SPONSORS_SHEET_ID: 'sponsors',
    CHECKIN_SHEET_ID: 'checkin',
    SES_ACCESS_KEY: 'AKIA_TEST',
    SES_SECRET_KEY: 'SECRET_TEST',
    UNSUB_SECRET: 'unsub-secret-test',
    VENUE_EMAIL: 'catering@atlantis.example',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const fetchImpl = async (url) => {
    if (url.includes('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url.includes('amazonaws.com')) {
      throw new Error('SES network down');
    }
    return new Response('{}', { status: 404 });
  };
  const handler = createHandler({
    sheets,
    rosterLock,
    fetchImpl,
    nowMs: nowSec * 1000,
    events: [{ id: 'EVT1', name: 'Jan Luncheon', date: '2027-01-21' }],
  });
  const jwt = await signRs256Jwt({
    aud: AUD,
    iss: `https://${TEAM_DOMAIN}`,
    email: 'officer@nv.gov',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'err-k1' });
  const headers = { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' };

  const testErr = await handler.fetch(new Request('https://apwann.org/api/board/email/test', {
    method: 'POST',
    headers,
    body: JSON.stringify({ mode: 'adhoc', subject: 'S', bodyText: 'B' }),
  }), env);
  assert.equal(testErr.status, 502);
  assert.deepEqual(await testErr.json(), { ok: false, error: 'SES network down' });

  const sendErr = await handler.fetch(new Request('https://apwann.org/api/board/email/send', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mode: 'adhoc',
      audience: 'all',
      expectedCount: 1,
      confirmed: true,
      subject: 'S',
      bodyText: 'B',
    }),
  }), env);
  assert.equal(sendErr.status, 502);
  assert.deepEqual(await sendErr.json(), { ok: false, error: 'SES network down' });

  const hcErr = await handler.fetch(new Request('https://apwann.org/api/board/headcount/send', {
    method: 'POST',
    headers,
    body: JSON.stringify({ eventId: 'EVT1', expectedRevision: 0 }),
  }), env);
  assert.equal(hcErr.status, 502);
  assert.deepEqual(await hcErr.json(), { ok: false, error: 'SES network down' });
  // Headcount must remain unsent when SES throws
  assert.equal(sheets.sheets.get(`checkin!${SHEET_HEADCOUNT}`).length, 1);
});
