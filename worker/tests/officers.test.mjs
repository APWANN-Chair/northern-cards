// The board follows officers.yml, not only the sign-in made earlier.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createHandler } from '../src/index.js';
import { isCurrentOfficer } from '../src/officers.js';
import { clearJwksCache } from '../src/auth.js';
import { createMemoryKV, createMockSheets, generateRsaKeyPair, signRs256Jwt } from './helpers.mjs';

const yml = (...emails) => 'term: "x"\nofficers:\n' + emails.map((e) => `  - name: "N"\n    email: "${e}"\n`).join('');
const MIN = 60_000;

test('a removed officer is refused within minutes, a new one is let in, and an outage locks nobody out', async () => {
  const env = { APWA_KV: createMemoryKV() };
  let text = yml('old@x.org', 'Stay@x.org');
  let fetches = 0;
  const at = (nowMs) => ({ nowMs, fetchImpl: async () => { fetches++; return text === null ? new Response('', { status: 503 }) : new Response(text); } });
  const ok = (email, t) => isCurrentOfficer(email, env, at(t));

  assert.equal(await ok('old@x.org', 0), true);
  assert.equal(await ok('stay@x.org', MIN), true);
  assert.equal(fetches, 1, 'the list is kept, not read on every request');

  text = yml('stay@x.org', 'new@x.org');
  assert.equal(await ok('new@x.org', 2 * MIN), true, 'a new officer does not wait for the saved list to age');
  assert.equal(await ok('old@x.org', 11 * MIN), false);

  text = null;
  assert.equal(await ok('stay@x.org', 60 * MIN), true, 'the last list read still counts');
  assert.equal(await ok('old@x.org', 60 * MIN), false);
  assert.equal(await isCurrentOfficer('who@x.org', { APWA_KV: createMemoryKV() }, at(0)), true, 'no list was ever read: the Access sign-in decides');
  text = '<html>not the list</html>';
  assert.equal(await isCurrentOfficer('who@x.org', { APWA_KV: createMemoryKV() }, at(0)), true);
  assert.equal(await ok('apwann.chair@gmail.com', 60 * MIN), true);
});

test('board routes answer 403 to someone no longer on the list, before anything is read', async () => {
  clearJwksCache();
  const { privateKey, publicJwk } = await generateRsaKeyPair('o1');
  const now = Math.floor(Date.now() / 1000);
  const sheets = createMockSheets({ 'sponsors!Sponsors': [['Received']] });
  const handler = createHandler({ sheets, fetchImpl: async (url) => (String(url).includes('/certs')
    ? new Response(JSON.stringify({ keys: [publicJwk] })) : new Response(yml('here@x.org'))) });
  const env = { APWA_KV: createMemoryKV(), ACCESS_TEAM_DOMAIN: 't.test', ACCESS_AUD: 'aud', SPONSORS_SHEET_ID: 'sponsors' };
  const ask = async (email) => {
    const jwt = await signRs256Jwt({ aud: 'aud', iss: 'https://t.test', email, exp: now + 600 }, privateKey, { alg: 'RS256', kid: 'o1' });
    return handler.fetch(new Request('https://apwann.org/api/board/sponsors', { headers: { 'Cf-Access-Jwt-Assertion': jwt } }), env);
  };
  const gone = await ask('gone@x.org');
  assert.equal(gone.status, 403);
  assert.equal((await gone.json()).code, 'not_an_officer');
  assert.equal(sheets.calls.length, 0);
  assert.equal((await ask('here@x.org')).status, 200);
});

test('the workflows that update the sign-in list and the scripts fail when a secret is missing', () => {
  for (const f of ['sync-access.yml', 'deploy-gas.yml']) {
    const y = fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', '.github', 'workflows', f), 'utf8');
    assert.match(y, /::error::[^\n]*NOT [^\n]*\n\s+exit 1/, f);
    assert.doesNotMatch(y, /::notice::Skipping|exit 0/, f);
  }
});
