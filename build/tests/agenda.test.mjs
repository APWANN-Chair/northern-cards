// Board meeting agendas: build/agenda.gs against a small stand-in for Google Docs, and the board page's Agenda tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { FakeSpreadsheet, makeServices, loadGs, gsConst } from './fakes.mjs';
import { agendaBlocks } from '../../worker/src/agenda.js';

const TYPE = { PARAGRAPH: 'P', LIST_ITEM: 'LI', TABLE: 'T' };
const HEADING = { NORMAL: 'normal', TITLE: 'title', SUBTITLE: 'sub', HEADING1: 'h1', HEADING2: 'h2' };
const style = (el) => new Proxy({}, { get: (t, k) => (/^set(FontFamily|FontSize|ForegroundColor|Bold)$/.test(k) ? function () { if (!el()) throw new Error('styling empty text'); return this; } : undefined) });
class Block {
  constructor(type, text) { this.type = type; this.text = String(text); this.heading = HEADING.NORMAL; }
  getType() { return this.type; } asParagraph() { return this; } asListItem() { return this; } getText() { return this.text; }
  getHeading() { return this.heading; } setHeading(h) { if (!h) throw new Error('no such heading'); this.heading = h; return this; }
  setSpacingBefore() { return this; } setSpacingAfter() { return this; } setGlyphType(g) { if (!g) throw new Error('no glyph'); return this; }
  editAsText() { return style(() => this.text); }
}
class Cell { constructor(t) { this.t = String(t); } getText() { return this.t; } setText(t) { this.t = String(t); return this; } setBackgroundColor() { return this; } editAsText() { return style(() => this.t); } }
class Row { constructor(c) { this.c = c.map((x) => new Cell(x)); } getNumCells() { return this.c.length; } getCell(i) { if (!this.c[i]) throw new Error('no cell'); return this.c[i]; } appendTableCell(t) { this.c.push(new Cell(t)); } editAsText() { return style(() => 'x'); } values() { return Array.from(this.c, (x) => x.t); } }
class Table {
  constructor(rows) { this.type = TYPE.TABLE; if (rows.some((r) => r.some((x) => typeof x !== 'string'))) throw new Error('cells must be text'); this.r = rows.map((x) => new Row(x)); }
  getType() { return this.type; } getNumRows() { return this.r.length; } getRow(i) { return this.r[i]; } appendTableRow() { const r = new Row([]); this.r.push(r); return r; }
  setBorderColor() { return this; } setColumnWidth() { return this; } editAsText() { return style(() => 'x'); } values() { return Array.from(this.r, (x) => x.values()); }
}
class Body {
  constructor() { this.k = [new Block(TYPE.PARAGRAPH, '')]; }
  setMarginTop() { return this; } setMarginBottom() { return this; } setMarginLeft() { return this; } setMarginRight() { return this; }
  add(x) { this.k.push(x); return x; } appendParagraph(t) { return this.add(new Block(TYPE.PARAGRAPH, t)); } appendListItem(t) { return this.add(new Block(TYPE.LIST_ITEM, t)); } appendTable(r) { return this.add(new Table(r)); }
  getNumChildren() { return this.k.length; } getChild(i) { return this.k[i]; } removeChild(x) { this.k = this.k.filter((y) => y !== x); } getTables() { return this.k.filter((x) => x.type === TYPE.TABLE); }
}

