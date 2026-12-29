import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { boardSource } from '../board-page.mjs';

const BUILD = path.resolve(import.meta.dirname, '..');
const ROOT = path.resolve(BUILD, '..');
const swSrc = fs.readFileSync(path.join(BUILD, 'sw.template.js'), 'utf8');
const workflowSrc = fs.readFileSync(path.join(ROOT, '.github/workflows/build-cards.yml'), 'utf8');
const boardSrc = boardSource();

function loadSw(fetchImpl) {
  const listeners = new Map();
  const stores = new Map();
  const cacheObj = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, res) {
        const key = typeof req === 'string' ? req : req.url;
        map.set(key, res);
      },
      async addAll(urls) {
        for (const u of urls) map.set(new URL(u, 'https://apwann.org/').href, { ok: true });
      },
      async keys() {
        return [...map.keys()].map((url) => ({ url }));
      },
      async delete(req) {
        const key = typeof req === 'string' ? req : req.url;
        return map.delete(key);
      },
      async match(req, opts = {}) {
        const key = typeof req === 'string' ? req : req.url;
        if (map.has(key)) return map.get(key);
        if (opts.ignoreSearch) {
          const clean = key.split('?')[0];
          for (const [k, v] of map.entries()) if (k.split('?')[0] === clean) return v;
        }
        return undefined;
      },
    };
  };
  const caches = {
    async open(name) { return cacheObj(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
    async match(req, opts) {
      for (const name of stores.keys()) {
        const m = await cacheObj(name).match(req, opts);
        if (m) return m;
      }
      return undefined;
    },
  };
  const self = {
    registration: { scope: 'https://apwann.org/' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };
  const code = swSrc.replace('__VERSION__', 'testv1').replace('/*CORE*/[]', '[]');
  const ctx = vm.createContext({
    self,
    location: new URL('https://apwann.org/sw.js'),
    URL,
    caches,
    fetch: fetchImpl,
    Response: class MockResponse {
      constructor(body, init) { Object.assign(this, { body, ...init }); }
      static error() { return { ok: false, status: 0, type: 'error' }; }
    },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(code, ctx);
  return {
    stores,
    cacheName: 'cards-testv1',
    async dispatchInstall() {
      const waits = [];
      const event = { waitUntil(p) { waits.push(p); } };
      for (const fn of listeners.get('install') || []) fn(event);
      await Promise.all(waits);
    },
    async dispatchFetch(url, opts = {}) {
      let responded = null;
      const req = { method: opts.method || 'GET', url, mode: opts.mode || 'cors' };
      const event = {
        request: req,
        respondWith(p) { responded = p; },
      };
      for (const fn of listeners.get('fetch') || []) fn(event);
      return { intercepted: responded !== null, response: responded ? await responded : null };
    },
    async dispatchMessage(data, port) {
      const waits = [];
      const event = {
        data,
        ports: port ? [port] : [],
        waitUntil(p) { waits.push(p); },
      };
      for (const fn of listeners.get('message') || []) fn(event);
      await Promise.all(waits);
    },
  };
}

function makeResponse({ ok = true, status = 200, redirected = false, type = 'basic', contentType = 'application/json', body = '{}' } = {}) {
  const headers = {
    get(k) { return k.toLowerCase() === 'content-type' ? contentType : null; },
  };
  const res = {
    ok,
    status,
    redirected,
    type,
    headers,
    body,
    clone() { return makeResponse({ ok, status, redirected, type, contentType, body }); },
  };
  return res;
}

test('sw: rejects caching redirected responses (302 -> 200 Access login HTML)', async () => {
  const sw = loadSw(async () => makeResponse({
    ok: true,
    redirected: true,
    contentType: 'application/json',
    body: '{"fake":true}',
  }));
  await sw.dispatchFetch('https://apwann.org/attendees.enc.json');
  await sw.dispatchFetch('https://apwann.org/api/board/sponsors');
  await sw.dispatchFetch('https://apwann.org/board/', { mode: 'navigate' });
  await new Promise((r) => setTimeout(r, 20));
  const cached = sw.stores.get(sw.cacheName);
  assert.equal(cached ? cached.size : 0, 0);
});

test('sw: rejects caching text/html on .json and /api/board/* paths and rejects opaque same-origin responses', async () => {
  let mode = 'html';
  const sw = loadSw(async () => {
    if (mode === 'html') return makeResponse({ ok: true, redirected: false, contentType: 'text/html; charset=utf-8', body: '<html>login</html>' });
    return makeResponse({ ok: false, status: 0, redirected: false, type: 'opaque', contentType: '', body: '' });
  });
  await sw.dispatchFetch('https://apwann.org/attendees.enc.json');
  await sw.dispatchFetch('https://apwann.org/api/board/attendees');
  mode = 'opaque';
  await sw.dispatchFetch('https://apwann.org/api/board/sponsors');
  await sw.dispatchFetch('https://apwann.org/events.json');
  await new Promise((r) => setTimeout(r, 20));
  const cached = sw.stores.get(sw.cacheName);
  assert.equal(cached ? cached.size : 0, 0);
});

test('sw: accepts caching non-redirected application/json on .json and /api/board/* paths', async () => {
  const sw = loadSw(async (req) => makeResponse({
    ok: true,
    redirected: false,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({ url: req.url }),
  }));
  await sw.dispatchFetch('https://apwann.org/attendees.enc.json');
  await sw.dispatchFetch('https://apwann.org/api/board/sponsors');
  await new Promise((r) => setTimeout(r, 20));
  const cached = sw.stores.get(sw.cacheName);
  assert.ok(cached?.has('https://apwann.org/attendees.enc.json'));
  assert.ok(cached?.has('https://apwann.org/api/board/sponsors'));
});

test('sw: never intercepts or caches /api/public/, /api/webhooks/, or /cdn-cgi/ paths', async () => {
  const sw = loadSw(async () => makeResponse({ ok: true, contentType: 'application/json' }));
  for (const p of ['/api/public/join', '/api/webhooks/square', '/cdn-cgi/access/logout']) {
    const res = await sw.dispatchFetch('https://apwann.org' + p, { mode: 'navigate' });
    assert.equal(res.intercepted, false, p + ' should not be intercepted by SW');
  }
  const cached = sw.stores.get(sw.cacheName);
  assert.equal(cached ? cached.size : 0, 0);
});

test('sw: WIPE_BOARD_CACHE deletes cached attendee/board JSON entries while keeping static assets', async () => {
  const sw = loadSw(async () => makeResponse({ ok: true }));
  const cache = new Map([
    ['https://apwann.org/index.html', makeResponse({ contentType: 'text/html' })],
    ['https://apwann.org/board/', makeResponse({ contentType: 'text/html' })],
    ['https://apwann.org/assets/logo.png', makeResponse({ contentType: 'image/png' })],
    ['https://apwann.org/attendees.enc.json', makeResponse({ contentType: 'application/json' })],
    ['https://apwann.org/api/board/sponsors', makeResponse({ contentType: 'application/json' })],
    ['https://apwann.org/api/board/attendees', makeResponse({ contentType: 'application/json' })],
  ]);
  sw.stores.set(sw.cacheName, cache);

  let reply = null;
  await sw.dispatchMessage({ type: 'WIPE_BOARD_CACHE' }, { postMessage(msg) { reply = msg; } });

  assert.equal(reply?.ok, true);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(reply)), { ok: true });
  assert.equal(cache.has('https://apwann.org/attendees.enc.json'), false);
  assert.equal(cache.has('https://apwann.org/api/board/sponsors'), false);
  assert.equal(cache.has('https://apwann.org/api/board/attendees'), false);
  assert.equal(cache.has('https://apwann.org/index.html'), true);
  assert.equal(cache.has('https://apwann.org/board/'), true);
  assert.equal(cache.has('https://apwann.org/assets/logo.png'), true);
});

test('build-cards.yml: excludes gas/ and worker/ from _site/ and runs worker tests when present', () => {
  const m = /grep -zv -E '([^']+)'/.exec(workflowSrc);
  assert.ok(m, 'Assemble site exclusion regex present');
  const re = new RegExp(m[1]);
  for (const excluded of ['build/build.mjs', 'gas/Code.gs', 'worker/src/index.js', '.github/workflows/build-cards.yml', '.gitattributes']) {
    assert.ok(re.test(excluded), excluded + ' should be excluded');
  }
  for (const kept of ['index.html', 'board/index.html', 'sw.js', 'assets/logo.png']) {
    assert.equal(re.test(kept), false, kept + ' should be kept in _site/');
  }
  assert.match(workflowSrc, /if \[ -d worker\/tests \]/);
  assert.match(workflowSrc, /node --test tests\/\*\.test\.mjs/);
});

