/**
 * Posts a promo card to the LinkedIn profile of the officer signed in to the board. Each officer connects their own
 * LinkedIn once (it lasts about 60 days), and a post is only made when they press the button and confirm.
 * Needs the LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET secrets from the chapter's LinkedIn app.
 */
import { base64UrlDecode, base64UrlEncode, jsonResponse, normalizeEmail, utf8Decode, utf8Encode } from './utils.js';
import { SITE } from './site.js';

const SCOPE = 'openid profile w_member_social';
const DEFAULT_VERSION = '202611';   // LinkedIn retires a version after about a year; override with LINKEDIN_VERSION
const MAX_CAPTION = 3000;

const json = (data, status = 200) => jsonResponse(data, status, { 'Cache-Control': 'private, no-store' });
const configured = (env) => Boolean(env?.LINKEDIN_CLIENT_ID && env?.LINKEDIN_CLIENT_SECRET && env?.APWA_KV);
const site = (env) => String(env?.SITE_ORIGIN || SITE).replace(/\/+$/, '');
const redirectUri = (env) => `${site(env)}/api/board/linkedin/callback`;
const tokenKey = (email) => `linkedin:${normalizeEmail(email)}`;
const go = (url) => new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'no-store' } });
const back = (env, result) => go(`${site(env)}/board/?linkedin=${result}#promo`);

// Tokens are encrypted in KV with a key made from the app secret, so a copy of KV alone cannot post as anyone.
async function cryptKey(env) {
  const hash = await crypto.subtle.digest('SHA-256', utf8Encode(`apwa-linkedin:${env.LINKEDIN_CLIENT_SECRET}`));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function saveAccount(env, email, account, ttl) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptKey(env), utf8Encode(JSON.stringify(account)));
  await env.APWA_KV.put(tokenKey(email), `${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(data))}`, { expirationTtl: ttl });
}

async function readAccount(env, email, nowMs) {
  const raw = await env.APWA_KV.get(tokenKey(email));
  if (!raw) return null;
  try {
    const [iv, data] = String(raw).split('.').map(base64UrlDecode);
    const account = JSON.parse(utf8Decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await cryptKey(env), data)));
    return account.expiresAt > nowMs ? account : null;
  } catch {
    return null;   // the app secret changed: connect again
  }
}

