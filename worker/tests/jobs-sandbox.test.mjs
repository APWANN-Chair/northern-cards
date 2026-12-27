import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../src/index.js';

test('jobs pages are sandboxed away from the board sign-in; their images are not touched', async () => {
  const get = (type) => createHandler({ fetchImpl: async () => new Response('x', { headers: { 'Content-Type': type } }) })
    .fetch(new Request('https://apwann.org/jobs/'), {}, null);
  const csp = (await get('text/html; charset=utf-8')).headers.get('Content-Security-Policy');
  assert.match(csp, /^sandbox .*allow-scripts/);
  assert.doesNotMatch(csp, /allow-same-origin/);
  assert.equal((await get('image/png')).headers.get('Content-Security-Policy'), null);
});
