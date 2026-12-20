import { callRosterLock, RosterLock } from './roster-lock.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  jsonResponse,
  normalizeEmail,
  utf8Decode,
  utf8Encode,
} from './utils.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlPage(title, bodyHtml, status = 200) {
  const doc = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f5f7fa; color: #1b2a4a; margin: 0; padding: 32px 16px; }
    .card { max-width: 480px; margin: 40px auto; background: #fff; border-radius: 10px; padding: 28px; box-shadow: 0 2px 12px rgba(0,0,0,0.08); }
    h1 { font-size: 20px; margin: 0 0 12px; }
    p { line-height: 1.5; margin: 0 0 18px; color: #3d4b66; }
    button { background: #1b2a4a; color: #fff; border: 0; border-radius: 6px; padding: 12px 20px; font-size: 15px; font-weight: 600; cursor: pointer; }
    button:hover { background: #263b66; }
  </style>
</head>
<body>
  <div class="card">
    ${bodyHtml}
  </div>
</body>
</html>`;
  return new Response(doc, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}

async function importHmacKey(secret, usage) {
  const raw = String(secret || '');
  if (!raw) throw new Error('UNSUB_SECRET is not configured');
  return crypto.subtle.importKey(
    'raw',
    utf8Encode(raw),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/**
 * Signs an RFC 8058 / listserv unsubscribe token: `base64url(email).base64url(hmacSha256)`.
 */
export async function signUnsubToken(email, secret) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new Error('Invalid email for unsubscribe token');
  const key = await importHmacKey(secret, 'sign');
  const emailB64 = base64UrlEncode(normalized);
  const mac = await crypto.subtle.sign('HMAC', key, utf8Encode(emailB64));
  return `${emailB64}.${base64UrlEncode(mac)}`;
}

/**
 * Verifies an unsubscribe token using constant-time HMAC comparison.
 * Returns `{ ok: true, email }` or `{ ok: false, error }`.
 */
export async function verifyUnsubToken(token, secret) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'malformed_token' };
  }
  const keySecret = String(secret || '');
  if (!keySecret) {
    return { ok: false, error: 'unsub_unconfigured' };
  }
  try {
    const key = await importHmacKey(keySecret, 'sign');
    const expectedMac = await crypto.subtle.sign('HMAC', key, utf8Encode(parts[0]));
    const expectedB64 = base64UrlEncode(expectedMac);
    if (!constantTimeEqual(parts[1], expectedB64)) {
      return { ok: false, error: 'invalid_signature' };
    }
    const decoded = utf8Decode(base64UrlDecode(parts[0]));
    const email = normalizeEmail(decoded);
    if (!email) {
      return { ok: false, error: 'invalid_email' };
    }
    return { ok: true, email };
  } catch {
    return { ok: false, error: 'invalid_token' };
  }
}

function wantsHtml(request) {
  const accept = String(request.headers.get('Accept') || '').toLowerCase();
  return accept.includes('text/html') && !accept.includes('application/json');
}

async function extractTokenFromPost(request, url) {
  const queryToken = url.searchParams.get('token');
  if (queryToken) return { token: queryToken, isOneClick: false };

  const contentType = String(request.headers.get('Content-Type') || '').toLowerCase();
  const rawBody = await request.text().catch(() => '');

  if (contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(rawBody);
      return { token: String(parsed?.token || ''), isOneClick: false };
    } catch {
      return { token: '', isOneClick: false };
    }
  }

  const params = new URLSearchParams(rawBody);
  const isOneClick = params.get('List-Unsubscribe') === 'One-Click';
  return { token: String(params.get('token') || ''), isOneClick };
}

function withFallbackRosterLock(env, deps) {
  if (deps?.rosterLock || env?.ROSTER_LOCK) return deps;
  return { ...deps, rosterLock: new RosterLock({}, env, deps) };
}

/**
 * Handles RFC 8058 POST-only unsubscribe:
 * - GET: validates token only (never removes anyone!) and renders a POST confirmation form
 *   to protect .gov / corporate recipients from link-scanner prefetch.
 * - POST: validates token from query, form body, or JSON body and removes the subscriber
 *   via RosterLock (`member-unsubscribe`).
 */
export async function handleUnsubscribe(request, env, deps = {}) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  const secret = String(env?.UNSUB_SECRET || deps?.unsubSecret || '').trim();
  if (!secret) {
    return jsonResponse({ ok: false, error: 'unsub_unconfigured' }, 503);
  }

  const url = new URL(request.url);

  if (request.method === 'GET') {
    const token = String(url.searchParams.get('token') || '').trim();
    const verified = await verifyUnsubToken(token, secret);
    if (!verified.ok) {
      return htmlPage(
        'Invalid Unsubscribe Link',
        '<h1>Invalid Unsubscribe Link</h1><p>This unsubscribe link is invalid or malformed. Please reply to the email or contact the APWA Northern Nevada Branch if you need help updating your subscription.</p>',
        400,
      );
    }

    return htmlPage(
      'Unsubscribe — APWA Northern Nevada',
      `<h1>Unsubscribe from APWA Northern Nevada</h1>
      <p>Confirm that you would like to remove <strong>${escapeHtml(verified.email)}</strong> from the APWA Northern Nevada mailing list.</p>
      <form method="POST" action="/api/public/unsubscribe">
        <input type="hidden" name="token" value="${escapeHtml(token)}">
        <button type="submit">Confirm Unsubscribe</button>
      </form>`,
      200,
    );
  }

  // POST
  const queryToken = url.searchParams.get('token');
  let token = '';
  let isOneClick = false;
  if (queryToken) {
    token = String(queryToken).trim();
    const bodyText = await request.text().catch(() => '');
    isOneClick = new URLSearchParams(bodyText).get('List-Unsubscribe') === 'One-Click';
  } else {
    const extracted = await extractTokenFromPost(request, url);
    token = extracted.token.trim();
    isOneClick = extracted.isOneClick;
  }

  const verified = await verifyUnsubToken(token, secret);
  if (!verified.ok) {
    if (wantsHtml(request)) {
      return htmlPage(
        'Invalid Unsubscribe Request',
        '<h1>Invalid Unsubscribe Request</h1><p>This unsubscribe link could not be verified.</p>',
        400,
      );
    }
    return jsonResponse({ ok: false, error: verified.error || 'invalid_token' }, 400);
  }

  const nowIso = typeof deps.nowMs === 'number'
    ? new Date(deps.nowMs).toISOString()
    : new Date().toISOString();

  const res = await callRosterLock(
    env,
    'member-unsubscribe',
    {
      email: verified.email,
      source: isOneClick ? 'one-click' : 'web',
      nowIso,
    },
    withFallbackRosterLock(env, deps),
  );

  if (res?.ok === false) {
    return jsonResponse(res, res.status || 500);
  }

  if (wantsHtml(request)) {
    return htmlPage(
      'Unsubscribed — APWA Northern Nevada',
      `<h1>You Have Been Unsubscribed</h1>
      <p><strong>${escapeHtml(verified.email)}</strong> has been removed from the APWA Northern Nevada mailing list.</p>`,
      200,
    );
  }

  return jsonResponse({
    ok: true,
    status: 'unsubscribed',
    email: verified.email,
    removed: res?.removed ?? 0,
  }, 200);
}
