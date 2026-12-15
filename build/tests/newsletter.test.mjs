import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';

const SP = ['Received', 'Company', 'Contact', 'Email', 'Phone', 'Luncheon', 'Event ID', 'Status', 'Amount', 'Logo', 'Notes', 'Thanked'];
const sp = (company, ev, status) => { const r = SP.map(() => ''); r[1] = company; r[6] = ev; r[7] = status; return r; };
const EVENTS = [{ id: 'EVJ', name: 'January Luncheon', start: '2027-01-21T19:30:00Z', when: 'Thu, Jan 21 · 11:30 AM', where: '3800 S. Virginia St., Reno', url: 'https://apwa-northern-nevada.square.site/product/jan/1' }];
const DETAILS = [
  { id: 'EVJ', name: 'January Luncheon', date: '2027-01-21', topic: 'Water Scarcity', speaker: 'Doa Ross, PE' },
  { id: 'EVD', name: 'December Luncheon', date: '2026-12-17', topic: '', speaker: '' },
  { id: 'EVN', name: 'November Luncheon', date: '2026-11-19', topic: 'Crash Data', speaker: 'D. H.' },
];
const JOBS = [
  { id: 'j1', agency: 'Washoe County', title: 'Civil Engineer II', url: 'https://jobs.example/j1', location: 'Reno, NV', closes: 'Jan 5, 2027' },
  { id: 'j2', agency: 'City of Sparks', title: '<b>Inspector</b>', url: 'https://jobs.example/j2', location: 'Sparks, NV', closes: 'Closes in 2 weeks' },
];

function world({ members = [['Ann', 'ann@x.com'], ['Bo', 'BO@x.com'], ['Dup', 'ann@x.com'], ['Bad', 'nope'], ['', '']], note = 'Happy holidays!', jobs = JOBS, today = '2026-12-20', answer, props, gmail } = {}) {
  const ss = new FakeSpreadsheet({ Members: [['Name', 'E-mail Address'], ...members],
    Sponsors: [SP, sp('Ray Engineering', 'EVD', 'Paid'), sp('Wood Rodgers', 'EVD', 'Thanked'), sp('Maybe Inc', 'EVD', 'Inquiry'), sp('Old Co', 'EVN', 'Paid')] });
  const s = makeServices(ss, { answer, props });
  const fetched = [];
  const g = { ...s.g,
    UrlFetchApp: { fetch(url) { fetched.push(url); const body = /events\.json$/.test(url) ? EVENTS : /event-details\.json$/.test(url) ? DETAILS : /jobs\.json$/.test(url) ? jobs : null;
      return { getResponseCode: () => (body ? 200 : 404), getContentText: () => JSON.stringify(body) }; } },
    Session: { getScriptTimeZone: () => 'America/Los_Angeles', getEffectiveUser: () => ({ getEmail: () => 'apwannchair@gmail.com' }) } };
  if (gmail) g.Gmail = gmail;
  const gs = loadGs(['newsletter.gs'], g);
  gs.nlToday_ = () => new Date(today + 'T20:00:00Z');
  gs.nlSetup();
  const tab = ss.getSheetByName('Newsletter');
  const set = (k, v) => { const r = tab.rows.find(r => r[0] === k); r[1] = v; };
  if (note) set("Chair's note", note);
  return { ss, gs, log: s.log, fetched, set, tab, checkIn: s.checkIn, addFile: s.addFile };
}

test('newsletter draft: to the chapter account, every member in Bcc once, nothing sent', () => {
  const w = world();
  w.gs.nlBuildDraft();
  assert.equal(w.log.sent.length, 0);
  assert.equal(w.log.drafts.length, 1);
  const d = w.log.drafts[0];
  assert.equal(d.to, 'apwannchair@gmail.com');
  assert.equal(d.o.bcc, 'ann@x.com,bo@x.com');
  assert.match(d.subject, /December 2026/);
});

