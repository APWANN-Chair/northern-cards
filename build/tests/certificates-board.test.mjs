// The board page's Certificates tab: cert-* requests to the APWA Check-In web app (checkin.gs + certificates.gs in one project).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, ROSTER } from './fixtures.mjs';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';

const HEAD = ['Cert ID', 'Event ID', 'Event', 'Date', 'Name', 'Email', 'PDH', 'Topic', 'Speaker', 'Location', 'Attendee ID', 'Note', 'Status', 'PDF', 'Issued'];
const C = Object.fromEntries(HEAD.map((h, i) => [h, i]));
const KEY = 'draft-key';
const DETAILS = [{ id: 'EV2', topic: 'Pavement Preservation', speaker: 'Jo Smith, PE', pdh: 1, date: '2026-12-17', where: 'Reno, NV' }];
const copy = (rows) => rows.map((r) => [...r]);

function world({ setUp = true, ...opts } = {}) {
  const ss = new FakeSpreadsheet({ 'Check-ins': copy(CHECKS), Attendees: copy(ROSTER) });
  const s = makeServices(ss, { details: DETAILS, props: { DRAFT_API_KEY: KEY }, ...opts });
  s.g.SpreadsheetApp.getActiveSpreadsheet = () => null;   // the web app project is not attached to a Sheet
  s.g.SpreadsheetApp.getUi = () => { throw new Error('no menus here'); };
  if (setUp) ss.insertSheet('PDH Settings').rows = [['Setting', 'Value'],
    ['Template document', 'https://docs.google.com/document/d/' + s.tpl.id + '/edit'], ['Certificates folder', s.root.getUrl()]];
  const gs = loadGs(['checkin.gs', 'certificates.gs'], s.g);
  const ask = (op, b = {}) => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ op, key: KEY, eventId: 'EV2', ...b }) } }).s);
  const details = { topic: 'Pavement Preservation', speaker: 'Jo Smith, PE', pdh: 1, date: '2026-12-17', location: 'Reno, NV' };
  const rows = () => ss.getSheetByName('Certificates').rows;
  const id = (list, name) => { const p = list.people.find((x) => x.name === name); return { row: p.row, rowKey: p.rowKey }; };
  return { ...s, ss, gs, ask, details, rows, id };
}

test('wrong or missing key: nothing is read or changed', () => {
  const w = world();
  for (const op of ['cert-list', 'cert-prepare', 'cert-save', 'cert-add', 'cert-status', 'cert-make', 'cert-other']) {
    assert.deepEqual(w.ask(op, { key: 'nope' }), { ok: false, error: 'key' });
    assert.deepEqual(w.ask(op, { key: undefined }), { ok: false, error: 'key' });
  }
  assert.equal(w.ss.getSheetByName('Certificates'), null);
  assert.deepEqual(w.ask('cert-other'), { ok: false, error: 'op' });
});

test('list: luncheons with check-ins, details from Square, and everyone checked in', () => {
  const w = world();
  const all = w.ask('cert-list', { eventId: '' });
  assert.equal(all.ready, true);
  assert.deepEqual(all.events.map((e) => [e.id, e.date, e.checkedIn, e.rows]), [['EV2', '2026-12-17', 3, 0], ['EV1', '2026-11-19', 1, 0]]);
  const r = w.ask('cert-list');
  assert.deepEqual(all, r, 'opens on the newest');
  assert.deepEqual(r.event, { id: 'EV2', name: 'December Luncheon', ...w.details, fromSquare: true, archived: false });
  assert.deepEqual(r.people, []);
  assert.deepEqual(r.waiting.map((p) => p.name), ['Ann Lee', 'Pat Ray', 'Sam Cho', 'Bo Diaz', 'Dee Nomail']);
  assert.equal(world({ setUp: false }).ask('cert-list').ready, false);
  w.ss.getSheetByName('Check-ins').rows.length = 1;
  const none = w.ask('cert-list', { eventId: '' });
  assert.deepEqual([none.ok, none.events, none.event], [true, [], undefined]);
});

