import { PDH_C, SHEET_PDH_INDEX, sheetIds } from './constants.js';
import { enforceEmailRateLimit, enforcePublicGuards, resolveSendEmail } from './public-forms.js';
import * as defaultSheets from './sheets.js';
import { readTab } from './sheets.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  constantTimeEqual,
  jsonResponse,
  normalizeEmail,
  utf8Decode,
  utf8Encode,
} from './utils.js';
import { SITE } from './site.js';

const DEFAULT_PDH_TTL_MS = 15 * 60 * 1000;
const DEFAULT_SITE_ORIGIN = SITE;
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

function stripQuote(v) {
  return String(v ?? '').replace(/^'/, '');
}

async function importPdhHmacKey(secret, usage) {
  const raw = String(secret || '').trim();
  if (!raw) throw new Error('PDH_TOKEN_SECRET is not configured');
  return crypto.subtle.importKey(
    'raw',
    utf8Encode(raw),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/**
 * Signs a short-lived HMAC-SHA256 magic-link token for PDH certificate lookup.
 */
export async function signPdhToken(email, secret, nowMs = Date.now(), ttlMs = DEFAULT_PDH_TTL_MS) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new Error('Invalid email for PDH token');
  const key = await importPdhHmacKey(secret, 'sign');
  const payloadB64 = base64UrlEncode(JSON.stringify({
    typ: 'pdh',
    email: normalized,
    exp: Math.floor(nowMs + ttlMs),
  }));
  const mac = await crypto.subtle.sign('HMAC', key, utf8Encode(payloadB64));
  return `${payloadB64}.${base64UrlEncode(mac)}`;
}

/**
 * Verifies a PDH lookup token using constant-time HMAC comparison and expiration check.
 */
export async function verifyPdhToken(token, secret, nowMs = Date.now()) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'malformed_token' };
  }
  const keySecret = String(secret || '').trim();
  if (!keySecret) {
    return { ok: false, error: 'pdh_unconfigured' };
  }

  try {
    const key = await importPdhHmacKey(keySecret, 'sign');
    const expectedMac = await crypto.subtle.sign('HMAC', key, utf8Encode(parts[0]));
    if (!constantTimeEqual(parts[1], base64UrlEncode(expectedMac))) {
      return { ok: false, error: 'invalid_signature' };
    }
    const payload = JSON.parse(utf8Decode(base64UrlDecode(parts[0])));
    if (!payload || payload.typ !== 'pdh') {
      return { ok: false, error: 'invalid_token' };
    }
    const email = normalizeEmail(payload.email);
    const exp = Number(payload.exp);
    if (!email || !Number.isFinite(exp)) {
      return { ok: false, error: 'invalid_token' };
    }
    if (nowMs >= exp) {
      return { ok: false, error: 'expired' };
    }
    return { ok: true, email, exp };
  } catch {
    return { ok: false, error: 'invalid_token' };
  }
}

function resolvePdhSecret(env, deps = {}) {
  return String(env?.PDH_TOKEN_SECRET || deps?.pdhTokenSecret || '').trim();
}

function roundPdh(n) {
  return Math.round(n * 100) / 100;
}

function extractCertYear(dateStr, issuedAt) {
  const m = /\b(19\d{2}|20\d{2})\b/.exec(String(dateStr || ''))
    || /\b(19\d{2}|20\d{2})\b/.exec(String(issuedAt || ''));
  return m ? m[1] : 'Unknown';
}

function rowToCertificate(row) {
  const certId = stripQuote(row[PDH_C['Cert ID']]).trim();
  const email = normalizeEmail(stripQuote(row[PDH_C.Email]));
  const name = stripQuote(row[PDH_C.Name]).trim();
  const event = stripQuote(row[PDH_C.Event]).trim();
  const date = stripQuote(row[PDH_C.Date]).trim();
  const topic = stripQuote(row[PDH_C.Topic]).trim();
  const pdhRaw = Number(stripQuote(row[PDH_C.PDH]));
  const pdh = Number.isFinite(pdhRaw) && pdhRaw >= 0 ? pdhRaw : 0;
  const driveFileId = stripQuote(row[PDH_C['Drive File ID']]).trim();
  const issuedAt = stripQuote(row[PDH_C['Issued At']]).trim();
  return { certId, email, name, event, date, topic, pdh, driveFileId, issuedAt };
}

const UNAVAILABLE = { ok: false, error: 'unavailable' };

/** The PDH Index rows, or null when Google Sheets cannot be read. */
async function readPdhIndexRows(env, deps = {}) {
  const ids = sheetIds(env);
  return readTab(env, ids.checkin, `${SHEET_PDH_INDEX}!A:I`, deps).catch((err) => {
    console.error('PDH Index not read:', err?.message || err);
    return null;
  });
}

