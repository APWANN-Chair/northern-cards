import { callRosterLock, RosterLock } from './roster-lock.js';
import { jsonResponse, normalizeEmail, utf8Encode } from './utils.js';

const certCache = new Map();

export function clearSnsCertCache() {
  certCache.clear();
}

function base64Decode(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function isValidSnsHost(hostname) {
  return /^sns\.[a-z0-9-]+\.amazonaws\.com$/i.test(String(hostname || ''));
}

function hasPathTraversal(rawPath) {
  const lower = String(rawPath || '').toLowerCase();
  return (
    lower.includes('..')
    || lower.includes('\\')
    || lower.includes('%2e')
    || lower.includes('%2f')
    || lower.includes('%5c')
    || lower.includes('//')
  );
}

/**
 * Strictly validates an SNS SigningCertURL:
 * `https://sns.<region>.amazonaws.com/...pem` with no HTTP, no userinfo,
 * no non-amazonaws hosts, no query/fragment, and no path traversal.
 */
export function isValidSnsCertUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) return false;
  let u;
  try {
    u = new URL(urlStr.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  if (u.port) return false;
  if (!isValidSnsHost(u.hostname)) return false;
  if (u.search || u.hash) return false;
  const afterScheme = urlStr.trim().replace(/^https:\/\//i, '');
  if (hasPathTraversal(u.pathname) || hasPathTraversal(afterScheme)) return false;
  return /^\/[A-Za-z0-9/_-]+\.pem$/i.test(u.pathname);
}

function isValidSnsSubscribeUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) return false;
  let u;
  try {
    u = new URL(urlStr.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  if (u.username || u.password || u.port) return false;
  if (!isValidSnsHost(u.hostname)) return false;
  if (hasPathTraversal(u.pathname)) return false;
  return true;
}

/**
 * Builds the canonical AWS SNS string-to-sign for Notification and SubscriptionConfirmation messages.
 */
export function buildSnsStringToSign(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const type = String(msg.Type || '');
  let fields;

  if (type === 'Notification') {
    fields = ['Message', 'MessageId'];
    if (msg.Subject !== undefined && msg.Subject !== null) fields.push('Subject');
    fields.push('Timestamp', 'TopicArn', 'Type');
  } else if (type === 'SubscriptionConfirmation' || type === 'UnsubscribeConfirmation') {
    fields = ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  } else {
    return null;
  }

  let out = '';
  for (const key of fields) {
    if (msg[key] === undefined || msg[key] === null) return null;
    out += `${key}\n${String(msg[key])}\n`;
  }
  return out;
}

function readDerTlv(bytes, offset) {
  if (offset + 2 > bytes.length) throw new Error('Truncated DER TLV');
  const tag = bytes[offset];
  const lenByte = bytes[offset + 1];
  let length = 0;
  let headerLen = 2;

  if (lenByte < 0x80) {
    length = lenByte;
  } else {
    const numBytes = lenByte & 0x7f;
    if (numBytes === 0 || numBytes > 4 || offset + 2 + numBytes > bytes.length) {
      throw new Error('Unsupported DER length');
    }
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | bytes[offset + 2 + i];
    }
    headerLen = 2 + numBytes;
  }

  const contentStart = offset + headerLen;
  const end = contentStart + length;
  if (end > bytes.length) throw new Error('DER TLV exceeds buffer');
  return { tag, start: offset, contentStart, end };
}

/**
 * Pure-JS zero-dependency ASN.1 DER parser that extracts the SubjectPublicKeyInfo (SPKI)
 * bytes from an X.509 certificate PEM (`-----BEGIN CERTIFICATE-----...`).
 */
export function extractSpkiFromX509Pem(pemText) {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(String(pemText || ''));
  if (!m) throw new Error('Missing X.509 PEM certificate block');
  const der = base64Decode(m[1]);

  const cert = readDerTlv(der, 0);
  if (cert.tag !== 0x30) throw new Error('Expected Certificate SEQUENCE');
  const tbs = readDerTlv(der, cert.contentStart);
  if (tbs.tag !== 0x30) throw new Error('Expected TBSCertificate SEQUENCE');

  let pos = tbs.contentStart;
  const first = readDerTlv(der, pos);
  if (first.tag === 0xa0) {
    pos = first.end; // Optional explicit [0] version
  }
  for (let i = 0; i < 5; i++) {
    pos = readDerTlv(der, pos).end; // serialNumber, signature, issuer, validity, subject
  }
  const spki = readDerTlv(der, pos);
  if (spki.tag !== 0x30) throw new Error('Expected SubjectPublicKeyInfo SEQUENCE');
  return der.slice(spki.start, spki.end);
}

async function fetchSnsCertPem(certUrl, deps = {}) {
  if (!deps.bypassCertCache && certCache.has(certUrl)) {
    return certCache.get(certUrl);
  }
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const res = await fetchImpl(certUrl);
  if (!res || !res.ok) {
    throw new Error(`Failed to fetch SNS signing certificate (${res?.status || 'network'})`);
  }
  const pem = await res.text();
  if (!deps.bypassCertCache) {
    certCache.set(certUrl, pem);
  }
  return pem;
}

/**
 * Verifies an AWS SNS message signature using its validated X.509 SigningCertURL
 * and WebCrypto RSASSA-PKCS1-v1_5 (SHA-1 for v1, SHA-256 for v2).
 */
export async function verifySnsSignature(msg, deps = {}) {
  if (!msg || typeof msg !== 'object') {
    return { ok: false, error: 'invalid_payload' };
  }
  if (!isValidSnsCertUrl(msg.SigningCertURL)) {
    return { ok: false, error: 'invalid_cert_url' };
  }

  const sigVersion = String(msg.SignatureVersion || '');
  const hash = sigVersion === '1' ? 'SHA-1' : (sigVersion === '2' ? 'SHA-256' : '');
  if (!hash || !msg.Signature) {
    return { ok: false, error: 'invalid_signature_version' };
  }

  const stringToSign = buildSnsStringToSign(msg);
  if (!stringToSign) {
    return { ok: false, error: 'invalid_message' };
  }

  if (typeof deps.verifySignature === 'function') {
    try {
      const valid = await deps.verifySignature(msg, stringToSign);
      return valid ? { ok: true } : { ok: false, error: 'bad_signature' };
    } catch {
      return { ok: false, error: 'bad_signature' };
    }
  }

  try {
    const pem = await fetchSnsCertPem(msg.SigningCertURL, deps);
    const spki = extractSpkiFromX509Pem(pem);
    const cryptoKey = await crypto.subtle.importKey(
      'spki',
      spki,
      { name: 'RSASSA-PKCS1-v1_5', hash },
      false,
      ['verify'],
    );
    const sigBytes = base64Decode(msg.Signature);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      sigBytes,
      utf8Encode(stringToSign),
    );
    return valid ? { ok: true } : { ok: false, error: 'bad_signature' };
  } catch {
    return { ok: false, error: 'verification_failed' };
  }
}

