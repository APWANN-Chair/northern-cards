import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, ROSTER, load } from './fixtures.mjs';

const CERT_HEAD = ['Cert ID', 'Event ID', 'Event', 'Date', 'Name', 'Email', 'PDH', 'Topic', 'Speaker', 'Location', 'Attendee ID', 'Note', 'Status', 'PDF', 'Issued'];
const C = Object.fromEntries(CERT_HEAD.map((h, i) => [h, i]));
const form = { eventId: 'EV2', eventName: 'December Luncheon', topic: 'Pavement Preservation', speaker: 'Jo Smith, PE', pdh: '1', date: '2026-12-17', location: 'Reno, NV' };

function world(opts = {}) {
  const w = load({ 'Check-ins': CHECKS, Attendees: ROSTER }, opts);
  w.ss.insertSheet('PDH Settings').rows = [['Setting', 'Value'],
    ['Template document', 'https://docs.google.com/document/d/' + w.tpl.id + '/edit'],
    ['Certificates folder', w.root.getUrl()]];
  w.certs = () => w.ss.getSheetByName('Certificates').rows;
  return w;
}

test('prepare: one row per checked-in person, re-running adds no duplicates', () => {
  const w = world();
  const msg = w.gs.certPrepare(form);
  assert.match(msg, /Added 5 people/);
  const v = w.certs();
  assert.deepEqual(v[0], CERT_HEAD);
  assert.deepEqual(v.slice(1).map(r => r[C.Name]), ['Ann Lee', 'Pat Ray', 'Sam Cho', 'Bo Diaz', 'Dee Nomail']);
  assert.ok(!v.some(r => r[C.Name] === 'Cy Unticked'));
  assert.equal(v[1][C.Topic], 'Pavement Preservation');
  assert.equal(v[1][C.PDH], 1);
  assert.equal(w.gs.certDay_(v[1][C.Date]), '2026-12-17');
  const again = w.gs.certPrepare({ ...form, topic: 'New title' });
  assert.match(again, /Added 0 people.*updated 5/);
  assert.equal(w.certs().length, 6);
  assert.equal(w.certs()[2][C.Topic], 'New title');
});

test('prepare: Square text that starts like a formula is written as text', () => {
  const w = world();
  w.gs.certPrepare({ ...form, eventName: '=Evil', topic: '+Topic', speaker: '@Jo' });
  const r = w.certs()[1];
  assert.deepEqual([r[C.Event], r[C.Topic], r[C.Speaker], r[C.Name]], ["'=Evil", "'+Topic", "'@Jo", 'Ann Lee']);
  w.gs.certPrepare({ ...form, topic: '-Again' });
  assert.equal(w.certs()[1][C.Topic], "'-Again", 'updated rows too');
});

test('prepare: issued rows are left alone; bad input is refused', () => {
  const w = world();
  w.gs.certPrepare(form);
  w.certs()[1][C.Status] = 'Gmail draft saved';
  const msg = w.gs.certPrepare({ ...form, topic: 'Changed' });
  assert.match(msg, /updated 4 already listed; 1 already issued/);
  assert.equal(w.certs()[1][C.Topic], 'Pavement Preservation');
  assert.throws(() => w.gs.certPrepare({ ...form, topic: ' ' }), /topic/);
  for (const pdh of ['', ' ', '-1', '9', 'x']) assert.throws(() => w.gs.certPrepare({ ...form, pdh }), /PDH/, pdh);   // 0 is allowed: a talk that did not qualify
  assert.throws(() => w.gs.certPrepare({ ...form, date: '' }), /date/);
  assert.throws(() => w.gs.certPrepare({ ...form, eventId: 'EV3' }), /No one is checked in/);
});

test('prepare again fills emails found since, on rows not yet issued', () => {
  const w = world();
  w.ss.getSheetByName('Attendees').rows[2][9] = '';           // Bo Diaz registered with no email at first
  w.gs.certPrepare(form);
  const bo = () => w.certs().find(r => r[C.Name] === 'Bo Diaz');
  assert.equal(bo()[C.Email], '');
  assert.match(bo()[C.Note], /No email/);
  w.ss.getSheetByName('Attendees').rows[2][9] = 'bo@firm.com'; // the hourly update found it
  const msg = w.gs.certPrepare(form);
  assert.match(msg, /Filled in 1 missing email/);
  assert.equal(bo()[C.Email], 'bo@firm.com');
  assert.equal(bo()[C.Note], '');
  w.certs()[1][C.Email] = 'typed@x.com';                      // a typed email is never replaced
  w.gs.certPrepare(form);
  assert.equal(w.certs()[1][C.Email], 'typed@x.com');
});