/**
 * POST /api/public/pdh: enforces bot/Turnstile/KV rate limits and sends a 15-min signed
 * magic link by email if matching certificates exist. Always returns 200 { ok: true }
 * after validation so email existence is never enumerated (503 for everyone if the secret or email sending is missing).
 */
export async function handlePdhRequest(request, env, deps = {}) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const guard = await enforcePublicGuards(request, body, env, deps, 'pdh');
  if (guard.shortCircuit) return guard.shortCircuit;

  const email = normalizeEmail(body.email);
  if (!email) {
    return jsonResponse({ ok: false, error: 'email' }, 400);
  }

  const emailLimitResp = await enforceEmailRateLimit(email, env, deps, 'pdh', guard.nowMs, guard.windowMs);
  if (emailLimitResp) return emailLimitResp;

  const secret = resolvePdhSecret(env, deps);
  const sendEmail = resolveSendEmail(env, deps);
  if (!secret || !sendEmail) {
    // Same answer for every address, so it gives nothing away about who has certificates.
    return jsonResponse({ ok: false, error: 'pdh_unconfigured' }, 503);
  }

  const rows = await readPdhIndexRows(env, deps);
  // Before looking for the address, so the answer says nothing about who has certificates.
  if (!rows) return jsonResponse(UNAVAILABLE, 503);
  const hasMatch = rows.slice(1).some((r) => normalizeEmail(stripQuote(r[PDH_C.Email])) === email);
  if (!hasMatch) {
    return jsonResponse({ ok: true }, 200);
  }

  const token = await signPdhToken(email, secret, guard.nowMs);
  const siteOrigin = String(env?.SITE_ORIGIN || deps?.siteOrigin || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
  const magicUrl = `${siteOrigin}/pdh/?token=${encodeURIComponent(token)}`;

  await sendEmail({
    to: email,
    subject: 'Your APWA Northern Nevada PDH Certificates',
    text: [
      'Hello,',
      '',
      'Use this secure link to view and download your APWA Northern Nevada PDH certificates:',
      magicUrl,
      '',
      'This link expires in 15 minutes. If you did not request it, you can safely ignore this email.',
    ].join('\n'),
  });

  return jsonResponse({ ok: true }, 200);
}

/**
 * GET /api/public/pdh/lookup?token=...: verifies the 15-min token and returns
 * certificates grouped by year with per-certificate download links.
 */
export async function handlePdhLookup(request, env, deps = {}) {
  if (request.method !== 'GET') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, PRIVATE_HEADERS);
  }

  const secret = resolvePdhSecret(env, deps);
  if (!secret) {
    return jsonResponse({ ok: false, error: 'pdh_unconfigured' }, 503, PRIVATE_HEADERS);
  }

  const url = new URL(request.url);
  const token = String(url.searchParams.get('token') || '').trim();
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const verified = await verifyPdhToken(token, secret, nowMs);
  if (!verified.ok) {
    return jsonResponse({ ok: false, error: verified.error || 'invalid_token' }, 401, PRIVATE_HEADERS);
  }

  const rows = await readPdhIndexRows(env, deps);
  if (!rows) return jsonResponse(UNAVAILABLE, 503, PRIVATE_HEADERS);
  const byYear = new Map();
  let totalPdh = 0;

  for (let i = 1; i < rows.length; i++) {
    const cert = rowToCertificate(rows[i]);
    if (!cert.certId || cert.email !== verified.email) continue;

    const year = extractCertYear(cert.date, cert.issuedAt);
    if (!byYear.has(year)) {
      byYear.set(year, { year, totalPdh: 0, certificates: [] });
    }
    const bucket = byYear.get(year);
    bucket.totalPdh = roundPdh(bucket.totalPdh + cert.pdh);
    totalPdh = roundPdh(totalPdh + cert.pdh);

    bucket.certificates.push({
      certId: cert.certId,
      name: cert.name,
      event: cert.event,
      date: cert.date,
      topic: cert.topic,
      pdh: cert.pdh,
      issuedAt: cert.issuedAt,
      pdfUrl: `/api/public/pdh/pdf?token=${encodeURIComponent(token)}&cert=${encodeURIComponent(cert.certId)}`,
    });
  }

  const years = Array.from(byYear.values()).sort((a, b) => {
    if (a.year === 'Unknown') return 1;
    if (b.year === 'Unknown') return -1;
    return b.year.localeCompare(a.year);
  });

  for (const yr of years) {
    yr.certificates.sort((a, b) => (b.date || b.issuedAt).localeCompare(a.date || a.issuedAt));
  }

  return jsonResponse({
    ok: true,
    email: verified.email,
    years,
    totalPdh,
  }, 200, PRIVATE_HEADERS);
}

/**
 * GET /api/public/pdh/pdf?token=...&cert=...: enforces token + cert ownership (403 IDOR block),
 * caches PDF bytes in APWA_R2 keyed strictly by `pdh-pdf/${driveFileId}.pdf`, and streams PDF.
 */