test('prepare, then edit: one person\'s own hours and topic survive a change to the luncheon details', () => {
  const w = world();
  const first = w.ask('cert-prepare', w.details);
  assert.match(first.message, /^Added 5 people/);
  assert.deepEqual(first.waiting, []);
  const dee = first.people.find((p) => p.name === 'Dee Nomail');
  assert.equal(dee.emailOk, false);
  assert.match(dee.note, /add the email/);
  const saved = w.ask('cert-save', { ...w.id(first, 'Dee Nomail'), name: 'Dee Mail', email: 'dee@x.com', pdh: 0.5, topic: 'Own topic' });
  assert.equal(saved.ok, true);
  const now = saved.people.find((p) => p.name === 'Dee Mail');
  assert.deepEqual([now.email, now.pdh, now.topic, now.note], ['dee@x.com', 0.5, 'Own topic', 'Checked']);
  assert.equal(saved.event.topic, 'Pavement Preservation');
  const again = w.ask('cert-prepare', { ...w.details, topic: 'New title', pdh: 1.5 });
  assert.match(again.message, /Added 0 people.*updated 5/);
  assert.deepEqual(again.people.map((p) => [p.name, p.pdh, p.topic]), [
    ['Ann Lee', 1.5, 'New title'], ['Pat Ray', 1.5, 'New title'], ['Sam Cho', 1.5, 'New title'], ['Bo Diaz', 1.5, 'New title'], ['Dee Mail', 0.5, 'Own topic']]);
  assert.match(w.ask('cert-prepare', { ...w.details, topic: '' }).error, /topic/);
});

test('someone checked in later shows as waiting and is added by prepare', () => {
  const w = world();
  w.ask('cert-prepare', w.details);
  w.ss.getSheetByName('Check-ins').rows[4][4] = true;
  assert.deepEqual(w.ask('cert-list').waiting.map((p) => p.name), ['Cy Unticked']);
  assert.equal(w.ask('cert-prepare', w.details).people.length, 6);
});

test('save: bad values are refused, and formulas are written as text', () => {
  const w = world();
  const l = w.ask('cert-prepare', w.details), who = w.id(l, 'Ann Lee'), good = { ...who, name: 'Ann Lee', email: 'ann@city.gov', pdh: 1, topic: 'T' };
  assert.match(w.ask('cert-save', { ...good, name: ' ' }).error, /name/);
  assert.match(w.ask('cert-save', { ...good, email: 'ann' }).error, /email/);
  assert.match(w.ask('cert-save', { ...good, pdh: 9 }).error, /PDH hours/);
  assert.match(w.ask('cert-save', { ...good, topic: '' }).error, /topic/);
  assert.equal(w.rows()[1][C.Topic], 'Pavement Preservation');
  w.ask('cert-save', { ...good, topic: '=IMPORTXML()' });
  assert.equal(w.rows()[1][C.Topic], "'=IMPORTXML()");
});

test('a row that moved is found again; one that changed asks for a reload', () => {
  const w = world();
  const l = w.ask('cert-prepare', w.details), ann = w.id(l, 'Ann Lee');
  const rows = w.rows();
  rows.push(rows.splice(1, 1)[0]);
  assert.equal(w.ask('cert-save', { ...ann, name: 'Ann B. Lee', email: 'ann@city.gov', pdh: 1, topic: 'T' }).ok, true);
  assert.equal(w.rows().at(-1)[C.Name], 'Ann B. Lee');
  assert.equal(w.rows()[1][C.Name], 'Pat Ray');
  assert.match(w.ask('cert-status', { ...ann, action: 'skip' }).error, /Reload/);
});

