import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeSpreadsheet, makeServices, loadGs } from './fakes.mjs';

// The fakes open the same spreadsheet for any ID, so the Members and Sign-ups tabs live beside the check-in tabs here.
const MB = ['Name', 'E-mail Address'];
const SU = ['Email', 'Name', 'Organization', 'Request', 'Status', 'Requested', 'Done', 'Token'];
const S = Object.fromEntries(SU.map((h, i) => [h, i]));
function world(members = [['Bo Diaz', 'Bo@X.com'], ['Cy Lee', 'cy@x.com']], opts = {}) {
  const ss = new FakeSpreadsheet({ Members: [MB, ...members], 'Paste List': [['Copy cell A2'], ['=TEXTJOIN("; ",TRUE,Members!B2:B999)']] });
  const s = makeServices(ss, opts);
  const gs = loadGs(['checkin.gs'], s.g);
  const post = b => JSON.parse(gs.doPost({ postData: { contents: JSON.stringify({ el: 5000, ...b }) } }).s);   // el: the form was open 5 s
  const mem = () => ss.getSheetByName('Members').rows;
  const su = () => ss.getSheetByName('Sign-ups').rows;
  const tokenIn = m => (m.body.match(/[?&](?:confirm|bye)=([a-f0-9]{32})/) || [])[1];
  return { ss, gs, s, log: s.log, post, mem, su, tokenIn };
}
const ago = min => new Date(Date.now() - min * 60000);

test('join: a pending sign-up and a confirmation email; the link adds a row to Members', () => {
  const w = world();
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Ann Lee', email: ' Ann@Example.COM ', org: 'City of Reno' }), { ok: true });
  assert.equal(w.mem().length, 3, 'Members unchanged until confirmed');
  assert.deepEqual(w.su()[0], SU);
  const r = w.su()[1];
  assert.deepEqual([r[S.Email], r[S.Name], r[S.Organization], r[S.Request], r[S.Status]], ['ann@example.com', 'Ann Lee', 'City of Reno', 'Join', 'Pending']);
  const m = w.log.sent[0];
  assert.equal(m.to, 'ann@example.com');
  assert.match(m.subject, /Confirm: join/);
  assert.match(m.body, /https:\/\/apwann\.org\/join\/\?confirm=[a-f0-9]{32}/);
  const t = w.tokenIn(m);
  assert.deepEqual(w.post({ op: 'ls-confirm', token: t }), { ok: true, status: 'subscribed' });
  assert.deepEqual(w.mem()[3], ['Ann Lee', 'ann@example.com']);
  assert.equal(w.su()[1][S.Status], 'Done');
  assert.equal(w.su()[1][S.Token], '');
  assert.equal(Object.prototype.toString.call(w.su()[1][S.Requested]), '[object Date]', 'request time kept');
  assert.equal(Object.prototype.toString.call(w.su()[1][S.Done]), '[object Date]');
  assert.deepEqual(w.post({ op: 'ls-confirm', token: t }), { ok: false, error: 'link' }, 'a link works once');
  assert.equal(w.mem().length, 4);
});

test('already on Members (any letter case): same answer as a new sign-up, the address is told by email (throttled), nothing added', () => {
  const w = world();
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Bo', email: 'bo@x.com' }), { ok: true });
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Bo', email: 'BO@X.COM' }), { ok: true });
  assert.equal(w.log.sent.length, 1, 'one email per address every 10 minutes');
  assert.equal(w.log.sent[0].to, 'bo@x.com');
  assert.match(w.log.sent[0].subject, /already on/);
  assert.doesNotMatch(w.log.sent[0].body, /confirm=/);
  assert.equal(w.su()[1][S.Status], 'Already');
  assert.equal(w.mem().length, 3);
  w.su()[1][S.Requested] = ago(11);
  w.post({ op: 'ls-join', name: 'Bo', email: 'bo@x.com' });
  assert.equal(w.log.sent.length, 2);
});

test('fill-time check: a post with no form time or faster than 2 s is dropped quietly (join and leave)', () => {
  const w = world();
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com', el: 300 }), { ok: true });
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com', el: undefined }), { ok: true });
  assert.deepEqual(w.post({ op: 'ls-leave', email: 'bo@x.com', el: 'x' }), { ok: true });
  assert.deepEqual(w.post({ op: 'ls-leave', email: 'bo@x.com', website: 'spam' }), { ok: true });
  assert.equal(w.log.sent.length, 0);
  assert.equal(w.ss.getSheetByName('Sign-ups'), null);
});