test('sw: install succeeds without caching board/ when redirected to Access login, 401, or offline', async () => {
  for (const scenario of [
    async () => makeResponse({ ok: true, redirected: true, contentType: 'text/html', body: '<html>Access</html>' }),
    async () => makeResponse({ ok: false, status: 401, redirected: false, contentType: 'text/html', body: 'Unauthorized' }),
    async () => { throw new Error('network down'); },
  ]) {
    const sw = loadSw(scenario);
    await sw.dispatchInstall();
    const cached = sw.stores.get(sw.cacheName);
    assert.equal(cached?.has('https://apwann.org/board/'), false);
  }
});

test('sw: install caches board/ non-fatally when reachable with 200 non-redirected response', async () => {
  const sw = loadSw(async (url) => {
    assert.equal(url, 'https://apwann.org/board/');
    return makeResponse({ ok: true, redirected: false, type: 'basic', contentType: 'text/html', body: '<html>board</html>' });
  });
  await sw.dispatchInstall();
  const cached = sw.stores.get(sw.cacheName);
  assert.equal(cached?.has('https://apwann.org/board/'), true);
});

test('board.html: lock() wipes board caches/IDB, logs out of Access, and preserves offline check-ins on 401', () => {
  assert.match(boardSrc, /type:'WIPE_BOARD_CACHE'/);
  assert.match(boardSrc, /apwa-board-/);
  assert.match(boardSrc, /\/cdn-cgi\/access\/logout/);
  assert.match(boardSrc, /wipeCaches\(\)\.then\(\(\)=>\{location\.assign/, 'the wipe finishes before the sign-out page');
  assert.match(boardSrc, /r\.status===401/);
});

test('build-cards.yml: the attendee list is never published', () => {
  assert.doesNotMatch(workflowSrc, /attendees\.enc\.json|attendees\.mjs --out/);
});

test('sw: of the board data, only attendees and sponsors are kept on the device', async () => {
  const sw = loadSw(async () => makeResponse({ contentType: 'application/json' }));
  for (const p of ['feedback', 'speakers', 'headcount', 'email/saved', 'stats']) {
    await sw.dispatchFetch('https://apwann.org/api/board/' + p);
    for (const cache of sw.stores.values()) assert.equal(cache.has('https://apwann.org/api/board/' + p), false, p);
  }
});

test('board.html: behind the sign-in, the old saved passphrase and an attendee list over 14 days old are deleted', () => {
  const fn = /function dropOldSaved\(now\)\{[\s\S]*?\n\}/.exec(boardSrc);
  assert.ok(fn);
  assert.match(boardSrc, /\(async\(\)=>\{\n  dropOldSaved\(Date\.now\(\)\);/);
  const run = (updated) => {
    const saved = { 'apwa-att-pass': 'old', 'apwa-ck-q': '[1]', ...(updated === undefined ? {} : { 'apwa-att-cache': updated }) };
    vm.runInNewContext(fn[0] + ';dropOldSaved(now)', {
      PASS: 'apwa-att-pass', now: Date.parse('2027-01-21T20:00:00Z'), JSON, Date,
      stored: (k) => saved[k] ?? null, store: (k, v) => { if (v == null) delete saved[k]; else saved[k] = v; },
    });
    return saved;
  };
  assert.deepEqual(Object.keys(run('{"updated":"2027-01-01T00:00:00Z"}')), ['apwa-ck-q'], 'unsent check-ins stay');
  assert.ok('apwa-att-cache' in run('{"updated":"2027-01-20T00:00:00Z"}'));
  assert.equal('apwa-att-cache' in run('not json'), false);
  assert.deepEqual(Object.keys(run()), ['apwa-ck-q']);
});

test('sw: with no connection, the exact board address wins over another saved one, and the copy is marked', async () => {
  let online = true;
  const sw = loadSw(async (req) => { if (!online) throw new Error('offline'); return makeResponse({ body: req.url }); });
  await sw.dispatchFetch('https://apwann.org/api/board/attendees?eventId=');
  await sw.dispatchFetch('https://apwann.org/api/board/attendees?eventId=EV1');
  await new Promise((r) => setTimeout(r, 5));
  online = false;
  const { response } = await sw.dispatchFetch('https://apwann.org/api/board/attendees?eventId=EV1');
  assert.equal(response.body, 'https://apwann.org/api/board/attendees?eventId=EV1');
  assert.equal(response.headers['X-Saved-Copy'], '1');
  const other = await sw.dispatchFetch('https://apwann.org/api/board/attendees?eventId=EV2');
  assert.equal(other.response.body, 'https://apwann.org/api/board/attendees?eventId=', 'any copy is better than none');
});
