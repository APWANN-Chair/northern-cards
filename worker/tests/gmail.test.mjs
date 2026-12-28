import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmailer, createGmailEmailer } from '../src/gmail.js';

const ENV = { CHECKIN_URL: 'https://script.google.com/macros/s/MOCK/exec', DRAFT_API_KEY: 'send-key' };
const reply = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

test('createGmailEmailer needs both settings and relays one message to the script', async () => {
  assert.equal(createGmailEmailer({}), null);
  assert.equal(createGmailEmailer({ CHECKIN_URL: ENV.CHECKIN_URL }), null);
  assert.equal(createGmailEmailer({ DRAFT_API_KEY: 'k' }), null);

  const calls = [];
  const send = createGmailEmailer(ENV, {
    fetchImpl: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return reply({ ok: true }); },
  });
  const res = await send({ to: 'a@nv.gov, b@nv.gov', cc: '', replyTo: 'c@nv.gov', subject: 'Headcount', text: 'Total: 40' });
  assert.equal(res.ok, true);
  assert.equal(calls[0].url, ENV.CHECKIN_URL);
  const { id, ...rest } = calls[0].body;
  assert.equal(res.messageId, id);
  assert.deepEqual(rest, {
    op: 'send-email', key: 'send-key', to: 'a@nv.gov,b@nv.gov', replyTo: 'c@nv.gov', subject: 'Headcount', body: 'Total: 40',
  });

  await send({ kind: 'Leave', email: 'd@nv.gov', token: 'f'.repeat(32) });
  assert.equal(calls[1].body.to, 'd@nv.gov');
  assert.match(calls[1].body.body, /#ls-bye=f{32}/);
  await send({ kind: 'Join', email: 'alex@nv.gov', name: 'Alex', token: 'a'.repeat(32) });
  assert.equal(calls[2].body.to, 'alex@nv.gov');
  assert.match(calls[2].body.body, /^Hello Alex,[^]*#ls-confirm=a{32}/);
  await send({ to: 'venue@example.com', cc: 'chair@apwann.org', subject: 'Headcount', text: 'Total: 40' });
  assert.equal(calls[3].body.cc, 'chair@apwann.org');
  await assert.rejects(send({ subject: 'No one' }), /recipient/);
});

test('createGmailEmailer retries an outage once with the same id, and never retries a refusal', async () => {
  const ids = [];
  const answers = [reply('<html>Try again</html>', 500), reply({ ok: true })];
  const send = createGmailEmailer(ENV, { fetchImpl: async (_, init) => { ids.push(JSON.parse(init.body).id); return answers.shift(); } });
  await send({ to: 'a@nv.gov', subject: 'S', text: 'T' });
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);

  let n = 0;
  const refused = createGmailEmailer(ENV, { fetchImpl: async () => { n++; return reply({ ok: false, error: 'busy' }); } });
  await assert.rejects(refused({ to: 'a@nv.gov', subject: 'S' }), /busy/);
  assert.equal(n, 1);

  const down = createGmailEmailer(ENV, { fetchImpl: async () => { throw new Error('offline'); } });
  await assert.rejects(down({ to: 'a@nv.gov', subject: 'S' }), /offline/);
});

test('createEmailer uses the chapter Gmail, or null when it is not set up', async () => {
  const urls = [];
  const deps = { fetchImpl: async (url) => { urls.push(String(url)); return reply({ ok: true }); } };
  await createEmailer(ENV, deps)({ to: 'a@nv.gov', subject: 'S', text: 'T' });
  assert.deepEqual(urls, [ENV.CHECKIN_URL]);
  assert.equal(createEmailer({}), null);
});
