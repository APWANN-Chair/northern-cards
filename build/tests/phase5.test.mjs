import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { CHECKS, ROSTER, load } from './fixtures.mjs';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';
import { withTurnstile, TS_API } from '../turnstile.mjs';
import { clean, normalizeSponsorItem } from '../sponsors.mjs';

const BUILD = path.resolve(import.meta.dirname, '..');

const CERT_HEAD = ['Cert ID', 'Event ID', 'Event', 'Date', 'Name', 'Email', 'PDH', 'Topic', 'Speaker', 'Location', 'Attendee ID', 'Note', 'Status', 'PDF', 'Issued'];
const PDH_INDEX_HEAD = ['Cert ID', 'Email', 'Name', 'Event', 'Date', 'Topic', 'PDH', 'Drive File ID', 'Issued At'];
const SNAPSHOTS_HEAD = ['Event ID', 'Event', 'Date', 'Registered', 'Checked In', 'No Show', 'PDH Issued', 'Archived At'];

const SP_HEAD_14 = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID', 'Invoice ID'];
const SP_HEAD_12 = SP_HEAD_14.slice(0, 12);

test('certificates.gs: Make certificates syncs issued certs to PDH Index with drive_file_id', () => {
  const w = load({ 'Check-ins': CHECKS, Attendees: ROSTER });
  w.ss.insertSheet('PDH Settings').rows = [
    ['Setting', 'Value'],
    ['Template document', 'https://docs.google.com/document/d/' + w.tpl.id + '/edit'],
    ['Certificates folder', w.root.getUrl()],
  ];
  w.gs.certPrepare({
    eventId: 'EV2',
    eventName: 'December Luncheon',
    topic: 'Pavement Preservation',
    speaker: 'Jo Smith, PE',
    pdh: '1.5',
    date: '2026-12-17',
    location: 'Reno, NV',
  });
  w.gs.certMake_(false);

  const idxSh = w.ss.getSheetByName('PDH Index');
  assert.ok(idxSh, 'PDH Index tab created');
  assert.deepEqual(idxSh.rows[0], PDH_INDEX_HEAD);
  assert.equal(idxSh.rows.length, 6, '5 issued certificates synced');

  const ann = idxSh.rows[1];
  assert.equal(ann[0], 'NN-20261217-001');
  assert.equal(ann[1], 'ann@city.gov');
  assert.equal(ann[2], 'Ann Lee');
  assert.equal(ann[3], 'December Luncheon');
  assert.equal(ann[4], '2026-12-17');
  assert.equal(ann[5], 'Pavement Preservation');
  assert.equal(ann[6], 1.5);
  assert.ok(String(ann[7]).startsWith('file'), 'drive_file_id extracted from pdf.getId()');
  assert.equal(Object.prototype.toString.call(ann[8]), '[object Date]');

  // Upserting the same Cert ID updates in place without duplicating rows
  const updated = w.gs.certSyncPdhIndex_([{
    certId: 'NN-20261217-001',
    email: 'ANN.NEW@CITY.GOV',
    name: 'Ann Lee, PE',
    event: 'December Luncheon',
    date: '2026-12-17',
    topic: 'Updated Topic',
    pdh: 2,
    pdfUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view',
    issuedAt: '2026-12-18T12:00:00Z',
  }]);
  assert.equal(updated, 1);
  assert.equal(idxSh.rows.length, 6, 'no duplicate row created on upsert');
  assert.equal(idxSh.rows[1][1], 'ann.new@city.gov');
  assert.equal(idxSh.rows[1][2], 'Ann Lee, PE');
  assert.equal(idxSh.rows[1][5], 'Updated Topic');
  assert.equal(idxSh.rows[1][6], 2);
  assert.equal(idxSh.rows[1][7], '1AbCdEfGhIjKlMnOpQrStUvWxYz');
});