test('0 PDH hours: for one person or the whole luncheon, printed as 0.0; blank is still refused', () => {
  const w = world();
  let l = w.ask('cert-prepare', w.details);
  assert.match(w.ask('cert-save', { ...w.id(l, 'Dee Nomail'), name: 'Dee Nomail', email: '', pdh: '', topic: 'T' }).error, /between 0 and 8/);
  l = w.ask('cert-save', { ...w.id(l, 'Dee Nomail'), name: 'Dee Nomail', email: '', pdh: 0, topic: 'Pavement Preservation' });
  const dee = l.people.find((p) => p.name === 'Dee Nomail');
  assert.deepEqual([dee.pdh, dee.problem, dee.note, l.event.pdh], [0, '', 'Checked', 1]);
  l = w.ask('cert-prepare', { ...w.details, pdh: 0 });
  assert.equal(l.event.pdh, 0);
  assert.deepEqual(l.people.map((p) => p.pdh), [0, 0, 0, 0, 0]);
  assert.equal(w.ask('cert-make').made, 3);
  assert.match(w.log.files[0].data, /\| 0\.0 \|/);
  assert.equal(w.ss.getSheetByName('PDH Index').rows[1][6], 0);
  assert.equal(w.ask('cert-list').event.pdh, 0);
});

test('looks right: notes become Checked, one or several at a time; a changed row stops them all', () => {
  const w = world();
  let l = w.ask('cert-prepare', w.details);
  l = w.ask('cert-approve', { rows: [w.id(l, 'Pat Ray')] });
  assert.equal(l.message, 'Pat Ray is marked as checked.');
  l = w.ask('cert-add', { kind: 'walkin', name: 'Wally Kin', email: '', pdh: 1, topic: 'T' });
  const many = [w.id(l, 'Sam Cho'), w.id(l, 'Dee Nomail'), w.id(l, 'Wally Kin')];
  assert.match(w.ask('cert-approve', { rows: [...many, { row: 2, rowKey: 'gone' }] }).error, /Reload/);
  assert.notEqual(w.rows()[3][C.Note], 'Checked');
  l = w.ask('cert-approve', { rows: many });
  assert.equal(l.message, '3 people are marked as checked.');
  assert.deepEqual(l.people.map((p) => p.note), ['', 'Checked', 'Checked', '', 'Checked', 'Walk-in, checked']);
  assert.deepEqual(w.ask('cert-prepare', w.details).people.map((p) => p.note), l.people.map((p) => p.note), 'kept when details are saved');
  assert.match(w.ask('cert-approve', { rows: [] }).error, /Choose/);
  assert.equal(w.ask('cert-make').made, 3);
});

test('someone missed can be added after the rest are finished: only theirs is made, with the next number', () => {
  const w = world();
  w.ask('cert-prepare', w.details);
  w.ask('cert-make'); w.ask('cert-make');
  const before = JSON.stringify(w.rows().slice(0, 6));
  w.ask('cert-add', { kind: 'walkin', name: 'Late Asker', email: 'late@x.com', pdh: 1, topic: 'Pavement Preservation' });
  const r = w.ask('cert-make');
  assert.deepEqual([r.made, r.drafted, r.left], [1, 1, 0]);
  assert.equal(w.rows()[6][C['Cert ID']], 'NN-20261217-006');
  assert.equal(JSON.stringify(w.rows().slice(0, 6)), before);
});

