// The board page's Certificates tab, with the page's own code and a stand-in for the Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'board.html'), 'utf8');
const EV = { id: 'EV2', name: 'December Luncheon', date: '2026-12-17', topic: 'Pavement', speaker: 'Jo Smith, PE', pdh: 1, location: 'Reno', fromSquare: false };
const person = (name, x = {}) => ({ row: 2, rowKey: 'EV2|' + name, name, email: name[0] + '@x.test', emailOk: true, pdh: 1, topic: 'Pavement', note: '', status: '', certId: '', pdf: '', problem: '', ...x });
const list = (people = [], waiting = [], x = {}) => ({ ok: true, ready: true, gmailAccount: 'chapter+x', event: EV, people, waiting,
  events: [{ id: 'EV2', name: EV.name, date: EV.date, checkedIn: 3, rows: people.length, made: 0, left: people.length }, { id: 'EV1', name: 'November Luncheon', date: '2026-11-19', checkedIn: 1, rows: 0, made: 0, left: 0 }], ...x });

function board(answers, { ck = '/api/board', yes = true } = {}) {
  const asked = [], confirms = [], v = { innerHTML: '' }, root = {};
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', JSON.stringify(ck))
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nTAB="certificates";this.t={showCertificates,certDo,certHtml,state:()=>CERT,leave(){TAB="stats"}};');
  const ctx = vm.createContext({
    location: { hash: '', protocol: 'https:', assign() {} }, history: { replaceState() {} }, navigator: {},
    document: { querySelector: (s) => (s === '#v' ? v : s === '#lk' ? {} : s === '#cert' ? root : null), querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 }, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval,
    confirm: (m) => { confirms.push(m); return yes; }, addEventListener() {}, removeEventListener() {},
    fetch: async (url, init) => {
      const b = JSON.parse(init.body);
      asked.push({ url, ...b });
      const a = answers(b, asked.length);
      if (a instanceof Error) throw a;
      return { status: a.status || 200, redirected: false, json: async () => a };
    },
  });
  vm.runInContext(js, ctx);
  return { t: ctx.t, asked, confirms, html: () => v.innerHTML, type: (id, value) => root.oninput({ target: { id, value } }), click: (target) => root.onclick({ target }), pick: (id, value) => root.onchange({ target: { id, value } }) };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test('opens on the newest luncheon with its details, and lists the people checked in', async () => {
  const b = board((q) => (q.do === 'prepare' ? list([person('Ann')]) : list([], [{ name: 'Ann', email: '' }, { name: '<Bo>', email: '' }])));
  await b.t.showCertificates();
  assert.deepEqual(b.asked.map((q) => [q.url, q.do, q.eventId]), [['/api/board/certificates', 'list', '']]);
  assert.match(b.html(), /<option value="EV2" selected>Dec 17, 2026 · December Luncheon · 3 checked in/);
  assert.match(b.html(), /id="ct-d-topic" value="Pavement"/);
  assert.match(b.html(), /List 2 people checked in/);
  assert.match(b.html(), /&lt;Bo&gt;/);
  assert.doesNotMatch(b.html(), /data-do="make"|data-do="add"/, 'people are listed before anything else');
  b.type('ct-d-topic', 'New topic');
  await b.t.certDo(b.t.state(), 'prepare');
  const { url, ...sent } = b.asked.at(-1);
  assert.deepEqual(sent, { eventId: 'EV2', do: 'prepare', topic: 'New topic', speaker: 'Jo Smith, PE', pdh: 1, date: '2026-12-17', location: 'Reno' });
  assert.match(b.html(), /Make 1 certificate</);
  b.pick('ct-ev', 'EV1');
  await settle();
  assert.deepEqual([b.asked.at(-1).do, b.asked.at(-1).eventId], ['list', 'EV1']);
});

test('people are grouped: missing emails and notes first, then ready, finished and left out', async () => {
  const b = board(() => list([person('Ready'), person('Nomail', { email: '', emailOk: false, note: 'add the email' }), person('Nohours', { problem: 'no PDH hours' }), person('Seat', { note: 'Seat bought by Al: confirm their name and email' }),
    person('Walk', { note: 'Walk-in' }), person('Done', { status: 'Gmail draft saved', certId: 'NN-1', pdf: 'https://drive.google.com/x' }), person('Off', { status: 'Skipped' })]));
  await b.t.showCertificates();
  const parts = b.html().split('<h2>').slice(1).map((p) => [/^[^<]+/.exec(p)[0], [...p.matchAll(/class="co">([^<]+)/g)].map((m) => m[1])]);
  assert.deepEqual(parts, [['Check these first', ['Nomail', 'Nohours', 'Seat']], ['Ready', ['Ready', 'Walk']], ['Finished', ['Done']], ['Left out', ['Off']]]);
  assert.match(b.html(), /No email<\/span>/);
  assert.match(b.html(), /Cannot be made: no PDH hours/);
  assert.match(b.html(), /Make 4 certificates/);
  assert.match(b.html(), /1 person has no usable email and will get a PDF only/);
  assert.match(b.html(), /authuser=chapter%2Bx#drafts/);
});

test('looks right: one press approves one person or the whole group; a row that cannot be made needs an edit', async () => {
  const b = board(() => list([person('Seat', { row: 3, note: 'confirm their email' }), person('Nomail', { row: 4, email: '', emailOk: false }), person('Nohours', { problem: 'no PDH hours' }), person('Seen', { email: '', emailOk: false, note: 'Walk-in, checked' })]));
  await b.t.showCertificates();
  const check = b.html().split('<h2>')[1];
  assert.deepEqual([...check.matchAll(/data-do="approve"[^>]*>([^<]+)/g)].map((m) => m[1]), ['Looks right', 'OK without email']);
  assert.match(b.html().split('<h2>')[2], /^Ready[\s\S]*>Seen</);
  assert.match(check, /All 2 look right/);
  assert.match(b.html(), />Seen<span class="ct-tag"> \(walk-in, checked\)<\/span><\/div><div class="mt ct-mail"><span class="badge-warn">No email<\/span><\/div><div class="b">/, 'beside the name, no extra line');
  await b.t.certDo(b.t.state(), 'approve', 0);
  assert.deepEqual([b.asked.at(-1).do, b.asked.at(-1).rows], ['approve', [{ row: 3, rowKey: 'EV2|Seat' }]]);
  await b.t.certDo(b.t.state(), 'approve-all');
  assert.match(b.confirms.at(-1), /1 person has no usable email/);
  assert.deepEqual(b.asked.at(-1).rows.map((r) => r.row), [3, 4]);
});

test('an archived luncheon offers Reopen, then the usual list, or Add when it had no certificates', async () => {
  let people = [person('Done', { status: 'Gmail draft saved' })], open = false;
  const b = board((q) => { if (q.do === 'reopen') open = true; return list(open ? people : [], [], { event: { ...EV, archived: !(open && people.length) } }); });
  await b.t.showCertificates();
  assert.match(b.html(), /This luncheon is archived[^]*data-do="reopen"/);
  assert.doesNotMatch(b.html(), /data-do="(prepare|make|add)"/);
  await b.t.certDo(b.t.state(), 'reopen');
  assert.equal(b.asked.at(-1).do, 'reopen');
  assert.match(b.html(), /data-do="redo"/);
  b.pick('ct-ev', 'EV1');
  await settle();
  people = []; 
  await b.t.certDo(b.t.state(), 'reopen');
  assert.match(b.html(), /<details data-open="add" open>[^]*data-do="add"/);
});

test('edit, leave out, put back, make again and add send the right person', async () => {
  const b = board(() => list([person('Ann', { row: 5 }), person('Off', { row: 6, status: 'Skipped' }), person('Done', { row: 7, status: 'Gmail draft saved' })]));
  await b.t.showCertificates();
  const st = b.t.state(), last = () => { const { url, eventId, ...q } = b.asked.at(-1); return q; };
  await b.t.certDo(st, 'edit', 0);
  assert.match(b.html(), /id="ct-e-name" value="Ann"/);
  b.type('ct-e-email', 'ann@new.test');
  await b.t.certDo(st, 'save', 0);
  assert.deepEqual(last(), { do: 'save', row: 5, rowKey: 'EV2|Ann', name: 'Ann', email: 'ann@new.test', topic: 'Pavement', pdh: 1 });
  assert.doesNotMatch(b.html(), /ct-e-name/);
  await b.t.certDo(st, 'skip', 0);
  assert.deepEqual(last(), { do: 'status', action: 'skip', row: 5, rowKey: 'EV2|Ann' });
  await b.t.certDo(st, 'unskip', 1);
  assert.deepEqual(last(), { do: 'status', action: 'unskip', row: 6, rowKey: 'EV2|Off' });
  await b.t.certDo(st, 'redo', 2);
  assert.match(b.confirms.at(-1), /again\? It keeps its number/);
  assert.equal(last().action, 'redo');
  b.type('ct-a-kind', 'presenter');
  await b.t.certDo(st, 'add');
  assert.deepEqual(last(), { do: 'add', kind: 'presenter', name: 'Jo Smith, PE', email: '', topic: 'Pavement', pdh: 1 });
});

test('a section stays open or closed when the list is redrawn', async () => {
  const b = board(() => list([person('Ann')]));
  await b.t.showCertificates();
  const click = (name, open) => b.click({ closest: (s) => (s === 'summary' ? { parentNode: { dataset: { open: name }, open } } : null) });
  assert.match(b.html(), /<details data-open="add"><summary>/);
  click('add', false);
  b.pick('ct-a-kind', 'walkin');
  assert.match(b.html(), /<details data-open="add" open>/);
  click('add', true);
  b.pick('ct-a-kind', 'walkin');
  assert.match(b.html(), /<details data-open="add"><summary>/);
});

test('a refused edit keeps what was typed and shows why', async () => {
  const b = board((q) => (q.do === 'save' ? { ok: false, status: 502, error: 'That email address looks wrong.' } : list([person('Ann')])));
  await b.t.showCertificates();
  await b.t.certDo(b.t.state(), 'edit', 0);
  b.type('ct-e-email', 'oops');
  await b.t.certDo(b.t.state(), 'save', 0);
  assert.match(b.html(), /data-do="cancel"[^]*?That email address looks wrong\./, 'next to Save');
  assert.equal(b.html().split('That email address looks wrong').length, 2, 'and only there');
  assert.match(b.html(), /id="ct-e-email" value="oops"/);
  await b.t.certDo(b.t.state(), 'make');
  assert.match(b.html(), /Save or cancel the person/);
  assert.equal(b.asked.some((q) => q.do === 'make'), false);
});

test('0 hours are sent as 0, a blank as blank, and Make says how many show 0', async () => {
  const b = board(() => list([person('Ann', { pdh: 0 })]));
  await b.t.showCertificates();
  assert.match(b.html(), /0 PDH/);
  await b.t.certDo(b.t.state(), 'edit', 0);
  assert.match(b.html(), /id="ct-e-pdh" value="0"/);
  await b.t.certDo(b.t.state(), 'save', 0);
  assert.equal(b.asked.at(-1).pdh, 0);
  await b.t.certDo(b.t.state(), 'edit', 0);
  b.type('ct-e-pdh', '');
  await b.t.certDo(b.t.state(), 'save', 0);
  assert.equal(b.asked.at(-1).pdh, '');
  await b.t.certDo(b.t.state(), 'make');
  assert.match(b.confirms.at(-1), /1 shows 0 PDH hours/);
});

test('make: batches with progress until none are left; unsaved details are not ignored', async () => {
  const people = ['A', 'B', 'C', 'D', 'E'].map((n) => person(n));
  let left = 5, seen = [];
  const b = board((q) => {
    if (q.do !== 'make') return list(people);
    seen.push(/Made (\d+) of 5/.exec(b.html())?.[1]);
    const made = Math.min(3, left);
    left -= made;
    return list(people, [], { made, drafted: made, left, problems: [] });
  });
  await b.t.showCertificates();
  b.type('ct-d-topic', 'Changed');
  await b.t.certDo(b.t.state(), 'make');
  assert.match(b.html(), /Save the luncheon details first/);
  b.type('ct-d-topic', 'Pavement');
  await b.t.certDo(b.t.state(), 'make');
  assert.deepEqual(seen, ['0', '3']);
  assert.match(b.html(), /Made 5 certificates and saved 5 Gmail drafts\./);
  assert.match(b.confirms[0], /^Make 5 certificates\?.*Nothing is sent/);
});

test('make stops when a batch makes nothing, on an error, when asked, and when the tab is left', async () => {
  const people = ['A', 'B', 'C', 'D'].map((n) => person(n));
  const run = async (make, opts) => {
    const b = board((q, n) => (q.do === 'make' ? make(b, b.asked.filter((x) => x.do === 'make').length) : list(people)), opts);
    await b.t.showCertificates();
    await b.t.certDo(b.t.state(), 'make');
    return { b, makes: b.asked.filter((q) => q.do === 'make').length };
  };
  let r = await run((b, n) => list(people, [], { made: n === 1 ? 3 : 0, drafted: 0, left: 1, problems: ['D: Drive is busy'] }));
  assert.equal(r.makes, 2);
  assert.match(r.b.html(), /Made 3 certificates[^<]*1 still to do/);
  assert.match(r.b.html(), /Not made: D: Drive is busy/);
  r = await run((b, n) => (n === 1 ? list(people, [], { made: 3, drafted: 3, left: 1 }) : new TypeError('Failed to fetch')));
  assert.match(r.b.html(), /No answer from the server.*Nothing is made twice/);
  r = await run((b) => { b.t.certDo(b.t.state(), 'stop'); return list(people, [], { made: 3, drafted: 3, left: 1 }); });
  assert.equal(r.makes, 1);
  r = await run((b) => { b.t.leave(); return list(people, [], { made: 3, drafted: 3, left: 1 }); });
  assert.equal(r.makes, 1);
  r = await run(() => list(people), { yes: false });
  assert.equal(r.makes, 0);
});

test('a lost sign-in, an unreachable script, no check-ins and the old passphrase mode each say what to do', async () => {
  let b = board(() => ({ status: 401 }));
  await b.t.showCertificates();
  assert.match(b.html(), /Your sign-in has expired/);
  b = board(() => ({ ok: false, status: 502, error: 'It needs its latest update.' }));
  await b.t.showCertificates();
  assert.match(b.html(), /It needs its latest update\.[\s\S]*Try again/);
  b = board(() => ({ ok: true, ready: true, events: [] }));
  await b.t.showCertificates();
  assert.match(b.html(), /No one is checked in for a luncheon yet/);
  b = board(() => ({}), { ck: 'https://script.google.com/macros/s/x/exec' });
  await b.t.showCertificates();
  assert.match(b.html(), /APWA PDH/);
  assert.equal(b.asked.length, 0);
});