test('certificate emails end with a feedback link for that luncheon, unless turned off on PDH Settings', () => {
  const w = world();
  w.gs.certPrepare(form);
  w.gs.certMake_(true);
  const d = w.log.drafts[0];
  assert.match(d.body, /How was the luncheon\? 1-minute feedback: https:\/\/apwann\.org\/feedback\/\?e=EV2\s*$/);
  assert.match(d.o.htmlBody, /<a href="https:\/\/apwann\.org\/feedback\/\?e=EV2">/);
  const x = world();
  x.ss.getSheetByName('PDH Settings').rows.push(['Feedback link in email', 'No']);
  x.gs.certPrepare(form);
  x.gs.certMake_(true);
  assert.doesNotMatch(x.log.drafts[0].body, /feedback/i);
});

test('make: PDFs for unissued rows, Gmail drafts (never sent), cert numbers, problems reported', () => {
  const w = world();
  w.gs.certPrepare(form);
  const v = w.certs();
  v[4][C.Status] = 'Gmail draft saved';            // Bo Diaz already issued
  v[3][C.Topic] = '';                               // Sam Cho: missing topic
  w.gs.certMake_(true);
  assert.equal(w.log.sent.length, 0, 'never sends');
  assert.deepEqual(w.log.drafts.map(d => d.to), ['ann@city.gov', 'ann@city.gov']);
  const d = w.log.drafts[0];
  assert.equal(d.subject, 'Your PDH certificate: December Luncheon');
  assert.match(d.body, /^Hi Ann,/);
  assert.match(d.body, /December 17, 2026/);
  assert.equal(d.o.attachments.length, 1);
  assert.match(d.o.attachments[0].name, /^PDH Certificate - Ann Lee - 2026-12-17 - NN-20261217-001\.pdf$/);
  assert.equal(w.log.files.length, 3, 'Ann, Pat, Dee');
  assert.match(w.log.files[0].data, /CERT Ann Lee \| December Luncheon \| Pavement Preservation \| Presented by Jo Smith, PE \| December 17, 2026 \| Reno, NV \| 1\.0 \| NN-20261217-001 \| Randall Rice, PE/);
  assert.deepEqual(w.log.folders, ['2026-12-17 December Luncheon']);
  assert.equal(w.log.trashed.length, 3, 'temporary Doc copies binned');
  const rows = w.certs();
  assert.deepEqual(rows.slice(1).map(r => [r[C.Name], r[C['Cert ID']], r[C.Status]]), [
    ['Ann Lee', 'NN-20261217-001', 'Gmail draft saved'],
    ['Pat Ray', 'NN-20261217-002', 'Gmail draft saved'],
    ['Sam Cho', '', ''],
    ['Bo Diaz', '', 'Gmail draft saved'],
    ['Dee Nomail', 'NN-20261217-003', 'PDF only (no email)'],
  ]);
  assert.match(rows[1][C.PDF], /^https:\/\/drive\.google\.com\/file\/d\//);
  assert.match(w.log.alerts.at(-1), /Made 3 certificates, saved 2 Gmail drafts/);
  assert.match(w.log.alerts.at(-1), /Row 4 \(Sam Cho\): no topic/);
  // Fix Sam and run again: only Sam is made, with the next number.
  rows[3][C.Topic] = 'Pavement Preservation';
  w.gs.certMake_(true);
  assert.equal(w.log.files.length, 4);
  assert.equal(w.certs()[3][C['Cert ID']], 'NN-20261217-004');
});

test('make: PDF-only mode makes no drafts; answering No does nothing', () => {
  const w = world();
  w.gs.certPrepare(form);
  w.gs.certMake_(false);
  assert.equal(w.log.drafts.length, 0);
  assert.equal(w.log.files.length, 5);
  assert.ok(w.certs().slice(1).every(r => r[C.Status] === 'PDF only'));
  const n = world({ answer: 'NO' });
  n.gs.certPrepare(form);
  n.gs.certMake_(true);
  assert.equal(n.log.files.length, 0);
  assert.ok(n.certs().slice(1).every(r => r[C.Status] === ''));
});

test('make: asks for setup when the template or folder is missing', () => {
  const w = load({ 'Check-ins': CHECKS, Attendees: ROSTER });
  w.gs.certMake_(true);
  assert.match(w.log.alerts[0], /Set up certificates first/);
  assert.deepEqual(w.ss.getSheetByName('PDH Settings').rows.map(r => r[0]).slice(0, 3), ['Setting', 'Provider', 'Signed by']);
});

test('prepare dialog lists only events with check-ins and its script parses', () => {
  const w = world();
  w.gs.certShowPrepare();
  const html = w.log.dialog.html;
  assert.match(html, /December Luncheon/);
  assert.match(html, /November Luncheon/);
  assert.doesNotMatch(html, /January Luncheon/);
  const js = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => new Function(js));
});

