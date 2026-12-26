import assert from 'node:assert/strict';
import test from 'node:test';
import { SP_C, SP_HEAD } from '../src/constants.js';
import { runRunbookCrons } from '../src/runbook.js';
import { createMemoryKV, createMockSheets } from './helpers.mjs';

const row = (o) => SP_HEAD.map((h) => o[h] ?? '');
const paid = (Company, id, o = {}) => row({
  Received: '2027-01-02T10:00:00Z', Company, Contact: 'Pat Lee', Email: `${Company.toLowerCase()}@x.com`, Luncheon: 'January Luncheon (Thu, Jan 21)', 'Event ID': id, Status: 'Paid', Amount: 400, ...o,
});

function world(rows, settings) {
  const sheets = createMockSheets({ 'sponsors!Sponsors': [SP_HEAD, ...rows], ...(settings ? { 'checkin!PDH Settings': settings } : {}) });
  const env = { APWA_KV: createMemoryKV(), CHECKIN_SHEET_ID: 'checkin', SPONSORS_SHEET_ID: 'sponsors', CHAIR_EMAIL: 'chair@apwann.org', SPONSOR_THANKS_MODE: 'send' };
  const sent = [];
  const deps = {
    sheets,
    events: [],
    eventDetails: [{ id: 'JAN', name: 'January Luncheon', date: '2027-01-21' }, { id: 'FEB', name: 'February Luncheon', date: '2027-02-18' }],
    sendEmail: async (m) => { if (m.nudgeType === 'sponsor_thanks') sent.push(m); },
  };
  const run = async (iso) => (await runRunbookCrons(new Date(iso), env, deps)).sponsorThanks;
  const status = () => sheets.sheets.get('sponsors!Sponsors').slice(1).map((r) => r[SP_C.Status]);
  return { sheets, env, sent, deps, run, status };
}

