import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ALWAYS_INCLUDE_EMAIL,
  buildAccessPolicyPayload,
  extractAccessEmails,
} from '../scripts/sync-access-policy.mjs';
import { clearJwksCache } from '../src/auth.js';
import { SP_C, SP_HEAD, sponsorRowKey } from '../src/constants.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';
import { currentFy } from '../src/stats.js';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-xyz';

test('public forms enforce honeypot, minimum fill time, Turnstile (fail-closed/fail-open), rate limit, and formula guard', async () => {
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'members!Members': [['Name', 'E-mail Address']],
    'members!Sign-ups': [['Email', 'Name', 'Organization', 'Request', 'Status', 'Requested', 'Done', 'Token']],
    'sponsors!Sponsors': [['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID']],
    'checkin!Feedback': [['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email']],
  });
  const env = {
    APWA_KV: kv,
    TURNSTILE_SECRET: 'ts-secret',
    MEMBERS_SHEET_ID: 'members',
    SPONSORS_SHEET_ID: 'sponsors',
    CHECKIN_SHEET_ID: 'checkin',
  };

  let turnstileMode = 'ok';
  const fetchImpl = async (url) => {
    if (url.includes('challenges.cloudflare.com/turnstile')) {
      if (turnstileMode === 'ok') return new Response(JSON.stringify({ success: true }), { status: 200 });
      if (turnstileMode === 'fail') return new Response(JSON.stringify({ success: false }), { status: 200 });
      if (turnstileMode === '500') return new Response('upstream error', { status: 502 });
      throw new Error('network timeout');
    }
    return new Response('{}', { status: 404 });
  };

  const sentEmails = [];
  const handler = createHandler({
    sheets,
    fetchImpl,
    ipLimit: 3,
    emailLimit: 2,
    nowMs: 1_780_000_000_000,
    sendEmail: async (msg) => { sentEmails.push(msg); },
  });

  // 1. Honeypot triggered -> silent 200 without writing to Sheets
  const honeypotRes = await handler.fetch(new Request('https://apwann.org/api/public/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ name: 'Bot', email: 'bot@spam.com', website: 'http://spam.example', el: 5000, ts: 'tok' }),
  }), env);
  assert.equal(honeypotRes.status, 200);
  assert.equal(sheets.sheets.get('members!Sign-ups').length, 1);

  // 2. Too fast (el < 2000) -> silent 200 without writing
  const fastRes = await handler.fetch(new Request('https://apwann.org/api/public/sponsor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ name: 'Fast', company: 'Co', email: 'fast@co.com', el: 500, ts: 'tok' }),
  }), env);
  assert.equal(fastRes.status, 200);
  assert.equal(sheets.sheets.get('sponsors!Sponsors').length, 1);

  // 3. Turnstile invalid token -> 403 fail closed
  turnstileMode = 'fail';
  const badTsRes = await handler.fetch(new Request('https://apwann.org/api/public/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ overall: 5, el: 4000, ts: 'bad-token' }),
  }), env);
  assert.equal(badTsRes.status, 403);
  assert.equal((await badTsRes.json()).error, 'check');

  // 4. Turnstile 5xx/network error -> fails open and writes formula-guarded feedback
  turnstileMode = '500';
  const fbRes = await handler.fetch(new Request('https://apwann.org/api/public/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      eventId: 'EVT1',
      eventName: 'Jan Luncheon',
      overall: 5,
      speaker: 4,
      comment: '=cmd|calc',
      topics: '+Pavement',
      el: 4000,
      ts: 'tok',
    }),
  }), env);
  assert.equal(fbRes.status, 200);
  const fbRows = sheets.sheets.get('checkin!Feedback');
  assert.equal(fbRows.length, 2);
  assert.equal(fbRows[1][5], "'=cmd|calc");
  assert.equal(fbRows[1][6], "'+Pavement");

  // 5. Join + confirm flow (with sendEmail configured)
  turnstileMode = 'ok';
  const joinRes = await handler.fetch(new Request('https://apwann.org/api/public/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
    body: JSON.stringify({ name: 'Alex Engineer', email: 'alex@nv.gov', org: 'NDOT', el: 5000, ts: 'tok' }),
  }), env);
  assert.equal(joinRes.status, 200);
  const suRows = sheets.sheets.get('members!Sign-ups');
  assert.equal(suRows.length, 2);
  const token = suRows[1][7];
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.deepEqual(sentEmails, [{ kind: 'Join', email: 'alex@nv.gov', name: 'Alex Engineer', token }]);

  // 5b. Unconfigured sendEmail fails closed with 503 email_unconfigured and appends no Pending row
  const unconfiguredHandler = createHandler({ sheets, fetchImpl, ipLimit: 5, emailLimit: 5, nowMs: 1_780_000_000_000 });
  const unconfJoinRes = await unconfiguredHandler.fetch(new Request('https://apwann.org/api/public/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.9' },
    body: JSON.stringify({ name: 'No Mailer', email: 'nomail@nv.gov', org: 'NDOT', el: 5000, ts: 'tok' }),
  }), env);
  assert.equal(unconfJoinRes.status, 503);
  assert.deepEqual(await unconfJoinRes.json(), { ok: false, error: 'email_unconfigured' });
  assert.equal(sheets.sheets.get('members!Sign-ups').length, 2);

  const confirmRes = await handler.fetch(new Request('https://apwann.org/api/public/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'ls-confirm', token }),
  }), env);
  assert.equal(confirmRes.status, 200);
  assert.equal((await confirmRes.json()).status, 'subscribed');
  assert.equal(sheets.sheets.get('members!Members').length, 2);

  // 5c. Confirm routes through RosterLock (member-confirm) when ROSTER_LOCK/rosterLock is supplied
  const lockOps = [];
  const spyRosterLock = new RosterLock({}, env, { sheets });
  const origDispatch = spyRosterLock.dispatch.bind(spyRosterLock);
  spyRosterLock.dispatch = async (op, payload) => {
    lockOps.push({ op, payload });
    return origDispatch(op, payload);
  };
  const lockHandler = createHandler({
    sheets,
    rosterLock: spyRosterLock,
    fetchImpl,
    ipLimit: 10,
    emailLimit: 10,
    nowMs: 1_780_000_000_000,
    sendEmail: async (msg) => { sentEmails.push(msg); },
  });
  const join2 = await lockHandler.fetch(new Request('https://apwann.org/api/public/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.10' },
    body: JSON.stringify({ name: 'Sam Locked', email: 'sam@nv.gov', org: 'RTC', el: 5000, ts: 'tok' }),
  }), env);
  assert.equal(join2.status, 200);
  const su2 = sheets.sheets.get('members!Sign-ups');
  const token2 = su2[su2.length - 1][7];
  const confirm2 = await lockHandler.fetch(new Request('https://apwann.org/api/public/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'ls-confirm', token: token2 }),
  }), env);
  assert.equal(confirm2.status, 200);
  assert.equal(lockOps.some((x) => x.op === 'member-confirm' && x.payload.token === token2), true);

  // 6. Rate limiting per IP (ipLimit = 3)
  for (let i = 0; i < 3; i++) {
    const r = await handler.fetch(new Request('https://apwann.org/api/public/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' },
      body: JSON.stringify({ overall: 5, el: 3000, ts: 'tok' }),
    }), env);
    assert.equal(r.status, 200);
  }
  const limited = await handler.fetch(new Request('https://apwann.org/api/public/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' },
    body: JSON.stringify({ overall: 5, el: 3000, ts: 'tok' }),
  }), env);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, 'busy');
});

