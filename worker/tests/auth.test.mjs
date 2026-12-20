import assert from 'node:assert/strict';
import test from 'node:test';
import { clearJwksCache, verifyAccessJwt } from '../src/auth.js';
import { generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const TEAM_DOMAIN = 'apwann.cloudflareaccess.com';
const AUD = 'test-aud-12345';
const BASE_ENV = { ACCESS_TEAM_DOMAIN: TEAM_DOMAIN, ACCESS_AUD: AUD };

function jwksFetch(keys) {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert.equal(url, `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`);
    return new Response(JSON.stringify({ keys }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetchImpl, getCalls: () => calls };
}

test('verifyAccessJwt accepts valid RS256 Access JWT and normalizes officer email', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('k1');
  const nowSec = 1_780_000_000;
  const jwt = await signRs256Jwt({
    aud: [AUD],
    iss: `https://${TEAM_DOMAIN}`,
    email: '  Randy.Rice@RedwoodMaterials.com ',
    iat: nowSec - 60,
    nbf: nowSec - 60,
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'k1' });

  const { fetchImpl } = jwksFetch([publicJwk]);
  const req = new Request('https://apwann.org/api/board/attendees', {
    headers: { 'Cf-Access-Jwt-Assertion': jwt },
  });

  const res = await verifyAccessJwt(req, BASE_ENV, { fetchImpl, nowMs: nowSec * 1000 });
  assert.equal(res.ok, true);
  assert.equal(res.email, 'randy.rice@redwoodmaterials.com');
});

test('verifyAccessJwt rejects missing header with 401', async () => {
  clearJwksCache();
  const req = new Request('https://apwann.org/api/board/attendees');
  const res = await verifyAccessJwt(req, BASE_ENV, { fetchImpl: async () => { throw new Error('should not fetch'); } });
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
});

test('verifyAccessJwt rejects expired JWT with 401', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('k1');
  const nowSec = 1_780_000_000;
  const jwt = await signRs256Jwt({
    aud: AUD,
    iss: `https://${TEAM_DOMAIN}`,
    email: 'officer@example.com',
    exp: nowSec - 1,
  }, privateKey, { alg: 'RS256', kid: 'k1' });

  const { fetchImpl } = jwksFetch([publicJwk]);
  const req = new Request('https://apwann.org/api/board/attendees', {
    headers: { 'Cf-Access-Jwt-Assertion': jwt },
  });
  const res = await verifyAccessJwt(req, BASE_ENV, { fetchImpl, nowMs: nowSec * 1000 });
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
  assert.match(res.error, /expired/i);
});

test('verifyAccessJwt rejects wrong aud and wrong iss with 401', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('k1');
  const nowSec = 1_780_000_000;
  const { fetchImpl } = jwksFetch([publicJwk]);

  const badAudJwt = await signRs256Jwt({
    aud: 'wrong-aud',
    iss: `https://${TEAM_DOMAIN}`,
    email: 'officer@example.com',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'k1' });
  const r1 = await verifyAccessJwt(
    new Request('https://apwann.org/api/board/attendees', { headers: { 'Cf-Access-Jwt-Assertion': badAudJwt } }),
    BASE_ENV,
    { fetchImpl, nowMs: nowSec * 1000 },
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 401);

  const badIssJwt = await signRs256Jwt({
    aud: AUD,
    iss: 'https://evil.cloudflareaccess.com',
    email: 'officer@example.com',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'k1' });
  const r2 = await verifyAccessJwt(
    new Request('https://apwann.org/api/board/attendees', { headers: { 'Cf-Access-Jwt-Assertion': badIssJwt } }),
    BASE_ENV,
    { fetchImpl, nowMs: nowSec * 1000 },
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 401);
});

test('verifyAccessJwt rejects tampered signature with 401', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('k1');
  const nowSec = 1_780_000_000;
  const jwt = await signRs256Jwt({
    aud: AUD,
    iss: `https://${TEAM_DOMAIN}`,
    email: 'officer@example.com',
    exp: nowSec + 300,
  }, privateKey, { alg: 'RS256', kid: 'k1' });

  const parts = jwt.split('.');
  const flippedChar = parts[2][0] === 'A' ? 'B' : 'A';
  const tampered = `${parts[0]}.${parts[1]}.${flippedChar}${parts[2].slice(1)}`;

  const { fetchImpl } = jwksFetch([publicJwk]);
  const res = await verifyAccessJwt(
    new Request('https://apwann.org/api/board/attendees', { headers: { 'Cf-Access-Jwt-Assertion': tampered } }),
    BASE_ENV,
    { fetchImpl, nowMs: nowSec * 1000 },
  );
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
});

test('verifyAccessJwt refreshes JWKS when encountering a rotated kid', async () => {
  clearJwksCache();
  const kp1 = await generateRsaKeyPair('k1');
  const kp2 = await generateRsaKeyPair('k2');
  const nowSec = 1_780_000_000;

  let fetchCount = 0;
  const fetchImpl = async () => {
    fetchCount++;
    const keys = fetchCount === 1 ? [kp1.publicJwk] : [kp1.publicJwk, kp2.publicJwk];
    return new Response(JSON.stringify({ keys }), { status: 200 });
  };

  const jwt1 = await signRs256Jwt({
    aud: AUD, iss: `https://${TEAM_DOMAIN}`, email: 'a@apwann.org', exp: nowSec + 300,
  }, kp1.privateKey, { alg: 'RS256', kid: 'k1' });
  const jwt2 = await signRs256Jwt({
    aud: AUD, iss: `https://${TEAM_DOMAIN}`, email: 'b@apwann.org', exp: nowSec + 300,
  }, kp2.privateKey, { alg: 'RS256', kid: 'k2' });

  const r1 = await verifyAccessJwt(
    new Request('https://apwann.org/api/board/attendees', { headers: { 'Cf-Access-Jwt-Assertion': jwt1 } }),
    BASE_ENV,
    { fetchImpl, nowMs: nowSec * 1000 },
  );
  assert.equal(r1.ok, true);
  assert.equal(fetchCount, 1);

  const r2 = await verifyAccessJwt(
    new Request('https://apwann.org/api/board/attendees', { headers: { 'Cf-Access-Jwt-Assertion': jwt2 } }),
    BASE_ENV,
    { fetchImpl, nowMs: (nowSec + 10) * 1000 },
  );
  assert.equal(r2.ok, true);
  assert.equal(r2.email, 'b@apwann.org');
  assert.equal(fetchCount, 2);
});
