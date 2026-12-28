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
  for (const t of ['Sponsors', 'Feedback', 'Attendees', 'Certificates', 'Headcount', 'Promo', 'Email', 'Speakers', 'Stats', 'Lock']) assert.ok(src.includes(t), t);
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
  assert.match(src, /TABS=\['sponsors','speakers','feedback','attendees','headcount','certificates','promo','email','agenda','stats'\]/);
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
  assert.match(cards, /addEventListener\('popstate',go\)/);
  assert.doesNotMatch(cards, /history\.replaceState/, 'opening a card adds a history step, so Back works');
});

test('landing page: links all branch resources, parses cleanly, and routes / vs /#<officer>', () => {
  for (const href of ['jobs/', 'join/', 'sponsor/', 'speak/', 'pdh/', 'feedback/', 'register/', 'board/', 'table-tents/']) {
    assert.ok(cards.includes('href="' + href + '"'), 'links to ' + href);
  }
  const js = /<script>([\s\S]*)<\/script>/.exec(cards)[1]
    .replace('/*OFFICERS*/[]', JSON.stringify([
      { slug: 'randall-rice', name: 'Randall Rice', cred: 'PE', role: 'Branch Chair', org: 'Redwood', addr: '', tel: '', email: 'r@example.test', vcf: 'data:image/svg+xml;base64,' },
      { slug: 'kelly-dustin', name: 'Kelly Dustin', cred: 'PG', role: 'Branch Treasurer', org: 'GES', addr: '', tel: '', email: 'k@example.test', vcf: 'data:image/svg+xml;base64,' },
    ]))
    .replace('/*EVENTS*/[]', '[]');
  execFileSync(process.execPath, ['--check', '--input-type=commonjs'], { input: js });

  function runWithHash(hash) {
    const els = new Map();
    const getEl = (sel) => {
      if (!els.has(sel)) els.set(sel, { hidden: false, innerHTML: '', href: '', textContent: '', dataset: {}, addEventListener() {} });
      return els.get(sel);
    };
    const loc = { hash, pathname: '/', search: '', protocol: 'https:', replaced: '', replace(u) { this.replaced = u; } };
    const ctx = vm.createContext({
      location: loc,
      history: { replaceState() {} },
      document: {
        title: '',
        body: { dataset: {} },
        querySelector: getEl,
        querySelectorAll: () => [],
        addEventListener() {},
      },
      window: { scrollTo() {} },
      navigator: { userAgent: '', onLine: false },
      localStorage: { getItem: () => null, setItem() {} },
      addEventListener() {},
      setInterval() {},
      setTimeout() {},
      encodeURIComponent,
      Date,
      Intl,
    });
    vm.runInContext(js, ctx);
    return { body: ctx.document.body, title: ctx.document.title, home: getEl('#home-view'), card: getEl('#card-view'), loc };
  }

  const home = runWithHash('');
  assert.equal(home.body.dataset.mode, 'home');
  assert.equal(home.home.hidden, false);
  assert.equal(home.card.hidden, true);

  const card = runWithHash('#kelly-dustin');
  assert.equal(card.body.dataset.mode, 'card');
  assert.equal(card.home.hidden, true);
  assert.equal(card.card.hidden, false);
  assert.match(card.title, /Kelly Dustin/);

  const att = runWithHash('#attendees');
  assert.equal(att.loc.replaced, 'board/#attendees');
});

test('service worker excludes board/ from CORE and caches board/ non-fatally on install when reachable', () => {
  assert.match(builder, /const core = \['\.\/', 'index\.html',/);
  assert.doesNotMatch(builder, /const core = \[[^\]]*'board\/'/);
  assert.match(builder, /\.update\(boardPage\)/, 'a board page change makes a new service worker version');
  assert.match(swTemplate, /res && res\.ok && !res\.redirected/);
});

function loadBoardHelpers(ckValue, { hostname = 'apwann.org', fetchImpl, confirmImpl } = {}) {
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', JSON.stringify(ckValue))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { ACCESS_MODE, TABS, nav, call, api, loadAttendeesWorker, mergeAttendeeEvents, hcCalc, hcTables, hcEmailText, hcSplitEvents, loadHeadcountEvents, hcNormalize, hcMailtoHref, hcDietary, promoCards, renderHeadcount, showPromo, showEmail, renderEmail, initEmailState, showSponsors, sponsors, showSpeakers, renderSpeakers, spkNormalize, spkIcsText, spLogoInfo, currentFyPac, showStats, renderStats, statsPrintHtml, setKey: k => { KEY = k; }, setSP: x => { SP = x; } };');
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
    confirm: confirmImpl,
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
  assert.match(b.nav(), />Sign out</);
  await b.call('sp-board');
  await b.call('sp-status', { row: '1|a@b.com|EV1', status: 'Paid' });
  await b.call('fb-board');
  await b.api({ op: 'get', event: 'EV 1' });
  await b.api({ op: 'set', event: 'EV 1', changes: [{ id: 'a1', in: true }] });

  assert.equal(calls[0].url, '/api/board/sponsors');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[1].url, '/api/board/sponsors/status');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), { row: '1|a@b.com|EV1', status: 'Paid' });
  assert.equal(calls[2].url, '/api/board/feedback');
  assert.equal(calls[2].init.method, undefined);
  assert.equal(calls[3].url, '/api/board/attendees?eventId=EV%201');
  assert.equal(calls[3].init.method, undefined);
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
    'Post as APWA Northern Nevada',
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
  assert.deepEqual([...b.TABS], ['sponsors','speakers','feedback','attendees','headcount','certificates','promo','email', 'agenda', 'stats']);
  assert.ok(b.nav().includes('href="#email" data-t="email"'), 'nav includes #email link');
  assert.ok(b.nav().includes('href="#speakers" data-t="speakers"'), 'nav includes #speakers link');
  assert.ok(b.nav().includes('href="#stats" data-t="stats"'), 'nav includes #stats link');
  await b.call('hc-get', { eventId: 'EV1' });
  await b.call('hc-save', { eventId: 'EV1', adjustments: [], notes: 'Lav mic' });
  await b.call('hc-sent', { eventId: 'EV1', revision: 2 });
  await b.call('promo-get');
  await b.call('li-post', { id: 'luncheon', caption: 'Join us!' });
  await b.call('email-preview', { mode: 'newsletter', audience: 'all', subject: 'News' });
  await b.call('email-test', { mode: 'newsletter', audience: 'all', subject: 'News' });
  await b.call('email-draft', { mode: 'newsletter', audience: 'all', subject: 'News', expectedCount: 12 });

  assert.equal(calls[0].url, '/api/board/headcount?eventId=EV1');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[1].url, '/api/board/headcount');
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[2].url, '/api/board/headcount/sent');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[3].url, '/api/board/promo');
  assert.equal(calls[3].init.method, undefined);
  assert.equal(calls[4].url, '/api/board/linkedin/post');
  assert.equal(calls[4].init.method, 'POST');
  assert.equal(calls[5].url, '/api/board/email/preview');
  assert.equal(calls[5].init.method, 'POST');
  assert.equal(calls[6].url, '/api/board/email/test');
  assert.equal(calls[6].init.method, 'POST');
  assert.equal(calls[7].url, '/api/board/email/draft');
  assert.equal(calls[7].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[7].init.body), {
    mode: 'newsletter',
    audience: 'all',
    subject: 'News',
    expectedCount: 12,
  });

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

test('board.html: hcNormalize uses email.cc fallback & paidEmails, #hc-sent updates revision, and the LinkedIn button prepares the post', async () => {
  const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', href: '', style: {}, dataset: {} });
  const elements = new Map();
  const getEl = (key) => {
    if (!elements.has(key)) elements.set(key, mkEl());
    return elements.get(key);
  };
  const liBtn = { dataset: { pli: '0' }, onclick: null };
  const opened = [], downloads = [], copied = [];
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
      querySelectorAll: (s) => (s === 'button[data-pli]' ? [liBtn] : []),
      createElement: () => ({ click() { downloads.push([this.href, this.download]); }, remove() {} }),
      body: { appendChild() {} },
      visibilityState: 'visible',
    },
    navigator: { clipboard: { writeText: async (t) => { copied.push(t); } } },
    window: { open: (u) => opened.push(new URL(u)) },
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

  await b.showPromo();
  getEl('#pcap-0').value = 'Edited caption';
  liBtn.onclick();
  assert.equal(opened[0].origin + opened[0].pathname, 'https://www.linkedin.com/feed/');
  assert.deepEqual(copied, ['Edited caption']);
  assert.deepEqual(downloads, [['https://cdn.apwann.org/social/luncheon-EV1-square.png', 'luncheon-EV1-square.png']]);
  assert.match(getEl('#pmsg-0').textContent, /click Photo[\s\S]*luncheon-EV1-square\.png/);
});

test('board.html: Headcount venue email, table rounding and Mark Sent to Venue', async () => {
  const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', href: '', style: {}, dataset: {} });
  const elements = new Map();
  const getEl = (key) => {
    if (!elements.has(key)) elements.set(key, mkEl());
    return elements.get(key);
  };
  const calls = [];

  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { hcNormalize, renderHeadcount };');

  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#headcount', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: {
      querySelector: (s) => getEl(s),
      getElementById: (id) => getEl('#' + id),
      querySelectorAll: () => [],
      visibilityState: 'visible',
    },
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    confirm: () => true,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        redirected: false,
        async json() { return { ok: true, revision: 7, sentAt: '2027-02-15T23:10:00Z', sentBy: 'treasurer@apwa.org' }; },
      };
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
    eventId: 'EV2',
    eventName: 'Feb Luncheon',
    revision: 6,
    paidSeats: 42,
    adjustments: [{ id: 'buf', label: 'Buffer', count: 3 }],
    venue: { name: 'Atlantis', email: 'catering@atlantis.test', notes: '' },
  });

  b.renderHeadcount(st, '');
  assert.doesNotMatch(getEl('#v').innerHTML, /Send to Venue/, 'the treasurer sends it from Gmail');
  const withContact = b.hcNormalize({ eventId: 'EV2', mailAccount: 'kelly@gmail.com', venue: { email: 'v@x.test', contact: 'Pat Doe' } });
  withContact.paidSeats = 66;
  b.renderHeadcount(withContact, '');
  assert.equal(getEl('#hc-tables').textContent, '9 tables of 8 (72 seats, 6 open)');
  getEl('#hc-fill').onclick();
  assert.equal(withContact.adjustments.at(-1).count, 6);
  assert.equal(getEl('#hc-tables').textContent, '9 tables of 8');
  assert.equal(getEl('#hc-fill').textContent, 'Undo rounding (back to 66 seats)');
  getEl('#hc-fill').onclick();
  assert.equal(withContact.adjustments.some((r) => r.id === 'tables'), false, 'a second click takes the rounding off');
  assert.equal(getEl('#hc-fill').textContent, 'Round to full tables (72 seats)');
  assert.equal(getEl('#hc-fill').style.display, '');
  assert.match(getEl('#v').innerHTML, /id="hc-mailto" data-account="kelly@gmail\.com"/);
  assert.match(decodeURIComponent(getEl('#hc-mailto').href), /^mailto:v@x\.test\?[\s\S]*body=Hello Pat,/);
  b.renderHeadcount(st, '');

  await getEl('#hc-sent').onclick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/board/headcount/sent');
  assert.equal(st.revision, 7);
  assert.equal(st.sentAt, '2027-02-15T23:10:00Z');
  assert.equal(st.sentBy, 'treasurer@apwa.org');
});

