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
  for (const t of ['Sponsors', 'Feedback', 'Attendees', 'Headcount', 'Promo', 'Lock']) assert.ok(src.includes(t), t);
  assert.match(src, /const PASS='apwa-att-pass'/, 'shares the passphrase the Attendees tab remembers');
  for (const op of ["'sp-board'", "'sp-status'", "'fb-board'"]) assert.ok(src.includes(op), op);
  assert.doesNotMatch(src, /@[a-z0-9-]+\.(com|org|net)/i, 'no addresses in the page');
});

test('board page: the script parses cleanly and the check-in address is filled in by the build', () => {
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"https://example.test/exec"');
  execFileSync(process.execPath, ['--check', '--input-type=commonjs'], { input: js });
  assert.doesNotThrow(() => new Function(js), 'inline script parses cleanly via new Function');
  assert.ok(src.includes('/*CHECKIN*/""'), 'template has the placeholder');
});

test('board page: Attendees tab lives here, with the same storage keys and check-in ops as before', () => {
  assert.doesNotMatch(src, /\.\.\/#attendees/, 'no longer links to the cards');
  assert.match(src, /TABS=\['sponsors','feedback','attendees','headcount','promo'\]/);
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
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { ACCESS_MODE, TABS, call, api, hcCalc, hcNormalize, hcMailtoHref, hcDietary, promoCards, urlToR2Key, renderHeadcount, showPromo, setKey: k => { KEY = k; } };');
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

test('board.html: Headcount and Promo tabs exist with Worker REST and GAS draft-email endpoints', async () => {
  for (const needle of [
    "['headcount','Headcount']",
    "['promo','Promo']",
    'id="hc-save"',
    'id="hc-mailto"',
    'id="hc-copy"',
    'id="hc-sent"',
    'Open Venue Email (Treasurer)',
    'Copy Full Email',
    'Mark Sent to Venue',
    '1200×628 LinkedIn',
    '1080×1080 Square',
    'Copy Caption',
    'Create Chapter Email Draft',
    '../promo.json',
  ]) {
    assert.ok(src.includes(needle), needle);
  }

  const calls = [];
  const b = loadBoardHelpers('/api/board', {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        redirected: false,
        async json() { return { ok: true }; },
      };
    },
  });
  assert.deepEqual([...b.TABS], ['sponsors', 'feedback', 'attendees', 'headcount', 'promo']);
  await b.call('hc-get', { eventId: 'EV1' });
  await b.call('hc-save', { eventId: 'EV1', adjustments: [], notes: 'Lav mic' });
  await b.call('hc-sent', { eventId: 'EV1', revision: 2 });
  await b.call('promo-get');
  await b.call('promo-draft', { id: 'luncheon', caption: 'Join us!' });

  assert.equal(calls[0].url, '/api/board/headcount?eventId=EV1');
  assert.equal(calls[0].init, undefined);
  assert.equal(calls[1].url, '/api/board/headcount');
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[2].url, '/api/board/headcount/sent');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[3].url, '/api/board/promo');
  assert.equal(calls[3].init, undefined);
  assert.equal(calls[4].url, '/api/board/promo/draft');
  assert.equal(calls[4].init.method, 'POST');

  const gasCalls = [];
  const gasUrl = 'https://script.google.com/macros/s/AKfycb123/exec';
  const g = loadBoardHelpers(gasUrl, {
    fetchImpl: async (url, init) => {
      gasCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        redirected: true,
        async json() { return { ok: true, draftId: 'd1' }; },
      };
    },
  });
  g.setKey('hash-key');
  await g.call('draft-email', { to: 'social@chapter.test', subject: 'Promo', body: 'Caption' });
  assert.equal(gasCalls[0].url, gasUrl);
  assert.deepEqual(JSON.parse(gasCalls[0].init.body), {
    op: 'draft-email',
    key: 'hash-key',
    to: 'social@chapter.test',
    subject: 'Promo',
    body: 'Caption',
  });
});

