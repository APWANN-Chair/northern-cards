import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { createHandler } from '../src/index.js';
import { toLittleText } from '../src/linkedin.js';
import { createMemoryKV, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM = 'apwann.cloudflareaccess.com';
const NOW = 1_780_000_000;
const PIC = 'https://apwann.org/social/luncheon-EV1-square.png';

async function setup({ secrets = true, postStatus = 201, pictureOk = true } = {}) {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('li-1');
  const kv = createMemoryKV();
  const env = {
    APWA_KV: kv, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: 'aud-li',
    ...(secrets ? { LINKEDIN_CLIENT_ID: 'cid', LINKEDIN_CLIENT_SECRET: 'csecret' } : {}),
  };
  const calls = [];
  const reply = (body, status = 200, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers });
  const fetchImpl = async (input, init = {}) => {
    const url = String(input?.url || input);
    if (url.includes('/cdn-cgi/access/certs')) return reply({ keys: [publicJwk] });
    if (url.endsWith('/officers.yml')) return reply({}, 404);
    calls.push({ url, init });
    if (url.endsWith('/oauth/v2/accessToken')) return reply({ access_token: 'tok-secret', expires_in: 5184000 });
    if (url.endsWith('/v2/userinfo')) return reply({ sub: 'abc123', name: 'Pat Chair' });
    if (url.includes('/social/')) return pictureOk ? new Response(new Uint8Array([1, 2, 3])) : reply({}, 404);
    if (url.includes('initializeUpload')) return reply({ value: { uploadUrl: 'https://upload.test/x', image: 'urn:li:image:I1' } });
    if (url === 'https://upload.test/x') return reply(null, 201);
    if (url.endsWith('/rest/posts')) return postStatus === 201 ? reply(null, 201, { 'x-restli-id': 'urn:li:share:77' }) : reply({ message: 'nope' }, postStatus);
    throw new Error('unexpected fetch ' + url);
  };
  const handler = createHandler({ fetchImpl, nowMs: NOW * 1000 });
  const as = async (email, path, { body, method = body ? 'POST' : 'GET', type = 'application/json' } = {}) => {
    const jwt = await signRs256Jwt({ aud: ['aud-li'], iss: `https://${TEAM}`, email, exp: NOW + 3600 }, privateKey, { alg: 'RS256', typ: 'JWT', kid: 'li-1' });
    return handler.fetch(new Request('https://apwann.org/api/board/linkedin' + path, {
      method, redirect: 'manual', headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': type }, body: body && JSON.stringify(body),
    }), env);
  };
  const connect = async (email) => {
    const to = new URL((await as(email, '/connect')).headers.get('Location'));
    return { to, res: await as(email, '/callback?code=C1&state=' + to.searchParams.get('state')) };
  };
  return { kv, env, calls, handler, as, connect };
}

test('LinkedIn: caption text is escaped and hashtags still work', () => {
  assert.equal(toLittleText('Lunch (Reno) #APWA @me a_b'), 'Lunch \\(Reno\\) {hashtag|\\#|APWA} \\@me a\\_b');
  assert.equal(toLittleText('https://apwann.org/register/#top C# 100%'), 'https://apwann.org/register/\\#top C\\# 100%');
});

test('LinkedIn: needs the board sign-in, and says when it is not set up', async () => {
  const s = await setup({ secrets: false });
  assert.equal((await s.handler.fetch(new Request('https://apwann.org/api/board/linkedin'), s.env)).status, 401);
  assert.equal((await (await s.as('a@apwann.org', '')).json()).configured, false);
  assert.equal((await s.as('a@apwann.org', '/post', { body: { caption: 'x', picture: PIC } })).status, 503);
});