test('newsletter content: chair note, next luncheon with register link, new jobs, last luncheon sponsors, leave link', () => {
  const w = world();
  w.gs.nlBuildDraft();
  const { body, o } = w.log.drafts[0];
  assert.match(body, /Happy holidays!/);
  assert.match(body, /January Luncheon[\s\S]*Thu, Jan 21[\s\S]*Water Scarcity[\s\S]*Doa Ross, PE[\s\S]*https:\/\/apwa-northern-nevada\.square\.site\/product\/jan\/1/);
  assert.match(body, /Civil Engineer II[\s\S]*Washoe County[\s\S]*Closes: Jan 5, 2027/);
  assert.match(body, /Inspector[\s\S]*Closes in 2 weeks/); assert.doesNotMatch(body, /Closes: Closes/);
  assert.match(body, /Thank you to our December Luncheon sponsors: Ray Engineering, Wood Rodgers/);
  assert.doesNotMatch(body, /Maybe Inc|Old Co/);
  assert.match(body, /https:\/\/awpann-chair\.github\.io\/northern-cards\/join\/\?leave/);
  assert.match(o.htmlBody, /<a href="https:\/\/apwa-northern-nevada\.square\.site\/product\/jan\/1"/);
  assert.match(o.htmlBody, /&lt;b&gt;Inspector&lt;\/b&gt;/, 'job titles are escaped');
  assert.doesNotMatch(o.htmlBody, /<b>Inspector/);
});

test('newsletter jobs: only postings not in the last newsletter; a rebuild within 14 days keeps the same jobs', () => {
  const w = world();
  w.gs.nlBuildDraft();
  assert.match(w.log.drafts[0].body, /Civil Engineer II/);
  w.gs.nlBuildDraft();
  assert.match(w.log.drafts[1].body, /Civil Engineer II/, 'rebuilt the same month: same jobs');
  w.gs.nlToday_ = () => new Date('2027-01-25T20:00:00Z');
  w.gs.nlBuildDraft();
  assert.doesNotMatch(w.log.drafts[2].body, /Civil Engineer II|Inspector/);
  assert.match(w.log.drafts[2].body, /No new postings since the last newsletter/);
});

