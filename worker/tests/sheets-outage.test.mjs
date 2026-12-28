// A Google Sheets outage must be reported, never shown as "nothing there".
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../src/index.js';
import { readTab } from '../src/sheets.js';
import { runRunbookCrons } from '../src/runbook.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const down = () => ({ ...createMockSheets(), getValues: async () => { throw new Error('Sheets API error: HTTP 503'); } });
const env = () => ({
  APWA_KV: createMemoryKV(), ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', ACCESS_AUD: 'aud',
  CHECKIN_SHEET_ID: 'checkin', SPONSORS_SHEET_ID: 'sponsors', SPEAKERS_SHEET_ID: 'speakers', MEMBERS_SHEET_ID: 'members',
  PDH_TOKEN_SECRET: 's', CHAIR_EMAIL: 'chair@apwann.org', TREASURER_EMAIL: 'treasurer@apwann.org',
});

test('readTab: a tab never created is empty, anything else is an error', async () => {
  const fail = (m) => ({ sheets: { getValues: async () => { throw new Error(m); } } });
  assert.deepEqual(await readTab({}, 'x', 'Headcount!A:I', fail('Sheets API error: Unable to parse range: Headcount!A:I')), []);
  await assert.rejects(readTab({}, 'x', 'Headcount!A:I', fail('Sheets API error: HTTP 503')), (e) => e.sheetsRead === true);
});

test('board lists and the newsletter audience say Google Sheets could not be read', async () => {
  const { privateKey, publicJwk } = await generateRsaKeyPair('k');
  const now = Math.floor(Date.now() / 1000);
  const jwt = await signRs256Jwt({ aud: 'aud', iss: 'https://t.cloudflareaccess.com', email: 'chair@apwann.org', exp: now + 600, iat: now }, privateKey, { alg: 'RS256', kid: 'k' });
  const e = env();
  const fetchImpl = async (url) => (String(url).includes('/cdn-cgi/access/certs')
    ? new Response(JSON.stringify({ keys: [publicJwk] })) : new Response('{}', { status: 404 }));
  const handler = createHandler({ sheets: down(), fetchImpl, sendEmail: async () => {}, draftEmail: async () => ({}) });
  const ask = (path, body) => handler.fetch(new Request('https://apwann.org/api/board/' + path, {
    method: body ? 'POST' : 'GET', headers: { 'Cf-Access-Jwt-Assertion': jwt }, ...(body ? { body: JSON.stringify(body) } : {}),
  }), e, {});
  for (const [path, body] of [['attendees'], ['attendees?eventId=EV1'], ['sponsors'], ['feedback'], ['speakers'], ['headcount?eventId=EV1'],
    ['sponsors/confirm', { sponsorId: 'SP-1', paymentMethod: 'check' }], ['email/preview', { type: 'adhoc', audience: 'all', subject: 'Hi', bodyText: 'Hello' }]]) {
    const res = await ask(path, body);
    const j = await res.json();
    assert.equal(res.status, 502, path + ' ' + JSON.stringify(j));
    assert.match(j.error, /Google Sheets could not be read/, path);
  }
  assert.equal(await e.APWA_KV.get('headcount:EV1'), null, 'a failed read is not kept');
});

test('PDH lookup asks to try again, for every address', async () => {
  const sent = [];
  const handler = createHandler({ sheets: down(), sendEmail: async (m) => sent.push(m), fetchImpl: async () => new Response('{}', { status: 404 }) });
  const res = await handler.fetch(new Request('https://apwann.org/api/public/pdh', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' }, body: JSON.stringify({ email: 'a@nv.gov', el: 4000 }),
  }), env(), {});
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { ok: false, error: 'unavailable' });
  assert.equal(sent.length, 0);
});

test('the 3 PM headcount email gives no total when the numbers cannot be read', async () => {
  const emails = [];
  const e = env();
  const deps = { sheets: down(), events: [{ id: 'EV1', name: 'Jan Luncheon', date: '2027-01-21' }], eventDetails: [], sendEmail: async (m) => emails.push(m) };
  await runRunbookCrons(new Date('2027-01-19T23:00:00Z'), e, deps);
  await runRunbookCrons(new Date('2027-01-19T23:10:00Z'), e, deps);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].nudgeType, 'due_3pm_unread');
  assert.doesNotMatch(emails[0].text, /FINAL GUARANTEED TOTAL|Paid registrations/);
  assert.match(emails[0].to, /treasurer@apwann\.org/);
});