test('certificates.gs: certArchiveEvent_ backfills PDH Index and writes Event Snapshots BEFORE deleting rows', () => {
  const driveUrl = 'https://drive.google.com/file/d/1DriveFileIdForArchivedCert123/view';
  const certRow = ['NN-20261217-004', 'EV2', 'December Luncheon', new Date('2026-12-17T20:00:00Z'), 'Ann Lee', 'Ann@City.gov', 1, 'Water Scarcity', 'Jo', 'Reno', 'a1', '', 'Gmail draft saved', driveUrl, new Date('2026-12-17T22:00:00Z')];
  const w = load({
    'Check-ins': CHECKS,
    Attendees: ROSTER,
    Certificates: [CERT_HEAD, certRow],
  });
  w.gs.certNow_ = () => new Date('2026-12-21T20:00:00Z');

  // Spy on deleteRow across all three tabs to prove PDH Index & Event Snapshots exist BEFORE any deletion
  let checkedBeforeFirstDelete = false;
  for (const tabName of ['Attendees', 'Check-ins', 'Certificates']) {
    const sh = w.ss.getSheetByName(tabName);
    const origDelete = sh.deleteRow.bind(sh);
    sh.deleteRow = (rowNum) => {
      if (!checkedBeforeFirstDelete) {
        const idxSh = w.ss.getSheetByName('PDH Index');
        const snapSh = w.ss.getSheetByName('Event Snapshots');
        assert.ok(idxSh && idxSh.rows.length === 2, 'PDH Index populated before first deleteRow');
        assert.ok(snapSh && snapSh.rows.length === 2, 'Event Snapshots populated before first deleteRow');
        // Source rows in Attendees/Check-ins/Certificates are still present when snapshot/index were written
        checkedBeforeFirstDelete = true;
      }
      return origDelete(rowNum);
    };
  }

  w.gs.certArchive();
  assert.ok(checkedBeforeFirstDelete, 'deleteRow was invoked');

  const idxSh = w.ss.getSheetByName('PDH Index');
  assert.deepEqual(idxSh.rows[0], PDH_INDEX_HEAD);
  assert.equal(idxSh.rows.length, 2);
  assert.equal(idxSh.rows[1][0], 'NN-20261217-004');
  assert.equal(idxSh.rows[1][1], 'ann@city.gov');
  assert.equal(idxSh.rows[1][7], '1DriveFileIdForArchivedCert123');

  const snapSh = w.ss.getSheetByName('Event Snapshots');
  assert.deepEqual(snapSh.rows[0], SNAPSHOTS_HEAD);
  assert.equal(snapSh.rows.length, 2);
  // EV2 in fixtures: 3 registered (a1, a2, a3), 3 checked in (a1, a2, a4), 1 no show (a3), 1 PDH issued (a1)
  assert.deepEqual(snapSh.rows[1].slice(0, 7), ['EV2', 'December Luncheon', '2026-12-17', 3, 3, 1, 1]);
  assert.equal(Object.prototype.toString.call(snapSh.rows[1][7]), '[object Date]');

  // Second archive run after a late check-in updates Event Snapshots instead of duplicating
  w.ss.getSheetByName('Check-ins').appendRow(['EV2', 'December Luncheon', 'late', 'Lee Late', true, 'Randy', new Date('2026-12-17T20:00:00Z'), new Date()]);
  w.gs.certArchive();
  assert.equal(snapSh.rows.length, 2, 'Event Snapshots updated in place');
  assert.deepEqual(snapSh.rows[1].slice(0, 7), ['EV2', 'December Luncheon', '2026-12-17', 3, 4, 1, 1]);
});

test('certificates.gs: onOpen includes Add presenter PDH row... and certAddPresenterRow appends a row', () => {
  const menuItems = [];
  const w = load({ 'Check-ins': CHECKS, Attendees: ROSTER });
  w.g.SpreadsheetApp.getUi = () => {
    const ui = {
      Button: { YES: 'YES', NO: 'NO', OK: 'OK' },
      ButtonSet: { YES_NO: 'YES_NO', OK: 'OK', OK_CANCEL: 'OK_CANCEL' },
      alert() { return 'YES'; },
      showModalDialog(h, t) { w.log.dialog = { html: h.html, title: t }; },
      createMenu() {
        const m = {
          addItem(label, fn) { menuItems.push([label, fn]); return m; },
          addSeparator() { return m; },
          addToUi() { w.log.menu = true; },
        };
        return m;
      },
    };
    return ui;
  };
  w.gs.onOpen();
  assert.ok(menuItems.some(([label, fn]) => label === 'Add presenter PDH row...' && fn === 'certAddPresenterRow'));
  assert.ok(menuItems.some(([, fn]) => fn === 'certShowPrepare'));
  assert.ok(menuItems.some(([, fn]) => fn === 'certMakeWithDrafts'));
  assert.ok(menuItems.some(([, fn]) => fn === 'certArchive'));

  // Calling with no args opens a valid modal dialog
  w.gs.certAddPresenterRow();
  assert.equal(w.log.dialog.title, 'Add presenter PDH row');
  const js = /<script>([\s\S]*)<\/script>/.exec(w.log.dialog.html)[1];
  assert.doesNotThrow(() => new Function(js));

  // Calling with form object appends row to Certificates
  const msg = w.gs.certAddPresenterRow({
    eventId: 'EV2',
    eventName: 'December Luncheon',
    name: 'Jo Smith, PE',
    email: 'jo@smith.com',
    topic: 'Water Scarcity',
    pdh: 1.5,
    date: '2026-12-17',
    location: 'Reno, NV',
  });
  assert.match(msg, /Added presenter PDH row for Jo Smith, PE/);
  const rows = w.ss.getSheetByName('Certificates').rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], 'EV2');
  assert.equal(rows[1][4], 'Jo Smith, PE');
  assert.equal(rows[1][5], 'jo@smith.com');
  assert.equal(rows[1][6], 1.5);
  assert.equal(rows[1][7], 'Water Scarcity');
  assert.equal(rows[1][11], 'Presenter PDH');

  assert.throws(() => w.gs.certAddPresenterRow({ name: '', topic: 'X', date: '2026-12-17' }), /presenter name/i);
  assert.throws(() => w.gs.certAddPresenterRow({ name: 'Jo', email: 'bad', topic: 'X', date: '2026-12-17' }), /email/i);
});