test('text with $ is placed literally on the certificate', () => {
  const w = world();
  w.gs.certPrepare({ ...form, topic: 'The $5M bond program $1 $&' });
  w.certs().splice(2);
  w.gs.certMake_(false);
  assert.match(w.log.files[0].data, /\| The \$5M bond program \$1 \$& \|/);
});

const dialogData = html => JSON.parse(/const D=(\{.*?\});const \$=/.exec(html)[1].replace(/\\x3c/g, '<'));

test('prepare dialog is filled in from the Square event details', () => {
  const w = world({ details: [
    { id: 'EV2', name: 'December Luncheon', date: '2026-12-17', where: '3800 S. Virginia St., Reno, NV 89502', topic: 'Water Scarcity', speaker: 'Doa Ross, PE', pdh: null },
    { id: 'EV1', name: 'November Luncheon', date: '2026-11-19', where: 'Reno', topic: 'Safer Streets', speaker: 'Two People', pdh: 1.5 },
  ] });
  w.gs.certShowPrepare();
  assert.match(w.log.fetched, /event-details\.json$/);
  const d = dialogData(w.log.dialog.html);
  const dec = d.events.find(e => e.id === 'EV2'), nov = d.events.find(e => e.id === 'EV1');
  assert.deepEqual([dec.topic, dec.speaker, dec.location, dec.date, dec.pdh, dec.fromSquare], ['Water Scarcity', 'Doa Ross, PE', '3800 S. Virginia St., Reno, NV 89502', '2026-12-17', undefined, true]);
  assert.equal(nov.pdh, 1.5);
  assert.equal(d.pdh, 1, 'blank PDH falls back to the PDH Settings default in the dialog');
});

test('prepare dialog: rows already prepared win over Square; no details file still works', () => {
  const w = world({ details: [{ id: 'EV2', date: '2026-12-17', where: 'Square place', topic: 'Square topic', speaker: 'Square speaker', pdh: null }] });
  w.gs.certPrepare({ ...form, topic: 'Chair topic', speaker: '' });
  w.gs.certShowPrepare();
  const dec = dialogData(w.log.dialog.html).events.find(e => e.id === 'EV2');
  assert.equal(dec.topic, 'Chair topic');
  assert.equal(dec.speaker, 'Square speaker', 'blank kept value falls back to Square');
  assert.equal(dec.fromSquare, false);
  for (const details of [undefined, 'fail']) {
    const x = world({ details });
    x.gs.certShowPrepare();
    const e = dialogData(x.log.dialog.html).events.find(e => e.id === 'EV2');
    assert.equal(e.topic, undefined);
    assert.equal(e.date, '2026-12-17', 'date still comes from the check-in times');
  }
});