test('board.html: the guarantee is shown in tables of 8 and can be rounded to full tables', () => {
  const b = loadBoardHelpers('/api/board');
  const at = (paidSeats, fill) => b.hcTables(b.hcCalc({ paidSeats, adjustments: fill ? [{ id: 'tables', count: fill }] : [] }));
  assert.equal(at(66).text, '9 tables of 8 (72 seats, 6 open)');
  assert.equal(at(66).fill, 6);
  assert.equal(at(66, 6).text, '9 tables of 8');
  assert.equal(at(66, 6).fill, 6, 'already full: nothing more to add');
  assert.equal(at(68, 6).fill, 4, 'two more sign up: the open seats shrink instead of a new table');
  assert.equal(at(72).fill, 0);
  const st = { paidSeats: 72, adjustments: [] };
  assert.match(b.hcEmailText(st, b.hcCalc(st), false), /Tables: 9 tables of 8\n/);
});

test('board.html: Headcount lists past luncheons after the upcoming ones without opening Attendees first', async () => {
  const roster = [
    { id: 'NOV', name: 'November Luncheon', when: 'Thu, Nov 19', rows: [{ created: '9/30/2026' }] },
    { id: 'DEC', name: 'December Luncheon', when: 'Thu, Dec 17', rows: [{ created: '12/4/2026' }] },
  ];
  const meta = [{ id: 'NEXT', name: 'Next Luncheon', when: 'Thu', start: '2099-01-21T19:30:00Z', end: '2099-01-21T21:15:00Z' }];
  const b = loadBoardHelpers('/api/board', {
    fetchImpl: async (url) => {
      const body = String(url).includes('events.json') ? meta : { ok: true, events: roster, checks: {} };
      return { ok: true, status: 200, redirected: false, async json() { return body; }, async text() { return JSON.stringify(body); } };
    },
  });
  const evs = await b.loadHeadcountEvents();
  assert.deepEqual([...evs].map((e) => [e.id, !!e.past]), [['NEXT', false], ['DEC', true], ['NOV', true]]);
  // A luncheon still in events.json moves to the past once it ends.
  assert.equal(b.hcSplitEvents(meta, Date.parse('2099-01-22T00:00:00Z'))[0].past, true);
});