test('daily counters: the first count of a day deletes earlier days\' counters of that kind only', () => {
  const props = { LS_MAILS_2020_01_01: '80', 'LS_MAILS_2020-01-02': '5', 'SP_MAILS_2020-01-02': '3', ATTENDEES_PASSPHRASE: 'pw' };
  const w = world(undefined, { props });
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  assert.deepEqual(Object.keys(props).filter(k => k.startsWith('LS_MAILS_')).map(k => props[k]), ['1']);
  assert.equal(props['SP_MAILS_2020-01-02'], '3');
  assert.equal(props.ATTENDEES_PASSPHRASE, 'pw');
});

test('leave: emailed link; confirming deletes the Members row (every copy of it)', () => {
  const w = world([['Bo Diaz', 'Bo@X.com'], ['Cy Lee', 'cy@x.com'], ['Bo again', 'bo@x.com']]);
  assert.deepEqual(w.post({ op: 'ls-leave', email: 'bo@x.com' }), { ok: true });
  const m = w.log.sent[0];
  assert.match(m.subject, /leave/);
  assert.equal(w.mem().length, 4, 'nothing removed until the link is clicked');
  assert.deepEqual(w.post({ op: 'ls-confirm', token: w.tokenIn(m) }), { ok: false, error: 'link' }, 'a leave link cannot be used to join');
  assert.deepEqual(w.post({ op: 'ls-bye', token: w.tokenIn(m) }), { ok: true, status: 'left' });
  assert.deepEqual(w.mem(), [MB, ['Cy Lee', 'cy@x.com']]);
});

test('leave gives the same answer for addresses not on the list and sends nothing', () => {
  const w = world();
  assert.deepEqual(w.post({ op: 'ls-leave', email: 'nobody@x.com' }), { ok: true });
  assert.equal(w.log.sent.length, 0);
  assert.deepEqual(w.post({ op: 'ls-leave', email: 'bad' }), { ok: false, error: 'email' });
});

test('join needs a real email and a name; the hidden bot field drops the request quietly', () => {
  const w = world();
  assert.deepEqual(w.post({ op: 'ls-join', name: 'X', email: 'not-an-email' }), { ok: false, error: 'email' });
  assert.deepEqual(w.post({ op: 'ls-join', name: 'X', email: 'a@b.com, c@d.com' }), { ok: false, error: 'email' });
  assert.deepEqual(w.post({ op: 'ls-join', name: '  ', email: 'a@b.com' }), { ok: false, error: 'name' });
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Bot', email: 'a@b.com', website: 'http://spam' }), { ok: true });
  assert.equal(w.log.sent.length, 0);
});