test('make rechecks Square: blank topic/speaker filled, typed values kept', () => {
  const w = world({ details: [{ id: 'EV2', date: '2026-12-17', where: 'Reno', topic: 'Square topic', speaker: 'Doa Ross, PE', pdh: null }] });
  w.gs.certPrepare({ ...form, speaker: '' });        // prepared before the speaker was posted
  w.certs()[2][C.Topic] = '';                        // one row with a blank topic
  w.certs()[3][C.Speaker] = 'Typed by chair';        // one row the chair edited
  w.gs.certMake_(true);
  const rows = w.certs().slice(1);
  assert.equal(rows[0][C.Speaker], 'Doa Ross, PE');
  assert.equal(rows[0][C.Topic], 'Pavement Preservation', 'typed topic kept');
  assert.equal(rows[1][C.Topic], 'Square topic', 'blank topic filled');
  assert.equal(rows[2][C.Speaker], 'Typed by chair', 'typed speaker kept');
  assert.ok(rows.every(r => r[C.Status]), 'all made, including the row whose topic was blank');
  assert.match(w.log.files[0].data, /Presented by Doa Ross, PE/);
  assert.match(w.log.alerts.at(-1), /Filled in 5 blank topic\/speaker cells from Square Online/);
});

test('make without Square details still works and reports blank topics', () => {
  const w = world({ details: 'fail' });
  w.gs.certPrepare(form);
  w.certs()[1][C.Topic] = '';
  w.gs.certMake_(false);
  assert.equal(w.log.files.length, 4);
  assert.match(w.log.alerts.at(-1), /Row 2 \(Ann Lee\): no topic/);
  assert.doesNotMatch(w.log.alerts.at(-1), /Filled in/);
});

test('rebuild template: bigger layout with the signature from the Drive folder; old template kept', () => {
  const w = world();
  w.addFile(w.root, 'signature.png', 'SIGNATURE');
  w.gs.certRebuildTemplate();
  const doc = w.log.docs.at(-1);
  const texts = doc.paras.map(p => p.text);
  for (const ph of ['{{NAME}}', '{{TOPIC}}', '{{PRESENTED_BY}}', '{{EVENT}}', '{{DATE}}  ·  {{LOCATION}}', 'Professional development hours earned: {{PDH}}', '{{SIGNER}}, {{SIGNER_TITLE}}', '{{PROVIDER}}', 'Certificate {{CERT_ID}}  ·  Issued {{ISSUED}}'])
    assert.ok(texts.includes(ph), 'template has ' + ph);
  assert.equal(doc.paras.find(p => p.text === '{{NAME}}').size, 38);
  assert.deepEqual([doc.page.setPageWidth, doc.page.setPageHeight, doc.page.setMarginLeft, doc.page.setMarginTop], [792, 612, 24, 24]);
  const border = doc.paras[0].positioned[0];
  assert.deepEqual([border.blob.data, border.layout, border.at, border.size], ['BORDER', 'ABOVE_TEXT', [0, 0], [992, 752]], 'border fills the page inside the margins: 744 x 564 pt is 992 x 752 px');
  assert.ok(doc.paras.slice(1).every(p => p.calls.setIndentStart === 46 && p.calls.setIndentEnd === 46), 'text indented inside the border');
  const imgs = doc.paras.flatMap(p => p.images.map(i => [i.blob.name === 'line.png' ? 'LINE' : i.blob.data, i.h]));
  assert.deepEqual(imgs, [['LOGO', 80], ['SIGNATURE', 77], ['LINE', 2]], 'image sizes in pixels: 60, 58 and 1.4 pt');
  const sigAt = doc.paras.findIndex(p => p.images.some(i => i.blob.data === 'SIGNATURE'));
  assert.equal(doc.paras[sigAt].attrs.FONT_SIZE, 1, 'no text gap under the signature');
  assert.equal(doc.paras[sigAt + 1].images[0].blob.name, 'line.png', 'signature sits right on the line');
  assert.equal(doc.paras[sigAt + 1].images[0].w, 373, '280 pt line');
  const sigImg = doc.paras[sigAt].images[0];
  assert.equal(sigImg.w, Math.round(1704 * 77 / 653), 'signature keeps its proportions');
  assert.match(w.tpl.getName(), /^template \(old \d{4}-\d{2}-\d{2}\)$/);
  const setting = w.ss.getSheetByName('PDH Settings').rows.find(r => r[0] === 'Template document')[1];
  assert.ok(!setting.includes(w.tpl.id), 'setting now points to the new template');
  assert.match(w.log.alerts.at(-1), /New template ready/);
});