test('/api/board/* enforces Access JWT auth, sets Cache-Control: private, no-store, and stamps verified JWT email on check-ins', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('board-k1');
  const nowSec = 1_780_000_000;
  const kv = createMemoryKV();
  const sheets = createMockSheets({
    'checkin!Attendees': [
      ['Reg #', 'Event', 'Date', 'Attendee', 'Additional attendees', 'Seats', 'Ticket', 'Dietary', 'Bought by', 'Email', 'Phone', 'Registered', 'Checked in', 'By', 'At', 'Attendee ID', 'Event ID'],
      [1, 'Jan Luncheon', 'Thu, Jan 21', 'Taylor Member', '', 1, 'Member', '', '', 'taylor@nv.gov', '', '2027-01-10T10:00:00Z', '', '', '', 'ord1-li1', 'EVT1'],
    ],
    'checkin!Check-ins': [['Event ID', 'Event', 'Attendee ID', 'Name', 'Checked in', 'By', 'At', 'Updated']],
    'checkin!Feedback': [
      ['Received', 'Event ID', 'Luncheon', 'Overall', 'Speaker/topic', 'Comment', 'Topics wanted', 'Name', 'Email'],
      ['2027-01-22T10:00:00Z', 'EVT1', 'Jan Luncheon', 5, 4, 'Great talk', 'Bridge design', 'Hidden Name', 'hidden@nv.gov'],
    ],
    'sponsors!Sponsors': [
      ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID'],
      ['2027-01-05T10:00:00Z', 'Wilson Eng', 'Frankie', 'frankie@wilson.com', '', 'Jan Luncheon', 'EVT1', 'Inquiry', '', '', '', '', 'sp_001'],
    ],
  });
  const env = {
    APWA_KV: kv,
    ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    ACCESS_AUD: AUD,
    CHECKIN_SHEET_ID: 'checkin',
    SPONSORS_SHEET_ID: 'sponsors',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const fetchImpl = async (url) => {
    if (url.includes('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const handler = createHandler({ sheets, rosterLock, fetchImpl, nowMs: nowSec * 1000 });

  // Unauthenticated -> 401 + private, no-store
  const unauthRes = await handler.fetch(new Request('https://apwann.org/api/board/attendees'), env);
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get('Cache-Control'), 'private, no-store');

  const jwt = await signRs256Jwt({
    aud: AUD,
    iss: `https://${TEAM_DOMAIN}`,
    email: 'Kelly.Dustin@ges-west.com',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'board-k1' });
  const authHeaders = { 'Cf-Access-Jwt-Assertion': jwt };

  // GET /api/board/attendees
  const attRes = await handler.fetch(new Request('https://apwann.org/api/board/attendees?eventId=EVT1', { headers: authHeaders }), env);
  assert.equal(attRes.status, 200);
  assert.equal(attRes.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(attRes.headers.get('Content-Type'), 'application/json; charset=utf-8');
  const attBody = await attRes.json();
  assert.equal(attBody.rows.length, 1);
  assert.equal(attBody.rows[0].name, 'Taylor Member');

  // POST /api/board/checkin overrides spoofed `by` with verified Access JWT email
  const ckRes = await handler.fetch(new Request('https://apwann.org/api/board/checkin', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event: 'EVT1',
      eventName: 'Jan Luncheon',
      id: 'ord1-li1',
      name: 'Taylor Member',
      in: true,
      by: 'spoofed@evil.com',
      at: '2027-01-21T19:05:00Z',
    }),
  }), env);
  assert.equal(ckRes.status, 200);
  assert.equal(ckRes.headers.get('Cache-Control'), 'private, no-store');
  const ckBody = await ckRes.json();
  assert.equal(ckBody.by, 'kelly.dustin@ges-west.com');
  assert.equal(ckBody.checks['ord1-li1'].by, 'kelly.dustin@ges-west.com');
  assert.equal(sheets.sheets.get('checkin!Attendees')[1][13], 'kelly.dustin@ges-west.com');

  // GET /api/board/sponsors & POST /api/board/sponsors/status
  const spGet = await handler.fetch(new Request('https://apwann.org/api/board/sponsors', { headers: authHeaders }), env);
  assert.equal(spGet.status, 200);
  const spList = await spGet.json();
  assert.equal(spList.sponsors[0].sponsorId, 'sp_001');
  assert.equal(typeof spList.gmailAccount, 'string');

  const spPost = await handler.fetch(new Request('https://apwann.org/api/board/sponsors/status', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sponsorId: 'sp_001', status: 'Confirmed' }),
  }), env);
  assert.equal(spPost.status, 200);
  assert.equal(sheets.sheets.get('sponsors!Sponsors')[1][7], 'Confirmed');

  // The amount saves on its own, without touching the status; bad or empty updates are refused.
  const spUpdate = (body) => handler.fetch(new Request('https://apwann.org/api/board/sponsors/status', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sponsorId: 'sp_001', ...body }),
  }), env);
  await env.APWA_KV.put('stats:' + currentFy(new Date()), '{}');
  const spAmount = await spUpdate({ amount: 650 });
  assert.equal(await env.APWA_KV.get('stats:' + currentFy(new Date())), null, 'the saved Stats copy is dropped');
  assert.equal(spAmount.status, 200);
  assert.equal((await spAmount.json()).amount, 650);
  assert.deepEqual(sheets.sheets.get('sponsors!Sponsors')[1].slice(7, 9), ['Confirmed', 650]);
  for (const bad of [{}, { amount: '' }, { amount: -5 }, { amount: 'abc' }, { status: 'Bogus', amount: 5 }]) {
    assert.equal((await spUpdate(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(sheets.sheets.get('sponsors!Sponsors')[1].slice(7, 9), ['Confirmed', 650]);

  // Logo received by email: a label only; any other text is refused.
  assert.equal((await spUpdate({ logo: 'Received by email' })).status, 200);
  assert.equal(sheets.sheets.get('sponsors!Sponsors')[1][9], 'Received by email');
  assert.equal((await spUpdate({ logo: 'https://evil.test/x.png' })).status, 400);
  assert.equal((await spUpdate({ logo: '' })).status, 200);
  assert.equal(sheets.sheets.get('sponsors!Sponsors')[1][9], '');

  // A confirmed sponsor without a logo has an upload link on the board, once the secret is set.
  const linkOf = async (e) => (await (await handler.fetch(new Request('https://apwann.org/api/board/sponsors', { headers: authHeaders }), e)).json()).sponsors[0].logoUploadUrl;
  assert.equal(await linkOf({ ...env, LOGO_TOKEN_SECRET: '' }), '');
  assert.match(await linkOf({ ...env, LOGO_TOKEN_SECRET: 'x'.repeat(32) }), /\/sponsor\/logo\/\?token=/);

  // Moving a sponsor to another luncheon returns the row's new key; "" clears it; a clash is refused.
  const spRow = () => sheets.sheets.get('sponsors!Sponsors')[1];
  const moved = await spUpdate({ eventId: 'm202703', luncheon: 'March 2027 luncheon' });
  assert.equal(moved.status, 200);
  assert.match((await moved.json()).key, /\|m202703$/);
  assert.deepEqual([spRow()[5], spRow()[6], spRow()[7], spRow()[8]], ['March 2027 luncheon', 'm202703', 'Confirmed', 650]);
  for (const bad of [{ eventId: 'm202703' }, { eventId: '=1+1', luncheon: 'x' }]) assert.equal((await spUpdate(bad)).status, 400);
  const twin = spRow().slice();
  twin[6] = 'm202705';
  twin[12] = 'sp_twin';
  sheets.sheets.get('sponsors!Sponsors').push(twin);
  assert.equal((await spUpdate({ eventId: 'm202705', luncheon: 'May 2027 luncheon' })).status, 409);
  assert.equal(spRow()[6], 'm202703');
  assert.equal((await spUpdate({ eventId: '' })).status, 200);
  assert.deepEqual([spRow()[5], spRow()[6]], ['', '']);

  // Email button: a draft to the address on the row, whatever the request says
  const relayed = [];
  const mailer = createHandler({ sheets, rosterLock, nowMs: nowSec * 1000, fetchImpl: async (url, init) => {
    if (!String(url).includes('script.test')) return fetchImpl(url, init);
    relayed.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, threadId: '19ab' }));
  } });
  const spDraft = (body, e = { ...env, CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k' }) => mailer.fetch(new Request('https://apwann.org/api/board/sponsors/draft', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), e);
  const mailKey = (await (await handler.fetch(new Request('https://apwann.org/api/board/sponsors', { headers: authHeaders }), env)).json()).sponsors[0].key;
  const drafted = await spDraft({ row: mailKey, to: 'other@evil.test' });
  assert.deepEqual(await drafted.json(), { ok: true, threadId: '19ab' });
  assert.equal(relayed[0].op, 'draft-email');
  assert.equal(relayed[0].to, String(spRow()[3]).toLowerCase());
  assert.equal(relayed[0].body, `Hi ${String(spRow()[2]).split(' ')[0]},\n\n`);
  assert.equal(relayed[0].keep, true);
  assert.equal((await spDraft({ row: 'nope' })).status, 404);
  const logoEnv = { ...env, CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k', LOGO_TOKEN_SECRET: 'x'.repeat(32) };
  const draftFor = async (status, logo) => {
    const was = spRow().slice();
    Object.assign(spRow(), { 7: status, 9: logo });
    await spDraft({ row: mailKey }, logoEnv);
    Object.assign(spRow(), was);
    return relayed.at(-1).body;
  };
  assert.match(await draftFor('Confirmed', ''), /logo here[^\n]*\nhttps:\/\/apwann\.org\/sponsor\/logo\/\?token=/);
  assert.doesNotMatch(await draftFor('Inquiry', ''), /token=/);
  assert.doesNotMatch(await draftFor('Paid', 'Received by email'), /token=/, 'not asked for a logo already received');
  assert.equal((await spDraft({ row: mailKey }, { ...env, CHECKIN_URL: '', DRAFT_API_KEY: '' })).status, 503);

  // Deleting: only an Inquiry or Declined row with no invoice, and only that row.
  const spRows = () => sheets.sheets.get('sponsors!Sponsors');
  const spDelete = (row) => handler.fetch(new Request('https://apwann.org/api/board/sponsors/delete', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ row }),
  }), env);
  const listed = async () => (await (await handler.fetch(new Request('https://apwann.org/api/board/sponsors', { headers: authHeaders }), env)).json()).sponsors;
  const doomed = (await listed()).find((s) => s.sponsorId === 'sp_001').key;
  const total = spRows().length;
  assert.equal((await spDelete(doomed)).status, 409, 'a Confirmed sponsor is kept');
  assert.equal((await spDelete('')).status, 400);
  assert.equal((await spDelete('nope')).status, 404);
  assert.equal((await spUpdate({ status: 'Declined' })).status, 200);
  const invoice = spRow()[13];
  spRow()[13] = 'inv:0-1';
  const square = [];
  let sqStatus = 'PAID';
  const invoiced = createHandler({ sheets, rosterLock, nowMs: nowSec * 1000, fetchImpl: async (url, init) => {
    if (!String(url).includes('/v2/invoices')) return fetchImpl(url, init);
    square.push([init.method, String(url).split('/v2')[1], init.body]);
    if (sqStatus === 'down') return Response.json({}, { status: 500 });
    return Response.json({ invoice: { id: 'inv:0-1', version: 3, status: sqStatus } });
  } });
  const spDeleteInv = () => invoiced.fetch(new Request('https://apwann.org/api/board/sponsors/delete', { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ row: doomed }) }), env);
  for (const [st, code, error] of [['PAID', 409, 'invoice_paid'], ['PARTIALLY_PAID', 409, 'invoice_paid'], ['down', 502, 'invoice_cancel']]) {
    sqStatus = st;
    const r = await spDeleteInv();
    assert.deepEqual([r.status, (await r.json()).error], [code, error]);
  }
  assert.equal(spRows().length, total);
  assert.ok(square.every(([m]) => m === 'GET'), 'nothing cancelled yet');
  sqStatus = 'UNPAID';
  const invoicedRow = spRow().slice();
  assert.equal((await spDeleteInv()).status, 200);
  assert.deepEqual(square.at(-1), ['POST', '/invoices/inv%3A0-1/cancel', '{"version":3}']);
  assert.equal(spRows().length, total - 1);
  spRows().splice(1, 0, invoicedRow);
  assert.equal((await rosterLock.dispatch('sponsor-delete', { row: doomed })).error, 'in_use', 'never without cancelling');
  spRow()[13] = '';
  const kept = spRows().filter((_, i) => i !== 1).map((r) => r[12]);
  const removed = spRow().slice();
  assert.equal((await spDelete(doomed)).status, 200);
  assert.equal(spRows().length, total - 1);
  assert.deepEqual(spRows().map((r) => r[12]), kept);
  removed[13] = invoice;
  spRows().splice(1, 0, removed);

  // GET /api/board/feedback names people who left their name or email, behind Access only
  assert.equal((await handler.fetch(new Request('https://apwann.org/api/board/feedback'), env)).status, 401);
  const fbGet = await handler.fetch(new Request('https://apwann.org/api/board/feedback', { headers: authHeaders }), env);
  assert.equal(fbGet.status, 200);
  assert.equal(fbGet.headers.get('Cache-Control'), 'private, no-store');
  const fbJson = await fbGet.json();
  assert.equal(fbJson.luncheons[0].overall, 5);
  const [said] = fbJson.luncheons[0].comments;
  assert.deepEqual([said.text, said.name, said.email], ['Great talk', 'Hidden Name', 'hidden@nv.gov']);
  const fbTab = sheets.sheets.get('checkin!Feedback');
  fbTab.push(['2027-01-22T10:05:00Z', 'EVT1', 'Jan Luncheon', 3, '', '', '', '', ''],
    ['2027-01-22T10:06:00Z', 'EVT1', 'Jan Luncheon', 4, '', '', '', '', 'quiet@nv.gov']);
  const later = (await (await handler.fetch(new Request('https://apwann.org/api/board/feedback', { headers: authHeaders }), env)).json()).luncheons[0];
  assert.equal(later.responses, 3);
  assert.deepEqual(later.comments.map((c) => [c.text, c.email]), [['', 'quiet@nv.gov'], ['Great talk', 'hidden@nv.gov']], 'a rating alone is listed only with an email');

  // Feedback about the website and so on is apart from the luncheons and has no rating
  fbTab.push(['2027-01-23T10:00:00Z', 'topic-website', 'Website', '', '', 'Broken link', '', 'Ann Lee', 'ann@x.com']);
  const mixed = await (await handler.fetch(new Request('https://apwann.org/api/board/feedback', { headers: authHeaders }), env)).json();
  assert.deepEqual(mixed.luncheons.map((l) => l.responses), [3]);
  assert.deepEqual(mixed.other.map((o) => [o.name, o.responses, o.overall, o.comments[0].overall, o.comments[0].text]), [['Website', 1, null, null, 'Broken link']]);
  assert.deepEqual(mixed.other[0].comments[0].reply, { subject: 'Your APWA feedback — Website', text: 'Hi Ann,\n\nThank you for your feedback. You wrote:\n\n"Broken link"\n\n' });

  // Reply: a draft to the address on the row, whatever the request says
  const fbDraft = (body, headers = authHeaders, e = { ...env, CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k' }) => mailer.fetch(new Request('https://apwann.org/api/board/feedback/draft', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), e);
  assert.deepEqual(await (await fbDraft({ row: said.key, to: 'other@evil.test' })).json(), { ok: true, threadId: '19ab' });
  const reply = relayed.at(-1);
  assert.deepEqual([reply.op, reply.to, reply.keep], ['draft-email', 'hidden@nv.gov', true]);
  assert.match(reply.body, /^Hi Hidden,\n\nThank you for your feedback on the Jan Luncheon\. You wrote:\n\n"Great talk"\n\nTopics you would like next: "Bridge design"\n\n$/);
  assert.equal((await fbDraft({ row: 'nope' })).status, 404);
  assert.equal((await fbDraft({})).status, 400);
  assert.equal((await fbDraft({ row: said.key }, {})).status, 401);
  assert.equal((await fbDraft({ row: said.key }, authHeaders, { ...env, CHECKIN_URL: '', DRAFT_API_KEY: '' })).status, 503);
});