test('board.html: Email tab saves a Gmail draft only after a preview, sandboxed iframe, input-change reset, and legacy notice', async () => {
  const mkEl = () => ({
    innerHTML: '',
    textContent: '',
    className: '',
    value: '',
    checked: false,
    disabled: false,
    srcdoc: '',
    style: {},
    dataset: {},
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
  });
  const elements = new Map();
  const getEl = (key) => {
    if (!elements.has(key)) elements.set(key, mkEl());
    return elements.get(key);
  };
  const frame = () => Object.assign(mkEl(), { cloneNode: frame, replaceWith: (n) => elements.set('#em-frame', n) });
  elements.set('#em-frame', frame());

  // Legacy GAS mode notice
  const legacy = loadBoardHelpers('https://script.google.com/macros/s/AKfycb123/exec', {
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }),
  });
  {
    const legacyEls = new Map();
    const gEl = (k) => { if (!legacyEls.has(k)) legacyEls.set(k, mkEl()); return legacyEls.get(k); };
    const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
      .replace('/*CHECKIN*/""', '"https://script.google.com/macros/s/AKfycb123/exec"')
      .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showEmail };');
    const lctx = vm.createContext({
      location: { hostname: 'apwann.org', hash: '#email', protocol: 'https:', assign() {} },
      history: { replaceState() {} },
      document: { querySelector: (s) => gEl(s), getElementById: (id) => gEl('#' + id), querySelectorAll: () => [], visibilityState: 'visible' },
      navigator: {},
      localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      fetch: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }),
      addEventListener() {},
      removeEventListener() {},
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      URL,
      encodeURIComponent,
    });
    vm.runInContext(js, lctx);
    await lctx.__test.showEmail();
    const html = gEl('#v').innerHTML;
    assert.match(html, /\/api\/board/);
    assert.doesNotMatch(html, /APWA Newsletter/, 'the retired Sheet menu is not offered');
    assert.doesNotMatch(html, /id="em-draft"/);
  }
  assert.equal(legacy.ACCESS_MODE, false);

  // Worker ACCESS_MODE full flow
  let audienceCount = 42, draftFails = false, savedMsgs = [];
  const calls = [];
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showEmail, renderEmail, initEmailState };');

  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#email', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: {
      querySelector: (s) => getEl(s),
      getElementById: (id) => getEl('#' + id),
      querySelectorAll: () => [],
      visibilityState: 'visible',
    },
    navigator: {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === '../events.json') {
        return { ok: true, status: 200, async json() { return [{ id: 'EV9', name: 'March Luncheon', start: '2027-03-18T18:30:00.000Z', end: '2027-03-18T20:15:00.000Z', where: 'Atlantis', when: 'Thu, Mar 18 · 11:30 AM' }]; } };
      }
      if (url === '/api/board/email/preview') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, audienceCount, notes: ['No signature found.'], html: '<p>Hello <script>evil()</script> Members</p>' }; } };
      }
      if (url === '/api/board/email/test') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, to: 'chair@apwa.org' }; } };
      }
      if (url === '/api/board/email/saved') {
        if (init) { const { name, data, remove } = JSON.parse(init.body); savedMsgs = remove ? [] : [{ name, data }]; return { ok: true, status: 200, redirected: false, async json() { return { ok: true, name, messages: savedMsgs }; } }; }
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, messages: savedMsgs }; } };
      }
      if (url === '/api/board/email/look') {
        const look = init.body ? { saved: true, ...JSON.parse(init.body) } : { saved: false, signature: '<p>Pat Chair</p>', headshot: { type: 'image/png', data: 'QUJD' }, penned: null };
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, ...look }; } };
      }
      if (url === '/api/board/email/lstmpl') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, files: [{ name: 'Old <One>', data: { mode: 'adhoc', fields: { subject: 'Imported', html: '<p>Hi</p>' }, cal: { on: true, title: 'T', date: '2027-03-01', reminder: '30' } }, notes: ['Attach again: a.pdf.'] }] }; } };
      }
      if (url === '/api/board/email/draft') {
        return { ok: true, status: 200, redirected: false, async json() { return draftFails ? { ok: false, error: 'busy' } : { ok: true, count: 42, threadId: 'abc123', gmailAccount: 'chair@gmail.com' }; } };
      }
      return { ok: true, status: 200, redirected: false, async json() { return { ok: true }; } };
    },
    FileReader: class { readAsDataURL() { this.result = 'data:application/pdf;base64,QUJD'; this.onload(); } },
    prompt: () => 'Room change',
    confirm: () => true,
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

  await b.showEmail();
  const pageHtml = getEl('#v').innerHTML;
  assert.match(pageHtml, /<iframe id="em-frame"[^>]*sandbox=""[^>]*srcdoc=""/);
  assert.equal(getEl('#em-test').disabled, true, 'Send Test disabled before preview');
  assert.equal(getEl('#em-draft').disabled, true, 'Save Draft disabled before preview');
  assert.doesNotMatch(pageHtml, /Send Batch/);

  const formHtml = getEl('#em-form').innerHTML;
  assert.match(formHtml, /APWA Northern Nevada Branch news:/);
  assert.match(formHtml, /All Members/);
  assert.match(formHtml, /Board Only/);
  assert.match(formHtml, /Unregistered for Next Luncheon/);

  for (const id of ['#em-note', '#em-msg-body', '#em-ypPast', '#em-ypNext', '#em-newsText']) { const el = getEl(id); el.cloneNode = () => ({ innerHTML: el.innerHTML, querySelectorAll: () => [] }); }

  // Preview in Newsletter mode
  getEl('#em-subj').value = 'APWA Northern Nevada Branch news: March 2027';
  getEl('#em-subj').oninput();
  getEl('#em-note').innerHTML = '<p>See you <b>Thursday</b>!</p>';
  getEl('#em-note').oninput();
  await getEl('#em-preview').onclick();

  const prevCall = calls.find(c => c.url === '/api/board/email/preview');
  assert.ok(prevCall);
  assert.deepEqual(JSON.parse(prevCall.init.body), {
    mode: 'newsletter',
    audience: 'all',
    subject: 'APWA Northern Nevada Branch news: March 2027',
    chairNoteHtml: '<p>See you <b>Thursday</b>!</p>',
    includeJobs: true,
  });

  // Branch news is sent only once something is typed in it
  assert.match(getEl('#em-form').innerHTML, /<details id="em-news" class="af"><summary>Branch news and photos \(optional\)[\s\S]*id="em-photo"/);
  getEl('#em-newsText').innerHTML = '<p>We raised a lot</p>';
  getEl('#em-newsText').oninput();
  await getEl('#em-preview').onclick();
  assert.equal(JSON.parse(calls.filter(c => c.url === '/api/board/email/preview').pop().init.body).newsHtml, '<p>We raised a lot</p>');
  getEl('#em-newsText').innerHTML = '';
  getEl('#em-newsText').oninput();
  // The Young Professionals section is sent only once something is typed in it
  assert.match(getEl('#em-form').innerHTML, /<details id="em-yp" class="af"><summary>Young Professionals \(optional\)[\s\S]*What happened[\s\S]*Coming up/);
  getEl('#em-ypNext').innerHTML = '<p>Trivia Night</p>';
  getEl('#em-ypNext').oninput();
  assert.equal(getEl('#em-draft').disabled, true, 'a change needs a new preview');
  await getEl('#em-preview').onclick();
  assert.deepEqual(JSON.parse(calls.filter(c => c.url === '/api/board/email/preview').pop().init.body).yp, { past: '', next: '<p>Trivia Night</p>' });
  getEl('#em-ypNext').innerHTML = '';
  getEl('#em-ypNext').oninput();
  await getEl('#em-preview').onclick();
  assert.match(getEl('#em-count-wrap').innerHTML, /42 recipients/);
  assert.equal(getEl('#em-frame').srcdoc, '<p>Hello <script>evil()</script> Members</p>');
  assert.equal(getEl('#em-test').disabled, false, 'Send Test enabled after preview');
  assert.equal(getEl('#em-draft').disabled, false, 'Save Draft enabled after preview');
  assert.match(getEl('#em-prev-msg').textContent, /Preview ready\. No signature found\./);
  assert.equal(getEl('#em-limit').style.display, 'none');

  // Send Test to Myself
  await getEl('#em-test').onclick();
  assert.ok(calls.some(c => c.url === '/api/board/email/test'));
  assert.match(getEl('#em-test-msg').textContent, /chair@apwa\.org/);

  // Changing an input needs a new preview before a draft can be saved
  getEl('#em-note').innerHTML = '<p>Updated note</p>';
  getEl('#em-note').oninput();
  assert.equal(getEl('#em-draft').disabled, true, 'input change disables Save Draft');
  getEl('#em-jobs').checked = false;
  getEl('#em-jobs').onchange();

  // A list near Gmail's daily limit is pointed out
  audienceCount = 460;
  await getEl('#em-preview').onclick();
  assert.equal(getEl('#em-limit').style.display, 'block');
  assert.match(getEl('#em-limit').textContent, /460 recipients is close to Gmail's limit of about 500/);
  audienceCount = 42;
  await getEl('#em-preview').onclick();

  // Coming back from another tab draws the page anew, preview included
  const drawn = getEl('#em-frame').srcdoc;
  assert.match(drawn, /Members/);
  getEl('#em-frame').srcdoc = '';
  await b.showEmail();
  assert.equal(getEl('#em-frame').srcdoc, drawn);
  assert.match(getEl('#em-prev-msg').textContent, /^Preview ready\./);

  // A failed save can be tried again; a saved one cannot be saved twice by accident
  draftFails = true;
  await getEl('#em-draft').onclick();
  assert.match(getEl('#em-draft-msg').textContent, /Could not save the draft: busy/);
  assert.equal(getEl('#em-draft').disabled, false);
  draftFails = false;
  await getEl('#em-draft').onclick();
  const draftCall = calls.filter(c => c.url === '/api/board/email/draft').pop();
  assert.deepEqual(JSON.parse(draftCall.init.body), {
    mode: 'newsletter',
    audience: 'all',
    subject: 'APWA Northern Nevada Branch news: March 2027',
    chairNoteHtml: '<p>Updated note</p>',
    includeJobs: false,
    expectedCount: 42,
  });
  assert.match(getEl('#em-draft-msg').innerHTML, /42 recipients in Bcc.*authuser=chair%40gmail\.com#drafts\/abc123/);
  assert.equal(getEl('#em-draft').disabled, true, 'saved: disabled until something changes');

  // Signature and pictures: loaded when opened, changed, saved; the preview has to be made again
  assert.equal(calls.some(c => c.url === '/api/board/email/look'), false, 'not loaded until opened');
  getEl('#em-look').open = true;
  await getEl('#em-look').ontoggle();
  assert.match(getEl('#em-look-box').innerHTML, /come from the chapter Gmail and Drive[\s\S]*Pat Chair[\s\S]*src="data:image\/png;base64,QUJD"/);
  getEl('#em-look-box').onclick({ target: { dataset: { lookRm: 'headshot' } } });
  assert.match(getEl('#em-look-msg').textContent, /Not saved yet/);
  await getEl('#em-look-save').onclick();
  assert.deepEqual(JSON.parse(calls.filter(c => c.url === '/api/board/email/look').pop().init.body), { signature: '<p>Pat Chair</p>', headshot: null, penned: null });
  assert.doesNotMatch(getEl('#em-look-box').innerHTML, /come from the chapter Gmail/);
  assert.equal(getEl('#em-draft').disabled, true);

  // Switch to Ad-Hoc Announcement + Unregistered audience + Event selector
  getEl('#em-mode-ann').onclick();
  assert.match(getEl('#em-form').innerHTML, /id="em-msg-body"/);
  assert.match(getEl('#em-form').innerHTML, /id="em-msg-body" contenteditable="true"/);
  getEl('#em-aud').value = 'unregistered';
  getEl('#em-aud').onchange();
  assert.equal(getEl('#em-ev-wrap').style.display, 'block');
  getEl('#em-ev').value = 'EV9';
  getEl('#em-ev').onchange();
  getEl('#em-subj').value = 'Last chance to register';
  getEl('#em-subj').oninput();

  // An empty editor is not a message
  const previews = () => calls.filter(c => c.url === '/api/board/email/preview');
  const before = previews().length;
  getEl('#em-msg-body').innerHTML = '<p><br></p>';
  getEl('#em-msg-body').oninput();
  await getEl('#em-preview').onclick();
  assert.equal(previews().length, before);
  getEl('#em-msg-body').innerHTML = '<p>Register before Monday 5 PM.</p>';
  getEl('#em-msg-body').oninput();
  await getEl('#em-preview').onclick();
  assert.deepEqual(JSON.parse(previews().pop().init.body), {
    mode: 'adhoc',
    audience: 'unregistered',
    eventId: 'EV9',
    subject: 'Last chance to register',
    bodyHtml: '<p>Register before Monday 5 PM.</p>',
  });

  // Attachments go with the test and the draft, not the preview
  getEl('#em-file').files = [{ name: 'Agenda.pdf', size: 2048 }, { name: 'run.exe', size: 10 }, { name: 'Huge.pdf', size: 11 * 1048576 }];
  await getEl('#em-file').onchange();
  assert.match(getEl('#em-files').innerHTML, /Agenda\.pdf.*2 KB/);
  assert.match(getEl('#em-file-msg').textContent, /run\.exe is not a type.*Huge\.pdf goes over 10 MB/);
  await getEl('#em-test').onclick();
  assert.deepEqual(JSON.parse(calls.filter(c => c.url === '/api/board/email/test').pop().init.body).files, [{ name: 'Agenda.pdf', data: 'QUJD' }]);
  getEl('#em-files').onclick({ target: { dataset: { file: '0' } } });
  assert.equal(getEl('#em-files').innerHTML, '');

  // Calendar event: starts from the next luncheon in Reno time; RSVP and the To line only for the board
  const lastPreview = async () => { await getEl('#em-preview').onclick(); return JSON.parse(calls.filter(c => c.url === '/api/board/email/preview').pop().init.body); };
  getEl('#em-cal-on').checked = true;
  getEl('#em-cal-on').onchange();
  assert.equal(getEl('#em-draft').disabled, true, 'adding an event needs a new preview');
  assert.match(getEl('#em-cal').innerHTML, /id="em-cal-date" value="2027-03-18"/);
  getEl('#em-cal-place').value = 'Room B';
  getEl('#em-cal-place').oninput();
  getEl('#em-cal-rsvp').checked = true;
  getEl('#em-cal-rsvp').onchange();
  let sent = await lastPreview();
  assert.deepEqual(sent.event, { title: 'March Luncheon', date: '2027-03-18', start: '11:30', end: '13:15', place: 'Room B', link: '', details: '', reminders: ['1440'], rsvp: false });
  getEl('#em-cal-reminders').onchange({ target: { dataset: { r: '60' }, checked: true } });
  assert.deepEqual((await lastPreview()).event.reminders, ['1440', '60']);
  getEl('#em-cal-reminders').onchange({ target: { dataset: { r: '1440' }, checked: false } });
  assert.deepEqual((await lastPreview()).event.reminders, ['60']);

  // Repeats in plain words, only some months, a skipped date, an end; then all day
  assert.match(getEl('#em-cal').innerHTML, /Monthly on the third Thursday/);
  getEl('#em-cal-repeat').value = 'monthnth';
  getEl('#em-cal-repeat').onchange();
  getEl('#em-cal-months').onchange({ target: { checked: false, dataset: { m: '7' } } });
  getEl('#em-cal-skipdate').value = '2027-04-15';
  getEl('#em-cal-skipadd').onclick();
  assert.match(getEl('#em-cal-skips').innerHTML + getEl('#em-cal').innerHTML, /Apr 15, 2027/);
  getEl('#em-cal-ends').value = 'count';
  getEl('#em-cal-ends').onchange();
  getEl('#em-cal-count').value = '8';
  getEl('#em-cal-count').oninput();
  const rep = (await lastPreview()).event;
  assert.deepEqual([rep.repeat, rep.months, rep.skip, rep.ends, rep.count], ['monthnth', [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12], ['2027-04-15'], 'count', 8]);
  getEl('#em-cal-repeat').value = '';
  getEl('#em-cal-repeat').onchange();
  getEl('#em-cal-allDay').checked = true;
  getEl('#em-cal-allDay').onchange();
  const allDay = (await lastPreview()).event;
  assert.deepEqual([allDay.allDay, allDay.start, allDay.repeat], [true, undefined, undefined]);
  getEl('#em-cal-allDay').checked = false;
  getEl('#em-cal-allDay').onchange();
  assert.equal(getEl('#em-to-wrap').style.display, 'none');
  getEl('#em-aud').value = 'board';
  getEl('#em-aud').onchange();
  assert.equal(getEl('#em-to-wrap').style.display, 'block');
  getEl('#em-to').value = 'to';
  getEl('#em-to').onchange();
  sent = await lastPreview();
  assert.deepEqual([sent.event.rsvp, sent.sendTo], [true, 'to']);

  // Saved messages keep the text and the event
  assert.equal(getEl('#em-msg-save').disabled, true);
  await getEl('#em-msg-as').onclick();
  assert.equal(savedMsgs[0].name, 'Room change');
  assert.equal(getEl('#em-msg-save').disabled, false);
  getEl('#em-msg-body').innerHTML = '<p>something else</p>';
  getEl('#em-msg-body').oninput();
  getEl('#em-cal-on').checked = false;
  getEl('#em-cal-on').onchange();
  getEl('#em-msgs').value = 'Room change';
  getEl('#em-msgs').onchange();
  assert.deepEqual(await lastPreview(), sent);
  await getEl('#em-msg-del').onclick();
  assert.match(getEl('#em-msgs').innerHTML, /None saved yet/);

  // A List Sender message opens as a new one; the test audience may use To like the board
  await getEl('#em-lst').onclick();
  assert.match(getEl('#em-lst-pick').innerHTML, /Old &lt;One&gt;/);
  getEl('#em-lst-pick').value = '0';
  getEl('#em-lst-pick').onchange();
  assert.match(getEl('#em-msg-note').textContent, /^Loaded\..*Attach again: a\.pdf\./);
  assert.deepEqual((await lastPreview()).event.reminders, ['30'], 'a message saved with one reminder keeps it');
  getEl('#em-cal-on').checked = false;
  getEl('#em-cal-on').onchange();
  assert.equal(getEl('#em-msg-save').disabled, true);
  getEl('#em-aud').value = 'test';
  getEl('#em-aud').onchange();
  assert.equal(getEl('#em-to-wrap').style.display, 'block');
  sent = await lastPreview();
  assert.deepEqual([sent.subject, sent.bodyHtml, sent.audience, sent.event], ['Imported', '<p>Hi</p>', 'test', undefined]);
});