test('rebuild template without a signature leaves room to sign by hand; answering No changes nothing', () => {
  const w = world();
  w.gs.certRebuildTemplate();
  const doc = w.log.docs.at(-1);
  assert.deepEqual(doc.paras.flatMap(p => p.images.map(i => i.blob.name)), ['logo.png', 'line.png']);
  assert.equal(doc.paras.find(p => p.calls.setSpacingBefore === 40) !== undefined, true, 'room to sign by hand');
  assert.match(w.log.alerts[0], /No signature\.png was found/);
  const n = world({ answer: 'NO' });
  n.addFile(n.root, 'signature.png', 'SIG');
  n.gs.certRebuildTemplate();
  assert.equal(n.log.docs.length, 0);
  assert.equal(n.tpl.getName(), 'template');
});

test('setup makes a missing certificates folder next to the Sheet, else in My Drive', () => {
  const w = load({ 'Check-ins': CHECKS, Attendees: ROSTER });
  w.gs.certSetup();
  assert.deepEqual(w.checkIn.sub.map(f => f.getName()), ['APWA PDH Certificates']);
  const link = w.ss.getSheetByName('PDH Settings').rows.find(r => r[0] === 'Certificates folder')[1];
  assert.ok(link.includes(w.checkIn.sub[0].id));
  const x = load({ 'Check-ins': CHECKS, Attendees: ROSTER }, { sheetNotInDrive: true });
  x.gs.certSetup();
  assert.deepEqual(x.myDrive.sub.map(f => f.getName()), ['APWA PDH Certificates']);
});

test('setup keeps a folder that was moved (found by its link)', () => {
  const w = world();
  w.gs.certSetup();
  assert.equal(w.checkIn.sub.length + w.myDrive.sub.length, 0, 'no new folder made');
});

test('drafts get the default Gmail signature when the Gmail API service is on', () => {
  const w = world({ gmailSendAs: [
    { sendAsEmail: 'other@x.com', isDefault: false, signature: '<div>Wrong one</div>' },
    { sendAsEmail: 'apwann.chair@gmail.com', isPrimary: true, isDefault: true, signature: '<div><b>Randall Rice, PE</b></div><div>Branch Chair &amp; Member</div>' },
  ] });
  w.gs.certPrepare(form);
  w.certs().splice(2);                                   // just Ann
  w.gs.certMake_(true);
  const d = w.log.drafts[0];
  assert.match(d.o.htmlBody, /<br><br><div><b>Randall Rice, PE<\/b><\/div><div>Branch Chair &amp; Member<\/div>$/);
  assert.match(d.body, /\n\nRandall Rice, PE\nBranch Chair & Member$/);
  assert.doesNotMatch(d.o.htmlBody, /Wrong one/);
  assert.doesNotMatch(w.log.alerts.at(-1), /signature/);
});

test('without the Gmail API service, drafts are still made and the pop-up says how to add the signature', () => {
  for (const [opts, re] of [[{}, /turn|Services.*Gmail API/], [{ gmailSendAs: 'fail' }, /Services.*Gmail API/], [{ gmailSendAs: [{ isDefault: true, signature: '' }] }, /no signature set/]]) {
    const w = world(opts);
    w.gs.certPrepare(form);
    w.certs().splice(2);
    w.gs.certMake_(true);
    assert.equal(w.log.drafts.length, 1);
    assert.doesNotMatch(w.log.drafts[0].o.htmlBody, /<br><br>$/);
    assert.match(w.log.alerts.at(-1), re);
  }
});

test('a deleted or cleared header row on Certificates / PDH Settings is put back without losing data', () => {
  // header row deleted: data moved up into row 1
  const w = world();
  w.gs.certPrepare(form);
  w.certs().shift();
  w.ss.getSheetByName('PDH Settings').rows.shift();
  w.gs.certMake_(false);
  assert.deepEqual(w.certs()[0], CERT_HEAD);
  assert.deepEqual(w.certs().slice(1).map(r => r[C.Name]), ['Ann Lee', 'Pat Ray', 'Sam Cho', 'Bo Diaz', 'Dee Nomail'], 'Ann (was in row 1) kept');
  assert.equal(w.log.files.length, 5, 'Ann included, not skipped as a header');
  const st = w.ss.getSheetByName('PDH Settings').rows;
  assert.deepEqual(st[0].slice(0, 2), ['Setting', 'Value']);
  assert.equal(st.filter(r => r[0] === 'Template document').length, 1, 'no duplicate settings');
  // header row cleared in place
  const x = world();
  x.gs.certPrepare(form);
  x.certs()[0] = CERT_HEAD.map(() => '');
  x.gs.certShowPrepare();
  assert.deepEqual(x.certs()[0], CERT_HEAD);
  assert.equal(x.certs().length, 6);
});