test('checkin.gs: SP_HEAD preserves first 12 columns and appends Sponsor ID & Invoice ID; spBoard_ returns logo, sponsorId, invoiceId', () => {
  const row14 = [
    new Date('2026-12-01T10:00:00Z'), 'Certerra', 'Pat Ray', 'pat@certerra.com', '775-555-0100',
    'March 2027 luncheon', 'm202703', 'Paid', 500, 'https://cdn.apwann.org/logos/sp1.png',
    'Table tent logo ready', new Date('2026-12-02T10:00:00Z'), 'sp_abc123', 'inv_999',
  ];
  const row12 = [
    new Date('2026-11-01T10:00:00Z'), 'Legacy Co', 'Al', 'al@legacy.com', '',
    'November 2026 luncheon', 'EV1', 'Confirmed', '', '', 'Old 12-col row', '',
  ];
  const ss = new FakeSpreadsheet({ Sponsors: [SP_HEAD_14, row14, row12] });
  const s = makeServices(ss, { props: { ATTENDEES_PASSPHRASE: 'pw' } });
  const gs = loadGs(['checkin.gs'], s.g);

  const [spHead, spC] = vm.runInContext('[SP_HEAD, SP_C]', gs);
  assert.deepEqual(Array.from(spHead), SP_HEAD_14);
  for (let i = 0; i < 12; i++) assert.equal(spC[SP_HEAD_12[i]], i, `col ${SP_HEAD_12[i]} stays at index ${i}`);
  assert.equal(spC['Sponsor ID'], 12);
  assert.equal(spC['Invoice ID'], 13);

  // Also verify spSheet_() auto-heals a 12-column Sponsors tab header to 14 columns
  const legacySs = new FakeSpreadsheet({ Sponsors: [SP_HEAD_12, row12] });
  const legacyServices = makeServices(legacySs, { props: { ATTENDEES_PASSPHRASE: 'pw' } });
  const legacyGs = loadGs(['checkin.gs'], legacyServices.g);
  legacyGs.spSheet_();
  assert.deepEqual(legacySs.getSheetByName('Sponsors').rows[0], SP_HEAD_14);

  const key = crypto.createHash('sha256').update('apwa-checkin:pw').digest('hex');
  const res = JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ op: 'sp-board', key }) } }).s);
  assert.equal(res.ok, true);
  assert.equal(res.sponsors.length, 2);

  const [sp1, sp2] = res.sponsors;
  assert.equal(sp1.company, 'Certerra');
  assert.equal(sp1.logo, 'https://cdn.apwann.org/logos/sp1.png');
  assert.equal(sp1.sponsorId, 'sp_abc123');
  assert.equal(sp1.invoiceId, 'inv_999');

  // Backwards compatible with 12-column rows
  assert.equal(sp2.company, 'Legacy Co');
  assert.equal(sp2.logo, '');
  assert.equal(sp2.sponsorId, '');
  assert.equal(sp2.invoiceId, '');
});