test('board.html: Phase 5 Worker REST route mappings for speakers and sponsor confirmation', async () => {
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

  await b.call('speakers-list');
  await b.call('speakers-status', { id: 'spk-1', status: 'Scheduled', eventId: 'EV1', headshotApproved: true, notes: 'Confirmed' });
  await b.call('speakers-square', { id: 'spk-1', eventId: 'EV1' });
  await b.call('sponsors-confirm', { row: '1|s@corp.test|EV1', sponsorId: 'SP-01', amount: 500, paymentMethod: 'square' });

  assert.equal(calls[0].url, '/api/board/speakers');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[1].url, '/api/board/speakers/status');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), { id: 'spk-1', status: 'Scheduled', eventId: 'EV1', headshotApproved: true, notes: 'Confirmed' });
  assert.equal(calls[2].url, '/api/board/speakers/square');
  assert.equal(calls[2].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[2].init.body), { id: 'spk-1', eventId: 'EV1' });
  assert.equal(calls[3].url, '/api/board/sponsors/confirm');
  assert.equal(calls[3].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[3].init.body), { row: '1|s@corp.test|EV1', sponsorId: 'SP-01', amount: 500, paymentMethod: 'square' });
});

test('board.html: Sponsors tab displays Amount, Invoice ID, Logo status/preview, and ACCESS_MODE Square/Check confirm bar', async () => {
  const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', checked: false, disabled: false, style: {}, dataset: {} });
  const elements = new Map();
  const getEl = (k) => { if (!elements.has(k)) elements.set(k, mkEl()); return elements.get(k); };
  let confirmBtns = [];
  let copyLogoBtns = [];
  const calls = [];

  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace('/*SPONSOR_MONTHS*/[]', JSON.stringify([
      { id: 'm202001', name: 'January 2020 luncheon', when: '', end: '2020-02-01T08:00:00Z' },
      { id: 'EVJ', name: 'January Luncheon', when: 'Thu, Jan 21', end: '2099-01-21T21:00:00Z' },
      { id: 'm209902', name: 'February 2099 luncheon', when: '', end: '2099-03-01T08:00:00Z' },
    ]))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showSponsors, sponsors, spLogoInfo, loadBoard, getSP: () => SP, setSP: x => { SP = x; } };');

  function syncBtnMocks(html) {
    confirmBtns = [];
    copyLogoBtns = [];
    const reC = /data-sp-confirm="(\d+)"[^>]*data-pm="([^"]+)"/g;
    let m;
    while ((m = reC.exec(html)) !== null) {
      confirmBtns.push({ dataset: { spConfirm: m[1], pm: m[2] }, disabled: false, onclick: null });
    }
    const reL = /data-sp-copy-logo="(\d+)"/g;
    while ((m = reL.exec(html)) !== null) {
      copyLogoBtns.push({ dataset: { spCopyLogo: m[1] }, onclick: null });
    }
  }

  const slEl = mkEl();
  Object.defineProperty(slEl, 'innerHTML', {
    get() { return this._html || ''; },
    set(v) { this._html = v; syncBtnMocks(v); },
  });
  elements.set('#sl', slEl);

  let copiedText = '';
  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#sponsors', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: {
      querySelector: (s) => getEl(s),
      getElementById: (id) => getEl('#' + id),
      querySelectorAll: (s) => {
        if (s === 'button[data-sp-confirm]') return confirmBtns;
        if (s === 'button[data-sp-copy-logo]') return copyLogoBtns;
        if (s.startsWith('button[data-sp-confirm="')) {
          const idx = s.match(/"(\d+)"/)[1];
          return confirmBtns.filter(b => b.dataset.spConfirm === idx);
        }
        return [];
      },
      visibilityState: 'visible',
      createElement: () => ({ style: {}, setAttribute() {}, select() {}, click() {} }),
      body: { appendChild() {}, removeChild() {} },
      execCommand: () => true,
    },
    navigator: { clipboard: { writeText: async (t) => { copiedText = t; } } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const body = init && init.body ? JSON.parse(init.body) : {};
      if (url === '/api/board/sponsors/confirm' && body.paymentMethod === 'square') {
        return {
          ok: true,
          status: 200,
          redirected: false,
          async json() {
            return {
              ok: true,
              status: 'Confirmed',
              amount: body.amount || 500,
              invoiceId: 'INV-9001',
              publicUrl: 'https://squareup.com/pay-invoice/INV-9001',
              emailSent: false,
              logoUploadUrl: 'https://apwann.org/sponsor/logo?token=tok1',
            };
          },
        };
      }
      if (url === '/api/board/sponsors/confirm' && body.paymentMethod === 'check') {
        return {
          ok: true,
          status: 200,
          redirected: false,
          async json() {
            return {
              ok: true,
              status: 'Confirmed',
              amount: body.amount || 500,
              logoUploadUrl: 'https://apwann.org/sponsor/logo?token=tok2',
            };
          },
        };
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

  assert.equal(b.spLogoInfo({ logo: 'javascript:alert(1)' }).url, '', 'strips unsafe logo URLs');
  assert.equal(b.spLogoInfo({ logo: 'logos/delta-sp-4.png' }).uploaded, true, 'recognizes R2 logo key as uploaded');
  assert.equal(b.spLogoInfo({ logoUrl: 'https://cdn.apwann.org/logos/acme.png' }).uploaded, true);

  b.setSP({
    r2PublicBase: 'https://assets.apwann.org',
    flatFee: 500,
    statuses: ['Inquiry', 'Confirmed', 'Paid', 'Thanked', 'Declined'],
    sponsors: [
      { key: '1|a@acme.test|EV1', sponsorId: 'SP-1', company: 'Acme <Eng>', contact: 'Alice', email: 'a@acme.test', luncheon: 'Jan Luncheon', status: 'Inquiry', amount: '', logo: 'logos/acme-sp-1.png', received: '2027-01-01T00:00:00Z' },
      { key: '2|b@beta.test|EV1', sponsorId: 'SP-2', company: 'Beta Co', contact: 'Bob', email: 'b@beta.test', luncheon: 'Jan Luncheon', status: 'Confirmed', amount: '500', logo: '', received: '2027-01-02T00:00:00Z' },
      { key: '3|c@gamma.test|EV1', sponsorId: 'SP-3', company: 'Gamma Inc', contact: 'Cara', email: 'c@gamma.test', luncheon: 'Jan Luncheon', status: 'Paid', amount: '500', invoiceId: 'INV-55', logo: 'Uploaded', logoUrl: 'https://cdn.apwann.org/logos/gamma.png', received: '2027-01-03T00:00:00Z' },
    ],
  });

  b.showSponsors();
  const initialHtml = slEl.innerHTML;
  assert.match(initialHtml, /Acme &lt;Eng&gt;/, 'escapes company name');
  assert.match(initialHtml, /https:\/\/assets\.apwann\.org\/logos\/acme-sp-1\.png/, 'resolves R2 logo key via SP.r2PublicBase');
  assert.match(initialHtml, /id="sp-amt-0"[^>]*value="500"/, 'prefills amount input from SP.flatFee');
  assert.match(initialHtml, /Logo pending/);
  assert.match(initialHtml, /Logo uploaded/);
  assert.match(initialHtml, /title="INV-55">Square invoice</);
  assert.match(initialHtml, /https:\/\/cdn\.apwann\.org\/logos\/gamma\.png/);
  assert.equal(confirmBtns.length, 4, 'Inquiry and uninvoiced Confirmed rows each have Square + Check confirm buttons');
  assert.doesNotMatch(initialHtml, /data-sp-confirm="2"/, 'Paid invoiced row has no confirm bar');

  // Confirm row 0 via Square Invoice with custom amount: asks first, and never sends without an amount
  let asked = '';
  ctx.confirm = (q) => { asked = q; return false; };
  for (const bad of ['', '0']) {
    getEl('#sp-amt-0').value = bad;
    await confirmBtns.find(x => x.dataset.spConfirm === '0' && x.dataset.pm === 'square').onclick();
    assert.match(getEl('[data-sp-msg="0"]').textContent, /Enter the sponsorship amount first/);
  }
  assert.equal(asked, '');
  getEl('#sp-amt-0').value = '650';
  await confirmBtns.find(x => x.dataset.spConfirm === '0' && x.dataset.pm === 'square').onclick();
  assert.equal(asked, 'Send a $650 Square invoice to Acme <Eng> at a@acme.test?');
  assert.equal(calls.length, 0, 'Cancel sends nothing');
  ctx.confirm = () => true;
  const sqBtn = confirmBtns.find(x => x.dataset.spConfirm === '0' && x.dataset.pm === 'square');
  await sqBtn.onclick();
  const sqCall = calls.find(c => c.url === '/api/board/sponsors/confirm');
  assert.deepEqual(JSON.parse(sqCall.init.body), { row: '1|a@acme.test|EV1', sponsorId: 'SP-1', paymentMethod: 'square', amount: 650 });
  assert.match(slEl.innerHTML, /title="INV-9001">Square invoice</);
  assert.match(slEl.innerHTML, /the email to the sponsor did not go out\. Send them this link: https:\/\/squareup\.com\/pay-invoice\/INV-9001/);
  assert.match(slEl.innerHTML, /https:\/\/squareup\.com\/pay-invoice\/INV-9001/);
  assert.match(slEl.innerHTML, /token=tok1"[^>]*>Replace logo</, 'the logo can still be replaced');
  assert.doesNotMatch(slEl.innerHTML, />Upload logo</);

  // Confirm row 1 via Check
  getEl('#sp-amt-1').value = '500';
  const chkBtn = confirmBtns.find(x => x.dataset.spConfirm === '1' && x.dataset.pm === 'check');
  await chkBtn.onclick();
  const chkCall = calls[1];
  assert.deepEqual(JSON.parse(chkCall.init.body), { row: '2|b@beta.test|EV1', sponsorId: 'SP-2', paymentMethod: 'check', amount: 500 });
  assert.match(slEl.innerHTML, /https:\/\/apwann\.org\/sponsor\/logo\?token=tok2/);
  await copyLogoBtns.findLast(x => x.dataset.spCopyLogo === '1').onclick();
  assert.equal(copiedText, 'https://apwann.org/sponsor/logo?token=tok2');

  // An edited amount saves by itself; a status change also saves the amount shown when none is saved yet
  b.setSP({
    flatFee: 400,
    statuses: ['Inquiry', 'Confirmed', 'Paid', 'Thanked', 'Declined'],
    sponsors: [
      { key: 'k0', sponsorId: 'SP-9', company: 'Delta', status: 'Inquiry', amount: '', received: '' },
      { key: 'k1', company: 'Echo', status: 'Paid', amount: '300', received: '' },
      { key: 'k2', company: 'Fox', status: 'Paid', amount: '500', invoiceId: 'INV-1', received: '' },
    ],
  });
  b.showSponsors();
  assert.match(slEl.innerHTML, /id="sp-amt-0"[^>]*value="400"/);
  assert.match(slEl.innerHTML, /id="sp-amt-1"[^>]*value="300"/, 'a paid sponsor amount can still be corrected');
  assert.doesNotMatch(slEl.innerHTML, /id="sp-amt-2"/, 'an invoiced amount is fixed');
  const change = (kind, dataset, value) => slEl.onchange({ target: { closest: (q) => (q === kind ? { dataset, value } : null) } });
  const lastBody = () => JSON.parse(calls.at(-1).init.body);

  await change('input.sp-amt', { k: 'k1' }, '350');
  assert.equal(calls.at(-1).url, '/api/board/sponsors/status');
  assert.deepEqual(lastBody(), { row: 'k1', amount: 350 });
  assert.equal(getEl('#m-k1').textContent, 'Amount saved');
  assert.equal(getEl('#spa-1').textContent, 'Amount: $350');

  const before = calls.length;
  await change('input.sp-amt', { k: 'k1' }, '');
  assert.equal(calls.length, before, 'an empty amount is not sent');
  assert.match(getEl('#m-k1').textContent, /Not saved/);

  await change('select.st', { k: 'k0' }, 'Declined');
  assert.deepEqual(lastBody(), { row: 'k0', status: 'Declined', sponsorId: 'SP-9' });
  await change('select.st', { k: 'k0' }, 'Paid');
  assert.deepEqual(lastBody(), { row: 'k0', status: 'Paid', sponsorId: 'SP-9', amount: 400 });
  await change('select.st', { k: 'k1' }, 'Thanked');
  assert.deepEqual(lastBody(), { row: 'k1', status: 'Thanked' });
  assert.match(getEl('#m-k1').textContent, /no email was sent/);

  // Luncheon picker: a blank inquiry can be given a luncheon, and any sponsor can be moved
  b.setSP({ statuses: ['Inquiry'], sponsors: [
    { key: 'k0', company: 'Blank Co', status: 'Inquiry', luncheon: '', eventId: '', received: '' },
    { key: 'k1', sponsorId: 'SP-1', company: 'Old Co', status: 'Inquiry', luncheon: 'December 2026 luncheon', eventId: 'm202612', received: '' },
  ] });
  b.showSponsors();
  const pick = (k) => new RegExp('class="sp-ev" data-k="' + k + '"[^>]*>(.*?)</select>').exec(slEl.innerHTML)[1];
  assert.match(pick('k0'), /value="" selected>Not sure yet/);
  assert.match(pick('k0'), /value="EVJ">January Luncheon \(Thu, Jan 21\)/);
  assert.doesNotMatch(pick('k0'), /2020/, 'a luncheon that is over is not offered');
  assert.match(pick('k1'), /value="m202612" selected>December 2026 luncheon/, 'the current luncheon stays visible');
  await change('select.sp-ev', { k: 'k0' }, 'EVJ');
  assert.deepEqual(lastBody(), { row: 'k0', eventId: 'EVJ', luncheon: 'January Luncheon (Thu, Jan 21)' });
  assert.match(slEl.innerHTML, /<h2>January Luncheon \(Thu, Jan 21\) /);
  assert.equal(getEl('#m-k0').textContent, 'Moved to January Luncheon (Thu, Jan 21)');
  await change('select.sp-ev', { k: 'k1' }, '');
  assert.deepEqual(lastBody(), { row: 'k1', sponsorId: 'SP-1', eventId: '', luncheon: '' });

  // Repeated notes show once, without addresses or invoice codes
  b.setSP({ statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Paid', invoiceId: 'inv:0-Ch', logo: 'https://apwann.org/api/public/logos/test-sp-1.png?v=a', notes: 'Paying by check (mail to: Kelly, Reno, NV); Paying by check (mail to: Kelly, Reno, NV); Square Invoice inv:0-Ch sent; Likes a table up front' }] });
  b.showSponsors();
  assert.match(slEl.innerHTML, /note">Paying by check · Square Invoice sent · Likes a table up front</);
  assert.match(slEl.innerHTML, /href="\/api\/board\/sponsors\/logo\?slug=test-sp-1">Download logo</);

  // Confirming someone who already got the email asks first
  b.setSP({ statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Confirmed', notes: 'Paying by check' }] });
  confirmBtns.length = 0;
  b.showSponsors();
  const again = confirmBtns.findLast((x) => x.dataset.spConfirm === '0' && x.dataset.pm === 'check');
  let question = '';
  ctx.confirm = (q) => { question = q; return false; };
  const beforeAgain = calls.length;
  await again.onclick();
  assert.equal(question, 'Test was already sent a confirmation email. Send it again?');
  assert.equal(calls.length, beforeAgain, 'Cancel sends nothing');
  ctx.confirm = () => true;
  await again.onclick();
  assert.equal(calls.at(-1).url, '/api/board/sponsors/confirm');

  // Logo received by email: marked by hand, and can be undone
  b.setSP({ statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Confirmed', logo: '' }] });
  b.showSponsors();
  const logoBtn = () => slEl.onclick({ target: { closest: () => ({ dataset: { spLogo: 'k0' } }) } });
  assert.match(slEl.innerHTML, /Logo pending/);
  await logoBtn();
  assert.deepEqual(lastBody(), { row: 'k0', logo: 'Received by email' });
  assert.match(slEl.innerHTML, /Logo received by email<\/span>/);
  await logoBtn();
  assert.deepEqual(lastBody(), { row: 'k0', logo: '' });
  assert.match(slEl.innerHTML, /Logo pending/);

  // Delete: offered for inquiries and declined sponsors only, asks first, then drops the card
  b.setSP({ statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Inquiry' }, { key: 'k1', company: 'Real', status: 'Paid' }] });
  b.showSponsors();
  assert.match(slEl.innerHTML, /data-sp-del="k0">/);
  assert.match(slEl.innerHTML, /data-sp-del="k1" style="display:none"/);
  const del = () => slEl.onclick({ target: { closest: () => ({ dataset: { spDel: 'k0' } }) } });
  const sentBefore = calls.length;
  ctx.confirm = () => false;
  await del();
  assert.equal(calls.length, sentBefore, 'Cancel deletes nothing');
  ctx.confirm = () => true;
  await del();
  assert.equal(calls.at(-1).url, '/api/board/sponsors/delete');
  assert.deepEqual(lastBody(), { row: 'k0' });
  assert.deepEqual(b.getSP().sponsors.map((s) => s.key), ['k1']);

  // A list read before a change does not bring the old status back, and a failed save restores the count
  let release;
  const realFetch = ctx.fetch;
  ctx.fetch = async (url, init) => {
    if (url === '/api/board/sponsors') await new Promise((r) => { release = r; });
    if (url === '/api/board/sponsors/status' && JSON.parse(init.body).status === 'Declined' && ctx.failSave) throw new Error('offline');
    return url === '/api/board/sponsors'
      ? { ok: true, status: 200, redirected: false, async json() { return { ok: true, statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Paid', amount: '400' }] }; } }
      : realFetch(url, init);
  };
  b.setSP({ statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Paid', amount: '400' }] });
  b.showSponsors();
  const loading = b.loadBoard();
  await change('select.st', { k: 'k0' }, 'Declined');
  release();
  await loading;
  assert.equal(b.getSP().sponsors[0].status, 'Declined');
  assert.match(getEl('#ss').innerHTML, /<b>0<\/b><span>Paid/);

  b.setSP({ statuses: [], sponsors: [{ key: 'k0', company: 'Test', status: 'Paid', amount: '400' }] });
  b.showSponsors();
  ctx.failSave = true;
  await change('select.st', { k: 'k0' }, 'Declined');
  assert.match(getEl('#m-k0').textContent, /Could not save/);
  assert.match(getEl('#ss').innerHTML, /<b>1<\/b><span>Paid/);

  // Legacy GAS mode hides confirmation bar
  const legacy = loadBoardHelpers('https://script.google.com/macros/s/AKfycb123/exec', { fetchImpl: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }) });
  assert.equal(legacy.ACCESS_MODE, false);
});

test('board.html: Speakers tab renders proposals, luncheon description, Send to Square, and legacy notice', async () => {
  const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', checked: false, disabled: false, style: {}, dataset: {} });

  // 1. Legacy GAS mode notice
  {
    const legacyEls = new Map();
    const gEl = (k) => { if (!legacyEls.has(k)) legacyEls.set(k, mkEl()); return legacyEls.get(k); };
    const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
      .replace('/*CHECKIN*/""', '"https://script.google.com/macros/s/AKfycb123/exec"')
      .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showSpeakers };');
    const lctx = vm.createContext({
      location: { hostname: 'apwann.org', hash: '#speakers', protocol: 'https:', assign() {} },
      history: { replaceState() {} },
      document: { querySelector: (s) => gEl(s), getElementById: (id) => gEl('#' + id), querySelectorAll: () => [], visibilityState: 'visible' },
      navigator: {},
      localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      fetch: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }),
      addEventListener() {},
      removeEventListener() {},
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      URL,
      encodeURIComponent,
    });
    vm.runInContext(js, lctx);
    await lctx.__test.showSpeakers();
    assert.match(gEl('#v').innerHTML, /\/api\/board/);
    assert.match(gEl('#v').innerHTML, /Speakers/);
  }

  // 2. Worker ACCESS_MODE full flow
  const elements = new Map();
  const getEl = (k) => { if (!elements.has(k)) elements.set(k, mkEl()); return elements.get(k); };
  const calls = [];
  let stSelects = [], evSelects = [], hsChecks = [], saveBtns = [], descSave = [], descCopy = [], squareBtns = [], icsBtns = [];

  function syncSpeakerDom(html) {
    stSelects = []; evSelects = []; hsChecks = []; saveBtns = []; descSave = []; descCopy = []; squareBtns = []; icsBtns = [];
    const scan = (re, arr, extra) => {
      let m;
      while ((m = re.exec(html)) !== null) arr.push(Object.assign({ dataset: { si: m[1] }, value: '', checked: false, disabled: false }, extra));
    };
    scan(/class="st spk-st"[^>]*data-si="(\d+)"/g, stSelects);
    scan(/class="spk-ev"[^>]*data-si="(\d+)"/g, evSelects);
    scan(/class="spk-hs"[^>]*data-si="(\d+)"/g, hsChecks);
    let m;
    const reSave = /data-spk-save="(\d+)"/g;
    while ((m = reSave.exec(html)) !== null) saveBtns.push({ dataset: { spkSave: m[1] }, disabled: false });
    for (const [re, arr, key] of [[/data-spk-desc-save="(\d+)"/g, descSave, 'spkDescSave'], [/data-spk-desc-copy="(\d+)"/g, descCopy, 'spkDescCopy'], [/data-spk-square="(\d+)"/g, squareBtns, 'spkSquare']]) {
      while ((m = re.exec(html)) !== null) arr.push({ dataset: { [key]: m[1] }, disabled: false });
    }
    const reIcs = /data-spk-ics="(\d+)"/g;
    while ((m = reIcs.exec(html)) !== null) icsBtns.push({ dataset: { spkIcs: m[1] } });
  }
  const spkListEl = mkEl();
  Object.defineProperty(spkListEl, 'innerHTML', {
    get() { return this._html || ''; },
    set(v) { this._html = v; syncSpeakerDom(v); },
  });
  elements.set('#spk-list', spkListEl);

  let copiedText = '';
  let downloadedHref = '';
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace('/*SPONSOR_MONTHS*/[]', JSON.stringify([{ id: 'm209903', name: 'March 2099 luncheon', when: '', end: '2099-04-01T08:00:00Z' }]))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showSpeakers, renderSpeakers, spkNormalize, spkIcsText, spkNewEvent };');

  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#speakers', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: {
      querySelector: (s) => getEl(s),
      getElementById: (id) => getEl('#' + id),
      querySelectorAll: (s) => {
        if (s === 'select.spk-st') return stSelects;
        if (s === 'select.spk-ev') return evSelects;
        if (s === 'input.spk-hs') return hsChecks;
        if (s === 'button[data-spk-save]') return saveBtns;
        if (s === 'button[data-spk-desc-save]') return descSave;
        if (s === 'button[data-spk-desc-copy]') return descCopy;
        if (s === 'button[data-spk-square]') return squareBtns;
        if (s === 'button[data-spk-ics]') return icsBtns;
        return [];
      },
      visibilityState: 'visible',
      createElement: () => ({ style: {}, setAttribute() {}, select() {}, set href(v) { downloadedHref = v; }, click() {} }),
      body: { appendChild() {}, removeChild() {} },
      execCommand: () => true,
    },
    navigator: { clipboard: { writeText: async (t) => { copiedText = t; } } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    Blob,
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (url === '../events.json') {
        return { ok: true, status: 200, async json() { return [{ id: 'EV1', name: 'March Luncheon', when: 'Thu, Mar 18 · 11:30 AM', start: '2027-03-18T18:30:00Z', end: '2027-03-18T20:00:00Z', where: 'Atlantis Casino' }]; } };
      }
      if (url === '/api/board/feedback') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, luncheons: [{ id: 'EV0', name: 'Feb', responses: 5, overall: 4.8, speaker: 4.9, comments: [], topics: ['Stormwater BMPs', 'AI in Traffic <Ops>'] }] }; } };
      }
      if (url === '/api/board/speakers') {
        return {
          ok: true,
          status: 200,
          redirected: false,
          async json() {
            return {
              ok: true,
              gmailAccount: 'c@gmail.com',
              squareSend: 'on',
              events: [{ id: 'EV1', name: 'March Luncheon', when: 'Thu, Mar 18', start: '2027-03-18T18:30:00Z', end: '2027-03-18T20:00:00Z' }],
              speakers: [
                {
                  speakerId: 'spk-1',
                  name: 'Jane Doe',
                  credentials: 'PE',
                  organization: 'City of Reno',
                  email: 'jane@reno.test',
                  title: 'Modern Pavement <Design>',
                  abstract: 'Lessons learned.',
                  avNeeds: 'Wireless lavalier mic',
                  headshotUrl: 'https://cdn.apwann.org/speakers/jane.png',
                  headshotApproved: 'No',
                  description: 'Topic: Modern Pavement <Design>\nPDH: 1.0',
                  reply: { subject: 'S&T', text: 'Hi "Jane"' },
                  status: 'Proposed',
                  eventId: 'EV1',
                  notes: '',
                },
              ],
            };
          },
        };
      }
      if (url === '/api/board/speakers/status') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true }; } };
      }
      if (url === '/api/board/speakers/description') {
        return { ok: true, status: 200, redirected: false, async json() { return { ok: true, description: JSON.parse(init.body).description }; } };
      }
      if (url === '/api/board/speakers/square') {
        const sending = JSON.parse(init.body).version !== undefined;
        return { ok: true, status: 200, redirected: false, async json() { return sending ? { ok: true } : { ok: true, name: 'March Luncheon', version: '7', headshot: true, headshotSent: false, hasPicture: true, current: 'Old <b>', next: 'New text' }; } };
      }
      return { ok: true, status: 200, redirected: false, async json() { return { ok: true }; } };
    },
    addEventListener() {},
    removeEventListener() {},
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    URL: Object.assign(URL, { createObjectURL: () => 'blob:mock-ics' }),
    encodeURIComponent,
  });
  vm.runInContext(js, ctx);
  const b = ctx.__test;

  await b.showSpeakers();
  assert.match(spkListEl.innerHTML, /Modern Pavement &lt;Design&gt;/, 'escapes speaker title');
  assert.match(spkListEl.innerHTML, /<b>Bio:<\/b> No bio yet/);
  assert.match(spkListEl.innerHTML, /data-spk-mail="spk-1" data-account="c@gmail\.com" href="mailto:jane%40reno\.test\?subject=S%26T&amp;body=Hi%20%22Jane%22"/);
  assert.doesNotMatch(spkListEl.innerHTML, /class="spk-hs"[^>]*checked/, 'headshotApproved "No" renders unchecked');
  assert.equal(b.spkNormalize({ speakers: [{ headshotApproved: 'No' }, { headshotApproved: 'Yes' }] }).speakers.map(s => s.headshotApproved).join(','), 'false,true');
  assert.deepEqual([squareBtns.length, icsBtns.length, descSave.length], [0, 0, 1], 'a proposal has a description, but no invite or Square button yet');
  // Update speaker status to Scheduled -> reveals Send to Square & sends resolved eventName
  stSelects[0].value = 'Scheduled';
  await stSelects[0].onchange();
  const statusCall = calls.find(c => c.url === '/api/board/speakers/status');
  assert.equal(JSON.parse(statusCall.init.body).status, 'Scheduled');
  assert.equal(JSON.parse(statusCall.init.body).eventName, 'March Luncheon');
  assert.deepEqual([squareBtns.length, icsBtns.length], [1, 1]);

  // Changing assigned event sends eventName from selected event, and clearing sends ''
  evSelects[0].value = '';
  await evSelects[0].onchange();
  const clearEvCall = calls.filter(c => c.url === '/api/board/speakers/status').pop();
  assert.equal(JSON.parse(clearEvCall.init.body).eventId, '');
  assert.equal(JSON.parse(clearEvCall.init.body).eventName, '');

  evSelects[0].value = 'EV1';
  await evSelects[0].onchange();
  const setEvCall = calls.filter(c => c.url === '/api/board/speakers/status').pop();
  assert.equal(JSON.parse(setEvCall.init.body).eventId, 'EV1');
  assert.equal(JSON.parse(setEvCall.init.body).eventName, 'March Luncheon');

  // A later month can be chosen before its Square event exists
  assert.match(spkListEl.innerHTML, /<option value="m209903">March 2099 luncheon<\/option>/);
  evSelects[0].value = 'm209903';
  await evSelects[0].onchange();
  assert.equal(JSON.parse(calls.filter(c => c.url === '/api/board/speakers/status').pop().init.body).eventName, 'March 2099 luncheon');
  assert.deepEqual([squareBtns.length, icsBtns.length], [1, 0], 'not in Square yet: a link can be sent, but there is no invite');
  assert.match(spkListEl.innerHTML, /APWA Northern Nevada March 2099 Luncheon[\s\S]*Thursday, March 19, 2099[\s\S]*id="spk-link-0"/);
  assert.equal(b.spkNewEvent('m202701').date, 'Thursday, January 21, 2027');
  assert.equal(b.spkNewEvent('EV1'), null);
  getEl('#spk-link-0').value = ' https://app.squareup.com/dashboard/items/library/ABCDEFGHJKLMNPQRSTUVWX23 ';
  await squareBtns[0].onclick();
  const linkCall = calls.filter(c => c.url === '/api/board/speakers/square').pop();
  assert.deepEqual(JSON.parse(linkCall.init.body), { speakerId: 'spk-1', link: 'https://app.squareup.com/dashboard/items/library/ABCDEFGHJKLMNPQRSTUVWX23' });
  calls.splice(calls.indexOf(linkCall), 1);
  getEl('#spk-link-0').value = '';
  evSelects[0].value = 'EV1';
  await evSelects[0].onchange();

  // Copy, then Send to Square: a comparison first, and nothing is sent until Replace is pressed
  await descCopy[0].onclick();
  assert.equal(copiedText, 'Topic: Modern Pavement <Design>\nPDH: 1.0');
  await squareBtns[0].onclick();
  const squareCalls = () => calls.filter(c => c.url === '/api/board/speakers/square').map(c => JSON.parse(c.init.body));
  assert.deepEqual(squareCalls(), [{ speakerId: 'spk-1' }]);
  assert.ok(calls.some(c => c.url === '/api/board/speakers/description'), 'the text is saved before it is compared');
  assert.match(getEl('#spk-sq-0').innerHTML, /Old &lt;b&gt;[\s\S]*New text[\s\S]*Replace it in Square/);
  assert.match(getEl('#spk-sq-0').innerHTML, /id="spk-sq-hs-0" checked> Include headshot \(replaces the event's main picture\)/);
  getEl('#spk-sq-hs-0').checked = true;
  await getEl('#spk-sq-yes-0').onclick();
  assert.deepEqual(squareCalls()[1], { speakerId: 'spk-1', version: '7', headshot: true });
  assert.match(getEl('#spk-dmsg-0').textContent, /^Sent\./);
  icsBtns[0].onclick();
  assert.equal(downloadedHref, 'blob:mock-ics');
  assert.equal(b.spkIcsText({ id: 'x', name: 'J' }, null), '', 'no invite without a date');

  const icsStr = b.spkIcsText({ id: 'spk-1', name: 'Jane Doe', title: 'Pavement', avNeeds: 'Lav mic' }, { start: '2027-03-18T18:30:00Z', end: '2027-03-18T20:00:00Z', where: 'Atlantis Casino' });
  assert.match(icsStr, /BEGIN:VCALENDAR/);
  assert.match(icsStr, /SUMMARY:APWA Speaker: Pavement/);
  assert.match(icsStr, /LOCATION:Atlantis Casino/);
});

