// The board meeting calendar: a private address for each officer, first Thursdays, and what the board sets.
import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { createHandler } from '../src/index.js';
import { createMemoryKV, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM = 'team.cloudflareaccess.com', NOW = Date.parse('2026-12-29T20:00:00Z');
const YML = (...emails) => 'officers:\n' + emails.map((e) => `  - name: X\n    email: ${e}\n`).join('');

async function setup(more = {}) {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('k1');
  const env = { APWA_KV: createMemoryKV(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: 'aud', PDH_TOKEN_SECRET: 's3cret', ...more };
  const state = { yml: YML('pat@nv.gov', 'lee@nv.gov'), now: NOW };
  const fetchImpl = async (url) => (String(url).includes('/certs') ? Response.json({ keys: [publicJwk] })
    : String(url).includes('officers.yml') && state.yml ? new Response(state.yml) : new Response('', { status: 404 }));
  const run = (req) => createHandler({ fetchImpl, sendEmail: null, nowMs: state.now }).fetch(req, env, {});
  const board = async (email, body) => {
    const jwt = await signRs256Jwt({ aud: 'aud', iss: 'https://' + TEAM, email, exp: state.now / 1000 + 300 }, privateKey, { alg: 'RS256', kid: 'k1' });
    const res = await run(new Request('https://apwann.org/api/board/calendar', { method: body ? 'POST' : 'GET', headers: { 'Cf-Access-Jwt-Assertion': jwt }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: res.status, ...(await res.json()) };
  };
  const ics = async (url) => { const res = await run(new Request(url)); return { status: res.status, headers: res.headers, text: (await res.text()).replace(/\r\n /g, '') }; };
  return { env, state, board, ics, run };
}

test('each officer gets an address of their own; it holds the first Thursdays, noon to one in Reno', async () => {
  const { board, ics } = await setup();
  const pat = await board('Pat@nv.gov'), lee = await board('lee@nv.gov');
  assert.match(pat.url, /^https:\/\/apwann\.org\/api\/public\/board-calendar\/[\w-]{43}\.ics$/);
  assert.notEqual(pat.url, lee.url);
  assert.equal((await board('pat@nv.gov')).url, pat.url, 'the same every time');
  assert.deepEqual([pat.month, pat.date, pat.start, pat.end, pat.place], ['2027-01', '2027-01-07', '12:00', '13:00', '']);
  const cal = await ics(pat.url);
  assert.equal(cal.status, 200);
  assert.match(cal.headers.get('Content-Type'), /^text\/calendar/);
  assert.equal(cal.headers.get('Cache-Control'), 'private, no-store');
  assert.match(cal.text, /DTSTART:20270107T200000Z\r\nDTEND:20270107T210000Z/);
  assert.match(cal.text, /DTSTART:20270701T190000Z/, 'summer time');
  assert.equal(cal.text.match(/BEGIN:VEVENT/g).length, 16);
  assert.doesNotMatch(cal.text, /LOCATION/);
  const file = await ics(pat.url + '?file=1');
  assert.match(file.headers.get('Content-Disposition'), /^attachment; filename="board-meetings\.ics"$/);
  assert.equal(cal.headers.get('Content-Disposition'), null);
  assert.match(file.text, /BEGIN:VEVENT\r\nUID:board-2027-01@/);
  assert.doesNotMatch(file.text, /board-2026-/, 'a phone gets only the coming ones');
});

test('a guess, a changed address and someone off the officer list get nothing', async () => {
  const { board, ics, state, run } = await setup();
  const { url } = await board('lee@nv.gov');
  for (const u of [url.replace(/.{5}\.ics$/, 'AAAAA.ics'), url.replace('.ics', ''), url.replace(/[\w-]{43}/, ''), url.replace(/[\w-]{43}/, 'lee@nv.gov')]) assert.equal((await ics(u)).status, 404, u);
  assert.equal((await run(new Request(url, { method: 'POST' }))).status, 405);
  assert.equal((await run(new Request('https://apwann.org/api/board/calendar'))).status, 401);
  state.yml = YML('pat@nv.gov', 'new@nv.gov');
  state.now += 11 * 60e3;
  assert.equal((await ics(url)).status, 404, 'Lee left the board');
  assert.equal((await ics((await board('pat@nv.gov')).url)).status, 200);
});

test('time and place are for every meeting; a changed date moves only that one', async () => {
  const { board, ics, state } = await setup();
  const { url } = await board('pat@nv.gov');
  const saved = await board('lee@nv.gov', { month: '2027-01', date: '2027-01-06', start: '11:30', end: '12:30', place: 'Main St, Reno; back room\nEVIL:1' });
  assert.deepEqual([saved.status, saved.date, saved.start], [200, '2027-01-06', '11:30']);
  const { text } = await ics(url);
  assert.match(text, /UID:board-2027-01@[^\r]*\r\nDTSTAMP:20261229T200000Z\r\nDTSTART:20270106T193000Z/);
  assert.match(text, /DTSTART:20270204T193000Z/);
  assert.equal(text.match(/LOCATION:Main St\\, Reno\\; back room EVIL:1\r\n/g).length, 16);
  state.now = Date.parse('2027-01-07T18:00:00Z');
  assert.equal((await board('pat@nv.gov')).date, '2027-02-04', 'the January meeting is over');
  state.now = NOW;
  assert.equal((await board('pat@nv.gov', { month: '2027-01', date: '2027-01-07', start: '12:00', end: '13:00', place: '' })).date, '2027-01-07', 'back to the usual day');
});

test('a wrong entry is refused and changes nothing', async () => {
  const { board, env } = await setup();
  const ok = { month: '2027-01', date: '2027-01-07', start: '12:00', end: '13:00', place: '' };
  for (const bad of [{ date: '' }, { date: '2027-02-31' }, { date: '2027-06-03' }, { month: 'x' }, { end: '11:00' }, { start: '25:00' }]) assert.equal((await board('pat@nv.gov', { ...ok, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal(await env.APWA_KV.get('board-meeting'), null);
});

test('a first Thursday stays the meeting day on a holiday; without its key the calendar is off', async () => {
  const { board, state } = await setup();
  state.now = Date.parse('2031-12-20T20:00:00Z');
  assert.equal((await board('pat@nv.gov')).date, '2032-01-01');
  assert.equal((await (await setup({ PDH_TOKEN_SECRET: '' })).board('pat@nv.gov')).status, 503);
});