test('sponsor thank-yous go to Paid sponsors the morning after the luncheon, once, and mark them Thanked', async () => {
  const w = world([
    paid('Acme', 'JAN'),
    paid('Early', 'm202701', { Luncheon: 'January 2027 luncheon' }),   // chose the month before the event existed
    paid('Later', 'FEB'),
    paid('Unpaid', 'JAN', { Status: 'Confirmed' }),
    paid('Gone', 'JAN', { Status: 'Declined' }),
    paid('NoMail', 'JAN', { Email: '' }),
    paid('NoMonth', ''),
  ], [['Setting', 'Value'], ['Signed by', 'New Chair, PE'], ['Sponsor thank-you subject', 'Thanks, {{COMPANY}}']]);

  await w.run('2027-01-21T17:00:00Z');                 // 9 AM on the day itself
  await w.run('2027-01-22T16:00:00Z');                 // 8 AM the next day
  assert.equal(w.sent.length, 0);

  assert.deepEqual(await w.run('2027-01-22T17:00:00Z'), [{ company: 'Acme', status: 'thanked' }, { company: 'Early', status: 'thanked' }]);
  assert.deepEqual(w.sent.map((m) => [m.to, m.subject, m.replyTo]), [['acme@x.com', 'Thanks, Acme', 'chair@apwann.org'], ['early@x.com', 'Thanks, Early', 'chair@apwann.org']]);
  assert.match(w.sent[0].text, /^Hi Pat,/);
  assert.match(w.sent[0].text, /thank you to Acme for sponsoring the January Luncheon\./);
  assert.match(w.sent[0].text, /New Chair, PE/);
  assert.doesNotMatch(w.sent[0].text, /\{\{/);
  assert.deepEqual(w.status(), ['Thanked', 'Thanked', 'Paid', 'Confirmed', 'Declined', 'Paid', 'Paid']);
  assert.equal(w.sheets.sheets.get('sponsors!Sponsors')[1][SP_C.Thanked], '2027-01-22');

  await w.run('2027-01-23T17:00:00Z');
  assert.equal(w.sent.length, 2, 'nobody is thanked twice');
});

test('sponsor thank-yous are only drafts unless sending is turned on', async () => {
  const w = world([paid('Acme', 'JAN', { 'Sponsor ID': 'sp_1', Notes: 'Paying by check' })]);
  const asked = [];
  Object.assign(w.env, { SPONSOR_THANKS_MODE: 'draft', CHECKIN_URL: 'https://script.test/exec', DRAFT_API_KEY: 'k' });
  let up = false;
  w.deps.fetchImpl = async (url, init) => { asked.push(JSON.parse(init.body)); return new Response(JSON.stringify(up ? { ok: true } : { ok: false, error: 'busy' })); };
  const thanks = () => asked.filter((b) => b.op === 'draft-email');

  assert.deepEqual(await w.run('2027-01-22T17:00:00Z'), [{ company: 'Acme', status: 'failed' }]);
  up = true;
  assert.deepEqual(await w.run('2027-01-23T17:00:00Z'), [{ company: 'Acme', status: 'drafted' }]);
  assert.equal(thanks().length, 2);
  assert.deepEqual([thanks()[1].to, thanks()[1].eventKey], ['acme@x.com', 'thanks_sp_1']);
  assert.match(thanks()[1].body, /^Hi Pat,[\s\S]*at a luncheon soon\.$/, 'the Gmail signature signs it, not the message');
  assert.match(thanks()[1].signoff, /, PE\nBranch Chair, /, 'for an account without a signature');
  assert.equal(w.sent.length, 0, 'nothing is emailed');
  assert.deepEqual(w.status(), ['Paid']);
  assert.equal(w.sheets.sheets.get('sponsors!Sponsors')[1][SP_C.Notes], 'Paying by check; Thank-you draft saved in Gmail 2027-01-23');

  // One draft only, and turning sending on later does not email someone who already has one.
  await w.run('2027-01-24T17:00:00Z');
  w.env.SPONSOR_THANKS_MODE = 'send';
  await w.run('2027-01-25T17:00:00Z');
  assert.equal(thanks().length, 2);
  assert.equal(w.sent.length, 0);
  assert.deepEqual(w.status(), ['Paid']);
});

test('sponsor thank-yous are signed even when the message on PDH Settings has no signer', async () => {
  const w = world([paid('Acme', 'JAN')], [['Sponsor thank-you message', 'Hi {{CONTACT_FIRST}}, thanks!'], ['Signed by', 'New Chair, PE'], ['Signer title', 'Branch Chair'], ['Provider', 'APWA']]);
  await w.run('2027-01-22T17:00:00Z');
  assert.equal(w.sent[0].text, 'Hi Pat, thanks!\n\nNew Chair, PE\nBranch Chair, APWA');
});

test('sponsor thank-yous: a late payment is thanked, an old one is not, and a failure is retried without repeats', async () => {
  const late = world([paid('Late', 'JAN')]);
  await late.run('2027-02-10T17:00:00Z');
  assert.equal(late.sent.length, 1);
  const old = world([paid('Old', 'JAN')]);
  await old.run('2027-04-15T16:00:00Z');
  assert.equal(old.sent.length, 0);

  const w = world([paid('Down', 'JAN'), paid('Fine', 'JAN')]);
  const send = w.deps.sendEmail;
  w.deps.sendEmail = async (m) => { if (m.to === 'down@x.com') throw new Error('busy'); return send(m); };
  assert.deepEqual((await w.run('2027-01-22T17:00:00Z')).map((r) => r.status), ['failed', 'thanked']);
  assert.deepEqual(w.status(), ['Paid', 'Thanked']);

  // Sent, but the Sheet could not be updated: the next run marks it without sending again.
  w.deps.sendEmail = send;
  const update = w.sheets.updateValues;
  w.sheets.updateValues = async () => { throw new Error('sheet down'); };
  await w.run('2027-01-23T17:00:00Z');
  assert.deepEqual(w.sent.map((m) => m.to), ['fine@x.com', 'down@x.com']);
  assert.deepEqual(w.status(), ['Paid', 'Thanked']);
  w.sheets.updateValues = update;
  await w.run('2027-01-24T17:00:00Z');
  assert.equal(w.sent.length, 2);
  assert.deepEqual(w.status(), ['Thanked', 'Thanked']);
});