test('board.html: ACCESS_MODE Attendees loads directly from /api/board/attendees without passphrase and caches offline', async () => {
  assert.doesNotMatch(src, /ACCESS_MODE&&TAB!=='attendees'/);
  const storeMap = new Map();
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', JSON.stringify('/api/board'))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { ACCESS_MODE, loadAttendeesWorker, mergeAttendeeEvents };');
  let mode = 'online';
  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '#attendees', protocol: 'https:', assign() {} },
    history: { replaceState() {} },
    document: { querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible' },
    navigator: {},
    localStorage: {
      getItem: k => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => { storeMap.set(k, String(v)); },
      removeItem: k => { storeMap.delete(k); },
      get length() { return storeMap.size; },
    },
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    fetch: async (url) => {
      if (mode === '401' && String(url).startsWith('/api/board/attendees')) {
        return { ok: false, status: 401, redirected: false, async text() { return ''; } };
      }
      if (mode === 'offline') throw new Error('network down');
      if (String(url).startsWith('/api/board/attendees')) {
        return {
          ok: true,
          status: 200,
          redirected: false,
          async text() {
            return JSON.stringify({
              ok: true,
              eventId: 'EV1',
              now: '2027-01-10T18:00:00.000Z',
              events: [{ id: 'EV1', name: 'Jan Luncheon', when: 'Thu, Jan 21 · 11:30 AM', rows: [{ id: 'a1', name: 'Alice', qty: 1 }] }],
              checks: { a1: { in: true, by: 'chair@apwann.org', at: '2027-01-21T19:00:00Z' } },
            });
          },
        };
      }
      if (url === '../events.json') {
        return {
          ok: true,
          status: 200,
          async json() {
            return [
              { id: 'EV1', name: 'Jan Luncheon', when: 'Thu, Jan 21 · 11:30 AM', start: '2027-01-21T19:30:00Z', end: '2027-01-21T21:15:00Z' },
              { id: 'EV2', name: 'Feb Luncheon', when: 'Thu, Feb 18 · 11:30 AM', start: '2027-02-18T19:30:00Z', end: '2027-02-18T21:15:00Z' },
            ];
          },
        };
      }
      throw new Error('Unexpected fetch: ' + url);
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
  assert.equal(ctx.__test.ACCESS_MODE, true);

  const loaded = await ctx.__test.loadAttendeesWorker();
  assert.equal(loaded.events.length, 2);
  assert.equal(loaded.events[0].start, '2027-01-21T19:30:00Z');
  assert.equal(loaded.events[0].rows[0].name, 'Alice');
  assert.equal(loaded.events[1].id, 'EV2');
  assert.equal(loaded.events[1].rows.length, 0);
  assert.ok(storeMap.has('apwa-att-cache'), 'saves offline fallback cache');

  mode = 'offline';
  const fromCache = await ctx.__test.loadAttendeesWorker();
  assert.equal(fromCache.events[0].rows[0].name, 'Alice');

  mode = '401';
  await assert.rejects(() => ctx.__test.loadAttendeesWorker(), /auth/);
});

