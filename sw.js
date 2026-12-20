// Generated from build/sw.template.js. Lets the cards open with no signal after the first visit.
const V = 'cards-b2fa05995f0b';
const CORE = ["./","index.html","board/","APWA_Northern_Nevada_QR.png","Sponsor_QR_NorthernBranch.png","Register_QR_NorthernBranch.png","assets/logo.png","assets/icon-180.png","assets/icon-board-180.png"];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
const put = (req, res) => { if (res && (res.ok || res.type === 'opaque')) { const c = res.clone(); caches.open(V).then(ca => ca.put(req, c)); } return res; };
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin === location.origin) {
    if (u.pathname.endsWith('.json')) {
      // Data files (the attendee list): newest when online, last saved copy when offline.
      e.respondWith(fetch(r).then(res => put(r, res)).catch(() => caches.match(r, { ignoreSearch: true })));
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
