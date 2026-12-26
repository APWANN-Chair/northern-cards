import { base64Encode, base64UrlEncode, utf8Encode } from '../src/utils.js';

export function createMemoryKV() {
  const store = new Map();
  const meta = new Map();
  return {
    store,
    async getWithMetadata(key, type) {
      return { value: await this.get(key, type), metadata: meta.get(key) ?? null };
    },
    async get(key, type = 'text') {
      if (!store.has(key)) return null;
      const val = store.get(key);
      if (type === 'json') return JSON.parse(val);
      return val;
    },
    async put(key, value, opts = {}) {
      meta.set(key, opts.metadata);
      store.set(key, typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [];
      for (const name of store.keys()) {
        if (name.startsWith(prefix)) keys.push({ name, metadata: meta.get(name) });
      }
      return { keys, list_complete: true };
    },
  };
}

export function createMockSheets(initial = {}) {
  // Map of `${spreadsheetId}!${sheetName}` -> 2D array
  const sheets = new Map();
  for (const [k, rows] of Object.entries(initial)) {
    sheets.set(k, rows.map((r) => r.slice()));
  }

  function sheetKey(spreadsheetId, range) {
    const tab = String(range).split('!')[0];
    return `${spreadsheetId}!${tab}`;
  }

  function parseRowRange(range) {
    const cellPart = String(range).split('!')[1] || 'A1';
    const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(cellPart);
    if (!m) return { startCol: 0, startRow: 0 };
    const colToIdx = (col) => {
      let n = 0;
      for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
      return n - 1;
    };
    return {
      startCol: colToIdx(m[1]),
      startRow: Number(m[2]) - 1,
    };
  }

  return {
    sheets,
    calls: [],
    async getValues(env, spreadsheetId, range) {
      this.calls.push({ op: 'getValues', spreadsheetId, range });
      const rows = sheets.get(sheetKey(spreadsheetId, range)) || [];
      return rows.map((r) => r.slice());
    },
    async updateValues(env, spreadsheetId, range, values) {
      this.calls.push({ op: 'updateValues', spreadsheetId, range, values });
      const key = sheetKey(spreadsheetId, range);
      const rows = sheets.get(key) || [];
      const { startCol, startRow } = parseRowRange(range);
      values.forEach((vRow, rOff) => {
        const rIdx = startRow + rOff;
        while (rows.length <= rIdx) rows.push([]);
        vRow.forEach((val, cOff) => {
          rows[rIdx][startCol + cOff] = val;
        });
      });
      sheets.set(key, rows);
      return { updatedRows: values.length };
    },
    async appendValues(env, spreadsheetId, range, values) {
      this.calls.push({ op: 'appendValues', spreadsheetId, range, values });
      const key = sheetKey(spreadsheetId, range);
      const rows = sheets.get(key) || [];
      for (const vRow of values) rows.push(vRow.slice());
      sheets.set(key, rows);
      return { updates: { updatedRows: values.length } };
    },
    async batchClearAndWrite(env, spreadsheetId, clearRange, writeRange, values) {
      this.calls.push({ op: 'batchClearAndWrite', spreadsheetId, clearRange, writeRange, values });
      const key = sheetKey(spreadsheetId, clearRange);
      sheets.set(key, (values || []).map((r) => r.slice()));
      return { updatedRows: (values || []).length };
    },
    async getSpreadsheetMeta(env, spreadsheetId) {
      this.calls.push({ op: 'getSpreadsheetMeta', spreadsheetId });
      const prefix = `${spreadsheetId}!`;
      const result = [];
      for (const k of sheets.keys()) {
        if (k.startsWith(prefix)) {
          result.push({ properties: { title: k.slice(prefix.length), sheetId: [...sheets.keys()].indexOf(k) } });
        }
      }
      return { sheets: result };
    },
    async batchUpdateSpreadsheet(env, spreadsheetId, requests) {
      this.calls.push({ op: 'batchUpdateSpreadsheet', spreadsheetId, requests });
      for (const req of requests || []) {
        const del = req?.deleteDimension?.range;
        if (del) sheets.get([...sheets.keys()][del.sheetId]).splice(del.startIndex, del.endIndex - del.startIndex);
        const title = req?.addSheet?.properties?.title;
        if (title) {
          const key = `${spreadsheetId}!${title}`;
          if (!sheets.has(key)) sheets.set(key, []);
        }
      }
      return { replies: (requests || []).map(() => ({})) };
    },
  };
}

export async function generateRsaKeyPair(kid = 'test-key-1') {
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const publicJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  publicJwk.kid = kid;
  publicJwk.use = 'sig';
  publicJwk.alg = 'RS256';

  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const b64 = base64Encode(pkcs8);
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;

  return { privateKey: kp.privateKey, publicKey: kp.publicKey, publicJwk, privatePem: pem };
}

export async function signRs256Jwt(payload, privateKey, header = { alg: 'RS256', typ: 'JWT', kid: 'test-key-1' }) {
  const h = base64UrlEncode(JSON.stringify(header));
  const p = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, utf8Encode(signingInput));
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export async function signSquareHmac(webhookUrl, rawBody, signatureKey) {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8Encode(signatureKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, utf8Encode(`${webhookUrl}${rawBody}`));
  return base64Encode(mac);
}