test('board.html: Phase 6 #stats mappings, FY Pacific calculation, null-safe rendering, SVG aria-labels, print escaping, and legacy notice', async () => {
  // 1. Worker REST mappings and currentFyPac boundary checks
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

  assert.ok(b.TABS.includes('stats'), 'TABS includes stats');
  assert.match(b.nav(), /href="#stats" data-t="stats">Stats<\/a>/);
  assert.equal(b.currentFyPac('2026-07-01T06:59:00Z'), '2025-2026', '2026-06-30 23:59 PT is still FY 2025-2026');
  assert.equal(b.currentFyPac('2026-07-01T07:00:00Z'), '2026-2027', '2026-07-01 00:00 PT starts FY 2026-2027');
  assert.equal(b.currentFyPac('2026-12-20T23:42:00Z'), '2026-2027');

  await b.call('stats-get', { fy: '2026-2027' });
  await b.call('stats-get', { fy: '2026-2027', refresh: true });
  await b.call('stats-refresh', { fy: '2026-2027' });

  assert.equal(calls[0].url, '/api/board/stats?fy=2026-2027');
  assert.equal(calls[0].init.method, undefined);
  assert.equal(calls[1].url, '/api/board/stats?fy=2026-2027&refresh=1');
  assert.equal(calls[1].init.method, undefined);
  assert.equal(calls[2].url, '/api/board/stats/refresh');
  assert.equal(calls[2].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[2].init.body), { fy: '2026-2027' });

  // 2. Legacy GAS passphrase mode notice
  {
    const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', style: {}, dataset: {} });
    const legacyEls = new Map();
    const gEl = (k) => { if (!legacyEls.has(k)) legacyEls.set(k, mkEl()); return legacyEls.get(k); };
    const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
      .replace('/*CHECKIN*/""', '"https://script.google.com/macros/s/AKfycb123/exec"')
      .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showStats };');
    const lctx = vm.createContext({
      location: { hostname: 'apwann.org', hash: '#stats', protocol: 'https:', assign() {} },
      history: { replaceState() {} },
      document: { querySelector: (s) => gEl(s), getElementById: (id) => gEl('#' + id), querySelectorAll: () => [], visibilityState: 'visible' },
      navigator: {},
      localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      fetch: async () => ({ ok: true, status: 200, async json() { return { ok: true }; } }),
      addEventListener() {},
      removeEventListener() {},
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      URL,
      encodeURIComponent,
    });
    vm.runInContext(js, lctx);
    await lctx.__test.showStats();
    const html = gEl('#v').innerHTML;
    assert.match(html, /\/api\/board/);
    assert.match(html, /Stats/);
    assert.doesNotMatch(html, /id="st-refresh"/);
  }

  // 3. Full ACCESS_MODE stats render, null-safe fields, currency formatting, SVG aria-labels, export URL encoding, refresh & print XSS escaping
  {
    const mkEl = () => ({ innerHTML: '', textContent: '', className: '', value: '', disabled: false, style: {}, dataset: {} });
    const elements = new Map();
    const getEl = (k) => { if (!elements.has(k)) elements.set(k, mkEl()); return elements.get(k); };
    const statsCalls = [];
    let printedHtml = '';
    let printCalled = false;

    const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
      .replace('/*CHECKIN*/""', '"/api/board"')
      .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showStats, renderStats, statsPrintHtml };');

    const payload = {
      ok: true,
      fy: '2026-2027 & <test>',
      fyOptions: ['2026-2027 & <test>', '2025-2026'],
      generatedAt: '2026-12-20T23:40:00Z',
      payoutsTotal: null,
      totals: {
        luncheons: 2,
        registered: 80,
        checkedIn: 72,
        noShowPct: 10,
        pdhHours: 72,
        grossTickets: 3200,
        squareFees: 120.5,
        refunds: 40,
        netTickets: 3039.5,
        sponsorRevenue: 1000,
        sponsorsPaid: 2,
        totalNet: 4039.5,
        avgOverall: 4.75,
        avgSpeaker: null,
        feedbackCount: 35,
        listservJoins: 14,
        listservLeaves: 3,
        listservNet: 11,
        bounced: null,
        jobsActive: 5,
        gcViews: null,
      },
      luncheons: [
        {
          eventId: 'EV1',
          name: '<img src=x onerror=alert(1)> Luncheon',
          date: '2026-09-17',
          registered: 45,
          checkedIn: 40,
          noShow: 5,
          noShowPct: 11.1,
          members: 30,
          nonMembers: 15,
          grossTickets: 1800,
          squareFees: 65.25,
          refunds: 0,
          netTickets: 1734.75,
          sponsorRevenue: 500,
          totalNet: 2234.75,
          pdhIssued: 40,
          feedbackCount: 20,
          avgOverall: 4.8,
          avgSpeaker: 4.9,
        },
        {
          eventId: 'EV2',
          name: 'Fall Workshop',
          date: '2026-11-19',
          registered: 35,
          checkedIn: 32,
          noShow: 3,
          noShowPct: 8.6,
          members: 25,
          nonMembers: 10,
          grossTickets: 1400,
          squareFees: 55.25,
          refunds: 40,
          netTickets: 1304.75,
          sponsorRevenue: 500,
          totalNet: 1804.75,
          pdhIssued: null,
          feedbackCount: 15,
          avgOverall: null,
          avgSpeaker: null,
        },
      ],
    };

    const ctx = vm.createContext({
      location: { hostname: 'apwann.org', hash: '#stats', protocol: 'https:', assign() {} },
      history: { replaceState() {} },
      document: { querySelector: (s) => getEl(s), getElementById: (id) => getEl('#' + id), querySelectorAll: () => [], visibilityState: 'visible' },
      window: {
        open() {
          return {
            document: {
              open() {},
              write(h) { printedHtml = h; },
              close() {},
            },
            focus() {},
            print() { printCalled = true; },
          };
        },
      },
      navigator: {},
      localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      fetch: async (url, init) => {
        statsCalls.push({ url, init });
        if (url === '/api/board/stats/refresh') {
          const refreshed = structuredClone(payload);
          refreshed.payoutsTotal = 3995.5;
          refreshed.totals.gcViews = 4321;
          refreshed.totals.bounced = 2;
          return { ok: true, status: 200, redirected: false, async json() { return refreshed; } };
        }
        return { ok: true, status: 200, redirected: false, async json() { return payload; } };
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

    await ctx.__test.showStats('2026-2027 & <test>');
    const html = getEl('#v').innerHTML;

    assert.equal(statsCalls[0].url, '/api/board/stats?fy=2026-2027%20%26%20%3Ctest%3E');
    assert.ok(html.includes('href="/api/board/stats/export?fy=2026-2027%20%26%20%3Ctest%3E"'), 'export URL uses encodeURIComponent');
    assert.ok(html.includes('$3,039.50'), 'formats net ticket currency with Intl.NumberFormat USD');
    assert.ok(html.includes('$4,039.50'), 'formats total net currency');
    assert.ok(html.includes('+11'), 'shows listserv net growth');
    assert.ok(html.includes('+14 / −3'), 'shows listserv joins/leaves');
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt; Luncheon'), 'escapes luncheon name in table');
    assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/, 'never injects raw HTML from luncheon name');
    assert.doesNotMatch(html, /Page views/, 'hides GoatCounter tile when gcViews is null');
    assert.ok(html.includes('<b>—</b><span>Avg speaker</span>'), 'renders em-dash for null numeric KPI');
    assert.ok(html.includes('<b>—</b><span>Bounced</span>'), 'renders em-dash for null bounced count');

    const svgMatches = [...html.matchAll(/<svg\b[^>]*>/g)].map(m => m[0]);
    assert.equal(svgMatches.length, 2, 'renders two inline SVG charts');
    for (const tag of svgMatches) {
      assert.match(tag, /\brole="img"/, 'SVG has role="img"');
      assert.match(tag, /\baria-label="[^"]+"/, 'SVG has non-empty aria-label');
    }

    // Print report checks (before refresh: payoutsTotal is null)
    getEl('#st-print').onclick();
    assert.equal(printCalled, true, 'triggers print on opened report window');
    assert.ok(printedHtml.includes('APWA Nevada Chapter — Northern Branch'));
    assert.ok(printedHtml.includes('Prepared for Nevada Chapter Board / Treasurer reconciliation / APWA PACE Award'));
    assert.ok(printedHtml.includes('&lt;img src=x onerror=alert(1)&gt; Luncheon'), 'escapes XSS payload in print HTML');
    assert.doesNotMatch(printedHtml, /<img src=x/, 'no unescaped img tag in print HTML');
    assert.doesNotMatch(printedHtml, /Square payouts total/, 'omits payoutsTotal in print HTML when null');
    assert.ok(printedHtml.includes('2026-2027 &amp; &lt;test&gt;'), 'escapes FY string in print HTML');

    // Refresh button POSTs to /api/board/stats/refresh and updates payoutsTotal & gcViews
    await getEl('#st-refresh').onclick();
    const refCall = statsCalls.find(c => c.url === '/api/board/stats/refresh');
    assert.ok(refCall);
    assert.equal(refCall.init.method, 'POST');
    assert.deepEqual(JSON.parse(refCall.init.body), { fy: '2026-2027 & <test>' });

    const refreshedHtml = getEl('#v').innerHTML;
    assert.ok(refreshedHtml.includes('Page views'), 'shows GoatCounter tile once gcViews is non-null');
    assert.ok(refreshedHtml.includes('4,321'), 'formats gcViews count');
    assert.ok(refreshedHtml.includes('Payouts: $3,995.50'), 'shows payoutsTotal when non-null');

    getEl('#st-print').onclick();
    assert.ok(printedHtml.includes('Square payouts total (reconciliation)'), 'includes payoutsTotal in print HTML when non-null');
    assert.ok(printedHtml.includes('$3,995.50'));
  }
});

