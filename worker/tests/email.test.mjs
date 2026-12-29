import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { HC_HEAD, SHEET_HEADCOUNT, SHEET_MEMBERS, SHEET_SPONSORS, SP_HEAD } from '../src/constants.js';
import { assembleNewsletter, buildAdHocEmail, resolveAudience, sanitizeEmailHtml } from '../src/email-composer.js';
import { createHandler } from '../src/index.js';
import { RosterLock } from '../src/roster-lock.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';
import { boardSource } from '../../build/board-page.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-email';
const SCRIPT_URL = 'https://script.google.com/macros/s/MOCK/exec';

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
  assert.equal(/width\s*=\s*["']?1["'\s>]/i.test(newsletter.html), false);

  const adhoc = buildAdHocEmail({ subject: 'Special Notice', bodyText: 'Board meeting moved to Room B.' });
  assert.equal(adhoc.html.includes('{{unsubUrl}}'), true);
  assert.equal(adhoc.text.includes('{{unsubUrl}}'), true);
  assert.equal(adhoc.html.includes('Board meeting moved to Room B.'), true);
});

test('/api/board/email/* enforces Access auth, and the test goes through the chapter Gmail only to the officer who asked', async () => {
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
    CHECKIN_URL: SCRIPT_URL,
    DRAFT_API_KEY: 'send-key',
    CHAIR_EMAIL: 'chair@apwann.org',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url === SCRIPT_URL) {
      const body = JSON.parse(init.body);
      if (body.op === 'send-email') sent.push(body);
      return new Response(JSON.stringify({ ok: true, signature: '', pictures: [] }), { status: 200 });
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
  assert.equal(testJson.subject, '[TEST] Update');
  assert.equal(sent.length, 1);
  assert.equal(testJson.messageId, sent[0].id);
  assert.deepEqual([sent[0].key, sent[0].to, sent[0].cc, sent[0].replyTo, sent[0].subject], ['send-key', 'kelly.dustin@ges-west.com', undefined, 'kelly.dustin@ges-west.com', '[TEST] Update']);
  for (const copy of [sent[0].htmlBody, sent[0].body]) {
    assert.equal(copy.includes('Hello branch!'), true);
    assert.equal(copy.includes('https://apwann.org/join/?leave'), true);
    assert.equal(copy.includes('{{unsubUrl}}'), false);
  }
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
  assert.match(adhoc.html, /<p style="[^"]*">Hi<\/p>/);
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
  assert.match(res.html, /Location<\/td><td[^>]*>3800 South Virginia Street, Reno, NV 89502/);
  assert.equal(res.text.includes('Location: 3800 South Virginia Street, Reno, NV 89502'), true);
});

