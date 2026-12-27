import assert from 'node:assert/strict';
import test from 'node:test';
import { handleBoardApi } from '../src/board-api.js';
import { invoiceNumber } from '../src/invoice.js';
import { RosterLock } from '../src/roster-lock.js';
import { batchClearAndWrite, clearTokenCache } from '../src/sheets.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair } from './helpers.mjs';

const ENV = { CHECKIN_SHEET_ID: 'checkin', MEMBERS_SHEET_ID: 'members', SPONSORS_SHEET_ID: 'sponsors', SPEAKERS_SHEET_ID: 'speakers' };

test('a failed Sheets read stops the write, so no tab is cleared', async () => {
  const token = 'a'.repeat(32);
  const ops = {
    'checkin-set': { event: 'E1', changes: [{ event: 'E1', id: 'a1', in: true, at: '2027-01-21T20:00:00Z' }] },
    'roster-upsert': { events: [{ id: 'E1', name: 'Lunch', rows: [{ id: 'a1', name: 'Ann' }] }] },
    'headcount-save': { eventId: 'E1', adjustments: [] },
    'member-unsubscribe': { email: 'ann@example.com' },
    'member-bounce': { entries: [{ email: 'ann@example.com' }] },
    'member-confirm': { token, kind: 'Leave' },
  };
  for (const [op, payload] of Object.entries(ops)) {
    const sheets = createMockSheets();
    sheets.ensureSheetExists = async () => ({ ok: true });
    sheets.getValues = async () => { throw new Error('Sheets API error: quota'); };
    const env = { ...ENV, APWA_KV: createMemoryKV() };
    const lock = new RosterLock({}, env, { sheets });
    const res = await lock.fetch(new Request('https://roster-lock/' + op, { method: 'POST', body: JSON.stringify({ op, ...payload }) }));
    assert.equal(res.status, 500, op);
    assert.equal((await res.json()).ok, false, op);
    assert.deepEqual(sheets.calls.filter((c) => /write|update|append/i.test(c.op)), [], op + ' wrote after a failed read');
  }
});

test('a write that fails right after the tab was cleared is tried again', async () => {
  clearTokenCache();
  const { privatePem } = await generateRsaKeyPair('sa-retry');
  const env = { GOOGLE_SA_KEY: { client_email: 'sa@x.test', private_key: privatePem } };
  let puts = 0;
  const fetchImpl = async (url, init) => {
    if (url.includes('/token')) return Response.json({ access_token: 't', expires_in: 3600 });
    if (init.method === 'PUT' && ++puts < 3) return Response.json({ error: { message: 'unavailable' } }, { status: 503 });
    return Response.json({ ok: true });
  };
  await batchClearAndWrite(env, 's', 'A!A:B', 'A!A1', [['x']], { fetchImpl, retryMs: 1 });
  assert.equal(puts, 3);
});

test('board changes sent from another website are refused before anything else', async () => {
  const post = (headers) => handleBoardApi(new Request('https://apwann.org/api/board/headcount', { method: 'POST', headers, body: '{}' }), {}, null, {});
  for (const origin of ['https://evil.example', 'null', 'https://apwann.org.evil.example', 'http://apwann.org']) {
    assert.equal((await post({ Origin: origin, 'Content-Type': 'text/plain' })).status, 403, origin);
  }
  assert.equal((await post({ Origin: 'https://apwann.org' })).status, 401, 'our own page goes on to the sign-in check');
});

test('an invoice number typed into a sponsor message is not used', async () => {
  const env = { APWA_KV: createMemoryKV() };
  const now = Date.parse('2026-12-26T20:00:00Z');
  assert.equal(await invoiceNumber(env, '', now, 'SP-real'), '26/27-04');
  assert.equal(await invoiceNumber(env, 'Paying by check; Invoice 26/27-04', now, 'SP-other'), '26/27-05');
  assert.equal(await invoiceNumber(env, '', now, 'SP-real'), '26/27-04', 'the same sponsor keeps its number');
});