test('stats attendance counts only luncheons where check-in was used', () => {
  const src = fs.readFileSync(new URL('../board.html', import.meta.url), 'utf8');
  const fn = /function statsAttendance\([\s\S]*?\n\}/.exec(src)[0];
  const att = vm.runInNewContext('const stInt=v=>String(v);(' + fn + ')');
  const rows = [{ registered: 99, checkedIn: 0, noShowPct: null }, { registered: 66, checkedIn: 54, noShowPct: 18.2 }];
  assert.deepEqual({ ...att(rows, { luncheons: 4 }) }, { text: '54 / 66', sub: 'check-in used at 1 of 4' });
  assert.deepEqual({ ...att(rows.slice(1), { luncheons: 1 }) }, { text: '54 / 66', sub: 'checked in / reg' });
  assert.equal(att(rows.slice(0, 1), { luncheons: 1 }).text, '—');
});

test('board.html: on a computer, email links open the chapter Gmail', () => {
  const src = fs.readFileSync(path.join(BUILD, 'board.html'), 'utf8');
  const part = src.slice(src.indexOf('function gmailUrl('), src.indexOf('if(document.addEventListener)document.addEventListener(\'click\',openInGmail)'));
  const opened = [];
  let fine = true;
  const window = { matchMedia: () => ({ matches: fine }), open: (u) => opened.push(new URL(u)) };
  const SP = { gmailAccount: 'apwann.chair@gmail.com' };
  const open = new Function('window', 'SP', part + ';return openInGmail')(window, SP);
  let stopped = 0;
  const click = (href) => open({ target: { closest: () => (href ? { getAttribute: () => href } : null) }, preventDefault: () => { stopped++; } });

  click('mailto:pat+x@acme.test');
  click('mailto:a%40b.test?cc=c%40d.test&subject=Head%20count%20%26%20AV&body=Hi%0AThere');
  const q = opened.map((u) => Object.fromEntries(u.searchParams));
  assert.equal(opened[0].hostname, 'mail.google.com');
  assert.deepEqual(q[0], { authuser: 'apwann.chair@gmail.com', view: 'cm', fs: '1', to: 'pat+x@acme.test' });
  assert.deepEqual([q[1].to, q[1].cc, q[1].su, q[1].body], ['a@b.test', 'c@d.test', 'Head count & AV', 'Hi\nThere']);

  // The venue email uses its own account: the signed-in officer's, or whichever Gmail the browser has open.
  const venue = (account) => open({ target: { closest: () => ({ dataset: { account }, getAttribute: () => 'mailto:v@x.test' }) }, preventDefault() {} });
  venue('kelly@gmail.com');
  venue('');
  assert.deepEqual(opened.splice(2).map((u) => u.searchParams.get('authuser')), ['kelly@gmail.com', null]);

  fine = false;
  click('mailto:a@b.test');
  fine = true;
  click('');
  SP.gmailAccount = '';
  click('mailto:a@b.test');
  assert.equal(opened.length, 2, 'phones, other clicks and an unknown account are left alone');
  assert.equal(stopped, 2);
});