test('newsletter: sections drop out cleanly when data is missing; empty note is fine', () => {
  const w = world({ note: '', jobs: null });
  w.gs.nlBuildDraft();
  const { body } = w.log.drafts[0];
  assert.doesNotMatch(body, /undefined|null|\{\{/);
  assert.doesNotMatch(body, /Job openings/);
});

test('newsletter: warns near the Gmail recipient limit, stops when there are no members, No cancels', () => {
  const many = Array.from({ length: 460 }, (_, i) => ['N' + i, 'p' + i + '@x.com']);
  const w = world({ members: many });
  w.gs.nlBuildDraft();
  assert.match(w.log.alerts.join('\n'), /460 members[\s\S]*500/);
  const x = world({ members: [] });
  x.gs.nlBuildDraft();
  assert.equal(x.log.drafts.length, 0);
  assert.match(x.log.alerts.at(-1), /No member email addresses/);
  const y = world({ answer: 'NO' });
  y.gs.nlBuildDraft();
  assert.equal(y.log.drafts.length, 0);
});

// A real Apps Script limit: GmailApp.createDraft throws "Limit Exceeded: Email Recipients Per Message" over 50.
const fakeGmail = () => { const made = []; return { made, Users: { Drafts: { create: (res, user) => { made.push({ res, user }); return { id: 'r1' }; } }, Settings: { SendAs: { list: () => ({ sendAs: [] }) } } } }; };
const decode = raw => { const mime = Buffer.from(raw, 'base64url').toString('utf8');
  const parts = mime.split(/--nl-[^\r\n]+/).map(p => { const m = p.match(/base64\r\n\r\n([\s\S]*)/); return m ? Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8') : ''; });
  const head = mime.split('\r\n\r\n')[0].replace(/\r\n /g, ' ');
  return { mime, head, rawHead: mime.split('\r\n\r\n')[0], text: parts[1], html: parts[2] }; };

test('newsletter over 50 members: the draft goes through the Gmail API with every member in Bcc, not GmailApp', () => {
  const many = Array.from({ length: 286 }, (_, i) => ['N' + i, 'p' + i + '@x.com']);
  const gm = fakeGmail();
  const w = world({ members: many, gmail: gm });
  w.gs.nlBuildDraft();
  assert.equal(w.log.drafts.length, 0, 'GmailApp is not used: it allows only 50 recipients');
  assert.equal(gm.made.length, 1);
  assert.equal(gm.made[0].user, 'me');
  const { head, rawHead, text, html } = decode(gm.made[0].res.message.raw);
  assert.match(head, /^To: apwannchair@gmail\.com$/m);
  const bcc = head.match(/^Bcc: (.*)$/m)[1].split(/,\s*/);
  assert.equal(bcc.length, 286);
  assert.equal(bcc[0], 'p0@x.com'); assert.equal(bcc[285], 'p285@x.com');
  assert.ok(rawHead.split('\r\n').every(l => l.length < 998), 'no header line over the RFC limit');
  const subj = head.match(/^Subject: =\?UTF-8\?B\?(.*)\?=$/m)[1];
  assert.match(Buffer.from(subj, 'base64').toString('utf8'), /December 2026/);
  assert.match(text, /Happy holidays!/);
  assert.match(html, /<a href="https:\/\/apwa-northern-nevada\.square\.site\/product\/jan\/1"/);
  assert.match(w.log.alerts.at(-1), /Saved the December 2026 newsletter/);
});

test('newsletter over 50 members without the Gmail API service: explains the setup step, makes no draft, keeps jobs unannounced', () => {
  const many = Array.from({ length: 60 }, (_, i) => ['N' + i, 'p' + i + '@x.com']);
  const w = world({ members: many });
  w.gs.nlBuildDraft();
  assert.equal(w.log.drafts.length, 0);
  assert.match(w.log.alerts.at(-1), /50 recipients[\s\S]*Services \(\+\) > Gmail API/);
  const gm = fakeGmail();
  const x = world({ members: many, gmail: gm });
  x.gs.nlBuildDraft();
  assert.match(decode(gm.made[0].res.message.raw).text, /Civil Engineer II/, 'jobs were not marked as announced by the failed try');
});

const PIC = (bytes, type) => ({ getBytes: () => Array.from(Buffer.from(bytes)), getContentType: () => type });
// A world with an images folder next to the Sheet.
function pictures(opts) {
  const w = world(opts);
  const folder = w.checkIn.createFolder('Newsletter Images');
  const put = (fo, name, bytes, type) => { const f = w.addFile(fo, name, bytes); f.getBlob = () => PIC(bytes, type); };
  put(folder, 'headshot.jpg', 'HEAD', 'image/jpeg');
  put(folder, 'Signature.PNG', 'SIGN', 'image/png');
  put(folder.createFolder('Sponsor Logos'), 'ray-engineering.png', 'RAY', 'image/png');
  return w;
}

test('newsletter pictures: headshot, signature and sponsor logos are inline; a missing logo is named', () => {
  const w = pictures();
  w.gs.nlBuildDraft();
  const { o } = w.log.drafts[0];
  assert.deepEqual(Object.keys(o.inlineImages), ['headshot', 'signature', 'logo0']);
  assert.match(o.htmlBody, /cid:headshot[\s\S]*Happy holidays![\s\S]*cid:signature[\s\S]*Randall Rice, PE[\s\S]*cid:logo0/);
  assert.match(w.log.alerts.join(), /No logo for: Wood Rodgers/);
});

test('newsletter pictures over 50 members: sent as related parts through the Gmail API', () => {
  const gm = fakeGmail();
  const w = pictures({ members: Array.from({ length: 60 }, (_, i) => ['N' + i, 'p' + i + '@x.com']), gmail: gm });
  w.gs.nlBuildDraft();
  const mime = Buffer.from(gm.made[0].res.message.raw, 'base64url').toString('utf8');
  assert.match(mime, /multipart\/related[\s\S]*multipart\/alternative/);
  assert.match(mime, /Content-ID: <headshot>[\s\S]*Content-ID: <signature>[\s\S]*Content-ID: <logo0>/);
  assert.ok(mime.includes(Buffer.from('HEAD').toString('base64')));
});

test('newsletter: no pictures gives a typed sign-off, and preview saves nothing', () => {
  const w = world();
  w.gs.nlPreview();
  assert.match(w.log.dialog.html, /Randall Rice, PE<\/strong><br>Branch Chair/);
  assert.doesNotMatch(w.log.dialog.html, /<img/);
  assert.equal(w.log.drafts.length, 0);
  const x = pictures();
  x.gs.nlPreview();
  assert.match(x.log.dialog.html, /src="data:image\/jpeg;base64,/);
  assert.doesNotMatch(x.log.dialog.html, /cid:/);
});