test('an archived luncheon can be reopened: make one again, add someone missed, archive again with the right totals', () => {
  const w = world(), ev = { id: 'EV2', name: 'December Luncheon', date: '2026-12-17' };
  w.ask('cert-prepare', w.details);
  w.ask('cert-make'); w.ask('cert-make');
  w.gs.certArchiveEvent_(ev);
  const issued = () => w.ss.getSheetByName('Event Snapshots').rows[1][6];
  assert.equal(issued(), 5);
  let l = w.ask('cert-list');
  assert.deepEqual([l.event.archived, l.event.name, l.event.date, l.people], [true, ev.name, ev.date, []]);
  assert.equal(l.events.find((e) => e.id === 'EV2').archived, true);
  assert.equal(w.ask('cert-list', { eventId: '' }).event.id, 'EV1', 'opens on one that is not archived');

  l = w.ask('cert-reopen');
  assert.equal(l.message, 'Reopened December Luncheon.');
  assert.deepEqual([l.event.archived, l.people.length, l.event.topic, issued()], [false, 5, 'Pavement Preservation', 0]);
  assert.equal(w.ask('cert-reopen').people.length, 5, 'twice adds nothing');
  assert.equal(issued(), 0);
  w.ask('cert-status', { ...w.id(l, 'Ann Lee'), action: 'redo' });
  w.ask('cert-add', { kind: 'walkin', name: 'Late Asker', email: 'late@x.com', pdh: 1, topic: 'Pavement Preservation' });
  l = w.ask('cert-make');
  assert.deepEqual([l.made, l.left], [2, 0]);
  assert.deepEqual(['Ann Lee', 'Late Asker'].map((n) => l.people.find((p) => p.name === n).certId), ['NN-20261217-001', 'NN-20261217-006']);

  w.gs.certArchiveEvent_(ev);
  assert.equal(issued(), 6);
  assert.equal(w.ask('cert-reopen').people.length, 6);
  assert.match(w.ask('cert-reopen', { eventId: 'EV1' }).error, /not in the archive/);
});

test('an archived luncheon with no certificates still takes someone who was missed', () => {
  const w = world();
  w.gs.certArchiveEvent_({ id: 'EV2', name: 'December Luncheon', date: '2026-12-17' });
  assert.match(w.ask('cert-reopen').message, /Add someone below/);
  const l = w.ask('cert-add', { kind: 'walkin', name: 'Late Asker', email: 'late@x.com', pdh: 1, topic: 'Pavement Preservation' });
  assert.deepEqual([l.event.archived, l.event.name, l.event.date, l.people.length], [false, 'December Luncheon', '2026-12-17', 1]);
  assert.equal(w.ask('cert-make').made, 1);
});

test('add: a walk-in and the presenter, once each, and only after the check-ins are listed', () => {
  const w = world();
  const pat = { kind: 'walkin', name: 'Wally Kin', email: 'w@x.com', pdh: 1, topic: 'Pavement Preservation' };
  assert.match(w.ask('cert-add', pat).error, /List the people checked in first/);
  w.ask('cert-prepare', w.details);
  assert.equal(w.ask('cert-add', pat).message, 'Added Wally Kin.');
  assert.match(w.ask('cert-add', pat).message, /already on the list/);
  w.ask('cert-add', { ...pat, kind: 'presenter', name: 'Jo Smith, PE', email: '', pdh: 2 });
  const rows = w.rows().slice(-2);
  assert.equal(w.rows().length, 8);
  assert.deepEqual(rows.map((r) => [r[C.Name], r[C.PDH], r[C.Note], r[C.Speaker], r[C.Event], r[C.Location]]), [
    ['Wally Kin', 1, 'Walk-in', 'Jo Smith, PE', 'December Luncheon', 'Reno, NV'], ['Jo Smith, PE', 2, 'Presenter PDH', 'Jo Smith, PE', 'December Luncheon', 'Reno, NV']]);
  assert.match(rows[0][C['Attendee ID']], /^WALK-/);
});

