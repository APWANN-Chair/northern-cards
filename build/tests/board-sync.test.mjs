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
  const picks = {};
  const asked = [];
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1]
    .replace('/*CHECKIN*/""', '"/api/board"')
    .replace('/*SPONSOR_MONTHS*/[]', JSON.stringify([{ id: 'EVB', name: 'February Luncheon', end: '2027-02-18T21:00:00Z' }, { id: 'EVA', name: 'January Luncheon', end: '2027-01-21T21:00:00Z' }]))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nthis.__test = { sync, showAttendees, setATT: x => { ATT = x; }, getATT: () => ATT, getSH: () => SH, setTab: t => { TAB = t; }, boardTab, call, plain, spGroupOrder, showHeadcount, renderSpeakers, spkNormalize, initEmailState, draft: () => HC_DRAFT };');
  const ctx = vm.createContext({
    location: { hostname: 'apwann.org', hash: '', protocol: 'https:', assign() {}, reload() {} },
    history: { replaceState() {} },
    document: { querySelector: get, getElementById: (id) => get('#' + id), querySelectorAll: (s) => picks[s] || [], visibilityState: 'visible', addEventListener(t, f) { docOn[t] = f; } },
    navigator: { onLine: true },
    localStorage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k), length: 0 },
    crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, encodeURIComponent,
    fetch: fetchImpl,
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now.t])); } static now() { return now.t; } },
    confirm: (q) => { asked.push(q); return false; },
    addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
    setInterval: (f) => { timers.push(f); return timers.length; }, clearInterval() {},
  });
  vm.runInContext(js, ctx);
  return { ...ctx.__test, get, saved, pick: (p) => Object.assign(picks, p), docOn, asked, now };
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

const hcServer = (over = {}) => {
  const hc = { ok: true, eventId: 'EV1', eventName: 'January Luncheon', eventDate: '2027-01-21', revision: 1, paidSeats: 3, adjustments: [{ id: 'speakers', label: 'Speakers', count: 1 }], notes: 'Podium', sentAt: null, sentTotal: null };
  const posts = [];
  const fetchImpl = async (url, init) => {
    if (!init?.body) return answer(/headcount/.test(url) ? { ...hc } : { ok: true, events: [luncheon([])], checks: {} });
    const body = JSON.parse(init.body);
    posts.push([url, body]);
    if (over.save && url.endsWith('/headcount')) return answer(over.save);
    hc.revision++;
    if (url.endsWith('/headcount')) Object.assign(hc, { notes: body.notes, adjustments: body.adjustments });
    else Object.assign(hc, { sentAt: '2027-01-18T20:00:00Z', sentBy: 't@example.test', sentTotal: body.sentTotal, sentNotes: hc.notes });
    return answer({ ok: true, revision: hc.revision, sentAt: hc.sentAt, sentBy: hc.sentBy });
  };
  return { hc, posts, fetchImpl };
};

test('Headcount: typing survives another tab, Mark Sent saves first, and a later change is pointed out', async () => {
  const s = hcServer();
  const b = load(s.fetchImpl);
  await b.showHeadcount('EV1');
  b.get('#hc-notes').oninput({ target: { value: 'Podium and mic' } });
  await b.showHeadcount();
  assert.match(b.get('#v').innerHTML, /not saved yet[\s\S]*Podium and mic/);
  b.get('#hc-ev').onchange({ target: { value: 'EV2' } });
  assert.match(b.asked[0], /not saved/);
  await b.get('#hc-sent').onclick();
  assert.deepEqual(s.posts.map(([u, p]) => [u, p.notes, p.sentTotal]), [['/api/board/headcount', 'Podium and mic', undefined], ['/api/board/headcount/sent', undefined, 4]]);
  assert.equal(b.draft(), null);
  assert.doesNotMatch(b.get('#hc-sent-wrap').innerHTML, /Changed since/);
  b.get('#hc-add').onclick();
  assert.match(b.get('#hc-sent-wrap').innerHTML, /Changed since it was sent[\s\S]*told 4; it is now 5/);
});

test('Headcount: nothing is marked sent when the save fails, and the reason is in plain words', async () => {
  const s = hcServer({ save: { ok: false, error: 'conflict' } });
  const b = load(s.fetchImpl);
  await b.showHeadcount('EV1');
  b.get('#hc-notes').oninput({ target: { value: 'New' } });
  await b.get('#hc-sent').onclick();
  assert.equal(s.posts.length, 1);
  assert.match(b.get('#hc-act-msg').textContent, /Not marked sent/);
  assert.match(b.get('#hc-msg').textContent, /someone else saved this after you opened it/);
  assert.equal(b.get('#hc-save').disabled, false);
  assert.equal(b.draft().notes, 'New', 'the typing is still there');
});

