import { base64UrlEncode, sheetText, utf8Encode } from './utils.js';

export { sheetText };

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_FILES_BASE = 'https://www.googleapis.com/drive/v3/files';
const DEFAULT_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const SHEETS_DRIVE_SCOPE = `${DEFAULT_SCOPE} ${DRIVE_READONLY_SCOPE}`;
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

const tokenCache = new Map();

export function clearTokenCache() {
  tokenCache.clear();
}

function parseServiceAccount(rawKey) {
  if (!rawKey) throw new Error('GOOGLE_SA_KEY is not configured');
  const sa = typeof rawKey === 'string' ? JSON.parse(rawKey) : rawKey;
  if (!sa?.client_email || !sa?.private_key) {
    throw new Error('GOOGLE_SA_KEY missing client_email or private_key');
  }
  return sa;
}

function pemToPkcs8Buffer(pem) {
  const b64 = String(pem)
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Mints a Google OAuth2 access token using Service Account RS256 JWT assertion.
 */
export async function getGoogleAccessToken(env, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  const scope = opts.scope || DEFAULT_SCOPE;
  const sa = parseServiceAccount(env?.GOOGLE_SA_KEY);
  const tokenUri = sa.token_uri || DEFAULT_TOKEN_URI;
  const cacheKey = `${sa.client_email}|${scope}`;

  const cached = tokenCache.get(cacheKey);
  if (cached && nowMs < cached.expiresAtMs - 60_000) {
    return cached.accessToken;
  }

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimB64 = base64UrlEncode(JSON.stringify({
    iss: sa.client_email,
    scope,
    aud: tokenUri,
    iat,
    exp,
  }));
  const signingInput = `${headerB64}.${claimB64}`;

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Buffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    utf8Encode(signingInput),
  );
  const assertion = `${signingInput}.${base64UrlEncode(signature)}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetchImpl(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${data?.error_description || data?.error || 'unknown'}`);
  }

  const ttlMs = (Number(data.expires_in) || 3600) * 1000;
  tokenCache.set(cacheKey, {
    accessToken: data.access_token,
    expiresAtMs: nowMs + ttlMs,
  });
  return data.access_token;
}

function guardRows(rows) {
  return (rows || []).map((row) => (row || []).map(sheetText));
}

async function sheetsFetch(env, spreadsheetId, pathSuffix, init = {}, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const token = await getGoogleAccessToken(env, opts);
  const url = `${SHEETS_BASE}/${encodeURIComponent(spreadsheetId)}${pathSuffix}`;
  const res = await fetchImpl(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Sheets API error: ${msg}`);
  }
  return data;
}

export async function getValues(env, spreadsheetId, range, opts = {}) {
  const data = await sheetsFetch(
    env,
    spreadsheetId,
    `/values/${encodeURIComponent(range)}`,
    { method: 'GET' },
    opts,
  );
  return data.values || [];
}

export async function updateValues(env, spreadsheetId, range, values, opts = {}) {
  const valueInputOption = opts.valueInputOption || 'USER_ENTERED';
  return sheetsFetch(
    env,
    spreadsheetId,
    `/values/${encodeURIComponent(range)}?valueInputOption=${encodeURIComponent(valueInputOption)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ range, majorDimension: 'ROWS', values: guardRows(values) }),
    },
    opts,
  );
}

