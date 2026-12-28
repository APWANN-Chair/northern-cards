// Board meeting agendas: build/agenda.gs against a small stand-in for Google Docs, and the board page's Agenda tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { FakeSpreadsheet, makeServices, loadGs, gsConst } from './fakes.mjs';
import { FakeDoc, TYPE, JANUARY } from './agenda-doc.mjs';
import { dutyDates } from '../../worker/src/agenda.js';

function world({ start = JANUARY, name = '2027-01-07 APWA NN Agenda', breakCopy = false } = {}) {
  const props = { DRAFT_API_KEY: 'k' }, s = makeServices(new FakeSpreadsheet({}), { props }), docs = {}, trashed = [];
  const folder = { files: [], getFilesByType: (t) => { assert.equal(t, 'application/vnd.google-apps.document'); let i = 0; return { hasNext: () => i < folder.files.length, next: () => folder.files[i++] }; } };
  const add = (title, spec) => {
    const id = 'doc' + (folder.files.length + 1), doc = new FakeDoc(spec);
    docs[id] = doc;
    const f = { getId: () => id, getName: () => title, getUrl: () => 'https://docs.google.com/document/d/' + id + '/edit', setTrashed: () => { trashed.push(title); folder.files = folder.files.filter((x) => x !== f); },
      makeCopy: (n, to) => { assert.equal(to, folder); const c = add(n, doc.spec()); if (breakCopy) docs[c.getId()].getBody = () => { throw new Error('Docs is busy'); }; return c; } };
    folder.files.push(f);
    return f;
  };
  if (start) add(name, start);
  s.g.DriveApp = { getFolderById: (id) => { assert.equal(id, gsConst('agenda.gs', 'AGENDAS_FOLDER_ID')); return folder; }, getFileById: (id) => folder.files.find((f) => f.getId() === id) };
  s.g.DocumentApp = { ElementType: TYPE, HorizontalAlignment: { CENTER: 'center' }, openById: (id) => docs[id] };
  const gs = loadGs(['checkin.gs', 'agenda.gs'], s.g);
  const post = (op, x = {}) => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ op: 'agenda-' + op, key: 'k', ...x }) } }).s);
  return { post, docs, folder, trashed };
}
const row = (month, x = {}) => ({ month, sure: false, name: '', company: '', topic: '', inquiry: false, contact: '', sponsor: '', ...x });
const JAN = { month: 'January 2027', date: '2027-01-21', label: 'January 21' }, FEB = { month: 'February 2027', date: '2027-02-18', label: 'February 18' }, MAR = { month: 'March 2027', date: '2027-03-18', label: 'March 18' };
const plan = (x = {}) => ({
  title: 'February 2027', day: 'Thursday, February 4, 2027', next: 'March 4, 2027', time: '12:00–1:00 PM', place: '', open: 'JUB (Mo)',
  duties: dutyDates({ meeting: '2027-02-04', luncheon: '2027-02-18', next: '2027-03-04' }), rows: [row('February 2027'), row('March 2027')], luncheons: [FEB, MAR], ...x,
});

test('make: copies the last agenda and moves every date to the new meeting', () => {
  const w = world(), r = w.post('make', { date: '2027-02-04', plan: plan() });
  assert.deepEqual([r.ok, r.from, r.check], [true, '2027-01-07', []], r.error);
  const d = w.docs.doc2;
  assert.deepEqual(d.headers(), ['APWA NN Agenda February 2027 Board Meeting', 'February 2027 Board Meeting']);
  const text = d.lines();
  assert.equal(text[0], '12:00 – 1:00 PM, Thursday, February 4, 2027');
  assert.ok(text.includes('Minutes 1/7/27 '));
  assert.ok(text.includes('Next Board Meeting: March 4, 2027 @ The Office'));
  assert.ok(text.includes('February 5: send the newsletter from the Email tab'));
  assert.ok(text.includes('February 16, 5:00 PM: send the final headcount to the venue'), "moved off Presidents' Day");
  assert.ok(text.includes('By each board meeting: confirm the next two speakers'));
  assert.ok(text.includes('Discuss swag'), 'notes come along');
  assert.deepEqual(d.table('Board Members')[1], ['Al - Chair', '', 'Bo - Trustee', '']);
  assert.deepEqual(d.table('Save the Date!').slice(2), [['Monthly Luncheon', 'February 18, 2027', 'Atlantis'], ['Game (YP)', 'March 6, 2027', 'Arena'], ['Monthly Luncheon', 'March 18, 2027', 'Atlantis']]);
  assert.deepEqual(text.slice(text.indexOf('Next membership event:') + 1, text.indexOf('Speakers list:')), ['February 18 – Kay, GES – Drilling', 'March 18 – speaker to be confirmed']);
  assert.deepEqual(w.docs.doc1.spec(), new FakeDoc(JANUARY).spec(), 'the January agenda is untouched');
  assert.deepEqual(w.post('list').agendas.map((a) => a.date), ['2027-02-04', '2027-01-07']);
});