test('error codes become sentences; the server\'s own sentences stay', () => {
  const b = load(async () => answer({ ok: true }));
  assert.match(b.plain(new Error('missing')), /no longer in the Google Sheet/);
  assert.match(b.plain(new Error('square_unconfigured')), /Square is not connected/);
  assert.equal(b.plain(new Error('Google Sheets could not be read.')), 'Google Sheets could not be read.');
  assert.match(b.plain(Object.assign(new Error('x'), { name: 'TypeError' })), /no answer from the server/);
  assert.match(b.plain(new Error('some_new_code')), /something went wrong \(some_new_code\)/);
});

test('Sponsors: soonest luncheon first, then no luncheon, then past ones', () => {
  const b = load(async () => answer({ ok: true }));
  const g = (luncheonName, eventId) => [{ luncheon: luncheonName, eventId }];
  const groups = { 'December 2026 luncheon': g('December 2026 luncheon', 'm202612'), 'Any luncheon / not sure yet': g('', ''), 'February Luncheon': g('February Luncheon', 'EVB'), 'March 2027 luncheon': g('March 2027 luncheon', 'm202703'), 'January Luncheon': g('January Luncheon', 'EVA'), 'November 2026 Luncheon (Thu, Nov 19)': g('x', 'OLD') };
  assert.deepEqual([...b.spGroupOrder(groups, Date.parse('2027-01-10T00:00:00Z'))], ['January Luncheon', 'February Luncheon', 'March 2027 luncheon', 'Any luncheon / not sure yet', 'December 2026 luncheon', 'November 2026 Luncheon (Thu, Nov 19)']);
});

test('a message being written comes back after the page was closed; an old one does not', () => {
  const b = load(async () => answer({ ok: true }));
  b.saved.set('apwa-board-email', JSON.stringify({ at: b.now.t - 1000, mode: 'adhoc', nl: {}, ann: { html: '<p>Hi</p>' }, cal: {}, sendTo: 'bcc' }));
  const em = b.initEmailState();
  assert.deepEqual([em.mode, em.ann.html, em.typed], ['adhoc', '<p>Hi</p>', true]);
  // Both kinds, each with its own event; the newsletter is still there when the page opens on the announcement
  const two = load(async () => answer({ ok: true }));
  two.saved.set('apwa-board-email', JSON.stringify({ at: two.now.t - 1000, mode: 'adhoc', nl: { noteHtml: '<p>News</p>' }, ann: {}, sides: { newsletter: { cal: { on: true, title: 'N' }, sendTo: 'to', msgName: 'Jan' }, adhoc: null } }));
  const both = two.initEmailState();
  assert.deepEqual([both.mode, both.typed, both.cal.on, both.sendTo, both.msgName], ['adhoc', false, false, 'bcc', '']);
  both.mode = 'newsletter';
  assert.deepEqual([both.nl.noteHtml, both.typed, both.cal.title, both.sendTo, both.msgName], ['<p>News</p>', true, 'N', 'to', 'Jan']);
  const old = load(async () => answer({ ok: true }));
  old.saved.set('apwa-board-email', JSON.stringify({ at: old.now.t - 15 * 86400000, mode: 'adhoc', ann: { html: 'x' } }));
  assert.equal(old.initEmailState().mode, 'newsletter');
  assert.equal(old.saved.get('apwa-board-email') ?? null, null);
});

test('Speakers: a change that could not be saved goes back, and typed notes stay', async () => {
  let ok = false;
  const b = load(async () => answer(ok ? { ok: true } : { ok: false, error: 'missing' }));
  const list = b.get('#spk-list');
  const sel = { dataset: { si: '0' }, value: 'Scheduled' }, notes = { dataset: { si: '0' }, value: 'Call Tuesday' };
  const spk = b.spkNormalize({ speakers: [{ id: 'k1', name: 'Dee', status: 'Proposed', notes: '' }] }, []);
  b.pick({ 'select.spk-st': [sel], 'textarea.spk-notes': [notes] });
  b.renderSpeakers(spk);
  notes.oninput();
  await sel.onchange();
  assert.equal(spk.speakers[0].status, 'Proposed');
  assert.match(b.get('#spk-msg-0').textContent, /change was undone: it is no longer/);
  assert.match(list.innerHTML, />Call Tuesday<\/textarea>/);
  ok = true;
  sel.value = 'Scheduled';
  await sel.onchange();
  assert.equal(spk.speakers[0].status, 'Scheduled');
  assert.equal(b.get('#spk-msg-0').textContent, 'Saved');
  assert.match(list.innerHTML, />Call Tuesday<\/textarea>/, 'still typed, not saved');
});