test('email/test and email/draft answer 502 when the chapter Gmail cannot be reached, and 503 when it is not set up', async () => {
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
    CHECKIN_URL: SCRIPT_URL,
    DRAFT_API_KEY: 'send-key',
    CHAIR_EMAIL: 'chair@apwann.org',
  };
  const rosterLock = new RosterLock({}, env, { sheets });
  const fetchImpl = async (url) => {
    if (url.includes('/cdn-cgi/access/certs')) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 });
    }
    if (url === SCRIPT_URL) {
      throw new Error('Gmail network down');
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

  const post = (path, body, e = env) => handler.fetch(new Request(`https://apwann.org/api/board/email/${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ mode: 'adhoc', subject: 'S', bodyText: 'B', ...body }),
  }), e);

  const testErr = await post('test', {});
  assert.equal(testErr.status, 502);
  assert.deepEqual(await testErr.json(), { ok: false, error: 'Gmail send failed: Gmail network down' });

  const draftErr = await post('draft', { audience: 'all', expectedCount: 1 });
  assert.equal(draftErr.status, 502);
  assert.deepEqual(await draftErr.json(), { ok: false, error: 'Gmail draft failed: Gmail network down' });

  const notSetUp = { ...env, CHECKIN_URL: '' };
  const testOff = await post('test', {}, notSetUp);
  assert.equal(testOff.status, 503);
  assert.deepEqual(await testOff.json(), { ok: false, error: 'email_unconfigured' });
  assert.equal((await post('draft', { audience: 'all', expectedCount: 1 }, notSetUp)).status, 503);
});

test('sanitizeEmailHtml keeps a text color and nothing else from span and font', () => {
  assert.equal(sanitizeEmailHtml('<p><font color="#C62828" face="x">R</font><span style="color: rgb(27, 58, 107); position:fixed" onclick="x()">N</span></p>'),
    '<p><span style="color:#c62828">R</span><span style="color:#1b3a6b">N</span></p>');
  assert.equal(sanitizeEmailHtml('<span style="background-color: rgb(255, 243, 163); background:url(x)">H</span>'), '<span style="background-color:#fff3a3">H</span>');
  assert.equal(sanitizeEmailHtml('<a data-button href="https://apwann.org/" onclick="x()">Go</a><a href="https://apwann.org/?x= data-button">No</a>'),
    '<a href="https://apwann.org/" data-button>Go</a><a href="https://apwann.org/?x= data-button">No</a>');
  assert.match(buildAdHocEmail({ bodyHtml: '<p><a data-button href="https://apwann.org/">Go</a> <a href="https://apwann.org/jobs/">Jobs</a></p>' }).html,
    /<a style="display:inline-block;background:#D9481F[^"]*" href="https:\/\/apwann.org\/">Go<\/a> <a style="color:#0E8FB0;font-weight:600;" href="https:\/\/apwann.org\/jobs\/">Jobs/);
  for (const bad of ['style="color:url(https://x.test)"', 'style="background-color:red"', 'style="color:rgb(1,2,999)"', 'color="red;x:y"', 'style="color:#1B3A6B\\"']) {
    assert.equal(sanitizeEmailHtml(`<span ${bad}>x</span>`), '<span>x</span>');
  }
  const colored = sanitizeEmailHtml('<p><font color="#c62828">R</font></p>');
  assert.equal(sanitizeEmailHtml(colored), colored, 'a saved message comes back the same');
});

test('moving emoji go inside the text, and every one the board offers is there and allowed', async () => {
  const at = 'https://apwann.org/assets/emoji/';
  assert.equal(sanitizeEmailHtml(`<p>Hi <img onload="x()" src="${at}1f69c.gif" alt="<b>" width="900"></p>`), `<p>Hi <img src="${at}1f69c.gif" alt="🚜" width="40"></p>`);
  for (const name of ['zz', '../gifs/cone', '1F69C', '41', '3c', '22_3e', 'd800', 'ffffff', '1f69c.gif?x=']) assert.equal(sanitizeEmailHtml(`<img src="${at}${name}.gif">`), '', name);
  assert.match(buildAdHocEmail({ bodyHtml: `<p>Plow <img src="${at}1f69c.gif"></p>` }).text, /Plow 🚜/, 'the plain text copy has the emoji itself');
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../../assets/emoji/', import.meta.url);
  const all = JSON.parse(readFileSync(new URL('list.json', dir), 'utf8')).flatMap((g) => g[1]), codes = all.filter((e) => e[3]).map((e) => e[3]);
  assert.ok(all.length > 1500 && codes.length > 500);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.gif')).map((f) => f.slice(0, -4)).sort(), [...codes].sort());
  for (const c of codes) assert.match(sanitizeEmailHtml(`<img src="${at}${c}.gif">`), /^<img src="[^"]+" alt="[^"]+" width="40">$/, c);
});

test('the only pictures inside the text are the chapter GIFs, and the board offers exactly those', async () => {
  const at = 'https://apwann.org/assets/gifs/';
  assert.equal(sanitizeEmailHtml(`<p><img onerror="x()" src="${at}cone.gif" alt="y"></p>`), `<p><img src="${at}cone.gif" alt="Traffic cone" width="120"></p>`);
  for (const src of [at + 'nope.gif', at + 'constructor.gif', 'https://evil.test/cone.gif', at + '../cone.gif', 'data:image/gif;base64,R0lG']) assert.equal(sanitizeEmailHtml(`<img src="${src}">`), '');
  const { readFileSync, readdirSync } = await import('node:fs');
  const root = new URL('../../', import.meta.url);
  const line = /const ED_GIFS=(.*)/.exec(boardSource())[1];
  const offered = [...line.matchAll(/\['([a-z-]+)','/g)].map((m) => m[1]).sort();
  assert.deepEqual(readdirSync(new URL('assets/gifs/', root)).map((f) => f.replace('.gif', '')).sort(), offered);
  for (const name of offered) assert.match(sanitizeEmailHtml(`<img src="${at}${name}.gif">`), /^<img /, name);
});
