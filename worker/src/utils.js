/**
 * Shared Web-standard utilities (zero runtime dependencies; runs on Cloudflare Workers & Node 22+).
 */

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function utf8Encode(str) {
  return TEXT_ENCODER.encode(String(str));
}

export function utf8Decode(bytes) {
  return TEXT_DECODER.decode(bytes);
}

export function base64UrlDecode(str) {
  const padded = String(str).replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - (String(str).length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function base64Encode(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();   // built in, and much quicker for pictures
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function base64UrlEncode(input) {
  const bytes = typeof input === 'string' ? utf8Encode(input) : input;
  return base64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

/**
 * Prevents Google Sheets formula injection (and preserves leading +1 phone numbers).
 */
export function sheetText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' && /^[=+\-@]/.test(value) ? `'${value}` : value;
}

/**
 * Strips control/HTML angle characters, collapses whitespace, limits length, and applies sheetText.
 */
export function cleanText(value, maxLen = 200) {
  const cleaned = String(value ?? '')
    .replace(/[\x00-\x1f\x7f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return sheetText(cleaned);
}

export function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254) return '';
  return /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[a-z]{2,}$/.test(email) ? email : '';
}

export function constantTimeEqual(a, b) {
  const bytesA = a instanceof Uint8Array ? a : utf8Encode(String(a || ''));
  const bytesB = b instanceof Uint8Array ? b : utf8Encode(String(b || ''));
  if (bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
  return diff === 0;
}

export function isPngBytes(bytes) {
  return bytes instanceof Uint8Array
    && bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a;
}

export function isJpegBytes(bytes) {
  return bytes instanceof Uint8Array
    && bytes.length >= 3
    && bytes[0] === 0xff
    && bytes[1] === 0xd8
    && bytes[2] === 0xff;
}

/**
 * Decodes raw base64 or a `data:image/(png|jpeg);base64,...` URI into Uint8Array.
 * Rejects SVG data URIs and inputs exceeding `maxBytes`. Returns `{ ok, bytes, error }`.
 */
export function decodeBase64Image(rawInput, maxBytes = 200 * 1024) {
  const raw = String(rawInput || '').trim();
  if (!raw) return { ok: false, error: 'empty_image' };
  if (/^data:image\/svg\+xml/i.test(raw) || /<svg[\s>]/i.test(raw)) {
    return { ok: false, error: 'svg_not_allowed' };
  }

  let b64 = raw;
  const dataUriMatch = /^data:([^;]+);base64,(.+)$/i.exec(raw);
  if (dataUriMatch) {
    const mime = dataUriMatch[1].trim().toLowerCase();
    if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/jpg') {
      return { ok: false, error: 'unsupported_media_type' };
    }
    b64 = dataUriMatch[2];
  } else if (/^data:/i.test(raw)) {
    return { ok: false, error: 'invalid_data_uri' };
  }

  b64 = b64.replace(/\s+/g, '');
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return { ok: false, error: 'invalid_base64' };
  }
  const maxB64Len = Math.ceil(maxBytes / 3) * 4 + 4;
  if (b64.length > maxB64Len) {
    return { ok: false, error: 'file_too_large' };
  }

  let bin;
  try {
    bin = atob(b64);
  } catch {
    return { ok: false, error: 'invalid_base64' };
  }
  if (bin.length === 0) return { ok: false, error: 'empty_image' };
  if (bin.length > maxBytes) return { ok: false, error: 'file_too_large' };

  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { ok: true, bytes };
}

/** SHA-256 of text or bytes, as hex. */
export async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? utf8Encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