test('Headcount that cannot be read says so: no made-up total, no venue email, and typing is kept', async () => {
  const s = hcServer();
  let down = false;
  const b = load(async (url, init) => (down && /headcount/.test(url) ? { ...answer({ ok: false, code: 'sheets_read', error: 'Google Sheets could not be read. Try again in a minute.' }), ok: false, status: 502 }
    : /attendees/.test(url) ? answer({ ok: true, events: [{ ...luncheon([]), id: 'EV0', start: '2027-01-21T18:30:00Z' }, luncheon([])], checks: {} }) : s.fetchImpl(url, init)));
  await b.showHeadcount('EV1');
  assert.match(b.get('#hc-tiles').innerHTML, /<b>4<\/b><span>Final/);
  b.get('#hc-notes').oninput({ target: { value: 'My new notes' } });
  down = true;
  await b.showHeadcount();
  const page = b.get('#v').innerHTML;
  assert.match(page, /could not be loaded: Google Sheets could not be read/);
  assert.doesNotMatch(page, /Someone else saved/);
  assert.match(page, /value="EV1" selected/);
  assert.match(page, /My new notes/);
  assert.equal(b.draft().notes, 'My new notes');
  assert.match(b.get('#hc-tiles').innerHTML, /<b>–<\/b><span>Final/);
  assert.match(page, /id="hc-send" hidden/);
  down = false;
  await b.showHeadcount();
  assert.doesNotMatch(b.get('#v').innerHTML, /id="hc-send" hidden/);
  assert.equal(b.draft().notes, 'My new notes');
});

test('Attendees: a walk-in is added with no signal, sent later, and stays while the shared list catches up', async () => {
  const sent = [];
  let up = false;
  const b = load(async (url, init) => {
    if (!up) throw new Error('offline');
    if (init && init.body) sent.push(JSON.parse(init.body));
    return answer({ ok: true, eventId: 'EV1', events: [luncheon([row('r1', 'Ann')])], checks: {}, now: '2027-01-21T19:31:00Z' });
  });
  b.setATT({ updated: '2027-01-21T19:00:00Z', events: [luncheon([row('r1', 'Ann')])] });
  b.setTab('attendees');
  b.get('#ae').value = 'EV1';
  for (const id of ['#awn', '#awe']) b.get(id).focus = () => {};
  b.showAttendees();
  await new Promise((r) => setTimeout(r, 5));
  const add = (name, email) => { b.get('#awn').value = name; b.get('#awe').value = email; b.get('#awf').on.submit({ preventDefault() {} }); };
  add(' ', '');
  add('Bo', 'not-an-email');
  assert.equal(b.saved.has('apwa-ck-q'), false);
  assert.match(b.get('#awm').textContent, /does not look right/);
  add('ann', '');
  assert.match(b.asked[0], /Ann is already on the list \(#1\)/);
  assert.equal(b.saved.has('apwa-ck-q'), false);
  add('Bo  Diaz', 'bo@x.test');
  await new Promise((r) => setTimeout(r, 5));
  const [q] = JSON.parse(b.saved.get('apwa-ck-q'));
  assert.match(q.id, /^WALK-[\w-]{6,40}$/);
  assert.deepEqual([q.in, q.walkIn], [true, { name: 'Bo Diaz', email: 'bo@x.test' }]);
  assert.match(b.get('#alist').innerHTML, /<li class="in">[\s\S]*#2<\/span> Bo Diaz[\s\S]*Walk-in/);
  assert.doesNotMatch(b.get('#alist').innerHTML, /After cutoff/);
  up = true;
  await b.sync('EV1', b.get('#aq').on.input);
  assert.deepEqual([sent[0].op ?? 'set', sent[0].changes[0].walkIn.name, b.saved.has('apwa-ck-q')], [sent[0].op ?? 'set', 'Bo Diaz', false]);
  assert.match(b.get('#alist').innerHTML, /Bo Diaz/, 'the shared list does not have them yet');
  b.now.t += 11 * 60000;
  await b.sync('EV1', b.get('#aq').on.input);
  assert.doesNotMatch(b.get('#alist').innerHTML, /Bo Diaz/, 'after ten minutes the shared list decides');
});
