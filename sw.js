// Generated from build/sw.template.js. Lets the cards open with no signal after the first visit.
const V = 'cards-8d6e5915efbe';
const CORE = ["./","index.html","APWA_Northern_Nevada_QR.png","Sponsor_QR_NorthernBranch.png","Register_QR_NorthernBranch.png","assets/logo.png","assets/icon-180.png","assets/icon-board-180.png","assets/officers/randall-rice.png","contacts/randall-rice.vcf","contacts/kelly-dustin.vcf","contacts/rachel-cave.vcf","contacts/mike-wilhelm.vcf","contacts/frankie-vigil.vcf","contacts/michon-reede.vcf","contacts/tanner-richardson.vcf","contacts/launie-mcroberts.vcf"];
// Of the board data, only the attendee list and sponsors are kept for no signal; the rest names people and needs one.
const isUncacheable = p => /^\/(?:api\/(?:public|webhooks)|cdn-cgi)(?:\/|$)/.test(p) || /^\/api\/board\/(?!(?:attendees|sponsors)$)/.test(p);
const isBoardData = p => p.endsWith('.json') || p === '/api/board' || p.startsWith('/api/board/');
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(V).then(async c => {
      await c.addAll(CORE);
      try {
        const boardUrl = new URL('board/', self.registration.scope).href;
        const res = await fetch(boardUrl);
        if (res && res.ok && !res.redirected && res.type !== 'opaque') await c.put(boardUrl, res);
      } catch (_) {}
    }).then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const put = (req, res) => {
  if (!res || res.redirected) return res;
  const u = new URL(typeof req === 'string' ? req : req.url, location.origin);
  const sameOrigin = u.origin === location.origin;
  if (sameOrigin) {
    if (isUncacheable(u.pathname) || !res.ok || res.type === 'opaque') return res;
    if (isBoardData(u.pathname)) {
      const ct = (res.headers && res.headers.get && res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return res;
    }
  } else if (!res.ok && res.type !== 'opaque') {
    return res;
  }
  const c = res.clone();
  caches.open(V).then(ca => ca.put(req, c));
  return res;
};
self.addEventListener('message', event => {
  if (event.data?.type !== 'WIPE_BOARD_CACHE') return;
  const work = caches.open(V).then(async ca => {
    const keys = await ca.keys();
    await Promise.all(keys.filter(req => {
      const p = new URL(req.url, location.origin).pathname;
      return p === '/api/board' || p.startsWith('/api/board/') || p.endsWith('/attendees.enc.json') || p === 'attendees.enc.json';
    }).map(req => ca.delete(req)));
    event.ports?.[0]?.postMessage({ ok: true });
  });
  if (typeof event.waitUntil === 'function') event.waitUntil(work);
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin === location.origin) {
    if (isUncacheable(u.pathname)) return;
    if (isBoardData(u.pathname)) {
      // Data files (the attendee list and board API): newest when online, last saved copy when offline.
      // The same address first: the check-in poll for one luncheon is newer than the list saved when the page opened.
      // Marked, so the page can say it is a saved copy.
      e.respondWith(fetch(r).then(res => put(r, res)).catch(async () => {
        const m = await caches.match(r) || await caches.match(r, { ignoreSearch: true });
        return m && new Response(m.body, { status: 200, headers: { 'Content-Type': 'application/json', 'X-Saved-Copy': '1' } });
      }));
      return;
    }
    if (r.mode === 'navigate' || u.pathname.endsWith('/') || u.pathname.endsWith('.html')) {
      // Newest page when online; the saved page when the network is gone or slower than 3 s.
      // Only the cards page itself falls back to the saved index.html; board/ is saved at install; another subpage (/join/ ...) not saved waits for the network.
      const root = new URL(self.registration.scope).pathname;
      const isRoot = u.pathname === root || u.pathname === root + 'index.html';
      const saved = () => caches.match(r, { ignoreSearch: true }).then(m => m || (isRoot ? caches.match('index.html') : undefined));
      e.respondWith(new Promise(resolve => {
        let done = false;
        const finish = res => { if (!done && res) { done = true; resolve(res); } };
        setTimeout(() => saved().then(finish), 3000);
        fetch(r).then(res => finish(put(r, res)))
          .catch(() => saved().then(m => finish(m || Response.error())));
      }));
      return;
    }
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => put(r, res))));
    return;
  }
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => put(r, res))));
  }
});