function withFallbackRosterLock(env, deps) {
  if (deps?.rosterLock || env?.ROSTER_LOCK) return deps;
  return { ...deps, rosterLock: new RosterLock({}, env, deps) };
}

function extractSesBounceEntries(sesEvent, fallbackTimestamp) {
  const kind = String(sesEvent?.notificationType || sesEvent?.eventType || '');
  const timestamp = String(
    sesEvent?.bounce?.timestamp
    || sesEvent?.complaint?.timestamp
    || sesEvent?.mail?.timestamp
    || fallbackTimestamp
    || new Date().toISOString(),
  );

  if (kind === 'Bounce') {
    const bounceType = String(sesEvent?.bounce?.bounceType || '');
    if (bounceType !== 'Permanent') {
      return { ignored: true, reason: 'non_permanent_bounce', entries: [] };
    }
    const subType = String(sesEvent?.bounce?.bounceSubType || 'General');
    const entries = [];
    for (const r of sesEvent?.bounce?.bouncedRecipients || []) {
      const email = normalizeEmail(r?.emailAddress);
      if (!email) continue;
      entries.push({
        email,
        reason: String(r?.diagnosticCode || `Permanent/${subType}`),
        type: 'Bounce',
        date: timestamp,
      });
    }
    return { ignored: false, entries };
  }

  if (kind === 'Complaint') {
    const feedbackType = String(sesEvent?.complaint?.complaintFeedbackType || 'abuse');
    const entries = [];
    for (const r of sesEvent?.complaint?.complainedRecipients || []) {
      const email = normalizeEmail(r?.emailAddress);
      if (!email) continue;
      entries.push({
        email,
        reason: `Complaint: ${feedbackType}`,
        type: 'Complaint',
        date: timestamp,
      });
    }
    return { ignored: false, entries };
  }

  return { ignored: true, reason: 'unsupported_notification_type', entries: [] };
}

