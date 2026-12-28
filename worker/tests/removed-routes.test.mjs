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
    '/api/public/join',
    '/api/public/leave',
    '/api/public/sponsor',
    '/api/public/feedback',
    '/api/board/email/send',
    '/api/board/headcount/send',
    '/api/board/promo/draft',
    '/api/board/email/lstmpl',
  ];
  for (const path of paths) {
    for (const method of ['POST', 'GET']) {
      const res = await handler.fetch(new Request(`https://apwann.org${path}`, {
        method,
        headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ eventId: 'EVT1', email: 'a@nv.gov', name: 'A', company: 'C', subject: 'S', overall: 5, el: 5000, confirmed: true, expectedCount: 0 }) } : {}),
      }), env);
      assert.equal(res.status, 404, `${method} ${path}`);
    }
  }
  assert.deepEqual(asked.filter((url) => url.includes('script.test')), []);
});