test('make: small batches until none are left; skipped people and rows with problems get none', () => {
  const w = world();
  let l = w.ask('cert-prepare', w.details);
  l = w.ask('cert-status', { ...w.id(l, 'Pat Ray'), action: 'skip' });
  assert.equal(l.people.find((p) => p.name === 'Pat Ray').status, 'Skipped');
  assert.match(w.ask('cert-prepare', w.details).message, /updated 4 already listed; 1 left out\./);
  w.ask('cert-add', { kind: 'walkin', name: 'Wally Kin', email: 'w@x.com', pdh: 1, topic: 'T' });
  w.rows()[3][C.PDH] = '';   // Sam Cho
  const a = w.ask('cert-make');
  assert.deepEqual([a.made, a.drafted, a.left, a.problems], [3, 2, 1, []]);
  assert.equal(a.people.find((p) => p.name === 'Sam Cho').problem, 'no PDH hours');
  const b = w.ask('cert-make');
  assert.deepEqual([b.made, b.left], [1, 0]);
  assert.deepEqual([w.ask('cert-make').made, w.log.sent.length], [0, 0]);
  assert.deepEqual(w.log.drafts.map((d) => d.to), ['ann@city.gov', 'bo@firm.com', 'w@x.com']);
  assert.deepEqual(w.rows().slice(1).map((r) => [r[C.Name], r[C['Cert ID']], r[C.Status]]), [
    ['Ann Lee', 'NN-20261217-001', 'Gmail draft saved'], ['Pat Ray', '', 'Skipped'], ['Sam Cho', '', ''],
    ['Bo Diaz', 'NN-20261217-002', 'Gmail draft saved'], ['Dee Nomail', 'NN-20261217-003', 'PDF only (no email)'], ['Wally Kin', 'NN-20261217-004', 'Gmail draft saved']]);
  assert.deepEqual([b.events[0].made, b.events[0].left], [4, 1]);
  assert.match(b.people[0].pdf, /^https:\/\/drive\.google\.com\//);
});

test('make: one failing certificate is named and the others are made; a missing approval stops with what to do', () => {
  const w = world();
  w.ask('cert-prepare', w.details);
  const issue = w.gs.certIssue_;
  w.gs.certIssue_ = (sh, i, was, ctx) => { if (was[C.Name] === 'Pat Ray') throw new Error('Drive is busy'); return issue(sh, i, was, ctx); };
  const a = w.ask('cert-make');
  assert.deepEqual([a.made, a.left, a.problems], [2, 3, ['Pat Ray: Drive is busy']]);
  w.gs.certIssue_ = () => { throw new Error('You do not have permission to call DocumentApp.openById'); };
  assert.match(w.ask('cert-make').error, /run setup, and allow access to Google Docs/);
  assert.match(world({ setUp: false }).ask('cert-make').error, /Set up certificates/);
});

test('make again: keeps the number; finished rows cannot be edited until then', () => {
  const w = world();
  w.ask('cert-prepare', w.details);
  const l = w.ask('cert-make'), ann = w.id(l, 'Ann Lee'), fix = { ...ann, name: 'Ann Lee', email: 'ann@city.gov', pdh: 2, topic: 'T' };
  assert.match(w.ask('cert-save', fix).error, /Make again/);
  assert.match(w.ask('cert-status', { ...ann, action: 'skip' }).error, /Reload/);
  assert.match(w.ask('cert-status', { ...ann, action: 'redo' }).message, /same certificate number/);
  assert.equal(w.ask('cert-save', fix).ok, true);
  w.ask('cert-make');
  assert.deepEqual([w.rows()[1][C['Cert ID']], w.rows()[1][C.Status]], ['NN-20261217-001', 'Gmail draft saved']);
  assert.equal(w.ss.getSheetByName('PDH Index').rows.filter((r) => r[0] === 'NN-20261217-001').length, 1);
});

test('the event totals kept when a luncheon is archived do not count skipped people as issued', () => {
  const w = world();
  const l = w.ask('cert-prepare', w.details);
  w.ask('cert-status', { ...w.id(l, 'Ann Lee'), action: 'skip' });
  w.ask('cert-make');
  w.gs.certWriteSnapshot_({ id: 'EV2', name: 'December Luncheon', date: '2026-12-17' }, [], [], w.rows().slice(1));
  assert.equal(w.ss.getSheetByName('Event Snapshots').rows[1][6], 3);
});
