import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const BUILD = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(BUILD, 'board.html'), 'utf8');
const cards = fs.readFileSync(path.join(BUILD, 'template.html'), 'utf8');
const builder = fs.readFileSync(path.join(BUILD, 'build.mjs'), 'utf8');
const swTemplate = fs.readFileSync(path.join(BUILD, 'sw.template.js'), 'utf8');

test('board page: tabs, passphrase from the cards, no data embedded, not indexed', () => {
  assert.match(src, /<meta name="robots" content="noindex">/);
  for (const t of ['Sponsors', 'Feedback', 'Attendees', 'Lock']) assert.ok(src.includes(t), t);
  assert.match(src, /const PASS='apwa-att-pass'/, 'shares the passphrase the Attendees tab remembers');
  for (const op of ["'sp-board'", "'sp-status'", "'fb-board'"]) assert.ok(src.includes(op), op);
  assert.doesNotMatch(src, /@[a-z0-9-]+\.(com|org|net)/i, 'no addresses in the page');
});

test('board page: the script parses and the check-in address is filled in by the build', () => {
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"https://example.test/exec"');
  execFileSync(process.execPath, ['--check', '--input-type=commonjs'], { input: js });
  assert.ok(src.includes('/*CHECKIN*/""'), 'template has the placeholder');
});

test('board page: Attendees tab lives here, with the same storage keys and check-in ops as before', () => {
  assert.doesNotMatch(src, /\.\.\/#attendees/, 'no longer links to the cards');
  assert.match(src, /TABS=\['sponsors','feedback','attendees'\]/);
  assert.match(src, /fetch\('\.\.\/attendees\.enc\.json'/, 'reads the encrypted list from the site root');
  assert.match(src, /name:'PBKDF2'[\s\S]*name:'AES-GCM'/);
  // Keys kept from the cards so saved ticks, unsent offline ticks and settings survive the move.
  for (const k of ["'apwa-ck-q'", "'apwa-ck-name'", "'apwa-in-'", "'apwa-att-ev'", "'apwa-att-sort'", "'apwa-att-cut'"]) assert.ok(src.includes(k), k);
  assert.match(src, /op:'set',event:ev,changes:q/);
  assert.match(src, /op:'get',event:ev/);
  for (const id of ['acsv', 'aname', 'ae', 'aq', 'at', 'ao', 'ac', 'ad', 'an']) assert.ok(src.includes('id="' + id + '"'), id);
  assert.match(src, /serviceWorker\.register\('\.\.\/sw\.js'\)/, 'registers the site service worker for offline use');
});

test('cards page: no Attendees tab; old #attendees links forward to the board page', () => {
  assert.doesNotMatch(cards, /renderAttendees|attendees\.enc\.json|apwa-att-pass|\/\*CHECKIN\*\//);
  assert.doesNotMatch(cards, /data-s="attendees"/);
  assert.match(cards, /location\.hash==='#attendees'\)\{location\.replace\('board\/#attendees'\)/);
  assert.match(cards, /addEventListener\('hashchange',go\)/);
});

test('service worker excludes board/ from CORE and caches board/ non-fatally on install when reachable', () => {
  assert.match(builder, /const core = \['\.\/', 'index\.html',/);
  assert.doesNotMatch(builder, /const core = \[[^\]]*'board\/'/);
  assert.match(builder, /\.update\(boardPage\)/, 'a board page change makes a new service worker version');
  assert.match(swTemplate, /res && res\.ok && !res\.redirected/);
});

function loadBoardHelpers(ckValue, { hostname = 'apwann.org', fetchImpl }) {
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', JSON.stringify(ckValue))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { ACCESS_MODE, call, api, setKey: k => { KEY = k; } };');
  const ctx = vm.createContext({
    location: { hostname, hash: '', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: { querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible' },
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    fetch: fetchImpl,
    addEventListener() {},
    removeEventListener() {},
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    URL,
    encodeURIComponent,
  });
  vm.runInContext(js, ctx);
  return ctx.__test;
}

test('board.html: ACCESS_MODE is gated solely on CK.startsWith("/api/board"), never hostname, and GAS redirects do not 401', async () => {
  assert.doesNotMatch(src, /ACCESS_MODE[^\n]*location\.hostname/);
  const calls = [];
  const gasUrl = 'https://script.google.com/macros/s/AKfycb123/exec';
  const b = loadBoardHelpers(gasUrl, {
    hostname: 'apwann.org',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        redirected: true,
        async json() { return { ok: true, sponsors: [], statuses: [] }; },
        async text() { return JSON.stringify({ ok: true, checks: {} }); },
      };
    },
  });
  b.setKey('hash-key');
  assert.equal(b.ACCESS_MODE, false);
  await b.call('sp-board');
  await b.api({ op: 'get', event: 'EV1' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, gasUrl);
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { op: 'sp-board', key: 'hash-key' });
  assert.deepEqual(JSON.parse(calls[1].init.body), { key: 'hash-key', op: 'get', event: 'EV1' });
});

test('board.html: ACCESS_MODE maps board calls cleanly to Worker REST endpoints', async () => {
  const calls = [];
  const b = loadBoardHelpers('/api/board', {
    hostname: 'apwann.org',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        redirected: false,
        async json() { return { ok: true }; },
        async text() { return JSON.stringify({ ok: true, checks: {} }); },
      };
    },
  });
  assert.equal(b.ACCESS_MODE, true);
  await b.call('sp-board');
  await b.call('sp-status', { row: '1|a@b.com|EV1', status: 'Paid' });
  await b.call('fb-board');
  await b.api({ op: 'get', event: 'EV 1' });
  await b.api({ op: 'set', event: 'EV 1', changes: [{ id: 'a1', in: true }] });

  assert.equal(calls[0].url, '/api/board/sponsors');
  assert.equal(calls[0].init, undefined);
  assert.equal(calls[1].url, '/api/board/sponsors/status');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), { row: '1|a@b.com|EV1', status: 'Paid' });
  assert.equal(calls[2].url, '/api/board/feedback');
  assert.equal(calls[2].init, undefined);
  assert.equal(calls[3].url, '/api/board/attendees?eventId=EV%201');
  assert.equal(calls[3].init, undefined);
  assert.equal(calls[4].url, '/api/board/checkin');
  assert.equal(calls[4].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[4].init.body), { event: 'EV 1', changes: [{ id: 'a1', in: true }] });
});

test('build.mjs: checkin_url validation accepts GAS exec URLs and /api/board', () => {
  const m = /if \(checkin && !\/(.+)\/\.test\(checkin\)\)/.exec(builder);
  assert.ok(m, 'checkin_url validation regex present');
  const re = new RegExp(m[1]);
  assert.equal(re.test('https://script.google.com/macros/s/AKfycb123_abc-XYZ/exec'), true);
  assert.equal(re.test('/api/board'), true);
  assert.equal(re.test('https://evil.example.com/exec'), false);
  assert.equal(re.test('/api/public'), false);
});

test('board page: home-screen icon and web-app meta tags match the cards page', () => {
  assert.match(src, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(src, /<meta name="mobile-web-app-capable" content="yes">/);
  assert.match(src, /<meta name="apple-mobile-web-app-title" content="APWA Board">/);
  assert.match(src, /<link rel="apple-touch-icon" href="\.\.\/assets\/icon-board-180\.png">/);
  assert.match(src, /<link rel="icon" href="\.\.\/assets\/icon-board-180\.png">/);
});
