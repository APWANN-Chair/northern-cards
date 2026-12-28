import { createEmailer } from './gmail.js';
import { jsonResponse } from './utils.js';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const FORM_MIN_MS = 2000;
const DEFAULT_IP_LIMIT = 10;
const DEFAULT_EMAIL_LIMIT = 4;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

function isHuman(body) {
  return !body?.website && Number(body?.el) >= FORM_MIN_MS;
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP')
    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'unknown';
}

export async function verifyTurnstile(token, env, opts = {}) {
  const secret = String(env?.TURNSTILE_SECRET || '').trim();
  if (!secret) return { ok: true, skipped: true };
  if (!token) return { ok: false, error: 'check' };

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  let res;
  try {
    res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret,
        response: String(token).slice(0, 2048),
      }).toString(),
    });
  } catch (err) {
    console.warn('Turnstile: Cloudflare unreachable, failing open:', err?.message || err);
    return { ok: true, failOpen: true };
  }

  if (res.status >= 500 || res.status !== 200) {
    console.warn(`Turnstile: HTTP ${res.status}, failing open`);
    return { ok: true, failOpen: true };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    console.warn('Turnstile: unreadable JSON response, failing open');
    return { ok: true, failOpen: true };
  }

  if (data && data.success === true) {
    return { ok: true };
  }
  return { ok: false, error: 'check' };
}

/**
 * KV sliding-window rate limiter.
 */
export async function checkRateLimit(kv, key, limit, windowMs = DEFAULT_WINDOW_MS, nowMs = Date.now()) {
  if (!kv || !key) return { allowed: true, remaining: limit };
  const raw = await kv.get(key, 'json').catch(() => null);
  const cutoff = nowMs - windowMs;
  const recent = Array.isArray(raw) ? raw.filter((ts) => typeof ts === 'number' && ts > cutoff) : [];
  if (recent.length >= limit) {
    return { allowed: false, remaining: 0, retryAfterSec: Math.ceil((recent[0] + windowMs - nowMs) / 1000) };
  }
  recent.push(nowMs);
  await kv.put(key, JSON.stringify(recent), { expirationTtl: Math.ceil(windowMs / 1000) + 60 });
  return { allowed: true, remaining: limit - recent.length };
}

export async function enforcePublicGuards(request, body, env, deps, routeTag) {
  if (!isHuman(body)) {
    return { shortCircuit: jsonResponse({ ok: true }, 200) };
  }
  const ts = await verifyTurnstile(body.ts, env, { fetchImpl: deps.fetchImpl });
  if (!ts.ok) {
    return { shortCircuit: jsonResponse({ ok: false, error: 'check' }, 403) };
  }

  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const windowMs = deps.rateWindowMs || DEFAULT_WINDOW_MS;
  const ipLimit = deps.ipLimit || DEFAULT_IP_LIMIT;
  const ip = clientIp(request);
  const ipCheck = await checkRateLimit(env?.APWA_KV, `rl:ip:${routeTag}:${ip}`, ipLimit, windowMs, nowMs);
  if (!ipCheck.allowed) {
    return { shortCircuit: jsonResponse({ ok: false, error: 'busy' }, 429) };
  }
  return { nowMs, windowMs };
}

export async function enforceEmailRateLimit(email, env, deps, routeTag, nowMs, windowMs) {
  if (!email) return null;
  const emailLimit = deps.emailLimit || DEFAULT_EMAIL_LIMIT;
  const check = await checkRateLimit(env?.APWA_KV, `rl:email:${routeTag}:${email}`, emailLimit, windowMs, nowMs);
  if (!check.allowed) {
    return jsonResponse({ ok: false, error: 'busy' }, 429);
  }
  return null;
}

export function resolveSendEmail(env, deps) {
  if (typeof deps?.sendEmail === 'function') return deps.sendEmail;
  if (typeof env?.sendEmail === 'function') return env.sendEmail;
  return createEmailer(env, deps);
}
