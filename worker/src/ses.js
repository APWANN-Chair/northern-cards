import { signUnsubToken } from './unsubscribe.js';
import { normalizeEmail, utf8Encode } from './utils.js';

const DEFAULT_SES_REGION = 'us-west-2';
const DEFAULT_FROM_EMAIL = 'news@apwann.org';
const DEFAULT_SITE_ORIGIN = 'https://apwann.org';
const BULK_CHUNK_SIZE = 50;
const BATCH_TTL_SEC = 30 * 86400;

function toHex(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? utf8Encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return toHex(digest);
}

async function hmacSha256(keyBytes, message) {
  const rawKey = typeof keyBytes === 'string' ? utf8Encode(keyBytes) : keyBytes;
  const key = await crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, utf8Encode(message));
  return new Uint8Array(sig);
}

function awsUriEncode(str) {
  return encodeURIComponent(String(str)).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function canonicalizePath(pathname) {
  if (!pathname || pathname === '/') return '/';
  return pathname
    .split('/')
    .map((seg) => awsUriEncode(seg))
    .join('/');
}

function canonicalizeQuery(searchParams) {
  const pairs = [];
  for (const [k, v] of searchParams.entries()) {
    pairs.push([awsUriEncode(k), awsUriEncode(v)]);
  }
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1)));
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function formatAmzDate(now) {
  const d = now instanceof Date ? now : new Date(now || Date.now());
  const iso = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

/**
 * Pure WebCrypto AWS Signature Version 4 signer.
 */
export async function signAwsV4({
  method = 'POST',
  url,
  headers = {},
  body = '',
  accessKeyId,
  secretAccessKey,
  region = DEFAULT_SES_REGION,
  service = 'ses',
  now,
}) {
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('AWS credentials are not configured');
  }

  const parsedUrl = url instanceof URL ? url : new URL(String(url));
  const { amzDate, dateStamp } = formatAmzDate(now);
  const bodyBytes = body instanceof Uint8Array ? body : utf8Encode(String(body || ''));
  const payloadHash = await sha256Hex(bodyBytes);

  const normalizedHeaders = new Map();
  for (const [k, v] of Object.entries(headers || {})) {
    if (v === undefined || v === null) continue;
    normalizedHeaders.set(String(k).toLowerCase(), String(v).trim().replace(/\s+/g, ' '));
  }
  normalizedHeaders.set('host', parsedUrl.host);
  normalizedHeaders.set('x-amz-date', amzDate);
  normalizedHeaders.set('x-amz-content-sha256', payloadHash);

  const sortedNames = Array.from(normalizedHeaders.keys()).sort();
  const canonicalHeaders = sortedNames.map((name) => `${name}:${normalizedHeaders.get(name)}\n`).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalRequest = [
    String(method).toUpperCase(),
    canonicalizePath(parsedUrl.pathname),
    canonicalizeQuery(parsedUrl.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  normalizedHeaders.set('authorization', authorization);

  const outHeaders = {};
  for (const [k, v] of normalizedHeaders.entries()) {
    outHeaders[k] = v;
  }

  return {
    headers: outHeaders,
    authorization,
    amzDate,
    dateStamp,
    signedHeaders,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

function normalizeAddressList(input) {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : String(input).split(',');
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const trimmed = String(item || '').trim();
    const norm = normalizeEmail(trimmed);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out;
}

function normalizeSesHeaders(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    return headers
      .filter((h) => h && h.Name && h.Value !== undefined)
      .map((h) => ({ Name: String(h.Name), Value: String(h.Value) }));
  }
  return Object.entries(headers)
    .filter(([k, v]) => k && v !== undefined && v !== null)
    .map(([k, v]) => ({ Name: String(k), Value: String(v) }));
}

function resolveSesConfig(env = {}) {
  const accessKeyId = String(env.SES_ACCESS_KEY || '').trim();
  const secretAccessKey = String(env.SES_SECRET_KEY || '').trim();
  const region = String(env.SES_REGION || DEFAULT_SES_REGION).trim();
  const fromEmail = String(env.SES_FROM_EMAIL || DEFAULT_FROM_EMAIL).trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('SES credentials are not configured');
  }
  return { accessKeyId, secretAccessKey, region, fromEmail };
}

async function postSesV2(env, path, payload, deps = {}) {
  const { accessKeyId, secretAccessKey, region } = resolveSesConfig(env);
  const url = `https://email.${region}.amazonaws.com${path}`;
  const body = JSON.stringify(payload);
  const signed = await signAwsV4({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    body,
    accessKeyId,
    secretAccessKey,
    region,
    service: 'ses',
    now: deps.now,
  });

  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: signed.headers,
    body,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/**
 * Sends a single transactional/board email via Amazon SESv2 `POST /v2/email/outbound-emails`.
 * Deliberately omits ConfigurationSetName so SES never performs open/click tracking or link wrapping.
 */
export async function sendSingleEmail(
  env,
  { to, cc, replyTo, from, subject, text, html, headers } = {},
  deps = {},
) {
  const { fromEmail } = resolveSesConfig(env);
  const toList = normalizeAddressList(to);
  if (toList.length === 0) {
    throw new Error('Missing valid recipient address');
  }
  const ccList = normalizeAddressList(cc);
  const replyToList = normalizeAddressList(replyTo);
  const sesHeaders = normalizeSesHeaders(headers);

  const bodyObj = {};
  if (text !== undefined && text !== null && text !== '') {
    bodyObj.Text = { Data: String(text), Charset: 'UTF-8' };
  }
  if (html !== undefined && html !== null && html !== '') {
    bodyObj.Html = { Data: String(html), Charset: 'UTF-8' };
  }
  if (!bodyObj.Text && !bodyObj.Html) {
    bodyObj.Text = { Data: '', Charset: 'UTF-8' };
  }

  const payload = {
    FromEmailAddress: String(from || fromEmail).trim(),
    Destination: {
      ToAddresses: toList,
      ...(ccList.length ? { CcAddresses: ccList } : {}),
    },
    ...(replyToList.length ? { ReplyToAddresses: replyToList } : {}),
    Content: {
      Simple: {
        Subject: { Data: String(subject || ''), Charset: 'UTF-8' },
        Body: bodyObj,
        ...(sesHeaders.length ? { Headers: sesHeaders } : {}),
      },
    },
  };

  const res = await postSesV2(env, '/v2/email/outbound-emails', payload, deps);
  if (!res.ok) {
    const msg = res.data?.message || res.data?.Message || `HTTP ${res.status}`;
    throw new Error(`SES sendSingleEmail failed (${res.status}): ${msg}`);
  }
  return { ok: true, messageId: res.data?.MessageId || '' };
}

function normalizeRecipients(recipients = []) {
  const seen = new Set();
  const out = [];
  for (const r of recipients || []) {
    const rawEmail = typeof r === 'string' ? r : r?.email;
    const email = normalizeEmail(rawEmail);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push({
      email,
      name: typeof r === 'object' && r?.name ? String(r.name).trim() : '',
      unsubUrl: typeof r === 'object' && r?.unsubUrl ? String(r.unsubUrl).trim() : '',
    });
  }
  return out;
}

/**
 * Chunks recipients into batches of at most 50 destinations per SESv2 `SendBulkEmail` call,
 * attaching per-recipient HMAC-signed RFC 8058 `List-Unsubscribe` headers and template data,
 * and tracking progress/idempotency in `APWA_KV` under `email:batch:${batchId}`.
 */
export async function sendBulkEmail(
  env,
  { from, replyTo, subject, textTemplate, htmlTemplate, recipients, batchId } = {},
  deps = {},
) {
  const { fromEmail } = resolveSesConfig(env);
  const resolvedBatchId = String(batchId || crypto.randomUUID()).trim();
  const list = normalizeRecipients(recipients);
  const kv = env?.APWA_KV;
  const kvKey = `email:batch:${resolvedBatchId}`;

  if (kv) {
    const existing = await kv.get(kvKey, 'json').catch(() => null);
    if (existing && existing.status === 'completed') {
      return {
        ok: true,
        idempotent: true,
        batchId: resolvedBatchId,
        total: existing.total,
        chunks: existing.chunks,
        sent: existing.sent,
        failed: existing.failed,
      };
    }
  }

  const total = list.length;
  const chunkTotal = Math.ceil(total / BULK_CHUNK_SIZE);
  if (total === 0) {
    const summary = { ok: true, batchId: resolvedBatchId, total: 0, chunks: 0, sent: 0, failed: 0 };
    if (kv) {
      await kv.put(kvKey, JSON.stringify({ ...summary, status: 'completed', updatedAt: new Date().toISOString() }), {
        expirationTtl: BATCH_TTL_SEC,
      });
    }
    return summary;
  }

  const unsubSecret = String(env?.UNSUB_SECRET || deps?.unsubSecret || '').trim();
  const siteOrigin = String(env?.SITE_ORIGIN || deps?.siteOrigin || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');
  const replyToList = normalizeAddressList(replyTo);

  const templateContent = {
    Subject: String(subject || ''),
    ...(textTemplate ? { Text: String(textTemplate) } : {}),
    ...(htmlTemplate ? { Html: String(htmlTemplate) } : {}),
  };

  let sent = 0;
  let failed = 0;
  let completedChunks = 0;
  if (kv) {
    const prev = await kv.get(kvKey, 'json').catch(() => null);
    if (
      prev
      && (prev.status === 'in_progress' || prev.status === 'partial')
      && Number(prev.completedChunks) > 0
      && Number(prev.completedChunks) < chunkTotal
    ) {
      sent = Number(prev.sent) || 0;
      completedChunks = Number(prev.completedChunks) || 0;
    }
  }

  let lastErrorStatus = 0;
  let lastError = '';

  for (let chunkIdx = completedChunks; chunkIdx < chunkTotal; chunkIdx++) {
    const slice = list.slice(chunkIdx * BULK_CHUNK_SIZE, (chunkIdx + 1) * BULK_CHUNK_SIZE);
    const bulkEntries = [];

    for (const rec of slice) {
      let unsubUrl = rec.unsubUrl;
      if (!unsubUrl) {
        if (!unsubSecret) {
          throw new Error('UNSUB_SECRET is required to generate unsubscribe links');
        }
        const tok = await signUnsubToken(rec.email, unsubSecret);
        unsubUrl = `${siteOrigin}/api/public/unsubscribe?token=${encodeURIComponent(tok)}`;
      }

      bulkEntries.push({
        Destination: { ToAddresses: [rec.email] },
        ReplacementEmailContent: {
          ReplacementTemplate: {
            ReplacementTemplateData: JSON.stringify({
              name: rec.name || rec.email,
              email: rec.email,
              unsubUrl,
            }),
          },
        },
        ReplacementHeaders: [
          { Name: 'List-Unsubscribe', Value: `<${unsubUrl}>` },
          { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
        ],
      });
    }

    const payload = {
      FromEmailAddress: String(from || fromEmail).trim(),
      ...(replyToList.length ? { ReplyToAddresses: replyToList } : {}),
      DefaultContent: {
        Template: {
          TemplateContent: templateContent,
          TemplateData: JSON.stringify({ name: '', email: '', unsubUrl: `${siteOrigin}/api/public/unsubscribe` }),
          Headers: [
            { Name: 'List-Unsubscribe', Value: '<{{unsubUrl}}>' },
            { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
          ],
        },
      },
      BulkEmailEntries: bulkEntries,
    };

    const res = await postSesV2(env, '/v2/email/outbound-bulk-emails', payload, deps);
    if (!res.ok) {
      failed += total - (chunkIdx * BULK_CHUNK_SIZE);
      lastErrorStatus = res.status || 502;
      lastError = res.data?.message || res.data?.Message || `SES SendBulkEmail failed (${lastErrorStatus})`;
      if (kv && sent > 0) {
        await kv.put(kvKey, JSON.stringify({
          batchId: resolvedBatchId,
          status: 'partial',
          total,
          chunks: chunkTotal,
          completedChunks,
          sent,
          failed,
          error: lastError,
          updatedAt: new Date().toISOString(),
        }), { expirationTtl: BATCH_TTL_SEC });
      }
      break;
    }

    let chunkFailed = 0;
    if (Array.isArray(res.data?.BulkEmailEntryResults)) {
      for (const entryRes of res.data.BulkEmailEntryResults) {
        if (entryRes?.Status === 'SUCCESS' || (!entryRes?.Status && !entryRes?.Error)) {
          sent++;
        } else {
          chunkFailed++;
          if (!lastError) {
            lastError = String(entryRes?.Error || entryRes?.Status || 'SES bulk entry failed');
            lastErrorStatus = 502;
          }
        }
      }
      // In case SES returns fewer results than entries, account for remainder safely.
      const accounted = res.data.BulkEmailEntryResults.length;
      if (accounted < slice.length) {
        chunkFailed += slice.length - accounted;
        if (!lastError) {
          lastError = 'SES bulk response omitted entries';
          lastErrorStatus = 502;
        }
      }
    } else {
      sent += slice.length;
    }
    failed += chunkFailed;
    if (chunkFailed === 0 || sent > 0) {
      completedChunks = chunkIdx + 1;
    }

    if (kv && sent > 0) {
      const isLast = chunkIdx + 1 >= chunkTotal;
      const chunkStatus = isLast
        ? (failed > 0 ? 'partial' : 'completed')
        : (failed > 0 ? 'partial' : 'in_progress');
      await kv.put(kvKey, JSON.stringify({
        batchId: resolvedBatchId,
        status: chunkStatus,
        total,
        chunks: chunkTotal,
        completedChunks,
        sent,
        failed,
        updatedAt: new Date().toISOString(),
      }), { expirationTtl: BATCH_TTL_SEC });
    }
  }

  if (failed > 0 || sent === 0) {
    return {
      ok: false,
      error: lastError || 'SES SendBulkEmail failed',
      status: lastErrorStatus || 502,
      batchId: resolvedBatchId,
      total,
      chunks: chunkTotal,
      sent,
      failed,
    };
  }

  return {
    ok: true,
    batchId: resolvedBatchId,
    total,
    chunks: chunkTotal,
    sent,
    failed,
  };
}

/**
 * Returns a `sendEmail` function for `public-forms.js` and `runbook.js` when SES credentials
 * are configured; returns `null` when unconfigured so public forms still fail closed.
 */
export function createSesEmailer(env, deps = {}) {
  const accessKeyId = String(env?.SES_ACCESS_KEY || '').trim();
  const secretAccessKey = String(env?.SES_SECRET_KEY || '').trim();
  if (!accessKeyId || !secretAccessKey) {
    return null;
  }

  const siteOrigin = String(env?.SITE_ORIGIN || deps?.siteOrigin || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '');

  return async function sendEmail(msg = {}) {
    if (msg.kind === 'Join' || msg.kind === 'Leave') {
      const actionParam = msg.kind === 'Join' ? 'ls-confirm' : 'ls-bye';
      const actionUrl = `${siteOrigin}/#${actionParam}=${encodeURIComponent(msg.token || '')}`;
      const greeting = msg.name ? `Hello ${msg.name},` : 'Hello,';
      const subject = msg.kind === 'Join'
        ? 'Confirm your APWA Northern Nevada listserv subscription'
        : 'Confirm leaving the APWA Northern Nevada listserv';
      const text = msg.kind === 'Join'
        ? [
          greeting,
          '',
          'Please confirm your request to join the APWA Northern Nevada Branch mailing list:',
          actionUrl,
          '',
          'This confirmation link expires in 7 days. If you did not request this, you can ignore this email.',
        ].join('\n')
        : [
          greeting,
          '',
          'Please confirm your request to leave the APWA Northern Nevada Branch mailing list:',
          actionUrl,
          '',
          'This confirmation link expires in 7 days. If you did not request this, you can ignore this email.',
        ].join('\n');

      return sendSingleEmail(env, { to: msg.email, subject, text }, deps);
    }

    return sendSingleEmail(env, msg, deps);
  };
}