test('LinkedIn: an officer connects, posts the picture and caption, and disconnects', async () => {
  const s = await setup();
  const { to, res } = await s.connect('a@apwann.org');
  assert.equal(to.origin + to.pathname, 'https://www.linkedin.com/oauth/v2/authorization');
  assert.equal(to.searchParams.get('redirect_uri'), 'https://apwann.org/api/board/linkedin/callback');
  assert.equal(to.searchParams.get('scope'), 'openid profile w_member_social');
  assert.equal(res.headers.get('Location'), 'https://apwann.org/board/?linkedin=connected#promo');
  assert.ok(![...s.kv.store.values()].some((v) => String(v).includes('tok-secret')), 'the token is not readable in KV');

  const status = await (await s.as('a@apwann.org', '')).json();
  assert.deepEqual([status.connected, status.name], [true, 'Pat Chair']);
  assert.ok(!JSON.stringify(status).includes('tok-secret'));
  assert.equal((await (await s.as('b@apwann.org', '')).json()).connected, false, 'other officers are not connected');

  const out = await (await s.as('a@apwann.org', '/post', { body: { caption: 'Join us #APWA', picture: PIC, title: 'January Luncheon' } })).json();
  assert.deepEqual(out, { ok: true, url: 'https://www.linkedin.com/feed/update/urn:li:share:77/' });
  const upload = s.calls.find((c) => c.url === 'https://upload.test/x');
  assert.equal(upload.init.body.byteLength, 3);
  const sent = JSON.parse(s.calls.find((c) => c.url.endsWith('/rest/posts')).init.body);
  assert.equal(sent.author, 'urn:li:person:abc123');
  assert.equal(sent.commentary, 'Join us {hashtag|\\#|APWA}');
  assert.deepEqual(sent.content.media, { id: 'urn:li:image:I1', altText: 'January Luncheon' });

  // The picture is found from its R2 address or its path alone, too
  s.env.R2_PUBLIC_BASE = 'https://cdn.apwann.org/assets/';
  for (const picture of ['https://cdn.apwann.org/assets/social/jan-sq.png', '/social/jan-sq.png?v=1']) {
    s.calls.length = 0;
    assert.equal((await s.as('a@apwann.org', '/post', { body: { caption: 'x', picture } })).status, 200, picture);
    assert.ok(s.calls.some((c) => c.url.endsWith('/social/jan-sq.png')), picture);
  }

  await s.as('a@apwann.org', '/disconnect', { body: {} });
  assert.equal((await s.as('a@apwann.org', '/post', { body: { caption: 'x', picture: PIC } })).status, 409);
});

test('LinkedIn: a sign-in started by someone else, or used twice, is refused', async () => {
  const s = await setup();
  const state = new URL((await s.as('a@apwann.org', '/connect')).headers.get('Location')).searchParams.get('state');
  assert.match((await s.as('b@apwann.org', '/callback?code=C&state=' + state)).headers.get('Location'), /linkedin=expired/);
  assert.match((await s.as('a@apwann.org', '/callback?error=user_cancelled_login&state=' + state)).headers.get('Location'), /linkedin=cancelled/);
  assert.match((await s.as('a@apwann.org', '/callback?code=C&state=' + state)).headers.get('Location'), /linkedin=expired/);
  assert.equal(s.calls.length, 0, 'LinkedIn was never asked for a token');
});

test('LinkedIn: nothing is posted without the picture, from a non-JSON request, or with a dead token', async () => {
  const noPic = await setup({ pictureOk: false });
  await noPic.connect('a@apwann.org');
  assert.equal((await noPic.as('a@apwann.org', '/post', { body: { caption: 'x', picture: PIC } })).status, 502);
  assert.equal((await noPic.as('a@apwann.org', '/post', { body: { caption: 'x', picture: 'https://evil.test/a.png' } })).status, 502);
  assert.equal((await noPic.as('a@apwann.org', '/post', { body: { caption: 'x', picture: PIC }, type: 'text/plain' })).status, 415);
  assert.ok(!noPic.calls.some((c) => c.url.includes('/rest/') || c.url.includes('evil')));

  const dead = await setup({ postStatus: 401 });
  await dead.connect('a@apwann.org');
  assert.equal((await dead.as('a@apwann.org', '/post', { body: { caption: 'x', picture: PIC } })).status, 409);
  assert.equal((await (await dead.as('a@apwann.org', '')).json()).connected, false);
});