test('make: says what it could not work out, and a month with no luncheon says so', () => {
  const start = structuredClone(JANUARY);
  start.body.find((x) => x.li === 'January 8: send the newsletter from the Email tab').li = 'January 8: bring the banner';
  start.body = start.body.filter((x) => !/^Minutes/.test(x.li || ''));
  const w = world({ start });
  const r = w.post('make', { date: '2027-04-01', plan: plan({ time: '4:00 PM', place: 'Library', duties: dutyDates({ meeting: '2027-04-01', luncheon: '', next: '2027-05-06' }) }) });
  assert.deepEqual(r.check, ['the Begin Meeting time', 'the date of the minutes', 'the date of "bring the banner"']);
  const text = w.docs.doc2.lines();
  assert.deepEqual(text.slice(0, 2), ['4:00 PM, Thursday, February 4, 2027', 'Library']);
  assert.ok(text.includes('No luncheon this month: send the final headcount to the venue'));
});

test('update: approved speakers and sponsors go in, typed words stay, and nothing else changes', () => {
  const w = world(), d = w.docs.doc1, before = d.spec();
  const rows = [row('January 2027', { name: 'Doa Ross, PE, Water District', topic: 'Water', contact: 'Cy', sponsor: 'Shaw (inquiry)', inquiry: true }), row('February 2027', { sure: true, name: 'Kay, PG', company: 'GES', topic: 'Sonic Drilling' }), row('March 2027', { contact: 'Di', sponsor: 'NCE, CME' })];
  const r = w.post('update', { date: '2027-01-07', plan: { rows, luncheons: [JAN, FEB], open: 'JUB (Mo)' } });
  assert.deepEqual(r.changed, ['February 2027', 'March 2027'], r.error);
  const talks = d.table('SPEAKER LIST'), paid = d.table('SPONSORSHIP LIST');
  assert.deepEqual(talks.find((x) => x[0] === 'January, 2027'), ['January, 2027', 'Doa Ross', 'LVVWD', 'Water'], 'a Square listing does not replace typed words');
  assert.deepEqual(talks.find((x) => x[0] === 'February, 2027'), ['February, 2027', 'Kay, PG', 'GES', 'Sonic Drilling']);
  assert.deepEqual(paid.find((x) => x[0] === 'March, 2027'), ['March, 2027', 'Di', 'NCE, CME']);
  assert.ok(d.lines().includes('February 18 – Kay, PG, GES – Sonic Drilling'));
  assert.ok(d.lines().includes('January 21 – Doa Ross, LVVWD – Water'));
  const other = (s) => JSON.stringify(s.body.filter((x) => !/ LIST$/.test(x.table?.[0][0].across || '') && !/^February 18 –/.test(x.li || '')));
  assert.equal(other(d.spec()), other(before));
  assert.deepEqual(w.post('update', { date: '2027-01-07', plan: { rows, luncheons: [JAN, FEB], open: 'JUB (Mo)' } }).changed, [], 'a second press changes nothing');
});

test('update: an inquiry that is confirmed loses its note, and a sponsor who drops out is taken off', () => {
  const w = world(), cell = () => w.docs.doc1.table('SPONSORSHIP LIST').find((x) => x[0] === 'January, 2027').slice(1);
  const go = (x) => w.post('update', { date: '2027-01-07', plan: { rows: [row('January 2027', x)], luncheons: [JAN], open: '' } });
  assert.deepEqual(cell(), ['Cy', 'Shaw (inquiry)']);
  go({ contact: 'Cy', sponsor: 'Shaw' });
  assert.deepEqual(cell(), ['Cy', 'Shaw']);
  go({ sponsor: 'Wilson' });
  assert.deepEqual(cell(), ['', 'Wilson'], 'the old contact goes with the old sponsor');
  go({});
  assert.deepEqual(cell(), ['', '']);
});

test('update: a row that runs across keeps its words, with confirmed sponsors after them', () => {
  const w = world();
  w.post('update', { date: '2027-01-07', plan: { rows: [row('April 2027', { sure: true, name: 'Zed', sponsor: 'NCE, CME' })], luncheons: [], open: '' } });
  assert.equal(w.docs.doc1.table('SPEAKER LIST').find((x) => x[0] === 'April, 2027')[1], 'Spring Conference');
  assert.equal(w.docs.doc1.table('SPONSORSHIP LIST').find((x) => x[0] === 'April, 2027')[1], 'Spring Conference: NCE, CME');
});

