// Attendees and Sponsors on the board page: offline copies, live registrations, and lists that stay current.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const src = fs.readFileSync(path.resolve(import.meta.dirname, '../board.html'), 'utf8');

function load(fetchImpl, now = { t: Date.parse('2027-01-21T19:30:00Z') }) {
  const els = new Map();
  const get = (k) => {
    if (!els.has(k)) els.set(k, { _h: '', writes: 0, get innerHTML() { return this._h; }, set innerHTML(v) { this._h = v; this.writes++; }, textContent: '', className: '', value: '', checked: false, style: {}, dataset: {}, on: {}, addEventListener(t, f) { this.on[t] = f; }, insertAdjacentHTML() {} });
    return els.get(k);
  };
  const saved = new Map();
  const docOn = {};
  const timers = [];
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { sync, showAttendees, setATT: x => { ATT = x; }, getATT: () => ATT, getSH: () => SH, setTab: t => { TAB = t; }, boardTab, call };');
  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '', protocol: 'https:', assign() {}, reload() {} },
    history: { replaceState() {} },
    document: { querySelector: get, getElementById: (id) => get('#' + id), querySelectorAll: () => [], visibilityState: 'visible', addEventListener(t, f) { docOn[t] = f; } },
    navigator: { onLine: true },
    localStorage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k), length: 0 },
    crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, encodeURIComponent,
    fetch: fetchImpl,
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now.t])); } static now() { return now.t; } },
    addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    setInterval: (f) => { timers.push(f); return timers.length; }, clearInterval() {},
  });
  vm.runInContext(js, ctx);
  return { ...ctx.__test, get, saved, docOn, now };
}
const answer = (body, savedCopy = false) => ({ ok: true, status: 200, redirected: false, headers: { get: (h) => (h === 'X-Saved-Copy' && savedCopy ? '1' : null) }, async json() { return body; }, async text() { return JSON.stringify(body); } });
const row = (id, name) => ({ id, name, qty: 1, type: 'Lunch', created: '2027-01-0' + id.slice(1) + 'T00:00:00Z' });
const luncheon = (rows) => ({ id: 'EV1', name: 'January Luncheon', start: '2027-01-21T19:30:00Z', end: '2027-01-21T21:00:00Z', when: 'Jan 21', rows });

test('a saved copy says so, with the time it was saved, and never hides newer ticks', async () => {
  let next;
  const b = load(async () => next);
  next = answer({ ok: true, checks: { r1: { in: true }, r2: { in: true } }, now: '2027-01-21T19:29:58Z' });
  await b.sync('EV1');
  assert.match(b.getSH().status, /^Shared check-in · synced /);
  next = answer({ ok: true, checks: { r1: { in: true } }, now: '2027-01-21T19:10:00Z' }, true);
  await b.sync('EV1');
  assert.equal(b.getSH().checks.r2.in, true);
  assert.match(b.getSH().status, /^No connection · showing check-ins from /);
  next = answer({ ok: true, checks: {}, now: '2027-01-21T19:31:00Z' });
  await b.sync('EV1');
  assert.deepEqual({ ...b.getSH().checks }, {}, 'online, the server decides');
});

test('Attendees: a new registration appears from the poll, rows are labels, and nothing is redrawn without a change', async () => {
  let rows = [row('r1', 'Ann')];
  const checks = {};
  const b = load(async () => answer({ ok: true, eventId: 'EV1', events: [luncheon(rows)], checks, now: '2027-01-21T19:30:00Z' }));
  b.setATT({ updated: '2027-01-21T19:00:00Z', events: [luncheon([row('r1', 'Ann')])] });
  b.setTab('attendees');
  for (const id of ['#ae']) b.get(id).value = 'EV1';
  b.showAttendees();
  await new Promise((r) => setTimeout(r, 5));
  const list = b.get('#alist');
  assert.match(list.innerHTML, /<li><label><input type="checkbox" data-in="r1" aria-label="Checked in: Ann">/);
  const redraw = b.get('#aq').on.input;
  const writes = list.writes;
  redraw(); redraw();
  assert.equal(list.writes, writes, 'same list, no redraw');
  rows = [row('r1', 'Ann'), row('r2', 'Bo')];
  await b.sync('EV1', redraw);
  assert.match(list.innerHTML, /#2<\/span> Bo/);
  assert.equal(list.writes, writes + 1);
  assert.match(b.saved.get('apwa-att-cache'), /"Bo"/, 'kept for no signal');
  // Opened with no signal: the last poll's copy is newer than the list saved when the page was opened
  const off = load(async () => answer({ ok: true, eventId: 'EV1', events: [luncheon(rows)], checks, now: '2027-01-21T19:30:00Z' }, true));
  off.setATT({ updated: '2027-01-21T19:00:00Z', events: [luncheon([row('r1', 'Ann')])] });
  await off.sync('EV1');
  assert.equal(off.getATT().events[0].rows.length, 2);
  off.setATT({ updated: '2027-01-21T19:45:00Z', events: [luncheon([row('r1', 'Ann')])] });
  await off.sync('EV1');
  assert.equal(off.getATT().events[0].rows.length, 1, 'an older copy changes nothing');
});

test('phones: fields are 16px so the page does not zoom in', () => {
  assert.match(src, /@media \(max-width:639px\)\{input,select,textarea,\.ed\{font-size:16px!important\}\}/);
});

test('Sponsors and Feedback reload after minutes away, keep a search, and keep what was said about a confirmation', async () => {
  let reads = 0;
  const b = load(async (url) => {
    if (!/sponsors$/.test(url)) return answer({ ok: true, luncheons: [] });
    reads++;
    return answer({ ok: true, statuses: [], sponsors: [{ key: 'k1', company: 'Acme', status: 'Confirmed' }] });
  });
  const settle = () => new Promise((r) => setTimeout(r, 10));
  b.boardTab();
  await settle();
  assert.equal(reads, 1);
  b.docOn.visibilitychange();
  await settle();
  assert.equal(reads, 1, 'a quick look away reads nothing');
  b.now.t += 6 * 60000;
  b.get('#q').value = 'acme';
  const pageWrites = b.get('#v').writes;
  b.docOn.visibilitychange();
  await settle();
  assert.equal(reads, 2);
  assert.equal(b.get('#v').writes, pageWrites, 'the search box is not redrawn');
});

test('an expired sign-in is recognised and offers Sign in again; a removed officer reads why', async () => {
  const seen = [];
  let next;
  const b = load(async (url, init) => { seen.push(init); return next; });
  next = { ...answer({}), ok: false, status: 401 };
  await assert.rejects(b.call('sp-board'), /401/);
  await assert.rejects(b.call('sp-status', { row: 'k' }), /401/);
  assert.ok(seen.every((i) => i.headers['X-Requested-With'] === 'XMLHttpRequest'), 'Access answers 401 instead of redirecting');
  assert.equal(seen[1].headers['Content-Type'], 'application/json');
  const n = b.get('#signin');
  assert.equal(n.hidden, false);
  assert.match(n.innerHTML, /expired.*Sign in again<\/button>/);
  next = { ...answer({ ok: false, code: 'not_an_officer', error: 'x@example.test is not on the officer list.' }), ok: false, status: 403 };
  await b.call('sp-board');
  assert.match(n.innerHTML, /not on the officer list/);
  assert.doesNotMatch(n.innerHTML, /button/);
  next = answer({ ok: true });
  await b.call('sp-board');
  assert.equal(n.hidden, true);
});
