import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../board.html', import.meta.url), 'utf8');

function load({ status, post, confirmed = true, search = '' }) {
  const els = new Map();
  const el = (k) => { if (!els.has(k)) els.set(k, { innerHTML: '', textContent: '', className: '', value: '', style: {}, dataset: {} }); return els.get(k); };
  const btn = { dataset: { pli: '0' }, onclick: null, disabled: false };
  const pageBtn = { dataset: { ppg: '0' }, onclick: null };
  const calls = [], opened = [], asked = [], replaced = [];
  const reply = (body) => ({ ok: true, status: 200, redirected: false, json: async () => body });
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { showPromo };');
  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', pathname: '/board/', hash: '#promo', search, protocol: 'https:' },
    history: { replaceState: (...a) => replaced.push(a[2]) },
    document: {
      querySelector: el, getElementById: (id) => el('#' + id),
      querySelectorAll: (s) => (s === 'button[data-pli]' ? [btn] : s === 'button[data-ppg]' ? [pageBtn] : []),
      createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    window: { open: (u) => opened.push(u) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 },
    confirm: (t) => { asked.push(t); return confirmed; },
    fetch: async (url, init) => {
      calls.push({ url, body: init?.body && JSON.parse(init.body) });
      if (url === '/api/board/linkedin') return reply({ ok: true, ...status });
      if (url === '/api/board/linkedin/post') { if (post instanceof Error) throw post; return reply(post); }
      return reply({ ok: true, promo: { items: [{ id: 'l1', kind: 'luncheon', title: 'Jan Luncheon', caption: 'Join us!', files: { square: 'https://apwann.org/social/a-square.png' } }] } });
    },
    addEventListener() {}, removeEventListener() {},
    crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, URLSearchParams, encodeURIComponent, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(js, ctx);
  const html = () => [...els.values()].map((e) => e.innerHTML).join('');
  return { show: ctx.__test.showPromo, btn, pageBtn, el, calls, opened, asked, replaced, html, posts: () => calls.filter((c) => c.url.endsWith('/post')) };
}
const connected = { configured: true, connected: true, name: 'Pat Chair', expiresAt: Date.parse('2027-02-20T20:00:00Z') };

test('Promo: a connected officer confirms, then the picture and edited caption are posted once', async () => {
  const b = load({ status: connected, post: { ok: true, url: 'https://www.linkedin.com/feed/update/urn:li:share:7/' }, search: '?linkedin=connected' });
  await b.show();
  assert.match(b.html(), /LinkedIn is connected\.[\s\S]*Pat Chair[\s\S]*February 20[\s\S]*Post to my own LinkedIn now/);
  assert.deepEqual(b.replaced, ['/board/#promo']);
  assert.equal(b.posts().length, 0, 'showing the tab posts nothing');
  b.el('#pcap-0').value = 'Edited caption';
  await b.btn.onclick();
  assert.match(b.asked[0], /Pat Chair/);
  assert.deepEqual(b.posts().map((c) => c.body), [{ picture: 'https://apwann.org/social/a-square.png', caption: 'Edited caption', title: 'Jan Luncheon' }]);
  assert.match(b.el('#pmsg-0').innerHTML, /urn:li:share:7/);
  assert.equal(b.btn.disabled, true);
  assert.equal(b.opened.length, 0);
});

test('Promo: saying no posts nothing; a refusal can be retried; a lost answer cannot', async () => {
  const no = load({ status: connected, confirmed: false });
  await no.show(); await no.btn.onclick();
  assert.equal(no.posts().length, 0);

  const refused = load({ status: connected, post: { ok: false, error: 'linkedin_connect' } });
  await refused.show(); await refused.btn.onclick();
  assert.match(refused.el('#pmsg-0').textContent, /connect again/);
  assert.equal(refused.btn.disabled, false);

  const lost = load({ status: connected, post: new Error('network') });
  await lost.show(); await lost.btn.onclick();
  assert.match(lost.el('#pmsg-0').textContent, /before posting again/);
  assert.equal(lost.btn.disabled, true);
});

test('Promo: without a connection the photo steps still work, and Connect shows only when LinkedIn is set up', async () => {
  const off = load({ status: { configured: false, connected: false } });
  await off.show(); await off.btn.onclick();
  assert.doesNotMatch(off.html(), /Connect my LinkedIn/);
  assert.equal(off.opened[0], 'https://www.linkedin.com/feed/');

  const ready = load({ status: { configured: true, connected: false } });
  await ready.show();
  assert.match(ready.html(), /href="\/api\/board\/linkedin\/connect"/);
});

test('Promo: Post as APWA Northern Nevada opens the Page and never posts to the officer\'s own profile', async () => {
  const b = load({ status: connected });
  await b.show(); b.pageBtn.onclick();
  assert.deepEqual(b.opened, ['https://www.linkedin.com/company/144316173/admin/dashboard/']);
  assert.match(b.el('#pmsg-0').textContent, /on the Page[\s\S]*a-square\.png/);
  assert.equal(b.posts().length, 0);
});