export async function appendValues(env, spreadsheetId, range, values, opts = {}) {
  const valueInputOption = opts.valueInputOption || 'USER_ENTERED';
  return sheetsFetch(
    env,
    spreadsheetId,
    `/values/${encodeURIComponent(range)}:append?valueInputOption=${encodeURIComponent(valueInputOption)}&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({ majorDimension: 'ROWS', values: guardRows(values) }),
    },
    opts,
  );
}

export async function batchClearAndWrite(env, spreadsheetId, clearRange, writeRange, values, opts = {}) {
  await sheetsFetch(
    env,
    spreadsheetId,
    `/values/${encodeURIComponent(clearRange)}:clear`,
    { method: 'POST', body: '{}' },
    opts,
  );
  if (!values || values.length === 0) return { clearedRange: clearRange, updatedRows: 0 };
  // The tab is empty at this point, so one failed write must not be the end of it.
  for (let attempt = 1; ; attempt++) {
    try {
      return await updateValues(env, spreadsheetId, writeRange, values, opts);
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, (opts.retryMs ?? 1000) * attempt));
    }
  }
}

export async function getSpreadsheetMeta(env, spreadsheetId, opts = {}) {
  return sheetsFetch(env, spreadsheetId, '?fields=sheets.properties', { method: 'GET' }, opts);
}

export async function batchUpdateSpreadsheet(env, spreadsheetId, requests, opts = {}) {
  return sheetsFetch(
    env,
    spreadsheetId,
    ':batchUpdate',
    { method: 'POST', body: JSON.stringify({ requests }) },
    opts,
  );
}

/**
 * Ensures `sheetName` exists in `spreadsheetId` (creating it via `addSheet` if missing)
 * and writes `headerRow` to `A1` if row 1 is empty.
 */
export async function ensureSheetExists(spreadsheetId, sheetName, headerRow, env, deps = {}) {
  const opts = { fetchImpl: deps?.fetchImpl, nowMs: deps?.nowMs };
  const sheetsImpl = deps?.sheets || {
    getSpreadsheetMeta: (e, id, o) => getSpreadsheetMeta(e, id, o),
    batchUpdateSpreadsheet: (e, id, reqs, o) => batchUpdateSpreadsheet(e, id, reqs, o),
    getValues: (e, id, range, o) => getValues(e, id, range, o),
    updateValues: (e, id, range, vals, o) => updateValues(e, id, range, vals, o),
  };

  const meta = await sheetsImpl.getSpreadsheetMeta(env, spreadsheetId, opts);
  const exists = (meta?.sheets || []).some(
    (s) => String(s?.properties?.title || '') === String(sheetName),
  );

  let created = false;
  if (!exists) {
    await sheetsImpl.batchUpdateSpreadsheet(
      env,
      spreadsheetId,
      [{ addSheet: { properties: { title: sheetName } } }],
      opts,
    );
    created = true;
  }

  if (Array.isArray(headerRow) && headerRow.length > 0) {
    const existingHead = created
      ? []
      : await sheetsImpl.getValues(env, spreadsheetId, `${sheetName}!1:1`, opts).catch(() => []);
    if (!existingHead.length || !existingHead[0] || existingHead[0].length === 0) {
      await sheetsImpl.updateValues(env, spreadsheetId, `${sheetName}!A1`, [headerRow], opts);
    }
  }

  return { ok: true, created };
}

/**
 * Streams a private Google Drive file's raw bytes via Drive v3 `?alt=media`
 * using a Service Account Bearer token scoped with `drive.readonly`.
 */
export async function fetchDriveFileBytes(fileId, env, deps = {}) {
  const id = String(fileId || '').trim();
  if (!id) throw new Error('Missing Drive fileId');
  const fetchImpl = deps?.fetchImpl || globalThis.fetch;
  const scope = deps?.scope || SHEETS_DRIVE_SCOPE;
  const token = await getGoogleAccessToken(env, {
    fetchImpl,
    nowMs: deps?.nowMs,
    scope,
  });
  const url = `${DRIVE_FILES_BASE}/${encodeURIComponent(id)}?alt=media`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Drive API error (${res.status}) fetching file ${id}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Reads a tab, for anything a person will look at. A tab that was never created reads as empty;
 * any other failure is thrown (marked `sheetsRead`), so an outage never looks like "nothing there".
 */
export async function readTab(env, spreadsheetId, range, deps = {}) {
  const read = deps.sheets?.getValues ? deps.sheets.getValues.bind(deps.sheets) : getValues;
  try {
    return (await read(env, spreadsheetId, range, { fetchImpl: deps.fetchImpl, nowMs: deps.nowMs })) || [];
  } catch (err) {
    if (/unable to parse range/i.test(err?.message || '')) return [];
    const out = new Error(err?.message || 'Sheets API error', { cause: err });
    out.sheetsRead = true;
    throw out;
  }
}