test('board.html: Headcount dedup, concise mailto (<1800 chars), and Promo card normalization', () => {
  const b = loadBoardHelpers('/api/board', { fetchImpl: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }) });
  const state = {
    eventName: 'January Luncheon',
    eventDate: '2027-01-21',
    venueName: 'Atlantis Casino',
    venueEmail: 'catering@venue.test',
    chairEmail: 'chair@branch.test',
    paidSeats: 40,
    paidEmails: ['Jane@Agency.GOV'],
    adjustments: [
      { id: 'sp1', label: 'Speaker Jane', count: 1, email: 'jane@agency.gov', dietary: 'Vegan' },
      { id: 'buf', label: 'Walk-in buffer', count: 3, email: '', dietary: '1 Gluten-free' },
    ],
    dietary: Array.from({ length: 40 }, (_, i) => ({ name: 'Guest ' + i, dietary: 'Very specific dietary requirement #' + i, type: 'Member' })),
    notes: 'Podium, lavalier mic, projector screen. ' + 'Extra setup details. '.repeat(25),
  };
  const calc = b.hcCalc(state);
  assert.equal(calc.paid, 40);
  assert.equal(calc.effectiveComps, 3);
  assert.equal(calc.total, 43);
  assert.equal(calc.dedupCount, 1);
  assert.equal(calc.rows[0]._dup, true);
  assert.equal(calc.rows[0]._eff, 0);

  const href = b.hcMailtoHref(state, calc);
  assert.ok(href.startsWith('mailto:catering%40venue.test?cc=chair%40branch.test&'));
  assert.ok(href.length < 1800, 'mailto link must stay < 1800 chars, got ' + href.length);

  const cards = b.promoCards({
    chapterSocialEmail: 'social@chapter.test',
    luncheon: {
      eventId: 'EV1',
      title: 'January Luncheon',
      linkedinUrl: 'https://cdn.example.test/luncheon-1200x628.png',
      squareUrl: 'https://cdn.example.test/luncheon-1080x1080.png',
      caption: 'Join us Jan 21!',
    },
    jobs: {
      id: 'jobs',
      title: 'Weekly Jobs Highlight',
      images: { linkedin: 'https://cdn.example.test/jobs-li.png', square: 'javascript:alert(1)' },
      caption: '4 new openings',
    },
  });
  assert.equal(cards.length, 2);
  assert.equal(cards[0].linkedinUrl, 'https://cdn.example.test/luncheon-1200x628.png');
  assert.equal(cards[0].draftTo, 'social@chapter.test');
  assert.equal(cards[1].squareUrl, '', 'unsafe URLs are stripped');

  const manifestCards = b.promoCards({
    updated: '2027-01-01T00:00:00Z',
    items: [
      {
        id: 'luncheon-EV1',
        kind: 'luncheon',
        title: 'January Luncheon',
        caption: 'Join us!',
        files: { wide: 'https://r2.example.test/social/luncheon-EV1-wide.png', square: 'https://r2.example.test/social/luncheon-EV1-square.png' },
        eventId: 'EV1',
      },
    ],
  });
  assert.equal(manifestCards.length, 1);
  assert.equal(manifestCards[0].kind, 'Luncheon');
  assert.equal(manifestCards[0].linkedinUrl, 'https://r2.example.test/social/luncheon-EV1-wide.png');
  assert.equal(manifestCards[0].squareUrl, 'https://r2.example.test/social/luncheon-EV1-square.png');

  const diet = b.hcDietary({
    dietary: [{ source: 'square', name: 'Alice', note: 'Gluten-free' }],
  }, b.hcCalc({
    paidSeats: 10,
    adjustments: [{ id: 's', label: 'Speaker', count: 1, duplicateEmails: ['a@b.com'], dietary: 'Vegan' }],
  }));
  assert.equal(diet.length, 1);
  assert.equal(diet[0].text, 'Gluten-free');
  assert.equal(diet[0].who, 'Alice');
});

