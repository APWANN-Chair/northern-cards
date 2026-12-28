import assert from 'node:assert/strict';
import test from 'node:test';
import { backUp, collectBackup } from '../src/backup.js';
import { createHandler } from '../src/index.js';
import { createMemoryKV } from './helpers.mjs';

const NOW = new Date('2027-01-06T05:15:00Z');   // January 5 in Reno
const later = (days) => new Date(NOW.getTime() + days * 86400e3);
async function setup() {
  const env = { APWA_KV: createMemoryKV(), CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k1', CHAIR_EMAIL: 'chapter@gmail.com' };
  const kv = env.APWA_KV, asked = [], sent = [], state = { down: false };
  const deps = {
    sendEmail: async (m) => { sent.push(m); },
    fetchImpl: async (url, init) => {
      if (state.down) return Response.json({ ok: false, error: 'no space' });
      asked.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    },
  };
  await kv.put('invoice-next:26/27', '14');
  await kv.put('invoice-for:s1', '26/27-13');
  await kv.put('email:look', JSON.stringify({ signature: '<p>“Pat”</p>', headshot: { type: 'image/png', data: 'QUJD' } }));
  await kv.put('email:saved', JSON.stringify({ Tour: { data: { mode: 'adhoc' } } }));
  await kv.put('newsletter:jobs', '{"seen":["1"]}');
  await kv.put('square-event:2027-01', 'ITEM');
  await kv.put('square-headshot:ITEM', 'speakers/SPK-1.png');
  await kv.put('square-backup:ITEM:5', '{"id":"ITEM"}', { expirationTtl: 100 });
  await kv.put('speakers/SPK-1.png', new Uint8Array([1, 2, 3]), { metadata: { type: 'image/jpeg' } });
  await kv.put('linkedin-token:pat@nv.gov', 'secret');
  await kv.put('roster:EV1', '[]');
  return { env, kv, deps, asked, sent, state };
}

test('the file puts everything back as it was, and holds no sign-ins or cached lists', async () => {
  const { env, kv, deps, asked } = await setup();
  assert.equal(await backUp(env, deps, NOW), true);
  const week = asked.find((b) => b.kind === 'week');
  assert.deepEqual([week.op, week.key, week.name], ['file-backup', 'k1', 'Website backup 2027-01-05.json']);
  const items = JSON.parse(week.data);
  assert.deepEqual(items.map((i) => i.key).sort(), ['email:look', 'email:saved', 'invoice-for:s1', 'invoice-next:26/27', 'newsletter:jobs', 'square-backup:ITEM:5', 'square-event:2027-01', 'square-headshot:ITEM']);
  const fresh = createMemoryKV();
  for (const { key, value } of items) await fresh.put(key, value);
  for (const { key } of items) assert.equal(await fresh.get(key), await kv.get(key), key);
  assert.doesNotMatch(week.data, /secret/);
});

test('once a week, after a failure the next hour; each headshot once', async () => {
  const { env, kv, deps, asked, state } = await setup();
  state.down = true;
  await assert.rejects(backUp(env, deps, NOW), /no space/);
  state.down = false;
  assert.equal(await backUp(env, deps, NOW), true);
  assert.deepEqual(asked.filter((b) => b.kind === 'headshot').map((b) => [b.name, b.data]), [['SPK-1.jpg', 'AQID']]);
  asked.length = 0;
  assert.equal(await backUp(env, deps, later(1)), false);
  assert.equal(asked.length, 0);
  await kv.put('speakers/SPK-2.png', new Uint8Array([4]), { metadata: { type: 'image/png' } });
  assert.equal(await backUp(env, deps, later(2)), false);
  assert.deepEqual(asked.map((b) => b.name), ['SPK-2.png']);
  assert.equal(await backUp(env, deps, later(7)), true);
});

test('the chair is told after two weeks without a copy, once a week, also when none was ever made', async () => {
  const { env, deps, sent, state } = await setup();
  state.down = true;
  for (const d of [0, 7, 13, 14, 14.1, 15, 20, 21]) await assert.rejects(backUp(env, deps, later(d)));
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /weekly website backup[\s\S]*14 days ago/);
});

test('saved messages are left out when they would make the file too big', async () => {
  const { env, kv } = await setup();
  await kv.put('email:saved', 'x'.repeat(10_000_000));
  const keys = (await collectBackup(env)).map((i) => i.key);
  assert.equal(keys.includes('email:saved'), false);
  assert.equal(keys.includes('invoice-next:26/27'), true);
});

test('the hourly job makes the backup; nothing happens when the script is not set up', async () => {
  const { env, deps, asked } = await setup();
  assert.equal(await backUp({ APWA_KV: env.APWA_KV }, deps, NOW), false);
  const waits = [];
  await createHandler(deps).scheduled({ cron: '15 * * * *', scheduledTime: NOW.getTime() }, env, { waitUntil: (p) => waits.push(p.catch(() => {})) });
  await Promise.all(waits);
  assert.equal(asked.filter((b) => b.op === 'file-backup' && b.kind === 'week').length, 1);
});