test('names cannot become formulas or carry markup', () => {
  const w = world();
  w.post({ op: 'ls-join', name: '=HYPERLINK("http://x","y")', email: 'f@x.com', org: '<b>Org</b>' });
  assert.equal(w.su()[1][S.Name][0], "'");
  assert.doesNotMatch(w.su()[1][S.Organization], /[<>]/);
  assert.doesNotMatch(w.log.sent[0].htmlBody, /<b>Org|HYPERLINK\("http/);
  w.post({ op: 'ls-confirm', token: w.tokenIn(w.log.sent[0]) });
  assert.equal(w.mem()[3][0][0], "'", 'still not a formula on Members');
});

test('a quoted name that Sheets hands back without its apostrophe is guarded again on Members', () => {
  const w = world();
  w.post({ op: 'ls-join', name: '=IMPORTDATA("http://x")', email: 'f@x.com' });
  w.su()[1][S.Name] = w.su()[1][S.Name].replace(/^'/, '');   // what real Sheets returns from getValues()
  w.post({ op: 'ls-confirm', token: w.tokenIn(w.log.sent[0]) });
  assert.equal(w.mem()[3][0], "'=IMPORTDATA(\"http://x\")");
});

test('no repeat emails within 10 minutes; a later request sends a fresh link and the old one stops working', () => {
  const w = world();
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  assert.equal(w.log.sent.length, 1);
  w.su()[1][S.Requested] = ago(11);
  const old = w.tokenIn(w.log.sent[0]);
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  assert.equal(w.log.sent.length, 2);
  assert.equal(w.su()[1][S.Status], 'Replaced');
  assert.deepEqual(w.post({ op: 'ls-confirm', token: old }), { ok: false, error: 'link' });
  assert.deepEqual(w.post({ op: 'ls-confirm', token: w.tokenIn(w.log.sent[1]) }), { ok: true, status: 'subscribed' });
});

test('daily cap on sign-up emails', () => {
  const w = world();
  for (let i = 0; i < 85; i++) w.post({ op: 'ls-join', name: 'N' + i, email: 'p' + i + '@x.com' });
  assert.equal(w.log.sent.length, 80);
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Late', email: 'late@x.com' }), { ok: false, error: 'busy' });
});

test('links expire after 7 days', () => {
  const w = world();
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  w.su()[1][S.Requested] = ago(8 * 24 * 60);
  assert.deepEqual(w.post({ op: 'ls-confirm', token: w.tokenIn(w.log.sent[0]) }), { ok: false, error: 'expired' });
  assert.equal(w.su()[1][S.Status], 'Expired');
  assert.equal(w.mem().length, 3);
});

test('a join confirmed after someone added the address by hand does not duplicate it', () => {
  const w = world();
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  w.mem().push(['Ann (typed in)', 'ANN@x.com']);
  assert.deepEqual(w.post({ op: 'ls-confirm', token: w.tokenIn(w.log.sent[0]) }), { ok: true, status: 'subscribed' });
  assert.equal(w.mem().filter(r => String(r[1]).toLowerCase() === 'ann@x.com').length, 1);
});

test('bad tokens are refused; check-in operations still need the passphrase; Paste List untouched', () => {
  const w = world();
  assert.deepEqual(w.post({ op: 'ls-confirm', token: '../../x' }), { ok: false, error: 'link' });
  assert.deepEqual(w.post({ op: 'ls-bye', token: 'a'.repeat(32) }), { ok: false, error: 'link' });
  assert.deepEqual(w.post({ op: 'get', event: 'EV1' }), { ok: false, error: 'key' });
  assert.deepEqual(w.post({ op: 'roster', events: [] }), { ok: false, error: 'key' });
  assert.equal(w.ss.getSheetByName('Paste List').rows[1][0], '=TEXTJOIN("; ",TRUE,Members!B2:B999)');
});

test('a join sent minutes ago does not swallow a leave request (and the other way round)', () => {
  const w = world();
  w.post({ op: 'ls-join', name: 'Bo', email: 'bo@x.com' });
  assert.deepEqual(w.post({ op: 'ls-leave', email: 'bo@x.com' }), { ok: true });
  assert.equal(w.log.sent.length, 2);
  assert.match(w.log.sent[1].subject, /Confirm: leave/);
  for (let i = 0; i < 4; i++) { w.post({ op: 'ls-join', name: 'Bo', email: 'bo@x.com' }); w.post({ op: 'ls-leave', email: 'bo@x.com' }); }
  assert.equal(w.log.sent.length, 2, 'still one email of each kind every 10 minutes');
});

test('when the email cannot be sent the page says so, trying again works, and an earlier link keeps working', () => {
  const w = world();
  w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' });
  const first = w.tokenIn(w.log.sent[0]);
  w.su()[1][S.Requested] = ago(11);
  const send = w.s.g.MailApp.sendEmail;
  w.s.g.MailApp.sendEmail = () => { throw new Error('quota'); };
  assert.deepEqual(w.post({ op: 'ls-join', name: 'Ann', email: 'ann@x.com' }), { ok: false, error: 'mail' });
  assert.deepEqual([w.su()[2][S.Status], w.su()[2][S.Token], w.su()[1][S.Status]], ['Email failed', '', 'Pending']);
  w.s.g.MailApp.sendEmail = send;
  const early = world(), send2 = early.s.g.MailApp.sendEmail;
  early.s.g.MailApp.sendEmail = () => { throw new Error('quota'); };
  early.post({ op: 'ls-join', name: 'Dee', email: 'dee@x.com' });
  early.s.g.MailApp.sendEmail = send2;
  assert.deepEqual(early.post({ op: 'ls-join', name: 'Dee', email: 'dee@x.com' }), { ok: true });
  assert.equal(early.su()[2][S.Status], 'Pending', 'no 10 minute wait after a failed email');
  assert.deepEqual(w.post({ op: 'ls-confirm', token: first }), { ok: true, status: 'subscribed' });
});