test('sync-access-policy extracts officer emails, honors access_email, and always includes apwann.chair@gmail.com', () => {
  const sampleYaml = `
term: "2026-2027"
officers:
  - name: "Officer One"
    email: "one@city.gov"
    access_email: "one.personal@gmail.com"
  - name: "Officer Two"
    email: "Two@Company.com"
  - name: "Duplicate"
    email: "two@company.com"
`;
  const emails = extractAccessEmails(sampleYaml);
  assert.deepEqual(emails, [
    'one.personal@gmail.com',
    'two@company.com',
    ALWAYS_INCLUDE_EMAIL,
  ]);

  const policy = buildAccessPolicyPayload(emails);
  assert.equal(policy.decision, 'allow');
  assert.deepEqual(policy.include, [
    { email: { email: 'one.personal@gmail.com' } },
    { email: { email: 'two@company.com' } },
    { email: { email: 'apwann.chair@gmail.com' } },
  ]);

  // Verify against real repository officers.yml
  const realYaml = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'officers.yml'), 'utf8');
  const realEmails = extractAccessEmails(realYaml);
  assert.equal(realEmails.includes(ALWAYS_INCLUDE_EMAIL), true);
  assert.equal(realEmails.includes('rrice7423@gmail.com') || realEmails.includes('randy.rice@redwoodmaterials.com'), true);
  assert.equal(realEmails.length >= 9, true);
});