test('board.html: a sponsor Email button saves a draft and opens the chapter mailbox at it', async () => {
  const src = fs.readFileSync(path.join(BUILD, 'board.html'), 'utf8');
  const part = src.slice(src.indexOf('function gmailUrl('), src.indexOf('if(document.addEventListener)document.addEventListener(\'click\',openInGmail)'));
  const went = [], asked = [];
  const window = { matchMedia: () => ({ matches: true }), open: () => ({ document: { body: {} }, location: { replace: (u) => went.push(u) } }) };
  let answer = async () => ({ ok: true, threadId: '19a1b2' });
  const call = (op, body) => { asked.push([op, body]); return answer(); };
  const open = new Function('window', 'SP', 'call', part + ';return openInGmail')(window, { gmailAccount: 'c@gmail.com' }, call);
  const a = { dataset: { spMail: 'k1' }, getAttribute: () => 'mailto:p@acme.test?body=Hi%20Pat%2C' };
  const click = () => open({ target: { closest: () => a }, preventDefault() {} });
  const settle = () => new Promise((r) => setTimeout(r, 5));

  click();
  await settle();
  assert.deepEqual(asked, [['sponsors-draft', { row: 'k1' }]]);
  assert.equal(went[0], 'https://mail.google.com/mail/?authuser=c%40gmail.com#drafts/19a1b2');
  open({ target: { closest: () => ({ dataset: { spkMail: 'SPK-1', account: 'c@gmail.com' }, getAttribute: () => 'mailto:s@x.test' }) }, preventDefault() {} });
  await settle();
  assert.deepEqual(asked.pop(), ['speakers-draft', { row: 'SPK-1' }]);
  assert.equal(went.pop(), went[0]);
  answer = async () => { throw new Error('offline'); };
  click();
  await settle();
  const plain = new URL(went[1]).searchParams;
  assert.deepEqual([plain.get('to'), plain.get('body')], ['p@acme.test', 'Hi Pat,'], 'a new message opens when the draft could not be saved');
});

test('board.html: feedback shows who wrote it with a Reply button, escapes it, and keeps names out of the saved copy', () => {
  const src = fs.readFileSync(path.join(BUILD, 'board.html'), 'utf8');
  const line = (start) => src.slice(src.indexOf(start), src.indexOf('\n', src.indexOf(start)));
  const fn = src.slice(src.indexOf('function fbComment('), src.indexOf('function showFeedback('));
  const { fbComment, fbNoNames } = new Function(line('const esc=') + line('const fbNoNames=') + fn + ';return {fbComment,fbNoNames}')();
  const c = { at: 't', overall: 5, text: 'Good <b>', name: '<i>Ann', email: 'a?bcc=x@y.com', key: 'k1', reply: { subject: 'S&T', text: 'Hi "Ann"' } };
  const html = fbComment(c);
  assert.match(html, /Good &lt;b&gt;[^]*&lt;i&gt;Ann/);
  assert.match(html, /data-fb-mail="k1" href="mailto:a%3Fbcc%3Dx%40y\.com\?subject=S%26T&amp;body=Hi%20%22Ann%22"/);
  assert.match(fbComment({ overall: 4, text: '', email: 'q@y.com', key: 'k2' }), /No comment/);
  assert.doesNotMatch(fbComment({ overall: 4, text: 'Fine', name: '' }), /Reply|mailto/);
  assert.deepEqual(fbNoNames({ ok: true, luncheons: [{ id: 'E', comments: [c] }] }), { ok: true, luncheons: [{ id: 'E', comments: [{ at: 't', overall: 5, text: 'Good <b>' }] }] });
  assert.doesNotMatch(JSON.stringify(fbNoNames({ luncheons: [], other: [{ id: 'topic-website', comments: [c] }] })), /Ann|bcc/);
  assert.doesNotMatch(fbComment({ overall: null, text: 'Fine' }), /\/5/);
});