function world({ breakDraw = false } = {}) {
  const props = { DRAFT_API_KEY: 'k' }, s = makeServices(new FakeSpreadsheet({}), { props }), docs = {}, files = [], trashed = [];
  const folder = { files: [], getFilesByType: (t) => { assert.equal(t, 'application/vnd.google-apps.document'); let i = 0; return { hasNext: () => i < folder.files.length, next: () => folder.files[i++] }; } };
  s.g.DriveApp = { getFolderById: (id) => { assert.equal(id, gsConst('agenda.gs', 'AGENDAS_FOLDER_ID')); return folder; }, getFileById: (id) => files.find((f) => f.getId() === id) };
  s.g.DocumentApp = {
    ElementType: TYPE, ParagraphHeading: HEADING, GlyphType: { BULLET: 'b' }, openById: (id) => docs[id],
    create(name) {
      const id = 'doc' + (files.length + 1), body = new Body();
      if (breakDraw) body.appendTable = () => { throw new Error('Docs is busy'); };
      docs[id] = { getId: () => id, getBody: () => body, saveAndClose() {} };
      files.push({ getId: () => id, getName: () => name, getUrl: () => 'https://docs.google.com/document/d/' + id + '/edit', moveTo: (f) => f.files.push(files.find((x) => x.getId() === id)), setTrashed: () => trashed.push(name) });
      return docs[id];
    },
  };
  const gs = loadGs(['checkin.gs', 'agenda.gs'], s.g);
  const post = (op, x = {}) => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ op: 'agenda-' + op, key: 'k', ...x }) } }).s);
  return { post, docs, folder, trashed, table: (id, name) => docs[id].getBody().getTables().find((t) => t.values()[0][0] === name) };
}
const jan = (x = {}) => ({ month: 'January 2027', speaker: 'Doa Ross', topic: 'Water', sponsor: '', asked: ['Shaw'], ...x });
const feb = (x = {}) => ({ month: 'February 2027', speaker: '', topic: '', sponsor: '', asked: [], ...x });
const blocks = (rows, meeting = '2027-01-07') => agendaBlocks({ meeting, time: '12:00', place: 'Reno', officers: [{ name: 'Al', role: 'Branch Chair' }], rows, luncheon: '2027-01-21', open: [], minutesOf: '' });

test('make: draws the agenda once, in the folder, with what is still needed', () => {
  const w = world();
  assert.equal(w.post('make', { date: '2027-01-07', blocks: blocks([jan(), feb()]) }).ok, true);
  assert.deepEqual(w.folder.files.map((f) => f.getName()), ['2027-01-07 APWA NN Agenda']);
  assert.deepEqual(w.table('doc1', 'Month').values().slice(1), [['January 2027', 'Doa Ross', 'Water', '', 'Sponsor (asked: Shaw)'], ['February 2027', '', '', '', 'Speaker\nTopic\nSponsor']]);
  assert.equal(w.docs.doc1.getBody().getChild(0).getText(), 'APWA Northern Nevada Branch', 'no empty line on top');
  assert.match(w.post('make', { date: '2027-01-07', blocks: blocks([jan()]) }).error, /already an agenda/);
  assert.equal(w.folder.files.length, 1);
});

test('update: approved names come in, notes and typed entries stay, and nothing outside the table changes', () => {
  const w = world();
  w.post('make', { date: '2027-01-07', blocks: blocks([jan(), feb()]) });
  const t = w.table('doc1', 'Month'), other = () => JSON.stringify(w.docs.doc1.getBody().k.filter((x) => x !== t));
  t.getRow(2).getCell(1).setText('Kelly and Ty (maybe)');
  t.appendTableRow(); ['April 2027', 'Spring Conference', '', '', ''].forEach((x) => t.getRow(3).appendTableCell(x));
  const before = other();
  let r = w.post('update', { date: '2027-01-07', rows: [jan({ sponsor: 'NCE', asked: [] }), feb(), { month: 'May 2027', speaker: '', topic: '', sponsor: '', asked: [] }] });
  assert.deepEqual(r.changed, ['January 2027', 'February 2027', 'May 2027']);
  assert.deepEqual(t.values().slice(1), [['January 2027', 'Doa Ross', 'Water', 'NCE', 'Second sponsor'], ['February 2027', 'Kelly and Ty (maybe)', '', '', 'Topic\nSponsor'], ['April 2027', 'Spring Conference', '', '', ''], ['May 2027', '', '', '', 'Speaker\nTopic\nSponsor']]);
  t.getRow(1).getCell(3).setText('NCE (check coming)');
  r = w.post('update', { date: '2027-01-07', rows: [jan({ sponsor: 'NCE', asked: [] })] });
  assert.deepEqual(r.changed, []);
  assert.equal(t.getRow(1).getCell(3).getText(), 'NCE (check coming)');
  assert.equal(other(), before);
});