/** LinkedIn's "little" text: its reserved characters are escaped, and hashtags stay hashtags. */
export function toLittleText(text) {
  return String(text ?? '').split(/((?<![\p{L}\p{N}_/#&])#[\p{L}\p{N}]+)/u)
    .map((part, i) => (i % 2 ? `{hashtag|\\#|${part.slice(1)}}` : part.replace(/[\\|{}@[\]()<>#*_~]/g, '\\$&')))
    .join('');
}

async function connect(auth, env) {
  if (!configured(env)) return back(env, 'unconfigured');
  const state = crypto.randomUUID();
  await env.APWA_KV.put(`linkedin-state:${state}`, normalizeEmail(auth.email), { expirationTtl: 600 });
  return go(`https://www.linkedin.com/oauth/v2/authorization?${new URLSearchParams({
    response_type: 'code', client_id: env.LINKEDIN_CLIENT_ID, redirect_uri: redirectUri(env), state, scope: SCOPE,
  })}`);
}

async function callback(url, auth, env, fetchImpl, nowMs) {
  if (!configured(env)) return back(env, 'unconfigured');
  const state = url.searchParams.get('state') || '';
  const owner = /^[0-9a-f-]{36}$/.test(state) ? await env.APWA_KV.get(`linkedin-state:${state}`) : null;
  if (!owner || owner !== normalizeEmail(auth.email)) return back(env, 'expired');
  await env.APWA_KV.delete(`linkedin-state:${state}`);
  const code = url.searchParams.get('code');
  if (!code) return back(env, 'cancelled');

  const tokenRes = await fetchImpl('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri(env),
      client_id: env.LINKEDIN_CLIENT_ID, client_secret: env.LINKEDIN_CLIENT_SECRET,
    }).toString(),
  });
  const token = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !token.access_token) {
    console.error('LinkedIn sign-in failed:', tokenRes.status, token.error || '');
    return back(env, 'failed');
  }
  const meRes = await fetchImpl('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${token.access_token}` } });
  const me = await meRes.json().catch(() => ({}));
  if (!meRes.ok || !me.sub) {
    console.error('LinkedIn profile failed:', meRes.status);
    return back(env, 'failed');
  }
  const ttl = Math.max(60, Number(token.expires_in) || 3600);
  await saveAccount(env, auth.email, {
    token: token.access_token, person: `urn:li:person:${me.sub}`, name: String(me.name || ''), expiresAt: nowMs + ttl * 1000,
  }, ttl);
  return back(env, 'connected');
}

async function post(request, auth, env, fetchImpl, nowMs, getPicture) {
  if (!configured(env)) return json({ ok: false, error: 'linkedin_unconfigured' }, 503);
  // JSON only: another website cannot send that to this address without the browser asking first.
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return json({ ok: false, error: 'Expected JSON.' }, 415);
  const body = await request.json().catch(() => null);
  const caption = String(body?.caption || '').trim();
  if (!caption) return json({ ok: false, error: 'The caption is empty.' }, 400);
  if (caption.length > MAX_CAPTION) return json({ ok: false, error: `LinkedIn allows ${MAX_CAPTION} characters; this is ${caption.length}.` }, 400);
  const account = await readAccount(env, auth.email, nowMs);
  if (!account) return json({ ok: false, error: 'linkedin_connect' }, 409);

  // Never post without the picture: the caller is told instead, and nothing goes up.
  const picture = await getPicture(String(body?.picture || ''));
  if (!picture) return json({ ok: false, error: 'The picture could not be read, so nothing was posted.' }, 502);

  const headers = {
    Authorization: `Bearer ${account.token}`,
    'LinkedIn-Version': String(env.LINKEDIN_VERSION || DEFAULT_VERSION),
    'X-Restli-Protocol-Version': '2.0.0',
    'Content-Type': 'application/json',
  };
  const failed = async (step, res) => {
    const detail = await res.json().catch(() => ({}));
    console.error('LinkedIn', step, res.status, detail.message || '');
    if (res.status === 401) {
      await env.APWA_KV.delete(tokenKey(auth.email));
      return json({ ok: false, error: 'linkedin_connect' }, 409);
    }
    return json({ ok: false, error: `LinkedIn refused the ${step} (${res.status}). ${String(detail.message || '').slice(0, 200)}`.trim() }, 502);
  };

  const initRes = await fetchImpl('https://api.linkedin.com/rest/images?action=initializeUpload', {
    method: 'POST', headers, body: JSON.stringify({ initializeUploadRequest: { owner: account.person } }),
  });
  if (!initRes.ok) return failed('picture', initRes);
  const { value } = await initRes.json();
  const upRes = await fetchImpl(value.uploadUrl, {
    method: 'PUT', headers: { Authorization: headers.Authorization, 'Content-Type': 'image/png' }, body: picture,
  });
  if (!upRes.ok) return failed('picture', upRes);

  const postRes = await fetchImpl('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      author: account.person,
      commentary: toLittleText(caption),
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { id: value.image, altText: String(body?.title || 'APWA Northern Nevada').slice(0, 120) } },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    }),
  });
  if (!postRes.ok) return failed('post', postRes);
  const id = postRes.headers.get('x-restli-id') || '';
  return json({ ok: true, url: /^urn:li:(share|ugcPost):\d+$/.test(id) ? `https://www.linkedin.com/feed/update/${id}/` : '' });
}

/** Routes under /api/board/linkedin; the caller has already checked the board sign-in. */
export async function handleLinkedIn(request, url, auth, env, deps, getPicture) {
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const nowMs = deps.nowMs || Date.now();
  const path = url.pathname.replace('/api/board/linkedin', '');
  if (path === '' && request.method === 'GET') {
    const account = configured(env) ? await readAccount(env, auth.email, nowMs) : null;
    return json({ ok: true, configured: configured(env), connected: Boolean(account), name: account?.name || '', expiresAt: account?.expiresAt || 0 });
  }
  if (path === '/connect' && request.method === 'GET') return connect(auth, env);
  if (path === '/callback' && request.method === 'GET') return callback(url, auth, env, fetchImpl, nowMs);
  if (path === '/post' && request.method === 'POST') return post(request, auth, env, fetchImpl, nowMs, getPicture);
  if (path === '/disconnect' && request.method === 'POST') {
    if (env?.APWA_KV) await env.APWA_KV.delete(tokenKey(auth.email));
    return json({ ok: true });
  }
  return json({ ok: false, error: 'Not found' }, 404);
}