export async function handlePdhPdf(request, env, deps = {}) {
  let res;
  try { res = await pdfResponse(request, env, deps); } catch (e) {
    console.error('pdh pdf: ' + (e?.message || e));
    res = jsonResponse({ ok: false, error: 'pdf_unavailable' }, 502, PRIVATE_HEADERS);
  }
  if (res.status < 400 || !/text\/html/i.test(request.headers.get('Accept') || '')) return res;
  const { error } = await res.json();
  return errorPage(error, res.status);
}

// The PDF link opens in its own browser tab, so a person sees these answers: say what happened and what to do.
const TRY_AGAIN = 'We could not open this certificate just now. Please try again in a few minutes.';
const PDF_ERRORS = {
  expired: 'This download link has expired. For your privacy the links work for a short time only.',
  not_found: 'We could not find this certificate.',
  pdf_missing: 'The PDF of this certificate is not on file yet.',
  unavailable: TRY_AGAIN,
  pdf_unavailable: TRY_AGAIN,
  pdh_unconfigured: 'Certificate downloads are not available right now.',
};
function errorPage(error, status) {
  const text = Object.hasOwn(PDF_ERRORS, error) ? PDF_ERRORS[error] : 'This download link is not valid.';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>PDH certificate · APWA Northern Branch</title>
<style>body{margin:0;padding:24px 16px;background:#EEF1F6;color:#14233F;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}main{max-width:440px;margin:0 auto;background:#fff;border-radius:14px;padding:24px 22px;line-height:1.45;text-align:center}h1{font-size:1.35rem}a{color:#1B3A6B;font-weight:600}</style></head>
<body><main><h1>PDH certificate</h1><p>${text}</p><p><a href="/pdh/">Request a new PDH summary link</a></p><p>Need help? Email <a href="mailto:APWANN.Chair@gmail.com">APWANN.Chair@gmail.com</a>.</p></main></body></html>`, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", ...PRIVATE_HEADERS },
  });
}

async function pdfResponse(request, env, deps) {
  if (request.method !== 'GET') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, PRIVATE_HEADERS);
  }

  const secret = resolvePdhSecret(env, deps);
  if (!secret) {
    return jsonResponse({ ok: false, error: 'pdh_unconfigured' }, 503, PRIVATE_HEADERS);
  }

  const url = new URL(request.url);
  const token = String(url.searchParams.get('token') || '').trim();
  const certId = String(url.searchParams.get('cert') || '').trim();
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const verified = await verifyPdhToken(token, secret, nowMs);
  if (!verified.ok) {
    return jsonResponse({ ok: false, error: verified.error || 'invalid_token' }, 401, PRIVATE_HEADERS);
  }
  if (!certId) {
    return jsonResponse({ ok: false, error: 'missing_cert' }, 400, PRIVATE_HEADERS);
  }

  const rows = await readPdhIndexRows(env, deps);
  if (!rows) return jsonResponse(UNAVAILABLE, 503, PRIVATE_HEADERS);
  let matched = null;
  for (let i = 1; i < rows.length; i++) {
    const cert = rowToCertificate(rows[i]);
    if (cert.certId === certId) {
      matched = cert;
      break;
    }
  }

  if (!matched) {
    return jsonResponse({ ok: false, error: 'not_found' }, 404, PRIVATE_HEADERS);
  }

  // Strict IDOR enforcement: cert_id must belong to the authenticated token email.
  if (matched.email !== verified.email) {
    return jsonResponse({ ok: false, error: 'forbidden' }, 403, PRIVATE_HEADERS);
  }

  if (!matched.driveFileId) {
    return jsonResponse({ ok: false, error: 'pdf_missing' }, 404, PRIVATE_HEADERS);
  }

  const r2Key = `pdh-pdf/${matched.driveFileId}.pdf`;
  let pdfBytes = null;

  if (env?.APWA_R2) {
    const cached = await env.APWA_R2.get(r2Key).catch(() => null);
    if (cached) {
      pdfBytes = await cached.arrayBuffer();
    }
  }

  if (!pdfBytes) {
    const sheets = deps.sheets || defaultSheets;
    const fetchDrive = deps.fetchDriveFileBytes
      || (typeof sheets.fetchDriveFileBytes === 'function' ? sheets.fetchDriveFileBytes : null)
      || defaultSheets.fetchDriveFileBytes;
    pdfBytes = await fetchDrive(matched.driveFileId, env, {
      fetchImpl: deps.fetchImpl,
      nowMs,
    });
    if (!pdfBytes) throw new Error('Drive returned no file');
    if (env?.APWA_R2) {
      await env.APWA_R2.put(r2Key, pdfBytes, {
        httpMetadata: { contentType: 'application/pdf' },
      }).catch(() => {});
    }
  }

  const safeFilename = matched.certId.replace(/[^A-Za-z0-9._-]/g, '_') || 'certificate';
  return new Response(pdfBytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${safeFilename}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