test('public page templates (pdh.html, speak.html, sponsor-logo.html) syntax, Turnstile, and build.mjs wiring', () => {
  const pages = [
    { file: 'pdh.html', out: 'pdh/index.html', actions: ["'pdh'"] },
    { file: 'speak.html', out: 'speak/index.html', actions: ["'speak'"] },
    { file: 'sponsor-logo.html', out: 'sponsor/logo/index.html', actions: ["'sponsor-logo'"] },
  ];
  const KEY = '0x4AAAAAAAsitekeyAB';

  for (const p of pages) {
    const html = fs.readFileSync(path.join(BUILD, p.file), 'utf8');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script, `${p.file} has inline <script>`);
    assert.doesNotThrow(() => new Function(script), `${p.file} script parses cleanly`);
    assert.ok(html.includes('/*TS*/""'), `${p.file} has /*TS*/ placeholder`);
    assert.ok(html.includes('<!--TURNSTILE-->'), `${p.file} has <!--TURNSTILE--> placeholder`);

    const off = withTurnstile(html, '');
    assert.doesNotMatch(off, /challenges\.cloudflare\.com/);
    assert.match(off, /const TS="";/);

    const on = withTurnstile(html, KEY);
    assert.ok(on.includes('<script src="' + TS_API + '" async defer></script>'));
    assert.ok(on.includes('const TS="' + KEY + '";'));
    for (const a of p.actions) assert.ok(html.includes(a), `${p.file} includes Turnstile action ${a}`);
  }

  const pdhHtml = fs.readFileSync(path.join(BUILD, 'pdh.html'), 'utf8');
  assert.match(pdhHtml, /\/api\/public\/pdh/);
  assert.match(pdhHtml, /\/api\/public\/pdh\/lookup/);
  assert.match(pdhHtml, /name="website"/);
  assert.match(pdhHtml, /PDH Attendance Summary/);
  assert.match(pdhHtml, /window\.print\(\)/);

  const speakHtml = fs.readFileSync(path.join(BUILD, 'speak.html'), 'utf8');
  assert.match(speakHtml, /\/api\/public\/speak\/topics/);
  assert.match(speakHtml, /\/api\/public\/speak/);
  assert.match(speakHtml, /What Northern Nevada public works pros want to hear about/);
  assert.match(speakHtml, /createElement\('canvas'\)/);
  assert.match(speakHtml, /image\/png/);

  const logoHtml = fs.readFileSync(path.join(BUILD, 'sponsor-logo.html'), 'utf8');
  assert.match(logoHtml, /\/api\/public\/sponsor\/logo/);
  assert.match(logoHtml, /\.\.\/\.\.\/assets\/logo\.png/);
  assert.match(logoHtml, /createElement\('canvas'\)/);
  assert.match(logoHtml, /image\/png/);
  assert.match(logoHtml, /MAX_WIDTH=800/);
  assert.match(logoHtml, /MAX_BYTES=200000/);
  assert.match(logoHtml, /\.svg/);

  const buildSrc = fs.readFileSync(path.join(BUILD, 'build.mjs'), 'utf8');
  assert.match(buildSrc, /writeIfChanged\('pdh\/index\.html',\s*withTurnstile\(read\('build\/pdh\.html'\)/);
  assert.match(buildSrc, /writeIfChanged\('speak\/index\.html',\s*withTurnstile\(read\('build\/speak\.html'\)/);
  assert.match(buildSrc, /writeIfChanged\('sponsor\/logo\/index\.html',\s*withTurnstile\(read\('build\/sponsor-logo\.html'\)/);
});

test('pdh.html renders request form and ?token= year-grouped summary in VM', async () => {
  const html = fs.readFileSync(path.join(BUILD, 'pdh.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const makeCtx = (search, fetchImpl) => {
    const els = {};
    const el = id => ({
      id,
      innerHTML: '',
      className: '',
      addEventListener() {},
      querySelector: () => ({ isConnected: false }),
    });
    const document = { getElementById: id => (els[id] ??= el(id)) };
    const ctx = {
      document,
      location: { search, pathname: '/pdh/' },
      URLSearchParams,
      setTimeout,
      fetch: fetchImpl,
      Image: class {},
      window: { print() {} },
    };
    vm.runInNewContext(script, ctx);
    return els;
  };

  const elsForm = makeCtx('', async () => ({ ok: true, json: async () => ({ ok: true }) }));
  assert.match(elsForm.v.innerHTML, /<form id="f"/);
  assert.match(elsForm.v.innerHTML, /name="website"/);

  let fetchedUrl = '';
  const elsSummary = makeCtx('?token=tok123', async (u) => {
    fetchedUrl = u;
    return {
      ok: true,
      json: async () => ({
        ok: true,
        email: 'ann@city.gov',
        totalPdh: 3.5,
        years: [
          {
            year: '2026',
            totalPdh: 2.5,
            certificates: [
              { certId: 'NN-20261217-001', name: 'Ann Lee', date: '2026-12-17', event: 'Dec Luncheon', topic: 'Pavement', pdh: 1, pdfUrl: '/api/public/pdh/pdf?token=tok123&cert=NN-20261217-001' },
              { certId: 'NN-20261119-002', name: 'Ann Lee', date: '2026-11-19', event: 'Nov Luncheon', topic: 'Water', pdh: 1.5, driveFileId: 'drive123' },
            ],
          },
          {
            year: '2025',
            totalPdh: 1,
            certificates: [
              { certId: 'NN-20251015-003', name: 'Ann Lee', date: '2025-10-15', event: 'Oct Luncheon', topic: 'Bridges', pdh: 1, pdfUrl: '/api/public/pdh/pdf?token=tok123&cert=NN-20251015-003' },
            ],
          },
        ],
      }),
    };
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(fetchedUrl, '/api/public/pdh/lookup?token=tok123');
  assert.match(elsSummary.v.innerHTML, /PDH Attendance Summary/);
  assert.match(elsSummary.v.innerHTML, /2026.*2\.5 PDH hours/);
  assert.match(elsSummary.v.innerHTML, /2025.*1\.0 PDH hours/);
  assert.match(elsSummary.v.innerHTML, /NN-20261217-001/);
  assert.match(elsSummary.v.innerHTML, /Download PDF/);
  assert.match(elsSummary.v.innerHTML, /Print Summary/);
});

test('speak.html loads requested topics and renders all speaker proposal fields in VM', async () => {
  const html = fs.readFileSync(path.join(BUILD, 'speak.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const els = {};
  const el = id => ({
    id,
    innerHTML: '',
    hidden: true,
    className: '',
    addEventListener() {},
    querySelector: () => ({ isConnected: false }),
  });
  const document = { getElementById: id => (els[id] ??= el(id)) };
  let topicsUrl = '';
  vm.runInNewContext(script, {
    document,
    setTimeout,
    Image: class {},
    fetch: async (u) => {
      topicsUrl = u;
      return { ok: true, json: async () => ({ ok: true, topics: ['AI in Traffic Ops', 'Winter Maintenance'] }) };
    },
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(topicsUrl, '/api/public/speak/topics');
  assert.equal(els['topics-box'].hidden, false);
  assert.match(els['topics-list'].innerHTML, /AI in Traffic Ops/);
  assert.match(els['topics-list'].innerHTML, /Winter Maintenance/);
  for (const field of ['name', 'credentials', 'organization', 'email', 'phone', 'title', 'abstract', 'objectives', 'preferredMonths', 'avNeeds', 'website']) {
    assert.ok(els.v.innerHTML.includes(`name="${field}"`), `speak form has field ${field}`);
  }
  assert.match(els.v.innerHTML, /id="hs" type="file"/);
});

test('sponsors.mjs and tent.html support both plain string sponsors and { name, logoUrl } objects', () => {
  const cleaned = clean({
    EV1: [
      'Plain Co',
      { name: 'Certerra', logoUrl: 'https://cdn.apwann.org/logos/certerra.png' },
      { name: 'Plain Co', logoUrl: 'https://cdn.apwann.org/logos/plain.png' },
      { name: 'Bad Url Co', logoUrl: 'javascript:alert(1)' },
    ],
  }, ['EV1']);

  assert.deepEqual(cleaned, {
    EV1: [
      { name: 'Plain Co', logoUrl: 'https://cdn.apwann.org/logos/plain.png' },
      { name: 'Certerra', logoUrl: 'https://cdn.apwann.org/logos/certerra.png' },
      'Bad Url Co',
    ],
  });
  assert.equal(normalizeSponsorItem('<b>Acme</b>'), 'bAcme/b');

  // tent.html rendering: plain strings vs objects with logoUrl
  const tentHtml = fs.readFileSync(path.join(BUILD, 'tent.html'), 'utf8');
  const script = tentHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

  const renderTent = sponsors => {
    const r = { innerHTML: '' };
    const src = script.replace('/*EVENT*/{}', JSON.stringify({ id: 'EV1', name: 'Test Luncheon', when: 'Thu', where: 'Reno', sponsors }));
    vm.runInNewContext(src, { document: { getElementById: () => r } });
    return r.innerHTML;
  };

  const plainOut = renderTent(['Certerra', 'J-U-B']);
  assert.match(plainOut, /Certerra · J-U-B/);
  assert.doesNotMatch(plainOut, /sp-item/);

  const logoOut = renderTent([{ name: 'Certerra', logoUrl: 'https://cdn.apwann.org/logos/certerra.png' }, 'J-U-B']);
  assert.match(logoOut, /<img src="https:\/\/cdn\.apwann\.org\/logos\/certerra\.png" alt="Certerra"/);
  assert.match(logoOut, /<span class="sp-item">J-U-B<\/span>/);
});