test('board.html: hcNormalize uses email.cc fallback & paidEmails, #hc-sent updates revision, and promo draft includes r2Keys', async () => {
  const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', href: '', style: {}, dataset: {} });
  const elements = new Map();
  const getEl = (key) => {
    if (!elements.has(key)) elements.set(key, mkEl());
    return elements.get(key);
  };
  const draftBtn = { dataset: { pdraft: '0' }, onclick: null };
  const calls = [];

  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { hcCalc, hcNormalize, promoCards, renderHeadcount, showPromo };');

  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#headcount', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: {
      querySelector: (s) => getEl(s),
      getElementById: (id) => getEl('#' + id),
      querySelectorAll: (s) => (s === 'button[data-pdraft]' ? [draftBtn] : []),
      visibilityState: 'visible',
    },
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === '/api/board/headcount/sent') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, revision: 4, sentAt: '2027-01-19T23:45:00Z', sentBy: 'treasurer@apwa.org' }; } };
      }
      if (url === '/api/board/headcount' && init && init.method === 'POST') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, revision: 5 }; } };
      }
      if (url === '/api/board/promo') {
        return {
          ok: true,
          status: 200,
          redirected: false,
          async json() {
            return {
              ok: true,
              promo: {
                items: [{
                  id: 'luncheon-EV1',
                  kind: 'luncheon',
                  title: 'Jan Luncheon',
                  eventId: 'EV1',
                  caption: 'Join us!',
                  files: {
                    wide: 'https://cdn.apwann.org/social/luncheon-EV1-wide.png',
                    square: 'https://cdn.apwann.org/social/luncheon-EV1-square.png',
                  },
                }],
              },
            };
          },
        };
      }
      if (url === '/api/board/promo/draft') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, draftId: 'd9', updated: false }; } };
      }
      return { ok: true, status: 200, redirected: false, async json() { return { ok: true }; } };
    },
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
  const b = ctx.__test;

  const st = b.hcNormalize({
    eventId: 'EV1',
    eventName: 'Jan Luncheon',
    revision: 3,
    paidSeats: 10,
    paidEmails: ['Alice@Agency.GOV', 'bob@firm.com'],
    adjustments: [{ id: 'sp', label: 'Speaker', count: 1, email: 'alice@agency.gov' }],
    venue: { name: 'Atlantis', email: 'catering@atlantis.test', notes: '' },
    email: { to: 'catering@atlantis.test', cc: 'chair-from-email@apwa.org' },
  });
  assert.equal(st.chairEmail, 'chair-from-email@apwa.org');
  assert.deepEqual([...st.paidEmails], ['alice@agency.gov', 'bob@firm.com']);
  assert.equal(b.hcCalc(st).effectiveComps, 0, 'comp email matching d.paidEmails is deduped');

  b.renderHeadcount(st, '');
  await getEl('#hc-sent').onclick();
  assert.equal(st.revision, 4, '#hc-sent updates st.revision from response');

  await getEl('#hc-save').onclick();
  const saveCall = calls.find(c => c.url === '/api/board/headcount');
  assert.equal(JSON.parse(saveCall.init.body).expectedRevision, 4, 'subsequent save uses updated revision');

  const explicitCards = b.promoCards({
    items: [{
      id: 'c1',
      kind: 'luncheon',
      title: 'Explicit R2',
      r2Keys: ['social/custom-wide.png'],
      files: { wide: 'https://cdn.apwann.org/social/ignored.png' },
    }],
  });
  assert.deepEqual([...explicitCards[0].r2Keys], ['social/custom-wide.png']);

  await b.showPromo();
  getEl('#pcap-0').value = 'Edited caption';
  await draftBtn.onclick();
  const draftCall = calls.find(c => c.url === '/api/board/promo/draft');
  assert.deepEqual(JSON.parse(draftCall.init.body).r2Keys, [
    'social/luncheon-EV1-wide.png',
    'social/luncheon-EV1-square.png',
  ]);
});
