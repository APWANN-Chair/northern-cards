import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache } from '../src/auth.js';
import { createHandler } from '../src/index.js';
import { generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'board-aud-removed';
const NOW_SEC = 1_780_000_000;

test('removed addresses answer 404, for a signed-in officer too, and nothing is sent or written', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('gone-k1');
  const asked = [];
  const handler = createHandler({
    nowMs: NOW_SEC * 1000,
    sheets: new Proxy({}, { get: (_, op) => () => { throw new Error(`Sheets ${String(op)} called`); } }),
    sendEmail: async () => { throw new Error('an email was sent'); },
    fetchImpl: async (url) => {
      if (String(url).includes('/cdn-cgi/access/certs')) return Response.json({ keys: [publicJwk] });
      asked.push(String(url));
      return new Response('{}', { status: 404 });
    },
  });
  const jwt = await signRs256Jwt({
    aud: AUD, iss: `https://${TEAM_DOMAIN}`, email: 'Kelly.Dustin@ges-west.com', exp: NOW_SEC + 300,
  }, privateKey, { alg: 'RS256', kid: 'gone-k1' });
  const env = { ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUD, CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k' };
  const paths = [
    '/api/webhooks/ses',
    '/api/public/unsubscribe',
    '/api/board/email/send',
    '/api/board/headcount/send',
  ];
  for (const path of paths) {
    const res = await handler.fetch(new Request(`https://apwann.org${path}`, {
      method: 'POST',
      headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: 'EVT1', email: 'a@nv.gov', confirmed: true, expectedCount: 0 }),
    }), env);
    assert.equal(res.status, 404, path);
  }
  assert.deepEqual(asked.filter((url) => url.includes('script.test')), []);
});
