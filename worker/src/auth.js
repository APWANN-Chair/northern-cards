import { base64UrlDecode, utf8Decode, utf8Encode } from './utils.js';

const JWKS_TTL_MS = 5 * 60 * 1000;
const jwksCache = new Map();

export function clearJwksCache() {
  jwksCache.clear();
}

function normalizeTeamDomain(domain) {
  return String(domain || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

async function fetchJwks(teamDomain, fetchImpl, forceRefresh = false, nowMs = Date.now()) {
  const cached = jwksCache.get(teamDomain);
  if (!forceRefresh && cached && nowMs < cached.expiresAt) {
    return cached.keys;
  }
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Access JWKS fetch failed with HTTP ${res.status}`);
  }
  const body = await res.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  jwksCache.set(teamDomain, { keys, expiresAt: nowMs + JWKS_TTL_MS });
  return keys;
}

function decodeJwtPart(segment) {
  return JSON.parse(utf8Decode(base64UrlDecode(segment)));
}

function audMatches(claimAud, expectedAud) {
  if (!expectedAud) return false;
  if (Array.isArray(claimAud)) return claimAud.includes(expectedAud);
  return claimAud === expectedAud;
}

function issMatches(claimIss, teamDomain) {
  const expected = `https://${teamDomain}`;
  const normalized = String(claimIss || '').replace(/\/+$/, '');
  return normalized === expected;
}

/**
 * Verifies Cloudflare Access `Cf-Access-Jwt-Assertion` (RS256) against team JWKS.
 * Returns `{ ok: true, email, claims }` or `{ ok: false, status: 401, error }`.
 */
export async function verifyAccessJwt(request, env, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  const teamDomain = normalizeTeamDomain(env?.ACCESS_TEAM_DOMAIN);
  const expectedAud = String(env?.ACCESS_AUD || '').trim();
  if (!teamDomain || !expectedAud) {
    return { ok: false, status: 401, error: 'Access auth is not configured' };
  }

  const token = String(request?.headers?.get('Cf-Access-Jwt-Assertion') || '').trim();
  if (!token) {
    return { ok: false, status: 401, error: 'Missing Access JWT' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: 'Malformed Access JWT' };
  }

  let header;
  let payload;
  let sigBytes;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
    sigBytes = base64UrlDecode(parts[2]);
  } catch {
    return { ok: false, status: 401, error: 'Unreadable Access JWT' };
  }

  if (header?.alg !== 'RS256') {
    return { ok: false, status: 401, error: 'Unsupported JWT algorithm' };
  }

  if (!audMatches(payload?.aud, expectedAud)) {
    return { ok: false, status: 401, error: 'Invalid Access JWT audience' };
  }
  if (!issMatches(payload?.iss, teamDomain)) {
    return { ok: false, status: 401, error: 'Invalid Access JWT issuer' };
  }
  if (typeof payload?.exp !== 'number' || nowSec >= payload.exp) {
    return { ok: false, status: 401, error: 'Access JWT expired' };
  }
  if (typeof payload?.nbf === 'number' && nowSec < payload.nbf) {
    return { ok: false, status: 401, error: 'Access JWT not yet valid' };
  }

  const email = String(payload?.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    return { ok: false, status: 401, error: 'Access JWT missing officer email' };
  }

  let keys;
  try {
    keys = await fetchJwks(teamDomain, fetchImpl, false, nowMs);
  } catch {
    return { ok: false, status: 401, error: 'Unable to load Access signing keys' };
  }

  let candidates = header.kid
    ? keys.filter((k) => k.kid === header.kid)
    : keys.filter((k) => !k.use || k.use === 'sig');

  // Key rotation fallback: refresh JWKS once if kid wasn't in cached keyset.
  if (header.kid && candidates.length === 0) {
    try {
      keys = await fetchJwks(teamDomain, fetchImpl, true, nowMs);
      candidates = keys.filter((k) => k.kid === header.kid);
    } catch {
      return { ok: false, status: 401, error: 'Unable to refresh Access signing keys' };
    }
  }

  if (candidates.length === 0) {
    return { ok: false, status: 401, error: 'Unknown Access signing key' };
  }

  const signingInput = utf8Encode(`${parts[0]}.${parts[1]}`);
  for (const jwk of candidates) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      const valid = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        cryptoKey,
        sigBytes,
        signingInput,
      );
      if (valid) {
        return { ok: true, email, claims: payload };
      }
    } catch {
      // Try next candidate JWK if multiple share properties.
    }
  }

  return { ok: false, status: 401, error: 'Invalid Access JWT signature' };
}