test('/api/health says when the hourly update from Square has stopped, and nothing private', async () => {
  const env = { APWA_KV: createMemoryKV() };
  const ask = async (at) => {
    if (at) await env.APWA_KV.put('reconcile:last', JSON.stringify({ ok: true, at, admittedOrders: 31 }));
    const res = await createHandler({ nowMs: Date.parse('2027-01-20T18:00:00Z') }).fetch(new Request('https://apwann.org/api/health'), env);
    return [res.status, await res.json()];
  };
  assert.equal((await ask())[0], 503, 'never updated');
  assert.deepEqual(await ask('2027-01-20T16:15:00Z'), [200, { ok: true, service: 'apwa-nn-api', env: 'production', squareAt: '2027-01-20T16:15:00Z' }]);
  assert.deepEqual((await ask('2027-01-20T14:15:00Z')).map((x) => x.ok ?? x), [503, false]);
});

test('/api/health and /jobs proxy work as expected', async () => {
  const proxiedUrls = [];
  const handler = createHandler({
    fetchImpl: async (url) => {
      proxiedUrls.push(url);
      return new Response('<html>Jobs</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    },
  });
  const env = { SQUARE_ENV: 'production', JOBS_ORIGIN: 'https://apwann-chair.github.io/apwa-nn-jobs-board' };

  const health = await handler.fetch(new Request('https://apwann.org/api/health'), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'apwa-nn-api', env: 'production' });

  const jobsRedirect = await handler.fetch(new Request('https://apwann.org/jobs?q=pe'), env);
  assert.equal(jobsRedirect.status, 301);
  assert.equal(jobsRedirect.headers.get('location'), '/jobs/?q=pe');
  assert.equal(proxiedUrls.length, 0);

  const jobsIndex = await handler.fetch(new Request('https://apwann.org/jobs/'), env);
  assert.equal(jobsIndex.status, 200);
  assert.equal(proxiedUrls[0], 'https://apwann-chair.github.io/apwa-nn-jobs-board/');

  const jobs = await handler.fetch(new Request('https://apwann.org/jobs/jobs.json?v=1'), env);
  assert.equal(jobs.status, 200);
  assert.equal(proxiedUrls[1], 'https://apwann-chair.github.io/apwa-nn-jobs-board/jobs.json?v=1');
});

test('sponsorRowKey produces matching keys for Date, epoch ms, numeric string, and ISO string timestamps', () => {
  const tsMs = 1798884000123;
  const iso = new Date(tsMs).toISOString();
  const makeRow = (received) => {
    const row = SP_HEAD.map(() => '');
    row[SP_C.Received] = received;
    row[SP_C.Email] = ' Sponsor@Co.COM ';
    row[SP_C['Event ID']] = ' EVT1 ';
    return row;
  };
  const expected = `${tsMs}|sponsor@co.com|EVT1`;
  assert.equal(sponsorRowKey(makeRow(new Date(tsMs))), expected);
  assert.equal(sponsorRowKey(makeRow(tsMs)), expected);
  assert.equal(sponsorRowKey(makeRow(String(tsMs))), expected);
  assert.equal(sponsorRowKey(makeRow(iso)), expected);
});
