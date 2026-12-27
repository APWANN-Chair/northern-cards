import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { createHandler } from '../src/index.js';
import { createMemoryKV, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM = 'apwann.cloudflareaccess.com';
const NOW = Date.parse('2027-01-22T20:00:00Z');

async function setup(answer, extra = {}) {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('cert-k1');
  const env = {
    APWA_KV: createMemoryKV(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: 'aud',
    CHECKIN_URL: 'https://script.google.com/macros/s/MOCK/exec', DRAFT_API_KEY: 'k1', ...extra,
  };
  const asked = [];
  const deps = {
    nowMs: NOW,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/cdn-cgi/access/certs')) return new Response(JSON.stringify({ keys: [publicJwk] }));
      asked.push(JSON.parse(init.body));
      return typeof answer === 'string' ? new Response(answer) : new Response(JSON.stringify(answer));
    },
  };
  const jwt = await signRs256Jwt({ aud: 'aud', iss: `https://${TEAM}`, email: 'officer@x.test', exp: Math.floor(NOW / 1000) + 300 }, privateKey, { alg: 'RS256', kid: 'cert-k1' });
  const post = async (body, signedIn = true) => {
    const res = await createHandler(deps).fetch(new Request('https://apwann.org/api/board/certificates', {
      method: 'POST', headers: signedIn ? { 'Cf-Access-Jwt-Assertion': jwt } : {}, body: typeof body === 'string' ? body : JSON.stringify(body),
    }), env);
    return { status: res.status, cache: res.headers.get('Cache-Control'), ...(await res.json()) };
  };
  return { post, asked };
}

test('certificates: nothing is asked of Google without a sign-in', async () => {
  const { post, asked } = await setup({ ok: true });
  assert.equal((await post({ do: 'list' }, false)).status, 401);
  assert.equal(asked.length, 0);
});

test('certificates: each request passes on only its own fields, with the key and op set here', async () => {
  const { post, asked } = await setup({ ok: true, events: [] });
  const r = await post({ do: 'list' });
  assert.deepEqual([r.status, r.ok, r.cache], [200, true, 'private, no-store']);
  assert.deepEqual(asked.pop(), { eventId: '', op: 'cert-list', key: 'k1' });
  await post({ do: 'save', eventId: 'EV2', row: 4, rowKey: 'EV2|a1|Ann  Lee|a@x.test', name: ' Ann\n Lee ', email: 'a@x.test', pdh: 1.5, topic: 'T', op: 'send-email', key: 'x', to: 'all@x.test', status: 'Paid' });
  assert.deepEqual(asked.pop(), { eventId: 'EV2', row: 4, rowKey: 'EV2|a1|Ann  Lee|a@x.test', name: 'Ann Lee', email: 'a@x.test', pdh: 1.5, topic: 'T', op: 'cert-save', key: 'k1' });
  await post({ do: 'status', eventId: 'EV2', row: 4, rowKey: 'k', action: 'skip' });
  assert.deepEqual(asked.pop(), { eventId: 'EV2', row: 4, rowKey: 'k', action: 'skip', op: 'cert-status', key: 'k1' });
  await post({ do: 'approve', eventId: 'EV2', rows: [{ row: 4, rowKey: 'k', status: 'Paid' }, null] });
  assert.deepEqual(asked.pop(), { eventId: 'EV2', rows: [{ row: 4, rowKey: 'k' }, { row: 0, rowKey: '' }], op: 'cert-approve', key: 'k1' });
  await post({ do: 'make', eventId: 'EV2', limit: 500 });
  assert.deepEqual(asked.pop(), { eventId: 'EV2', op: 'cert-make', key: 'k1' });
});

test('certificates: unknown requests and a missing luncheon stop here', async () => {
  const { post, asked } = await setup({ ok: true });
  for (const body of [{}, 'not json', { do: 'archive', eventId: 'EV2' }, { do: 'constructor', eventId: 'EV2' }, { do: 'make' }]) assert.equal((await post(body)).status, 400);
  assert.equal(asked.length, 0);
});

test('certificates: problems are in plain words, and never the word that signs the board out', async () => {
  const said = async (answer, extra) => post1(await setup(answer, extra));
  const post1 = async ({ post }) => post({ do: 'make', eventId: 'EV2' });
  const key = await said({ ok: false, error: 'key' });
  assert.equal(key.status, 502);
  assert.match(key.error, /not connected/);
  assert.match((await said({ ok: false, error: 'op' })).error, /latest update/);
  assert.equal((await said({ ok: false, error: 'No one is checked in for that event.' })).error, 'No one is checked in for that event.');
  assert.equal((await said('<html>busy</html>')).error, 'HTTP 200');
  assert.equal((await said({ ok: true }, { DRAFT_API_KEY: '' })).status, 503);
});