test('make: in a new fiscal year the lists move up a year and empty out', () => {
  const w = world({ name: '2027-06-03 APWA NN Agenda' });
  w.post('make', { date: '2028-01-06', plan: plan({ rows: [row('January 2028', { name: 'New', topic: 'Roads' })], luncheons: [] }) });
  const t = w.docs.doc2.table('SPEAKER LIST');
  assert.deepEqual(t.slice(2).map((x) => x[0]), ['January, 2028', 'February, 2028', 'March, 2028', 'April, 2028']);
  assert.deepEqual([t[2][1], t[3][1], t[5][1]], ['New', '', 'Spring Conference']);
});

test('a failure part way leaves no half-made agenda, and problems are explained', () => {
  const w = world({ breakCopy: true });
  assert.match(w.post('make', { date: '2027-02-04', plan: plan() }).error, /Docs is busy/);
  assert.deepEqual([w.folder.files.length, w.trashed.length], [1, 1]);
  assert.match(w.post('make', { date: '2027-01-07', plan: plan() }).error, /already an agenda/);
  assert.match(w.post('update', { date: '2027-02-04', plan: plan() }).error, /no agenda for that meeting/);
  assert.match(w.post('make', { date: 'soon' }).error, /meeting date/);
  assert.match(world({ start: null }).post('make', { date: '2027-02-04', plan: plan() }).error, /no earlier agenda/);
  assert.match(world({ start: { headers: [], body: [{ p: 'x' }] } }).post('update', { date: '2027-01-07', plan: plan() }).error, /SPEAKER LIST table was not found/);
});

const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'board.html'), 'utf8');
function page(answers) {
  const asked = [], v = { innerHTML: '' }, root = {};
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"/api/board"')
    .replace(/\n\(async\(\)=>\{[\s\S]*$/, '\nTAB="agenda";this.t={showAgenda,agendaDo,agendaNext,state:()=>AGENDA};');
  const ctx = vm.createContext({
    location: { hash: '', protocol: 'https:', assign() {} }, history: { replaceState() {} }, navigator: {},
    document: { querySelector: (s) => (s === '#v' ? v : s === '#lk' ? {} : s === '#agenda' ? root : null), querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0 }, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, removeEventListener() {},
    fetch: async (url, init) => { const b = JSON.parse(init.body); asked.push({ url, ...b }); const a = answers(b); return { status: 200, redirected: false, json: async () => a }; },
  });
  vm.runInContext(js, ctx);
  return { t: ctx.t, asked, html: () => v.innerHTML, pick: (value) => root.onchange({ target: { id: 'ag-date', value } }) };
}

test('page: offers Make until there is an agenda for the date, then Open and Update', async () => {
  const A = { date: '2027-01-07', name: 'x', url: 'https://docs.google.com/document/d/a/edit' };
  const p = page((q) => (q.do === 'list' ? { ok: true, agendas: [] } : q.do === 'make' ? { ok: true, agenda: A, from: '2026-12-03', check: ['the date of the minutes'] } : { ok: true, agenda: A, changed: ['January 2027'] }));
  assert.equal(p.t.agendaNext(new Date('2026-12-28T20:00:00Z')), '2027-01-07');
  assert.equal(p.t.agendaNext(new Date('2027-01-08T04:00:00Z')), '2027-01-07', 'still the 7th in Reno');
  assert.equal(p.t.agendaNext(new Date('2027-01-08T20:00:00Z')), '2027-02-04');
  await p.t.showAgenda();
  p.pick('2027-01-07');
  assert.match(p.html(), /data-do="make"/);
  assert.doesNotMatch(p.html(), /data-do="update"/);
  await p.t.agendaDo(p.t.state(), 'make');
  assert.deepEqual([p.asked.at(-1).url, p.asked.at(-1).date], ['/api/board/agenda', '2027-01-07']);
  assert.match(p.html(), /made from the Dec 3, 2026 one\. Please check: the date of the minutes\./);
  assert.match(p.html(), /Open agenda/);
  await p.t.agendaDo(p.t.state(), 'update');
  assert.match(p.html(), /Updated: January 2027\./);
});

test('page: an error is shown, and a link that is not a Google Doc is not offered', async () => {
  const p = page((q) => (q.do === 'list' ? { ok: true, agendas: [{ date: '2027-01-07', url: 'javascript:alert(1)' }] } : { ok: false, error: '<b>busy</b>' }));
  await p.t.showAgenda();
  p.pick('2027-01-07');
  assert.doesNotMatch(p.html(), /javascript:/);
  await p.t.agendaDo(p.t.state(), 'update');
  assert.match(p.html(), /That did not work: &lt;b&gt;busy/);
});