test('update: a sponsor who drops out is taken off again', () => {
  const w = world();
  w.post('make', { date: '2027-01-07', blocks: blocks([jan({ sponsor: 'NCE\nCME' })]) });
  w.post('update', { date: '2027-01-07', rows: [jan({ sponsor: 'NCE', asked: [] })] });
  assert.equal(w.table('doc1', 'Month').getRow(1).getCell(3).getText(), 'NCE');
  w.post('update', { date: '2027-01-07', rows: [jan({ sponsor: '', asked: [] })] });
  assert.equal(w.table('doc1', 'Month').getRow(1).getCell(3).getText(), '');
});

test('the next agenda carries over open action items and future ideas, not finished ones', () => {
  const w = world();
  w.post('make', { date: '2027-01-07', blocks: blocks([jan()]) });
  const t = w.table('doc1', 'Action item');
  [['Order swag', 'Al', 'Feb 4', ''], ['Send photos', 'Al', 'Jan 8', 'x']].forEach((r, i) => r.forEach((v, j) => t.getRow(i + 1).getCell(j).setText(v)));
  w.docs.doc1.getBody().appendListItem('School tours');
  const lunch = w.table('doc1', 'Month');
  lunch.appendTableRow(); ['February 2027', 'Kelly (typed)', '', '', ''].forEach((x) => lunch.getRow(2).appendTableCell(x));
  const r = w.post('make', { date: '2027-02-04', blocks: blocks([feb({ topic: 'Drilling' })], '2027-02-04') });
  assert.deepEqual(w.table('doc2', 'Month').values()[1], ['February 2027', 'Kelly (typed)', 'Drilling', '', 'Sponsor'], 'what was typed for a coming month is kept');
  w.post('update', { date: '2027-02-04', rows: [feb({ topic: 'Drilling' })] });
  assert.equal(w.table('doc2', 'Month').getRow(1).getCell(1).getText(), 'Kelly (typed)');
  assert.deepEqual([r.carried, r.from], [1, '2027-01-07']);
  assert.deepEqual(w.table('doc2', 'Action item').values()[1], ['Order swag', 'Al', 'Feb 4', '']);
  assert.ok(!JSON.stringify(w.table('doc2', 'Action item').values()).includes('Send photos'));
  assert.equal(w.docs.doc2.getBody().k.at(-1).getText(), 'School tours');
  assert.deepEqual(w.post('list').agendas.map((a) => a.date), ['2027-02-04', '2027-01-07']);
});

test('a failure part way leaves no half-made agenda, and an update needs an agenda', () => {
  const w = world({ breakDraw: true });
  assert.match(w.post('make', { date: '2027-01-07', blocks: blocks([jan()]) }).error, /Docs is busy/);
  assert.deepEqual([w.folder.files.length, w.trashed.length], [0, 1]);
  assert.match(w.post('update', { date: '2027-01-07', rows: [] }).error, /no agenda for that meeting/);
  assert.match(w.post('make', { date: 'soon' }).error, /meeting date/);
});

const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'board.html'), 'utf8');
function page(answers) {
  const asked = [], v = { innerHTML: '' }, root = {};
  const js = /<script>([\s\S]*)<\/script>/.exec(src)[1].replace('/*CHECKIN*/""', '"/api/board"').replace('/*OFFICERS*/[]', '[{"name":"Al","role":"Chair"}]')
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
  const p = page((q) => (q.do === 'list' ? { ok: true, agendas: [] } : q.do === 'make' ? { ok: true, agenda: A, carried: 2 } : { ok: true, agenda: A, changed: ['January 2027'] }));
  assert.equal(p.t.agendaNext(new Date('2026-12-28T20:00:00Z')), '2027-01-07');
  assert.equal(p.t.agendaNext(new Date('2027-01-08T04:00:00Z')), '2027-01-07', 'still the 7th in Reno');
  assert.equal(p.t.agendaNext(new Date('2027-01-08T20:00:00Z')), '2027-02-04');
  await p.t.showAgenda();
  p.pick('2027-01-07');
  assert.match(p.html(), /data-do="make"/);
  assert.doesNotMatch(p.html(), /data-do="update"/);
  await p.t.agendaDo(p.t.state(), 'make');
  assert.deepEqual([p.asked.at(-1).url, p.asked.at(-1).date, p.asked.at(-1).officers.length], ['/api/board/agenda', '2027-01-07', 1]);
  assert.match(p.html(), /2 open action items carried over/);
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
