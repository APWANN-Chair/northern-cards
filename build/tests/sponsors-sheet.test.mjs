import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { FakeSpreadsheet, makeServices, loadGs, gsConst } from './fakes.mjs';

// The Sponsors tab lives in its own Google Sheet (Sponsors List), apart from Luncheon Registration, so it can be
// shared with the sponsor contact on its own. These tests give each Sheet ID its own fake Sheet.
const SP = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked', 'Sponsor ID', 'Invoice ID'];
const C = Object.fromEntries(SP.map((h, i) => [h, i]));
const SP_ID = gsConst('checkin.gs', 'SPONSORS_SHEET_ID');
const REG_ID = gsConst('checkin.gs', 'SHEET_ID');
const row = (company, ev, status, email = '') => { const r = SP.map(() => ''); r[C.Company] = company; r[C['Event ID']] = ev; r[C.Status] = status; r[C.Email] = email; r[C.Contact] = 'Pat Ray'; return r; };

function two(sponsorTabs, opts = {}) {
  const reg = new FakeSpreadsheet({ 'Check-ins': [] });
  const spBook = new FakeSpreadsheet(sponsorTabs);
  const s = makeServices(reg, { ...opts, byId: { [SP_ID]: spBook } });
  return { reg, spBook, s };
}

test('the Sponsors List Sheet ID is the same in checkin.gs, certificates.gs and newsletter.gs, and is not Luncheon Registration', () => {
  assert.equal(gsConst('certificates.gs', 'CERT_SPONSORS_SHEET_ID'), SP_ID);
  assert.equal(gsConst('newsletter.gs', 'NL_SPONSORS_SHEET_ID'), SP_ID);
  assert.notEqual(SP_ID, REG_ID);
});

test('a sponsor inquiry goes to the Sponsors List Sheet, not Luncheon Registration, and the email links to it', () => {
  const { reg, spBook, s } = two({ Sponsors: [SP] });
  const gs = loadGs(['checkin.gs'], s.g);
  const r = JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ op: 'sp-inquire', name: 'Pat Ray', company: 'Ray Engineering', email: 'pat@ray.com', eventId: 'EV2', eventName: 'January Luncheon', el: 5000 }) } }).s);
  assert.deepEqual(r, { ok: true });
  assert.equal(spBook.getSheetByName('Sponsors').rows.length, 2);
  assert.equal(reg.getSheetByName('Sponsors'), null);
  assert.match(s.log.sent[0].body, new RegExp('Sponsors List Sheet.*' + SP_ID));
});

test('setup turns the empty first tab of a new Sponsors List Sheet into the Sponsors tab', () => {
  const { reg, spBook, s } = two({ Sheet1: [] }, { props: { ATTENDEES_PASSPHRASE: 'pw' } });
  s.g.Logger = { log() {} };
  loadGs(['checkin.gs'], s.g).setup();
  assert.deepEqual(spBook.getSheets().map(t => t.name), ['Sponsors']);
  assert.deepEqual(spBook.getSheetByName('Sponsors').rows[0], SP);
  assert.equal(reg.getSheetByName('Sponsors'), null);
});

test('sp-list (table tents) reads the Sponsors List Sheet', () => {
  const { s } = two({ Sponsors: [SP, row('Ray Engineering', 'EV2', 'Paid')] }, { props: { ATTENDEES_PASSPHRASE: 'pw' } });
  const gs = loadGs(['checkin.gs'], s.g);
  const key = crypto.createHash('sha256').update('apwa-checkin:pw').digest('hex');
  assert.deepEqual(JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ op: 'sp-list', key }) } }).s), { ok: true, sponsors: { EV2: ['Ray Engineering'] } });
});

test('thank-you drafts (APWA PDH menu in Luncheon Registration) read and update the Sponsors List Sheet', () => {
  const { reg, spBook, s } = two({ Sponsors: [SP, row('Ray Engineering', 'EV2', 'Paid', 'pat@ray.com')] });
  reg.insertSheet('PDH Settings');
  loadGs(['certificates.gs'], s.g).spThankDrafts();
  assert.equal(s.log.drafts.length, 1);
  assert.equal(spBook.getSheetByName('Sponsors').rows[1][C.Status], 'Thanked');
});

test('thank-you drafts: a clear message when the Sponsors List Sheet cannot be opened', () => {
  const reg = new FakeSpreadsheet({});
  const s = makeServices(reg);
  s.g.SpreadsheetApp = { ...s.g.SpreadsheetApp, openById: () => { throw new Error('No access'); } };
  loadGs(['certificates.gs'], s.g).spThankDrafts();
  assert.match(s.log.alerts.at(-1), /Cannot open the Sponsors List Sheet/);
});
