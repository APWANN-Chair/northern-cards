import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../src/index.js';
import { clearTokenCache } from '../src/sheets.js';
import { slideFile } from '../src/slides.js';
import { createMemoryKV, generateRsaKeyPair } from './helpers.mjs';

const keys = await generateRsaKeyPair();
function setup(files) {
  clearTokenCache();
  const env = { APWA_KV: createMemoryKV(), SLIDES_FOLDER_ID: 'FOLDER', GOOGLE_SA_KEY: JSON.stringify({ client_email: 'w@test', private_key: keys.privatePem }) };
  const asked = [], state = { down: false };
  const fetchImpl = async (url) => {
    if (String(url).includes('oauth2')) return Response.json({ access_token: 'T', expires_in: 3600 });
    asked.push(decodeURIComponent(String(url)));
    if (state.down) return new Response('no', { status: 500 });
    if (String(url).includes('alt=media')) return new Response('SLIDES', { headers: { 'Content-Length': '6' } });
    return Response.json({ files });
  };
  const ask = (path, method = 'GET') => createHandler({ fetchImpl, sendEmail: null }).fetch(new Request('https://apwann.org' + path, { method }), env, {});
  return { ask, asked, state };
}
const FILES = [
  { id: 'A', name: '2026-12-17 Animal Ark.pptx', size: '191108847' },
  { id: 'B', name: 'Board notes.pptx', size: '5' },
  { id: 'C', name: '2026-11-19 Señal “Safety”.pdf', size: '10' },
  { id: 'D', name: '2026-11-19 budget.xlsx', size: '10' },
];

test('only a presentation whose name starts with a date is for the page', () => {
  assert.deepEqual(slideFile(FILES[0]), { id: 'A', date: '2026-12-17', title: 'Animal Ark', type: 'pptx', size: 191108847 });
  assert.equal(slideFile({ id: 'x', name: '2026-12-17.pdf' }).title, 'Presentation');
  for (const name of ['Animal Ark.pptx', '2026-12-17 costs.xlsx', '2026-12-171 x.pdf', 'Copy of 2026-12-17 x.pdf', '']) assert.equal(slideFile({ id: 'x', name }), null, name);
});

test('the list is read from the folder, newest first, and kept for a while', async () => {
  const { ask, asked } = setup(FILES);
  const d = await (await ask('/api/public/slides')).json();
  assert.deepEqual(d.files.map((f) => f.id), ['A', 'C']);
  assert.match(asked[0], /'FOLDER'\+in\+parents/);
  await ask('/api/public/slides');
  assert.equal(asked.length, 1);
});

test('a listed file downloads under its name; any other file is refused without asking Drive for it', async () => {
  const { ask, asked } = setup(FILES);
  const res = await ask('/api/public/slides/C');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'SLIDES');
  assert.equal(res.headers.get('Content-Type'), 'application/pdf');
  assert.match(res.headers.get('Content-Disposition'), /^attachment; filename="2026-11-19 Se_al _Safety_\.pdf"; filename\*=UTF-8''2026-11-19%20Se%C3%B1al/);
  asked.length = 0;
  for (const id of ['B', 'D', 'SOMETHING-ELSE', '../B', 'A/B']) assert.equal((await ask('/api/public/slides/' + id)).status, 404, id);
  assert.equal(asked.length, 0);
  assert.equal((await ask('/api/public/slides', 'POST')).status, 405);
});

test('when Drive does not answer, the page gets an error and the failure is not kept', async () => {
  const { ask, state } = setup(FILES);
  state.down = true;
  assert.equal((await ask('/api/public/slides')).status, 502);
  state.down = false;
  assert.equal((await ask('/api/public/slides')).status, 200);
});