function parseAllowedTopicArns(env) {
  return String(env?.SNS_TOPIC_ARN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Handles `POST /api/webhooks/ses` SNS notifications for SES bounces & complaints.
 */
export async function handleSesWebhook(request, env, deps = {}) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  let msg;
  try {
    msg = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  const allowedTopicArns = parseAllowedTopicArns(env);
  const bypassTopicCheck = Boolean(deps?.allowUnconfiguredTopicArn);
  const hasEmptyTopicVar = Boolean(
    env && Object.prototype.hasOwnProperty.call(env, 'SNS_TOPIC_ARN') && allowedTopicArns.length === 0,
  );
  const isProduction = String(env?.SQUARE_ENV || '').trim().toLowerCase() === 'production';

  if (allowedTopicArns.length > 0) {
    const msgTopic = String(msg?.TopicArn || '').trim();
    if (!msgTopic || !allowedTopicArns.includes(msgTopic)) {
      return jsonResponse({ ok: false, error: 'forbidden_topic_arn' }, 403);
    }
  } else if (!bypassTopicCheck && (isProduction || hasEmptyTopicVar)) {
    return jsonResponse({ ok: false, error: 'sns_topic_arn_unconfigured' }, 403);
  }

  const sigCheck = await verifySnsSignature(msg, deps);
  if (!sigCheck.ok) {
    return jsonResponse({ ok: false, error: sigCheck.error || 'Forbidden' }, 403);
  }

  if (msg.Type === 'SubscriptionConfirmation') {
    if (!isValidSnsSubscribeUrl(msg.SubscribeURL)) {
      return jsonResponse({ ok: false, error: 'invalid_subscribe_url' }, 403);
    }
    const fetchImpl = deps.fetchImpl || globalThis.fetch;
    const confirmRes = await fetchImpl(msg.SubscribeURL);
    if (!confirmRes || !confirmRes.ok) {
      return jsonResponse({ ok: false, error: 'subscribe_confirm_failed' }, 502);
    }
    return jsonResponse({ ok: true, type: 'SubscriptionConfirmation', confirmed: true }, 200);
  }

  if (msg.Type !== 'Notification') {
    return jsonResponse({ ok: true, ignored: true, type: msg.Type || '' }, 200);
  }

  let sesEvent;
  try {
    sesEvent = typeof msg.Message === 'string' ? JSON.parse(msg.Message) : msg.Message;
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid SES Notification Message JSON' }, 400);
  }

  const parsed = extractSesBounceEntries(sesEvent, msg.Timestamp);
  if (parsed.ignored || parsed.entries.length === 0) {
    return jsonResponse({ ok: true, ignored: true, reason: parsed.reason || 'no_recipients' }, 200);
  }

  const lockRes = await callRosterLock(
    env,
    'member-bounce',
    { entries: parsed.entries },
    withFallbackRosterLock(env, deps),
  );

  if (lockRes?.ok === false) {
    return jsonResponse(lockRes, lockRes.status || 500);
  }

  return jsonResponse({
    ok: true,
    type: 'Notification',
    processed: parsed.entries.length,
    movedCount: lockRes?.movedCount ?? 0,
  }, 200);
}