const SQUARE = [
  { id: 'EV2', name: 'December Luncheon', date: '2026-12-17', where: '3800 S. Virginia St., Reno, NV 89502', topic: 'Water Scarcity', speaker: 'Doa Ross, PE', pdh: null },
];

test('one step: Make adds a new event with check-ins (details from Square) and makes its certificates', () => {
  const w = world({ details: SQUARE });
  w.gs.certNow_ = () => new Date('2026-12-18T20:00:00Z');
  w.gs.certMake_(true);
  const confirm = w.log.alerts.find(a => /^Make about/.test(a));
  assert.match(confirm, /December Luncheon \(2026-12-17\): 3 checked in\. Topic: Water Scarcity\. Speaker: Doa Ross, PE\. PDH: 1\.0/);
  assert.match(confirm, /Not added \(no topic on Square yet\): November Luncheon/);
  const rows = w.certs().slice(1);
  assert.deepEqual(rows.map(r => r[C.Name]), ['Ann Lee', 'Pat Ray', 'Sam Cho', 'Bo Diaz', 'Dee Nomail']);
  assert.ok(rows.every(r => r[C.Topic] === 'Water Scarcity' && r[C.PDH] === 1 && r[C.Location] === '3800 S. Virginia St., Reno, NV 89502'));
  assert.ok(rows.every(r => r[C.Status]), 'all made in the same run');
  assert.equal(w.log.drafts.length, 4, 'Dee has no email');
});

test('one step: an event already on the tab is not re-added (deleted people stay deleted); old events are ignored', () => {
  const w = world({ details: SQUARE });
  w.gs.certNow_ = () => new Date('2026-12-18T20:00:00Z');
  w.gs.certPrepare(form);
  w.certs().splice(3, 1);                       // chair deletes Sam
  w.certs().forEach((r, i) => { if (i) r[C.Status] = 'Gmail draft saved'; });
  w.gs.certMake_(true);
  assert.match(w.log.alerts.at(-1), /Nothing to make/);
  assert.match(w.log.alerts.at(-1), /November Luncheon/);
  assert.ok(!w.certs().some(r => r[C.Name] === 'Sam Cho'));
  const later = world({ details: [...SQUARE, { id: 'EV1', topic: 'Old topic', date: '2026-11-19' }] });
  later.gs.certNow_ = () => new Date('2027-03-01T20:00:00Z');   // both events long past
  later.gs.certMake_(true);
  assert.match(later.log.alerts.at(-1), /Nothing to make/);
  assert.equal(later.certs().length, 1);
});

test('one step: answering No adds nothing', () => {
  const w = world({ details: SQUARE, answer: 'NO' });
  w.gs.certNow_ = () => new Date('2026-12-18T20:00:00Z');
  w.gs.certMake_(true);
  assert.equal(w.certs().length, 1);
  assert.equal(w.log.files.length, 0);
});

test('sample certificate', () => {
  const w = world();
  w.gs.certSample();
  assert.equal(w.log.files.length, 1);
  assert.match(w.log.files[0].data, /Alex Sample/);
  assert.match(w.log.dialog.html, /Open the sample PDF/);
});

test('make: a row finished meanwhile (from the board, or a second run) is not made twice; moved rows are left', () => {
  const w = world();
  w.gs.certPrepare(form);
  const make = w.gs.certIssue_;
  w.gs.certIssue_ = (sh, i, was, ctx) => {
    if (i === 1) w.certs()[1][C.Status] = 'Gmail draft saved';
    if (i === 2) { const r = w.certs(); [r[2], r[3]] = [r[3], r[2]]; }
    return make(sh, i, was, ctx);
  };
  w.gs.certMake_(true);
  assert.equal(w.certs()[1][C['Cert ID']], '');
  assert.match(w.log.alerts.at(-1), /Row 3 \(Pat Ray\): the rows have moved/);
  assert.equal(new Set(w.log.drafts.map((d) => d.o.attachments[0].name)).size, w.log.drafts.length);
});
